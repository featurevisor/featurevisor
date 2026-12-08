import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Context, DatafileContent } from "@featurevisor/types";

import { createFeaturevisor } from "./index";
import type { FeaturevisorModuleApi } from "./modules";

interface Case {
  name: string;
  conditions: unknown;
  context?: Context;
  /** The value `input` leaves read by key. Without it, the call passes no readers. */
  input?: Record<string, unknown>;
  /** A module whose `beforeEvaluation` merges this context over every evaluation's. */
  module?: { context: Context };
  expected: boolean;
}

const fixture = JSON.parse(
  readFileSync(resolve(__dirname, "../../../conformance/sdk-package-conditions.json"), "utf8"),
) as {
  kind: string;
  schemaVersion: number;
  datafile: DatafileContent;
  context: Context;
  cases: Case[];
};

describe("portable package conditions", () => {
  test("is the version this runner knows", () => {
    expect(fixture.kind).toBe("featurevisor.sdk-package-conditions");
    expect(fixture.schemaVersion).toBe(1);
    expect(fixture.cases.length).toBeGreaterThan(0);
  });

  test.each(fixture.cases)("$name", (testCase) => {
    let api: FeaturevisorModuleApi | undefined;
    // Any warning or error other than an unknown construct failed the case for another reason.
    const others: string[] = [];
    const f = createFeaturevisor({
      datafile: fixture.datafile,
      context: fixture.context,
      logLevel: "warn",
      onDiagnostic: (diagnostic) => {
        if (diagnostic.code !== "condition_unsupported") others.push(diagnostic.code);
      },
    });
    const added = testCase.module?.context;
    if (added) {
      f.addModule({
        name: "context",
        beforeEvaluation: (options) => ({ ...options, context: { ...options.context, ...added } }),
      });
    }
    f.addModule({ name: "package", setup: (moduleApi) => void (api = moduleApi) });
    const input = testCase.input;
    // An absent key reads as nothing, which differs from null.
    const options = input
      ? {
          readers: {
            input: (path: string) =>
              Object.prototype.hasOwnProperty.call(input, path) ? input[path] : undefined,
          },
        }
      : undefined;

    // Twice, so a cached answer is the answer, each in a package evaluation as a package makes one.
    for (let attempt = 0; attempt < 2; attempt++) {
      const matched = api!.evaluate(
        { type: "schema", key: "subject", context: testCase.context || {} },
        (scope) => scope.matchConditions(testCase.conditions as never, options),
      );
      expect(matched).toBe(testCase.expected);
    }
    expect(others).toEqual([]);
  });
});
