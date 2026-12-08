import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Context, DatafileContent } from "@featurevisor/types";

import type { FeaturevisorDiagnostic } from "./diagnostics";
import { createFeaturevisor } from "./instance";

const fixture = JSON.parse(
  readFileSync(resolve(__dirname, "../../../conformance/conditions-value-from.json"), "utf8"),
);

interface Case {
  name: string;
  group: string;
  type: "flag" | "variable";
  datafile: DatafileContent;
  context: Context;
  expected: Record<string, unknown>;
  diagnostics: Array<{ code: string; level: string; details: Record<string, unknown> }>;
}

describe("portable conditions with valueFrom", () => {
  test("names every case once", () => {
    expect(fixture.version).toBe(1);
    expect(new Set(fixture.cases.map((entry: Case) => entry.name)).size).toBe(fixture.cases.length);
  });

  test.each(fixture.cases as Case[])("$name", (testCase) => {
    const diagnostics: FeaturevisorDiagnostic[] = [];
    const f = createFeaturevisor({
      datafile: testCase.datafile,
      logLevel: "warn",
      onDiagnostic: (diagnostic) => {
        if (diagnostic.code === "condition_unsupported") diagnostics.push(diagnostic);
      },
    });
    for (let attempt = 0; attempt < 2; attempt++) {
      const evaluation =
        testCase.type === "flag"
          ? f.evaluateFlag("subject", testCase.context)
          : f.evaluateVariable("subject", testCase.context);
      const observed = Object.fromEntries(
        Object.keys(testCase.expected).map((key) => [
          key,
          (evaluation as unknown as Record<string, unknown>)[key],
        ]),
      );
      expect(observed).toEqual(testCase.expected);
    }
    expect(
      diagnostics.map((diagnostic) => ({
        code: diagnostic.code,
        level: diagnostic.level,
        details: Object.fromEntries(
          Object.keys(testCase.diagnostics[0]?.details || {}).map((key) => [
            key,
            diagnostic.details[key],
          ]),
        ),
      })),
    ).toEqual(testCase.diagnostics);
    void f.close();
  });
});
