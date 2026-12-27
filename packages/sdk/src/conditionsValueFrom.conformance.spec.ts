import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Context, DatafileContent } from "@featurevisor/types";

import type { FeaturevisorDiagnostic } from "./diagnostics";
import { createFeaturevisor } from "./instance";

const fixture = JSON.parse(
  readFileSync(resolve(__dirname, "../../../conformance/conditions-value-from.json"), "utf8"),
);

type Diagnostics = Array<{ code: string; level: string; details: Record<string, unknown> }>;

interface Update {
  datafile: DatafileContent;
  replace: boolean;
  expected: Record<string, unknown>;
  diagnostics: Diagnostics;
}

interface Case {
  name: string;
  group: string;
  type: "flag" | "variable";
  datafile: DatafileContent;
  context: Context;
  expected: Record<string, unknown>;
  diagnostics: Diagnostics;
  /** Datafiles applied in turn after the first evaluations, each followed by two more. */
  updates?: Update[];
  /** Warn diagnostics an SDK may report about the case, or not. */
  tolerated?: string[];
}

describe("portable conditions with valueFrom", () => {
  test("names every case once", () => {
    expect(fixture.version).toBe(3);
    expect(new Set(fixture.cases.map((entry: Case) => entry.name)).size).toBe(fixture.cases.length);
  });

  test.each(fixture.cases as Case[])("$name", (testCase) => {
    // Diagnostics go to the step running now: the case itself, then each of its updates.
    let step: { expected: Record<string, unknown>; diagnostics: Diagnostics } = testCase;
    let diagnostics: FeaturevisorDiagnostic[] = [];
    const others: string[] = [];
    const f = createFeaturevisor({
      datafile: testCase.datafile,
      logLevel: "warn",
      onDiagnostic: (diagnostic) => {
        if (diagnostic.code === "condition_unsupported") diagnostics.push(diagnostic);
        // Anything else failed the case for another reason, unless it expects an error.
        else if (diagnostic.level === "warn" && testCase.tolerated?.includes(diagnostic.code))
          return;
        else if (!(step.expected.reason === "error" && diagnostic.level === "error"))
          others.push(diagnostic.code);
      },
    });
    const check = () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const evaluation =
          testCase.type === "flag"
            ? f.evaluateFlag("subject", testCase.context)
            : f.evaluateVariable("subject", testCase.context);
        const observed = Object.fromEntries(
          Object.keys(step.expected).map((key) => [
            key,
            (evaluation as unknown as Record<string, unknown>)[key],
          ]),
        );
        expect(observed).toEqual(step.expected);
      }
      expect(
        diagnostics.map((diagnostic) => ({
          code: diagnostic.code,
          level: diagnostic.level,
          details: Object.fromEntries(
            Object.keys(step.diagnostics[0]?.details || {}).map((key) => [
              key,
              diagnostic.details[key],
            ]),
          ),
        })),
      ).toEqual(step.diagnostics);
    };
    check();
    for (const update of testCase.updates || []) {
      step = update;
      diagnostics = [];
      f.setDatafile(update.datafile, update.replace);
      check();
    }
    expect(others).toEqual([]);
    void f.close();
  });
});

describe("a missing side of a comparison", () => {
  const datafile = {
    schemaVersion: "4",
    revision: "1",
    segments: {},
    features: {
      subject: {
        bucketBy: "userId",
        traffic: [
          {
            key: "abroad",
            conditions: [
              {
                attribute: "shippingCountry",
                operator: "notEquals",
                valueFrom: { attribute: "billingCountry" },
              },
            ],
            percentage: 100000,
          },
        ],
      },
    },
  } as unknown as DatafileContent;

  test("is reported at debug, and only to someone listening there", () => {
    const seen: FeaturevisorDiagnostic[] = [];
    const debug = createFeaturevisor({
      datafile,
      logLevel: "debug",
      onDiagnostic: (diagnostic) => {
        if (diagnostic.code === "condition_read_missing") seen.push(diagnostic);
      },
    });
    expect(debug.isEnabled("subject", { userId: "user-1", shippingCountry: "nl" })).toBe(true);
    expect(seen.map((diagnostic) => [diagnostic.level, diagnostic.details.side])).toEqual([
      ["debug", "other"],
    ]);
    seen.length = 0;
    const quiet = createFeaturevisor({
      datafile,
      logLevel: "info",
      onDiagnostic: (diagnostic) => {
        if (diagnostic.code === "condition_read_missing") seen.push(diagnostic);
      },
    });
    expect(quiet.isEnabled("subject", { userId: "user-1", billingCountry: "nl" })).toBe(false);
    expect(seen).toEqual([]);
  });
});
