import type { DatafileContent } from "@featurevisor/types";

import { createFeaturevisor } from "./index";
import type { FeaturevisorModule, FeaturevisorModuleApi } from "./modules";

const everyone = { key: "everyone", conditions: "*" as const, percentage: 100000 };

const datafile = {
  schemaVersion: "4",
  revision: "1",
  segments: {
    dutch: { hash: "d1", conditions: [{ attribute: "country", operator: "equals", value: "nl" }] },
    payingDutch: { hash: "p1", conditions: { and: ["dutch", { feature: "paid" }] } },
  },
  features: {
    paid: { hash: "f1", bucketBy: "userId", traffic: [everyone] },
  },
  variables: {},
} as unknown as DatafileContent;

function setup(modules: FeaturevisorModule[] = []) {
  let api: FeaturevisorModuleApi | undefined;
  const diagnostics: string[] = [];
  const f = createFeaturevisor({
    datafile,
    // Errors reach onDiagnostic only at their own level or below.
    logLevel: "error",
    context: { country: "nl" },
    onDiagnostic: (diagnostic) => diagnostics.push(diagnostic.code),
  });
  for (const module of modules) f.addModule(module);
  f.addModule(
    Object.freeze({
      name: "@featurevisor/schemas",
      setup: (moduleApi: FeaturevisorModuleApi) => void (api = moduleApi),
    }),
  );
  return { f, api: api!, diagnostics };
}

describe("matchConditions on the module API", () => {
  test("answers attributes, segments and feature leaves with the instance's engine", () => {
    const { api } = setup();

    expect(api.matchConditions("*", {})).toBe(true);
    expect(
      api.matchConditions([{ attribute: "country", operator: "equals", value: "nl" }], {}),
    ).toBe(true);
    expect(api.matchConditions("dutch", { country: "de" })).toBe(false);
    // A segment that reads a feature runs it through the getters, in one session.
    expect(api.matchConditions("payingDutch", {})).toBe(true);
    expect(api.matchConditions({ not: [{ feature: "paid" }] }, {})).toBe(false);
  });

  test("reads leaves only the extension knows through its readers, and compares two reads", () => {
    const { api } = setup();
    const value: Record<string, unknown> = { accountType: "business", password: "a", confirm: "a" };
    const readers = { input: (path: string) => value[path] };

    expect(
      api.matchConditions(
        {
          and: ["dutch", { input: "accountType", operator: "equals", value: "business" }],
        } as never,
        {},
        { readers },
      ),
    ).toBe(true);
    const same = { input: "confirm", operator: "equals", valueFrom: { input: "password" } };
    expect(api.matchConditions(same as never, {}, { readers })).toBe(true);
    value.confirm = "b";
    expect(api.matchConditions(same as never, {}, { readers })).toBe(false);
    // `value` is always a value, even an object naming a reader.
    value.confirm = "a";
    expect(
      api.matchConditions(
        { input: "confirm", operator: "equals", value: { input: "password" } } as never,
        {},
        { readers },
      ),
    ).toBe(false);
    // A pattern read from a value never runs.
    expect(
      api.matchConditions(
        { input: "confirm", operator: "matches", valueFrom: { input: "password" } } as never,
        {},
        { readers },
      ),
    ).toBe(false);
    // An attribute on the other side is read from the context, with the safe rule for a missing
    // side, while two inputs keep the answers they have had since 4.14.
    const country = { input: "country", operator: "equals", valueFrom: { attribute: "country" } };
    value.country = "nl";
    expect(api.matchConditions(country as never, { country: "nl" }, { readers })).toBe(true);
    expect(api.matchConditions(country as never, { country: "de" }, { readers })).toBe(false);
    const abroad = { input: "country", operator: "notEquals", valueFrom: { attribute: "billing" } };
    expect(api.matchConditions(abroad as never, {}, { readers })).toBe(true);
    delete value.country;
    expect(api.matchConditions(abroad as never, { billing: "nl" }, { readers })).toBe(false);
    const bothMissing = { input: "a", operator: "equals", valueFrom: { input: "b" } };
    expect(api.matchConditions(bothMissing as never, {}, { readers })).toBe(true);
    // Without a reader for its kind, a leaf does not match.
    expect(
      api.matchConditions(
        { input: "accountType", operator: "equals", value: "business" } as never,
        {},
      ),
    ).toBe(false);
  });

  test("does not match conditions holding a construct neither the SDK nor its readers know", () => {
    let api: FeaturevisorModuleApi | undefined;
    const diagnostics: Array<{ code: string; details: Record<string, unknown> }> = [];
    const f = createFeaturevisor({
      datafile: { ...datafile, featurevisorVersion: "4.99.0" } as DatafileContent,
      logLevel: "warn",
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    });
    f.addModule(
      Object.freeze({
        name: "@featurevisor/schemas",
        setup: (moduleApi: FeaturevisorModuleApi) => void (api = moduleApi),
      }),
    );
    const readers = { input: (path: string) => ({ total: 5 })[path as "total"] };
    const unknownKey = {
      not: [{ input: "total", operator: "equals", value: 5, caseInsensitive: true }],
    };
    // Under `not`, ignoring the key would match. The whole block does not match instead.
    expect(api!.matchConditions(unknownKey as never, {}, { readers })).toBe(false);
    expect(api!.matchConditions(unknownKey as never, {}, { readers })).toBe(false);
    expect(
      api!.matchConditions(
        { not: [{ input: "total", operator: "atLeast", value: 9 }] } as never,
        {},
        { readers },
      ),
    ).toBe(false);
    // Known reads still match beside them.
    expect(
      api!.matchConditions(
        { input: "total", operator: "equals", value: 5 } as never,
        {},
        { readers },
      ),
    ).toBe(true);
    expect(diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.details])).toEqual([
      [
        "condition_unsupported",
        {
          entityType: "@featurevisor/schemas",
          construct: "key caseInsensitive",
          featurevisorVersion: "4.99.0",
        },
      ],
      [
        "condition_unsupported",
        {
          entityType: "@featurevisor/schemas",
          construct: "operator atLeast",
          featurevisorVersion: "4.99.0",
        },
      ],
    ]);
    void f.close();
  });

  test("findUnsupportedCondition names a construct the SDK does not know, so an extension can fail closed", () => {
    const { api, diagnostics } = setup();
    const readers = { input: () => undefined };
    // Conditions from a newer release, which no type of this one describes.
    const within = [{ attribute: "plan", operator: "within", value: [1, 2] }] as never;
    const age = [{ input: "age", operator: "equals", value: 1 }] as never;

    expect(api.findUnsupportedCondition!(within)).toBe("operator within");
    expect(api.findUnsupportedCondition!(age)).toBe("comparison input,operator,value");
    // The leaves its readers name are known, as matchConditions knows them.
    expect(api.findUnsupportedCondition!(age, { readers })).toBeUndefined();
    expect(
      api.findUnsupportedCondition!(
        JSON.stringify({ and: ["dutch", { attribute: "plan", operator: "within", value: [] }] }),
      ),
    ).toBe("operator within");
    expect(api.findUnsupportedCondition!("dutch")).toBeUndefined();
    expect(api.findUnsupportedCondition!("*")).toBeUndefined();
    expect(api.findUnsupportedCondition!([{ feature: "paid" }])).toBeUndefined();
    // Asking reports nothing, and matching is as it was.
    expect(diagnostics).toEqual([]);
  });

  test("reports a construct it does not know once for each entry", () => {
    let api: FeaturevisorModuleApi | undefined;
    const reported: unknown[] = [];
    const f = createFeaturevisor({
      datafile,
      logLevel: "warn",
      onDiagnostic: (diagnostic) => {
        if (diagnostic.code === "condition_unsupported")
          reported.push(diagnostic.details.entityKey);
      },
    });
    f.addModule(
      Object.freeze({
        name: "@featurevisor/schemas",
        setup: (moduleApi: FeaturevisorModuleApi) => void (api = moduleApi),
      }),
    );
    const unknown = { attribute: "country", operator: "atLeast", value: 1 };
    for (const key of ["signUp", "signUp", "checkout"])
      api!.matchConditions(unknown as never, {}, { type: "schema", key });
    expect(reported).toEqual(["signUp", "checkout"]);
    // The same readers in another order are the same set, so nothing is reported again.
    const read = () => undefined;
    api!.matchConditions(
      unknown as never,
      {},
      { type: "schema", key: "cart", readers: { input: read, item: read } },
    );
    api!.matchConditions(
      unknown as never,
      {},
      { type: "schema", key: "cart", readers: { item: read, input: read } },
    );
    expect(reported).toEqual(["signUp", "checkout", "cart"]);
    void f.close();
  });

  test("checks the same conditions again when they come with other readers", () => {
    const { f, api } = setup();
    const total = { input: "total", operator: "equals", value: 5 };
    const readers = { input: (path: string) => ({ total: 5 })[path as "total"] };
    // Without readers an input leaf is unknown, which must not decide later calls with them.
    expect(api.matchConditions(total as never, {})).toBe(false);
    expect(api.matchConditions(total as never, {}, { readers })).toBe(true);
    // And the other way round: with readers first, a call without them still fails closed.
    const negated = { not: [{ input: "total", operator: "equals", value: 9 }] };
    expect(api.matchConditions(negated as never, {}, { readers })).toBe(true);
    expect(api.matchConditions(negated as never, {})).toBe(false);
    void f.close();
  });

  test("feature leaves reach modules as dependencies of the extension's entry", () => {
    const seen: unknown[] = [];
    const { api } = setup([
      {
        name: "observer",
        afterEvaluation: (evaluation, options) => {
          seen.push({ featureKey: evaluation.featureKey, dependencyOf: options.dependencyOf });
          return evaluation;
        },
      },
    ]);

    expect(api.matchConditions([{ feature: "paid" }], {}, { type: "schema", key: "signUp" })).toBe(
      true,
    );
    expect(seen).toEqual([{ featureKey: "paid", dependencyOf: { type: "schema", key: "signUp" } }]);
  });

  test("read runs the modules for the entry, as a getter does, and answers in one session", () => {
    const before: unknown[] = [];
    const after: unknown[] = [];
    const { api } = setup([
      {
        name: "geo",
        beforeEvaluation: (options) => {
          if (options.type === "schema")
            before.push({ type: options.type, key: options.key, country: options.context.country });
          // A module that adds context, as one reading a request's country would.
          return { ...options, context: { ...options.context, country: "nl" } };
        },
        afterEvaluation: (evaluation, options) => {
          after.push({ featureKey: evaluation.featureKey, dependencyOf: options.dependencyOf });
          return evaluation;
        },
      },
    ]);

    const result = api.read(
      { type: "schema", key: "signUp", context: { country: "de" } },
      (scope) => ({
        country: scope.context.country,
        dutch: scope.matchConditions("dutch"),
        paid: scope.matchConditions([{ feature: "paid" }]),
        payingDutch: scope.matchConditions("payingDutch"),
      }),
    );

    expect(result).toEqual({ country: "nl", dutch: true, paid: true, payingDutch: true });
    expect(before).toEqual([{ type: "schema", key: "signUp", country: "de" }]);
    // The feature is read once in the evaluation's session, for the entry.
    expect(after).toEqual([
      { featureKey: "paid", dependencyOf: { type: "schema", key: "signUp" } },
    ]);
  });

  test("read without a beforeEvaluation module still answers in one session", () => {
    const after: unknown[] = [];
    const { api } = setup([
      {
        name: "reads",
        afterEvaluation: (evaluation, options) => {
          after.push({ featureKey: evaluation.featureKey, dependencyOf: options.dependencyOf });
          return evaluation;
        },
      },
    ]);

    const result = api.read({ type: "schema", key: "signUp" }, (scope) => [
      scope.matchConditions([{ feature: "paid" }]),
      scope.matchConditions("payingDutch"),
    ]);

    expect(result).toEqual([true, true]);
    // The session opens with the first read and serves the second.
    expect(after).toEqual([
      { featureKey: "paid", dependencyOf: { type: "schema", key: "signUp" } },
    ]);

    // A new evaluation reads the feature again.
    api.read({ type: "schema", key: "signUp" }, (scope) =>
      scope.matchConditions([{ feature: "paid" }]),
    );
    expect(after).toHaveLength(2);
  });

  test("a condition that cannot be answered reports evaluation_error and does not match", () => {
    const { api, diagnostics } = setup();
    const readers = {
      input: () => {
        throw new Error("broken reader");
      },
    };

    expect(
      api.matchConditions({ input: "x", operator: "equals", value: 1 } as never, {}, { readers }),
    ).toBe(false);
    expect(diagnostics).toEqual(["evaluation_error"]);
  });
});

describe("conditions as JSON text", () => {
  test("may start with whitespace, as the normalizer reads it", () => {
    const { f, api } = setup();
    expect(
      api.matchConditions(
        '  [{"attribute":"country","operator":"equals","value":"nl"}]' as never,
        {},
      ),
    ).toBe(true);
    void f.close();
  });

  test("are parsed once per text for the current datafile, and again after it changes", () => {
    const { f, api } = setup();
    const text = JSON.stringify({ attribute: "country", operator: "equals", value: "nl" });
    const parse = jest.spyOn(JSON, "parse");
    try {
      expect(api.matchConditions(text, {})).toBe(true);
      expect(api.matchConditions(text, { country: "de" })).toBe(false);
      expect(
        api.read({ type: "schema", key: "signUp" }, (scope) => scope.matchConditions(text)),
      ).toBe(true);
      expect(parse.mock.calls.filter(([value]) => value === text)).toHaveLength(1);

      f.setDatafile({ ...datafile, revision: "2" });
      expect(api.matchConditions(text, {})).toBe(true);
      expect(parse.mock.calls.filter(([value]) => value === text)).toHaveLength(2);
    } finally {
      parse.mockRestore();
    }
  });

  test("that does not parse is reported on every call and never matches", () => {
    const { api, diagnostics } = setup();

    expect(api.matchConditions('{"attribute":', {})).toBe(false);
    expect(api.matchConditions('{"attribute":', {})).toBe(false);
    expect(diagnostics.filter((code) => code === "conditions_parse_error")).toHaveLength(2);
  });
});
