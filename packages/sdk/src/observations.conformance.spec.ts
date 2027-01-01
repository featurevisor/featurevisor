import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { Context, DatafileContent } from "@featurevisor/types";

import { createFeaturevisor } from "./index";
import type { AnyEvaluation, FeaturevisorModule, FeaturevisorModuleApi } from "./modules";

interface Entry {
  type: string;
  key: string;
  conditions: unknown;
  catch?: boolean;
  then?: unknown;
}

interface Call {
  method: string;
  args?: unknown[];
  child?: Context;
  revision?: string;
  entry?: Entry;
  options?: Record<string, unknown>;
  value?: unknown;
}

interface ModuleSpec {
  beforeEvaluation?: {
    context?: Record<string, unknown>;
    throwFor?: { type: string; key: string };
    featureKey?: Record<string, string>;
  };
  afterEvaluation?: {
    type?: string;
    set?: Record<string, unknown>;
    throwFor?: { type: string; key: string };
  };
  bucketKey?: { throws: boolean };
  observeEvaluation?: { throws: boolean };
}

interface Case {
  name: string;
  modules?: ModuleSpec[];
  observeContext?: string[];
  calls: Call[];
  observations: Record<string, unknown>[];
  afterEvaluation?: Array<{ type: string; key: string }>;
  diagnostics?: string[];
}

const fixture = JSON.parse(
  readFileSync(resolve(__dirname, "../../../conformance/sdk-observations.json"), "utf8"),
) as {
  kind: string;
  schemaVersion: number;
  datafile: DatafileContent;
  context: Context;
  cases: Case[];
};

const KNOWN: Record<string, string[]> = {
  beforeEvaluation: ["context", "throwFor", "featureKey"],
  afterEvaluation: ["type", "set", "throwFor"],
  bucketKey: ["throws"],
  observeEvaluation: ["throws"],
};

/** A module that behaves as the fixture describes it, refusing what the runner cannot build. */
function moduleOf(spec: ModuleSpec, index: number): FeaturevisorModule {
  for (const [phase, parts] of Object.entries(spec)) {
    if (!KNOWN[phase]) throw new Error(`Unknown module phase ${phase}`);
    for (const part of Object.keys(parts as object))
      if (KNOWN[phase].indexOf(part) === -1) throw new Error(`Unknown ${phase} part ${part}`);
  }
  const module: FeaturevisorModule = { name: `case-module-${index}` };
  const before = spec.beforeEvaluation;
  if (before)
    module.beforeEvaluation = (options) => {
      const throwFor = before.throwFor;
      const featureKey = (options as { featureKey?: string }).featureKey;
      const key =
        featureKey ??
        (options as { key?: string }).key ??
        (options as { variableKey?: string }).variableKey;
      if (throwFor && options.type === throwFor.type && key === throwFor.key)
        throw new Error("module failed");
      let next = options;
      if (before.context) next = { ...next, context: { ...next.context, ...before.context } };
      const redirect = featureKey !== undefined && before.featureKey?.[featureKey];
      if (redirect) next = { ...next, featureKey: redirect } as typeof options;
      return next;
    };
  const after = spec.afterEvaluation;
  if (after)
    module.afterEvaluation = (evaluation) => {
      const throwFor = after.throwFor;
      if (throwFor && evaluation.type === throwFor.type && evaluation.key === throwFor.key)
        throw new Error("module failed");
      return after.set && evaluation.type === after.type
        ? ({ ...evaluation, ...after.set } as AnyEvaluation)
        : evaluation;
    };
  if (spec.bucketKey?.throws)
    module.bucketKey = () => {
      throw new Error("bucketKey failed");
    };
  if (spec.observeEvaluation?.throws)
    module.observeEvaluation = () => {
      throw new Error("observer failed");
    };
  return module;
}

/** What an observation records: the envelope, the getter's value or the extension's details, and context values asked for. */
function observed(
  evaluation: AnyEvaluation,
  source: string,
  context: Record<string, unknown>,
  keys: string[],
) {
  const value =
    evaluation.type === "flag"
      ? evaluation.enabled
      : evaluation.type === "variation"
        ? (evaluation.variationValue ?? evaluation.variation?.value)
        : evaluation.type === "variable"
          ? evaluation.variableValue
          : (evaluation as { details?: unknown }).details;
  const record: Record<string, unknown> = {
    type: evaluation.type,
    key: evaluation.key,
    source,
    reason: evaluation.reason,
  };
  if (value !== undefined) record.value = value;
  if (keys.length) record.context = Object.fromEntries(keys.map((key) => [key, context[key]]));
  return record;
}

function run(testCase: Case) {
  const observations: Record<string, unknown>[] = [];
  const afterEvaluation: Array<{ type: string; key?: string }> = [];
  const diagnostics: string[] = [];
  let api: FeaturevisorModuleApi | undefined;
  const f = createFeaturevisor({
    datafile: fixture.datafile,
    context: fixture.context,
    logLevel: "error",
    onDiagnostic: (diagnostic) => {
      if (diagnostic.level === "error") diagnostics.push(diagnostic.code);
    },
  });
  (testCase.modules || []).forEach((spec, index) => f.addModule(moduleOf(spec, index)));
  f.addModule({
    name: "recorder",
    afterEvaluation: (evaluation) => {
      afterEvaluation.push({ type: evaluation.type, key: evaluation.key });
      return evaluation;
    },
    observeEvaluation: (evaluation, options) =>
      void observations.push(
        observed(evaluation, options.source, options.context, testCase.observeContext || []),
      ),
  });
  f.addModule(
    Object.freeze({
      name: "extension",
      setup: (moduleApi: FeaturevisorModuleApi) => void (api = moduleApi),
    }),
  );

  for (const call of testCase.calls) {
    let value: unknown;
    if (call.method === "setDatafile") {
      f.setDatafile({ ...fixture.datafile, revision: call.revision! }, true);
      continue;
    }
    if (call.method === "evaluate" || call.method === "read") {
      const entry = call.entry!;
      const request = { type: entry.type as "test", key: entry.key };
      if (call.method === "read") {
        value = api!.read(request, (scope) => scope.matchConditions(entry.conditions as never));
      } else {
        const evaluation = api!.evaluate(request, (scope) => {
          let matched: boolean | undefined;
          const match = (conditions: unknown) => scope.matchConditions(conditions as never);
          if (entry.catch) {
            try {
              matched = match(entry.conditions);
            } catch {
              // The callback catches, and still cannot answer in part.
            }
            try {
              if (entry.then !== undefined) match(entry.then);
            } catch {
              // Every condition after a failure fails too.
            }
          } else matched = match(entry.conditions);
          const details: Record<string, unknown> = { matched };
          const region = scope.context.region;
          if (region !== undefined) details.region = region;
          return { reason: "answered", details } as never;
        }) as AnyEvaluation & { details?: unknown };
        value = { type: evaluation.type, key: evaluation.key, reason: evaluation.reason };
        if (evaluation.reason !== "error")
          (value as Record<string, unknown>).details = evaluation.details;
      }
    } else {
      const target = (call.child ? f.spawn(call.child) : f) as unknown as Record<
        string,
        (...args: unknown[]) => unknown
      >;
      let args = call.args || [];
      // A getter's options come after its keys and its context, an empty one when args give none.
      if (call.options) {
        const keys = args.filter((arg) => typeof arg === "string");
        const context = args.find((arg) => typeof arg === "object") || {};
        args = [...keys, context, call.options];
      }
      value = target[call.method](...args);
    }
    if ("value" in call) expect(value).toEqual(call.value);
  }
  return { observations, afterEvaluation, diagnostics };
}

describe("sdk-observations.json", () => {
  test("is the fixture this runner reads", () => {
    expect(fixture.kind).toBe("featurevisor.sdk-observations");
    expect(fixture.schemaVersion).toBe(1);
  });

  for (const testCase of fixture.cases) {
    test(testCase.name, () => {
      const result = run(testCase);
      expect(result.observations).toEqual(testCase.observations);
      if (testCase.afterEvaluation)
        expect(result.afterEvaluation).toEqual(testCase.afterEvaluation);
      expect(result.diagnostics).toEqual(testCase.diagnostics || []);
    });
  }
});
