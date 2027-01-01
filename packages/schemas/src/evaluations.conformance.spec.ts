import { readFileSync } from "fs";
import { resolve } from "path";

import { createFeaturevisor, type AnyEvaluation } from "@featurevisor/sdk";
import type { Context, DatafileContent, StickyFeatures } from "@featurevisor/types";

import { createSchemas } from "./index";

interface Issue {
  path: Array<string | number>;
  code: string;
  mutation?: string;
}

interface Observation {
  type: string;
  key?: string;
  source: string;
  reason: string;
  value?: unknown;
  context?: Context;
}

interface Case {
  name: string;
  schema: string;
  value: unknown;
  child?: { context: Context; stickyFeatures?: StickyFeatures };
  modules?: Array<{
    beforeEvaluation?: { type: string; context: Context };
    afterEvaluation?: { type: string; set: Record<string, unknown> };
  }>;
  issues: Issue[];
  observations: Observation[];
  diagnostics: string[];
}

const fixture = JSON.parse(
  readFileSync(resolve(__dirname, "../../../conformance/schemas-evaluations.json"), "utf8"),
) as {
  kind: string;
  schemaVersion: number;
  datafile: DatafileContent;
  context: Context;
  cases: Case[];
};

/** Issues by path and code, with the mutation where the expected issue names one, in a stable order. */
function issuesOf(issues: Issue[], expected: Issue[]) {
  const named = expected.some((issue) => issue.mutation !== undefined);
  return issues
    .map((issue) =>
      named && issue.mutation !== undefined
        ? { path: issue.path, code: issue.code, mutation: issue.mutation }
        : { path: issue.path, code: issue.code },
    )
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

/** An observation's schema details with their issues in a stable order, since engines list them in their own. */
function sorted(observation: Observation): Observation {
  const value = observation.value as { issues?: Issue[] } | undefined;
  if (observation.type !== "schema" || !value || !value.issues) return observation;
  return {
    ...observation,
    value: { ...value, issues: issuesOf(value.issues, value.issues) },
  };
}

function run(testCase: Case) {
  const { child } = testCase;
  const observations: Observation[] = [];
  const diagnostics: string[] = [];
  const f = createFeaturevisor({
    datafile: fixture.datafile,
    context: fixture.context,
    logLevel: "warn",
    onDiagnostic: (diagnostic) => void diagnostics.push(diagnostic.code),
  });
  (testCase.modules || []).forEach((spec, index) =>
    f.addModule({
      name: `case-module-${index}`,
      beforeEvaluation: (options) =>
        options.type === spec.beforeEvaluation?.type
          ? { ...options, context: { ...options.context, ...spec.beforeEvaluation.context } }
          : options,
      afterEvaluation: (evaluation) =>
        evaluation.type === spec.afterEvaluation?.type
          ? ({ ...evaluation, ...spec.afterEvaluation.set } as AnyEvaluation)
          : evaluation,
    }),
  );
  f.addModule({
    name: "recorder",
    observeEvaluation: (evaluation, options) => {
      const value =
        evaluation.type === "flag"
          ? evaluation.enabled
          : (evaluation as { details?: unknown }).details;
      const observation: Observation = {
        type: evaluation.type,
        key: evaluation.key,
        source: options.source,
        reason: evaluation.reason,
      };
      if (value !== undefined) observation.value = JSON.parse(JSON.stringify(value));
      if (child) observation.context = { ...options.context };
      observations.push(observation);
    },
  });
  const holder = child ? f.spawn(child.context, { stickyFeatures: child.stickyFeatures }) : f;
  const result = createSchemas(holder).get(testCase.schema).validate(testCase.value) as {
    issues?: Issue[];
  };
  return { issues: result.issues || [], observations, diagnostics };
}

describe("schemas-evaluations.json", () => {
  test("is a fixture this runner knows", () => {
    expect(fixture.kind).toBe("featurevisor.schemas-evaluations");
    expect(fixture.schemaVersion).toBe(2);
  });

  for (const testCase of fixture.cases) {
    test(testCase.name, () => {
      const { issues, observations, diagnostics } = run(testCase);

      expect(issuesOf(issues, testCase.issues)).toEqual(issuesOf(testCase.issues, testCase.issues));
      expect(observations.map(sorted)).toEqual(testCase.observations.map(sorted));
      expect([...diagnostics].sort()).toEqual([...testCase.diagnostics].sort());
    });
  }
});
