import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Context, DatafileContent } from "@featurevisor/types";

import { createFeaturevisor } from "./index";
import type { FeaturevisorModuleApi, ExtensionRead } from "./modules";

interface Report {
  entityType: string;
  entityKey: string;
}

interface Call {
  /** The entry's key, `subject` when absent. */
  key?: string;
  /** Reader names in the order passed, each reading `input`. Absent: `input` if the case has one. */
  readers?: string[];
  /** Values set in the case's one conditions object before this call, at each path. */
  patch?: Array<{ path: Array<string | number>; value: unknown }>;
  expected: boolean;
  /** What this call reports as condition_unsupported, none when absent. */
  reports?: Report[];
}

interface Case {
  name: string;
  conditions: unknown;
  context?: Context;
  /** The value `input` leaves read by key. Without it, the call passes no readers. */
  input?: Record<string, unknown>;
  /** A module whose `beforeEvaluation` merges this context over every evaluation's. */
  module?: { context: Context };
  expected?: boolean;
  /** What both rounds report as condition_unsupported together, none when absent. */
  reports?: Report[];
  /** Calls made in turn on one instance and one conditions object, in place of the two rounds. */
  calls?: Call[];
}

/** One value an extension's evaluation reads: what it gives, or that it has none. */
interface Read {
  name: string;
  source: ExtensionRead;
  context?: Context;
  module?: { context: Context };
  expected?: unknown;
  missing?: true;
  /** The codes of what reading it once reports at `warn` or above. */
  diagnostics?: string[];
}

const fixture = JSON.parse(
  readFileSync(resolve(__dirname, "../../../conformance/sdk-extension-conditions.json"), "utf8"),
) as {
  kind: string;
  schemaVersion: number;
  datafile: DatafileContent;
  context: Context;
  cases: Case[];
  reads: Read[];
};

describe("portable extension conditions", () => {
  test("is the version this runner knows", () => {
    expect(fixture.kind).toBe("featurevisor.sdk-extension-conditions");
    expect(fixture.schemaVersion).toBe(3);
    expect(fixture.cases.length).toBeGreaterThan(0);
  });

  // A fresh instance for each form, so each reports what it reports on its own.
  function run(testCase: Case, given: unknown) {
    let api: FeaturevisorModuleApi | undefined;
    // Any warning or error other than an unknown construct failed the case for another reason.
    const others: string[] = [];
    const reports: Report[] = [];
    const f = createFeaturevisor({
      datafile: fixture.datafile,
      context: fixture.context,
      logLevel: "warn",
      onDiagnostic: (diagnostic) => {
        if (diagnostic.code !== "condition_unsupported") others.push(diagnostic.code);
        else
          reports.push({
            entityType: diagnostic.details.entityType as string,
            entityKey: diagnostic.details.entityKey as string,
          });
      },
    });
    const added = testCase.module?.context;
    if (added) {
      f.addModule({
        name: "context",
        beforeEvaluation: (options) => ({ ...options, context: { ...options.context, ...added } }),
      });
    }
    f.addModule({ name: "extension", setup: (moduleApi) => void (api = moduleApi) });
    const input = testCase.input;
    // An absent key reads as nothing, which differs from null.
    const read = (path: string) =>
      input && Object.prototype.hasOwnProperty.call(input, path) ? input[path] : undefined;
    const optionsFor = (names: string[]) =>
      names.length ? { readers: Object.fromEntries(names.map((name) => [name, read])) } : undefined;
    const match = (conditions: unknown, key: string, names: string[]) =>
      api!.read({ type: "schema", key, context: testCase.context || {} }, (scope) =>
        scope.matchConditions(conditions as never, optionsFor(names)),
      );

    if (!testCase.calls) {
      // Twice, so a cached answer is the answer, each in an extension evaluation as an extension makes one.
      for (let attempt = 0; attempt < 2; attempt++)
        expect(match(given, "subject", input ? ["input"] : [])).toBe(testCase.expected);
      expect(reports).toEqual(testCase.reports || []);
    } else {
      // One conditions object the extension keeps and changes, as an extension holding its own may.
      const conditions = JSON.parse(JSON.stringify(testCase.conditions));
      for (const call of testCase.calls) {
        for (const { path, value } of call.patch || []) {
          let target = conditions;
          for (const step of path.slice(0, -1)) target = target[step];
          target[path[path.length - 1]] = JSON.parse(JSON.stringify(value));
        }
        reports.length = 0;
        expect(
          match(conditions, call.key || "subject", call.readers || (input ? ["input"] : [])),
        ).toBe(call.expected);
        expect(reports).toEqual(call.reports || []);
      }
    }
    expect(others).toEqual([]);
  }

  test.each(fixture.cases)("$name", (testCase) => {
    run(testCase, testCase.conditions);
    // Conditions given as objects answer the same as the JSON text Core would write for them.
    if (!testCase.calls && typeof testCase.conditions === "object")
      run(testCase, JSON.stringify(testCase.conditions));
  });

  test.each(fixture.reads)("reads $name", ({ source, context, module, ...answer }) => {
    const diagnostics: string[] = [];
    const f = createFeaturevisor({
      datafile: fixture.datafile,
      context: fixture.context,
      logLevel: "warn",
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic.code),
    });
    if (module)
      f.addModule({
        name: "context",
        beforeEvaluation: (options) => ({
          ...options,
          context: { ...options.context, ...module.context },
        }),
      });
    let api: FeaturevisorModuleApi | undefined;
    f.addModule({ name: "extension", setup: (moduleApi) => void (api = moduleApi) });
    const read = () =>
      api!.read({ type: "schema", key: "subject", context: context || {} }, (scope) =>
        scope.read(source),
      );

    const value = read();
    expect(diagnostics).toEqual(answer.diagnostics || []);
    if (answer.missing) expect(value).toBeUndefined();
    else expect(value).toEqual(answer.expected);
    expect(read()).toEqual(value);
  });
});
