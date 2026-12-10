import type { DatafileContent } from "@featurevisor/types";

import { createFeaturevisor } from "./index";
import type {
  AnyEvaluation,
  EvaluationRead,
  FeaturevisorModule,
  FeaturevisorModuleApi,
  PackageEvaluation,
} from "./modules";

// The SDK names no package, so its tests register the types they evaluate, as a
// package does. Type checking reads every spec together, so the other specs use
// these too.
declare module "./modules" {
  interface PackageEvaluations {
    schema: PackageEvaluation<"schema", string, unknown>;
    test: PackageEvaluation<"test", "answered" | "test_not_found", { value?: unknown }>;
  }
}

const everyone = { key: "everyone", conditions: "*" as const, percentage: 100000 };

function datafile(revision = "1"): DatafileContent {
  return {
    schemaVersion: "4",
    revision,
    segments: {},
    features: {
      paid: { hash: "f1", bucketBy: "userId", traffic: [everyone] },
      plain: {
        hash: "f2",
        bucketBy: "userId",
        variations: [{ value: "control" }, { value: "treatment" }],
        variablesSchema: { limit: { type: "integer", defaultValue: 5 } },
        traffic: [everyone],
      },
      checkout: {
        hash: "f3",
        bucketBy: "userId",
        traffic: [{ key: "paying", conditions: [{ feature: "paid" }], percentage: 100000 }],
      },
      beta: {
        hash: "f4",
        bucketBy: "userId",
        traffic: [
          {
            key: "light",
            conditions: [{ variable: "theme", operator: "equals", value: "light" }],
            percentage: 100000,
          },
        ],
      },
      loop: {
        hash: "f5",
        bucketBy: "userId",
        traffic: [{ key: "self", conditions: [{ feature: "loop" }], percentage: 100000 }],
      },
    },
    variables: { theme: { type: "string", defaultValue: "light" } },
    tests: { first: { value: revision } },
  } as unknown as DatafileContent;
}

interface Seen {
  type: string;
  key?: string;
  reason: string;
  kind: EvaluationRead["kind"];
}

function observer(seen: Seen[], extra: Partial<FeaturevisorModule> = {}): FeaturevisorModule {
  return {
    name: "audit",
    observeEvaluation: (evaluation, read) => {
      seen.push({
        type: evaluation.type,
        key: evaluation.key,
        reason: evaluation.reason,
        kind: read.kind,
      });
    },
    ...extra,
  };
}

function setup(modules: FeaturevisorModule[] = []) {
  let api: FeaturevisorModuleApi | undefined;
  const diagnostics: string[] = [];
  const f = createFeaturevisor({
    datafile: datafile(),
    logLevel: "error",
    context: { userId: "user-1", user: { country: "nl" } },
    onDiagnostic: (diagnostic) => diagnostics.push(diagnostic.code),
  });
  for (const module of modules) f.addModule(module);
  f.addModule(
    Object.freeze({
      name: "@featurevisor/test",
      setup: (moduleApi: FeaturevisorModuleApi) => void (api = moduleApi),
    }),
  );
  return { f, api: api!, diagnostics };
}

describe("observeEvaluation", () => {
  test("sees every application read once, with its key, type, reason and context", () => {
    const contexts: unknown[] = [];
    const seen: Seen[] = [];
    const { f } = setup([
      observer(seen, {
        beforeEvaluation: (options) => ({
          ...options,
          context: { ...options.context, region: "eu" },
        }),
        observeEvaluation: (evaluation, read) => {
          seen.push({
            type: evaluation.type,
            key: evaluation.key,
            reason: evaluation.reason,
            kind: read.kind,
          });
          contexts.push(read.context.region);
        },
      }),
    ]);

    expect(f.isEnabled("paid")).toBe(true);
    expect(f.getVariation("plain")).not.toBeUndefined();
    expect(f.getVariable("plain", "limit")).toBe(5);
    expect(f.getVariable("theme")).toBe("light");

    expect(seen).toEqual([
      { type: "flag", key: "paid", reason: "rule", kind: "application" },
      { type: "variation", key: "plain", reason: expect.any(String), kind: "application" },
      { type: "variable", key: "plain", reason: "variable_default", kind: "application" },
      { type: "variable", key: "theme", reason: "variable_default", kind: "application" },
    ]);
    // The context after every beforeEvaluation.
    expect(contexts).toEqual(["eu", "eu", "eu", "eu"]);
  });

  test("sees dependencies as their own evaluations, before the one that asked for them", () => {
    const seen: Seen[] = [];
    const { f } = setup([observer(seen)]);

    expect(f.isEnabled("checkout")).toBe(true);
    expect(f.isEnabled("beta")).toBe(true);

    expect(seen).toEqual([
      { type: "flag", key: "paid", reason: "rule", kind: "dependency" },
      { type: "flag", key: "checkout", reason: "rule", kind: "application" },
      { type: "variable", key: "theme", reason: "variable_default", kind: "dependency" },
      { type: "flag", key: "beta", reason: "rule", kind: "application" },
    ]);
  });

  test("sees getFeatureEvaluations and getVariableEvaluations as bulk, and a child's reads as application", () => {
    const seen: Seen[] = [];
    const { f } = setup([observer(seen)]);

    f.getFeatureEvaluations({}, ["paid"]);
    f.getVariableEvaluations({}, ["theme"]);
    f.spawn({ userId: "user-2" }).isEnabled("paid");
    f.spawn({ userId: "user-2" }).getFeatureEvaluations({}, ["paid"]);

    expect(
      seen.map((evaluation) => `${evaluation.type} ${evaluation.key} ${evaluation.kind}`),
    ).toEqual(["flag paid bulk", "variable theme bulk", "flag paid application", "flag paid bulk"]);
  });

  test("sees what afterEvaluation returned, and errors, which afterEvaluation never gets", () => {
    const after: string[] = [];
    const seen: Array<Seen & { enabled?: boolean }> = [];
    const { f } = setup([
      {
        name: "kill switch",
        beforeEvaluation: (options) => {
          if (options.type === "flag" && options.featureKey === "plain") throw new Error("boom");
          return options;
        },
        afterEvaluation: (evaluation) => {
          after.push(`${evaluation.type} ${evaluation.key}`);
          return evaluation.type === "flag" ? { ...evaluation, enabled: false } : evaluation;
        },
        observeEvaluation: (evaluation, read) => {
          const flag = evaluation as AnyEvaluation & { enabled?: boolean };
          seen.push({
            type: flag.type,
            key: flag.key,
            reason: flag.reason,
            kind: read.kind,
            enabled: flag.enabled,
          });
        },
      },
    ]);

    expect(f.isEnabled("paid")).toBe(false);
    expect(f.isEnabled("plain")).toBe(false);

    expect(after).toEqual(["flag paid"]);
    expect(seen).toEqual([
      { type: "flag", key: "paid", reason: "rule", kind: "application", enabled: false },
      { type: "flag", key: "plain", reason: "error", kind: "application", enabled: undefined },
    ]);
  });

  test("ignores what an observer returns, and reports one that throws once per module and revision", () => {
    const seen: Seen[] = [];
    const { f, diagnostics } = setup([
      {
        name: "broken",
        observeEvaluation: ((evaluation: AnyEvaluation) => {
          if (evaluation.key === "paid") throw new Error("observer failed");
          return { ...evaluation, enabled: false };
        }) as FeaturevisorModule["observeEvaluation"],
      },
      observer(seen),
    ]);

    expect(f.isEnabled("paid")).toBe(true);
    expect(f.isEnabled("paid")).toBe(true);
    expect(f.getVariable("theme")).toBe("light");
    // The observers after it still see every evaluation.
    expect(seen.map((evaluation) => evaluation.key)).toEqual(["paid", "paid", "theme"]);
    expect(diagnostics.filter((code) => code === "module_observer_error")).toHaveLength(1);

    f.setDatafile(datafile("2"), true);
    f.isEnabled("paid");
    expect(diagnostics.filter((code) => code === "module_observer_error")).toHaveLength(2);
  });

  test("observes through a frozen module with only observeEvaluation, and through one that sets it later", () => {
    const seen: Seen[] = [];
    const { f } = setup([Object.freeze(observer(seen))]);
    const late: FeaturevisorModule = { name: "late" };
    f.addModule(late);
    const lateSeen: Seen[] = [];
    late.observeEvaluation = observer(lateSeen).observeEvaluation;

    f.isEnabled("paid");

    expect(seen).toEqual([{ type: "flag", key: "paid", reason: "rule", kind: "application" }]);
    expect(lateSeen).toEqual(seen);
  });

  test("sets key on every evaluation: the feature read, a redirected one included, and a global variable's own", () => {
    const { f } = setup([
      {
        name: "redirect",
        beforeEvaluation: (options) =>
          options.type === "flag" && options.featureKey === "old"
            ? { ...options, featureKey: "paid" }
            : options,
      },
    ]);

    expect(f.evaluateFlag("paid").key).toBe("paid");
    expect(f.evaluateFlag("old").key).toBe("paid");
    expect(f.evaluateVariable("plain", "limit").key).toBe("plain");
    expect(f.evaluateVariable("theme").key).toBe("theme");
    expect(f.evaluateFlag("missing")).toMatchObject({
      key: "missing",
      reason: "feature_not_found",
    });
  });
});

describe("evaluateEntry", () => {
  test("answers through every phase, and the SDK sets type and key on the callback's answer", () => {
    const calls: string[] = [];
    const seen: Array<{ evaluation: unknown; read: EvaluationRead }> = [];
    const { api } = setup([
      {
        name: "phases",
        beforeEvaluation: (options) => {
          calls.push(`before ${options.type}`);
          return { ...options, context: { ...options.context, region: "eu" } };
        },
        afterEvaluation: (evaluation) => {
          calls.push(`after ${evaluation.type}`);
          return evaluation.type === "test" ? { ...evaluation, reason: "answered" } : evaluation;
        },
        observeEvaluation: (evaluation, read) => {
          calls.push(`observe ${evaluation.type}`);
          seen.push({ evaluation, read });
        },
      },
    ]);

    const evaluation = api.evaluateEntry(
      { type: "test", key: "first", context: { plan: "pro" } },
      (scope) => {
        calls.push("callback");
        return {
          reason: "answered",
          details: {
            value: [
              scope.getEntry("tests", "first"),
              scope.readContext("region"),
              scope.readContext("user.country"),
              scope.context.plan,
            ],
          },
        };
      },
    );

    expect(evaluation).toEqual({
      type: "test",
      key: "first",
      reason: "answered",
      details: { value: [{ value: "1" }, "eu", "nl", "pro"] },
    });
    expect(calls).toEqual(["before test", "callback", "after test", "observe test"]);
    expect(seen).toEqual([
      {
        evaluation,
        read: {
          kind: "application",
          context: expect.objectContaining({ region: "eu", plan: "pro" }),
        },
      },
    ]);
  });

  test("a failed dependency fails the answer once, even when the callback catches it", () => {
    const seen: Seen[] = [];
    const { api, diagnostics } = setup([observer(seen)]);
    const later: unknown[] = [];

    const evaluation = api.evaluateEntry({ type: "test", key: "first" }, (scope) => {
      try {
        scope.matchConditions([{ feature: "loop" }]);
      } catch {
        // A package that catches broadly cannot answer in part.
      }
      try {
        scope.matchConditions("*");
      } catch (error) {
        later.push((error as Error).message);
      }
      return { reason: "answered" };
    });

    expect(evaluation).toMatchObject({ type: "test", key: "first", reason: "error" });
    expect((evaluation.error as Error).message).toMatch(/Circular dependency/);
    expect(later).toEqual([(evaluation.error as Error).message]);
    expect(diagnostics.filter((code) => code === "evaluation_error")).toHaveLength(1);
    expect(seen).toEqual([{ type: "test", key: "first", reason: "error", kind: "application" }]);
  });

  test("an exception in the callback, in beforeEvaluation or in afterEvaluation answers error, observed", () => {
    const seen: Seen[] = [];
    let failIn = "";
    const { api, diagnostics } = setup([
      observer(seen, {
        beforeEvaluation: (options) => {
          if (failIn === "before") throw new Error("before failed");
          return options;
        },
        afterEvaluation: (evaluation) => {
          if (failIn === "after") throw new Error("after failed");
          return evaluation;
        },
      }),
    ]);

    const answers = ["callback", "before", "after"].map((phase) => {
      failIn = phase;
      return api.evaluateEntry({ type: "test", key: "first" }, () => {
        if (phase === "callback") throw new Error("callback failed");
        return { reason: "answered" };
      });
    });

    expect(answers.map((evaluation) => [evaluation.reason, evaluation.error?.message])).toEqual([
      ["error", "callback failed"],
      ["error", "before failed"],
      ["error", "after failed"],
    ]);
    expect(diagnostics.filter((code) => code === "evaluation_error")).toHaveLength(3);
    expect(seen.map((evaluation) => evaluation.reason)).toEqual(["error", "error", "error"]);
  });

  test("getEntry reads the datafile the evaluation started with", () => {
    const { f, api } = setup();

    const evaluation = api.evaluateEntry({ type: "test", key: "first" }, (scope) => {
      f.setDatafile(datafile("2"), true);
      return { reason: "answered", details: { value: scope.getEntry("tests", "first") } };
    });

    expect(evaluation.details).toEqual({ value: { value: "1" } });
    expect(api.getEntry("tests", "first")).toEqual({ value: "2" });
  });

  test("readContext reads are tracked, as a condition's are", () => {
    const { api } = setup();

    const { reads } = api.track(() =>
      api.evaluateEntry({ type: "test", key: "first" }, (scope) => ({
        reason: "answered",
        details: { value: scope.readContext("user.country") },
      })),
    );

    expect(reads.attributes).toEqual(["user.country"]);
  });

  test("evaluate stays as released: no afterEvaluation, and nothing observed", () => {
    const calls: string[] = [];
    const { api } = setup([
      observer([], {
        afterEvaluation: (evaluation) => {
          calls.push("after");
          return evaluation;
        },
        observeEvaluation: () => void calls.push("observe"),
      }),
    ]);

    const result = api.evaluate({ type: "schema", key: "signUp" }, (scope) => ({
      entry: scope.getEntry("tests", "first"),
      country: scope.readContext("user.country"),
    }));

    expect(result).toEqual({ entry: { value: "1" }, country: "nl" });
    expect(calls).toEqual([]);
  });
});
