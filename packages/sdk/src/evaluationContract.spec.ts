import type { DatafileContent } from "@featurevisor/types";

import { createFeaturevisor } from "./index";
import type {
  AnyEvaluation,
  FeaturevisorModule,
  FeaturevisorModuleApi,
  ObserveEvaluationOptions,
  ExtensionEvaluation,
} from "./modules";

// The SDK names no extension, so its tests register the types they evaluate, as an
// extension does. Type checking reads every spec together, so the other specs use
// these too.
declare module "./modules" {
  interface ExtensionEvaluations {
    schema: ExtensionEvaluation<"schema", string, unknown>;
    test: ExtensionEvaluation<"test", "answered" | "test_not_found", { value?: unknown }>;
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
  source: ObserveEvaluationOptions["source"];
}

function observer(seen: Seen[], extra: Partial<FeaturevisorModule> = {}): FeaturevisorModule {
  return {
    name: "audit",
    observeEvaluation: (evaluation, options) => {
      seen.push({
        type: evaluation.type,
        key: evaluation.key,
        reason: evaluation.reason,
        source: options.source,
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
        observeEvaluation: (evaluation, options) => {
          seen.push({
            type: evaluation.type,
            key: evaluation.key,
            reason: evaluation.reason,
            source: options.source,
          });
          contexts.push(options.context.region);
        },
      }),
    ]);

    expect(f.isEnabled("paid")).toBe(true);
    expect(f.getVariation("plain")).not.toBeUndefined();
    expect(f.getVariable("plain", "limit")).toBe(5);
    expect(f.getVariable("theme")).toBe("light");

    expect(seen).toEqual([
      { type: "flag", key: "paid", reason: "rule", source: "application" },
      { type: "variation", key: "plain", reason: expect.any(String), source: "application" },
      { type: "variable", key: "plain", reason: "variable_default", source: "application" },
      { type: "variable", key: "theme", reason: "variable_default", source: "application" },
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
      { type: "flag", key: "paid", reason: "rule", source: "dependency" },
      { type: "flag", key: "checkout", reason: "rule", source: "application" },
      { type: "variable", key: "theme", reason: "variable_default", source: "dependency" },
      { type: "flag", key: "beta", reason: "rule", source: "application" },
    ]);
  });

  test("observes a dependency read twice once, whatever numbers or dates the context holds", () => {
    const seen: Seen[] = [];
    const { api } = setup([observer(seen)]);
    const context = {
      score: NaN,
      limit: Infinity,
      floor: -Infinity,
      zero: -0,
      when: new Date("2026-12-09T00:00:00Z"),
      never: new Date(NaN),
    };

    api.evaluate({ type: "test", key: "first", context }, (scope) => ({
      reason: "answered",
      details: {
        value: [
          scope.matchConditions([{ feature: "paid" }] as never),
          scope.matchConditions([{ feature: "paid" }] as never),
        ],
      },
    }));

    expect(seen.map((one) => `${one.type} ${one.key} ${one.source}`)).toEqual([
      "flag paid dependency",
      "test first application",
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
      seen.map((evaluation) => `${evaluation.type} ${evaluation.key} ${evaluation.source}`),
    ).toEqual(["flag paid bulk", "variable theme bulk", "flag paid application", "flag paid bulk"]);
  });

  test("reads the observers when observing begins, so one removed during afterEvaluation does not observe", () => {
    const calls: string[] = [];
    let f: ReturnType<typeof setup>["f"];
    ({ f } = setup([
      {
        name: "remover",
        afterEvaluation: (evaluation) => {
          void f.removeModule("removed");
          return evaluation;
        },
      },
      {
        name: "removed",
        close: () => void calls.push("close"),
        observeEvaluation: () => void calls.push("observe"),
      },
    ]));

    f.isEnabled("paid");

    expect(calls).toEqual(["close"]);
  });

  test("sees what an observer reads during a bulk read as application, since the bulk getter did not ask for it", () => {
    const seen: string[] = [];
    let reading = false;
    let f: ReturnType<typeof setup>["f"];
    ({ f } = setup([
      {
        name: "reader",
        observeEvaluation(evaluation, options) {
          seen.push(`${evaluation.type} ${evaluation.key} ${options.source}`);
          if (reading) return;
          reading = true;
          f.isEnabled("paid");
          reading = false;
        },
      },
    ]));

    f.getFeatureEvaluations({}, ["paid"]);

    expect(seen).toEqual(["flag paid bulk", "flag paid application"]);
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
        observeEvaluation: (evaluation, options) => {
          const flag = evaluation as AnyEvaluation & { enabled?: boolean };
          seen.push({
            type: flag.type,
            key: flag.key,
            reason: flag.reason,
            source: options.source,
            enabled: flag.enabled,
          });
        },
      },
    ]);

    expect(f.isEnabled("paid")).toBe(false);
    expect(f.isEnabled("plain")).toBe(false);

    expect(after).toEqual(["flag paid"]);
    expect(seen).toEqual([
      { type: "flag", key: "paid", reason: "rule", source: "application", enabled: false },
      { type: "flag", key: "plain", reason: "error", source: "application", enabled: undefined },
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

    expect(seen).toEqual([{ type: "flag", key: "paid", reason: "rule", source: "application" }]);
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

describe("defaults on failure", () => {
  test("a failed variation or variable answers the call's default, whatever failed, in the detailed getters too", () => {
    const failing: FeaturevisorModule = {
      name: "failing",
      beforeEvaluation: (options) => {
        if (options.type === "variable" && !("featureKey" in options && options.featureKey))
          throw new Error("before failed");
        return options;
      },
      afterEvaluation: (evaluation) => {
        if (evaluation.type === "variation" || evaluation.featureKey === "plain")
          throw new Error("after failed");
        return evaluation;
      },
    };
    const { f, diagnostics } = setup([failing]);

    // afterEvaluation fails a feature's variation and variable, beforeEvaluation a global variable.
    const variation = f.evaluateVariation("plain", {}, { defaultVariationValue: "fallback" });
    expect(variation.reason).toBe("error");
    expect(variation.variationValue).toBe("fallback");
    expect(f.getVariation("plain", {}, { defaultVariationValue: "fallback" })).toBe("fallback");
    expect(f.getVariation("plain")).toBeNull();

    const theme = f.evaluateVariable("theme", {}, { defaultVariableValue: "dark" });
    expect(theme.reason).toBe("error");
    expect(theme.variableValue).toBe("dark");
    expect(f.getVariable("theme", {}, { defaultVariableValue: "dark" })).toBe("dark");
    expect(f.getVariable("theme")).toBeNull();

    expect(f.evaluateVariable("plain", "limit", {}, { defaultVariableValue: 3 })).toMatchObject({
      reason: "error",
      variableValue: 3,
    });
    expect(diagnostics.filter((code) => code === "evaluation_error")).toHaveLength(7);
  });
});

describe("evaluate and read", () => {
  test("evaluate answers through every phase, with an evaluation built from the callback's answer", () => {
    const calls: string[] = [];
    const seen: Array<{ evaluation: unknown; options: ObserveEvaluationOptions }> = [];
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
        observeEvaluation: (evaluation, options) => {
          calls.push(`observe ${evaluation.type}`);
          seen.push({ evaluation, options });
        },
      },
    ]);

    const evaluation = api.evaluate(
      { type: "test", key: "first", context: { plan: "pro" } },
      (scope) => {
        calls.push("callback");
        return {
          reason: "answered",
          details: {
            value: [scope.context.region, scope.context.plan, scope.matchConditions("*")],
          },
        };
      },
    );

    expect(evaluation).toEqual({
      type: "test",
      key: "first",
      reason: "answered",
      details: { value: ["eu", "pro", true] },
    });
    expect(calls).toEqual(["before test", "callback", "after test", "observe test"]);
    expect(seen).toEqual([
      {
        evaluation,
        options: {
          source: "application",
          context: expect.objectContaining({ region: "eu", plan: "pro" }),
        },
      },
    ]);
  });

  test("a failed dependency fails the answer once, even when the callback catches it", () => {
    const seen: Seen[] = [];
    const { api, diagnostics } = setup([observer(seen)]);
    const later: unknown[] = [];

    const evaluation = api.evaluate({ type: "test", key: "first" }, (scope) => {
      try {
        scope.matchConditions([{ feature: "loop" }]);
      } catch {
        // An extension that catches broadly cannot answer in part.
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
    expect(seen).toEqual([{ type: "test", key: "first", reason: "error", source: "application" }]);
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
      return api.evaluate({ type: "test", key: "first" }, () => {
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

  test("evaluate answers error when the callback answers no reason, as one written for read would", () => {
    const seen: Seen[] = [];
    const { api, diagnostics } = setup([observer(seen)]);

    const evaluation = api.evaluate(
      { type: "test", key: "first" },
      (scope) => scope.matchConditions("*") as never,
    );

    expect(evaluation).toMatchObject({ type: "test", key: "first", reason: "error" });
    expect(evaluation.error).toBeInstanceOf(TypeError);
    expect(evaluation.error?.message).toMatch(/read/);
    expect(diagnostics.filter((code) => code === "evaluation_error")).toHaveLength(1);
    expect(seen).toEqual([{ type: "test", key: "first", reason: "error", source: "application" }]);
  });

  test("evaluate treats an answered error as a thrown one, so it has an error and afterEvaluation never gets it", () => {
    const seen: Seen[] = [];
    const after: string[] = [];
    const { api, diagnostics } = setup([
      observer(seen, {
        afterEvaluation: (evaluation) => {
          after.push(evaluation.reason);
          return evaluation;
        },
      }),
    ]);

    const evaluation = api.evaluate({ type: "test", key: "first" }, () => ({
      reason: "error",
      details: {},
    }));

    expect(evaluation).toMatchObject({ type: "test", key: "first", reason: "error" });
    expect(evaluation.error?.message).toMatch(/Throw the error instead/);
    expect(diagnostics.filter((code) => code === "evaluation_error")).toHaveLength(1);
    expect(after).toEqual([]);
    expect(seen).toEqual([{ type: "test", key: "first", reason: "error", source: "application" }]);
  });

  test("keeps the key on a copy of a new evaluation, so a module may return a frozen one", () => {
    const keys: Array<string | undefined> = [];
    const { f } = setup([
      {
        name: "freezer",
        afterEvaluation: (evaluation) => {
          const rebuilt = { ...evaluation } as AnyEvaluation & { key?: string };
          delete rebuilt.key;
          return Object.freeze(rebuilt) as never;
        },
        observeEvaluation: (evaluation) => void keys.push(evaluation.key),
      },
    ]);

    expect(f.evaluateFlag("paid")).toMatchObject({ key: "paid", reason: "rule" });
    expect(keys).toEqual(["paid"]);
  });

  test("marks a bulk read's evaluations bulk for an observer added while it reads", () => {
    const seen: string[] = [];
    const { f } = setup();
    let added = false;
    const adder: FeaturevisorModule = {
      name: "adder",
      beforeEvaluation: (options) => {
        if (!added) {
          added = true;
          f.addModule({
            name: "late",
            observeEvaluation: (evaluation, observed) =>
              void seen.push(`${evaluation.type} ${evaluation.key} ${observed.source}`),
          });
        }
        return options;
      },
    };
    // Frozen, so no module may observe when the bulk read starts.
    f.addModule(Object.freeze(adder));

    f.getFeatureEvaluations({}, ["paid"]);

    expect(seen).toEqual(["flag paid bulk"]);
  });

  test("holds a module's name while its setup runs, so nothing added meanwhile can take it", () => {
    const setups: string[] = [];
    const diagnostics: string[] = [];
    const f = createFeaturevisor({
      datafile: datafile(),
      logLevel: "error",
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic.code),
    });
    f.addModule({
      name: "only",
      setup: () => {
        setups.push("first");
        f.addModule({ name: "only", setup: () => void setups.push("second") });
      },
    });

    expect(setups).toEqual(["first"]);
    expect(diagnostics).toEqual(["duplicate_module"]);
  });

  test("an evaluation a module returns new, without a key, keeps the key before anything observes it", () => {
    const keys: Array<string | undefined> = [];
    const { f } = setup([
      {
        name: "rebuilder",
        afterEvaluation: (evaluation) => {
          const rebuilt = { ...evaluation } as AnyEvaluation & { key?: string };
          delete rebuilt.key;
          return rebuilt as never;
        },
        observeEvaluation: (evaluation) => void keys.push(evaluation.key),
      },
    ]);

    expect(f.evaluateFlag("paid").key).toBe("paid");
    expect(f.evaluateVariable("theme").key).toBe("theme");
    expect(keys).toEqual(["paid", "theme"]);
  });

  test("a beforeEvaluation that returns nothing fails the evaluation, naming the module", () => {
    const seen: Seen[] = [];
    const { f, api, diagnostics } = setup([
      { name: "forgetful", beforeEvaluation: () => undefined as never },
      observer(seen),
    ]);

    const flag = f.evaluateFlag("paid");
    expect(flag).toMatchObject({ key: "paid", reason: "error" });
    expect(flag.error?.message).toMatch(/forgetful returned no options/);
    expect(f.getVariable("theme")).toBeNull();
    const evaluation = api.evaluate({ type: "test", key: "first" }, () => ({
      reason: "answered",
      details: {},
    }));

    expect(evaluation).toMatchObject({ type: "test", key: "first", reason: "error" });
    expect(evaluation.error?.message).toMatch(/forgetful returned no options/);
    expect(diagnostics.filter((code) => code === "evaluation_error")).toHaveLength(3);
    expect(seen.map((one) => `${one.type} ${one.key} ${one.reason}`)).toEqual([
      "flag paid error",
      "variable theme error",
      "test first error",
    ]);
  });

  test("an afterEvaluation that returns nothing fails the evaluation, a getter's and an extension's alike", () => {
    const seen: Seen[] = [];
    const { f, api, diagnostics } = setup([
      { name: "forgetful", afterEvaluation: () => undefined as never },
      observer(seen),
    ]);

    expect(f.evaluateFlag("paid")).toMatchObject({ key: "paid", reason: "error" });
    expect(f.getVariable("theme")).toBeNull();
    const evaluation = api.evaluate({ type: "test", key: "first" }, () => ({
      reason: "answered",
      details: {},
    }));

    expect(evaluation).toMatchObject({ type: "test", key: "first", reason: "error" });
    expect(evaluation.error?.message).toMatch(/forgetful returned no evaluation/);
    expect(diagnostics.filter((code) => code === "evaluation_error")).toHaveLength(3);
    expect(seen.map((one) => `${one.type} ${one.key} ${one.reason}`)).toEqual([
      "flag paid error",
      "variable theme error",
      "test first error",
    ]);
  });

  test("read returns the callback's result as released: no afterEvaluation, and nothing observed", () => {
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

    const result = api.read(
      { type: "schema", key: "signUp", context: { region: "eu" } },
      (scope) => ({
        matched: scope.matchConditions("*"),
        region: scope.context.region,
      }),
    );

    expect(result).toEqual({ matched: true, region: "eu" });
    expect(calls).toEqual([]);
  });

  test("read fails only the condition that failed, with one evaluation_error", () => {
    const { api, diagnostics } = setup();

    const result = api.read({ type: "test", key: "first" }, (scope) => [
      scope.matchConditions([{ feature: "loop" }]),
      scope.matchConditions("*"),
    ]);

    expect(result).toEqual([false, true]);
    expect(diagnostics.filter((code) => code === "evaluation_error")).toHaveLength(1);
  });
});
