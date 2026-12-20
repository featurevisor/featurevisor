/**
 * @jest-environment node
 */
import * as fs from "fs";
import * as path from "path";
import { createFeaturevisor } from "@featurevisor/sdk";
import type { Context, DatafileContent } from "@featurevisor/types";

import { createSchemas } from "./index";

interface PortableIssue {
  readonly code: string;
  readonly path: ReadonlyArray<string | number>;
  readonly params: Readonly<Record<string, unknown>>;
  /** The mutation that set or changed the rule, when one did. */
  readonly mutation?: string;
}

interface ValidationCase {
  name: string;
  schemas: DatafileContent["schemas"];
  /** Segments the schemas' conditions read. */
  segments?: DatafileContent["segments"];
  /** Global variables the schemas' conditions and keywords read. */
  variables?: DatafileContent["variables"];
  /** The context validation uses. */
  context?: Context;
  schema: string;
  value: unknown;
  issues: PortableIssue[];
  /** What a form with the value would send, when the case gives it. */
  payload?: unknown;
  /** The codes of the error diagnostics validating the case reports, each once, when the case gives them. */
  diagnostics?: string[];
}

const fixture = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, "../../../conformance/schemas-validation.json"), "utf8"),
) as { kind: string; schemaVersion: number; cases: ValidationCase[] };

/** Issues compare as an unordered list, since platforms walk keys in different orders. */
function sorted(issues: ReadonlyArray<PortableIssue>): PortableIssue[] {
  return issues
    .map(({ code, path, params, mutation }) => ({
      code,
      path,
      params,
      ...(mutation !== undefined ? { mutation } : {}),
    }))
    .sort((first, second) => JSON.stringify(first).localeCompare(JSON.stringify(second)));
}

describe("schemas validation conformance", () => {
  test("is the version this runner knows", () => {
    expect(fixture.kind).toBe("featurevisor.schemas-validation");
    expect(fixture.schemaVersion).toBe(3);
    expect(fixture.cases.length).toBeGreaterThan(0);
  });

  test.each(fixture.cases.map((testCase) => [testCase.name, testCase] as const))(
    "%s",
    (_name, testCase) => {
      const diagnostics: string[] = [];
      const f = createFeaturevisor({
        datafile: {
          schemaVersion: "4",
          revision: "1",
          segments: testCase.segments || {},
          features: {},
          variables: testCase.variables || {},
          schemas: testCase.schemas,
        } as DatafileContent,
        context: testCase.context || {},
        logLevel: "error",
        onDiagnostic: (diagnostic) => {
          diagnostics.push(diagnostic.code);
        },
      });
      const s = createSchemas(f);

      // Twice, so a compiled schema answers as a fresh one does.
      for (let run = 0; run < 2; run++) {
        const result = s.validate(testCase.schema, testCase.value);
        expect(sorted(result.issues || [])).toEqual(sorted(testCase.issues));
      }
      if ("payload" in testCase)
        expect(s.get(testCase.schema).withInput(testCase.value).payload).toEqual(testCase.payload);
      if (testCase.diagnostics)
        expect(diagnostics.sort()).toEqual([...testCase.diagnostics].sort());
    },
  );
});
