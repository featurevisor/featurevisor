/**
 * @jest-environment node
 */
import { createFeaturevisor } from "@featurevisor/sdk";
import type { Context, DatafileContent, DatafileSchema } from "@featurevisor/types";

import { createSchemas } from "./index";

const variables = {
  minimumOrderTotal: {
    type: "integer",
    defaultValue: 1000,
    overrides: [
      {
        key: "nl",
        conditions: [{ attribute: "country", operator: "equals", value: "nl" }],
        value: 1500,
      },
    ],
  },
  documentKinds: { type: "object", defaultValue: { nl: ["passport", "idCard"], us: ["passport"] } },
  startingCountry: { type: "string", defaultValue: "nl" },
  loop: {
    type: "integer",
    defaultValue: 1,
    overrides: [
      { key: "self", conditions: [{ variable: "loop", operator: "equals", value: 1 }], value: 2 },
    ],
  },
};

const checkout: DatafileSchema = {
  hash: "c1",
  type: "object",
  properties: {
    total: { type: "integer", minimum: { variable: "minimumOrderTotal" } as never },
    deposit: { type: "integer", maximum: { attribute: "depositLimit" } as never },
    tip: {
      type: "integer",
      maximum: { attribute: "tipLimit", ifMissing: "skip" } as never,
    },
    country: {
      type: "string",
      annotations: { title: "Country", default: { variable: "startingCountry" } as never },
    },
    kind: {
      type: "string",
      enum: { lookup: { variable: "documentKinds" }, key: { input: "country" } } as never,
      annotations: { options: { passport: { title: "Passport" }, idCard: { title: "ID card" } } },
    },
  },
};

function setup(schemas: Record<string, DatafileSchema> = { checkout }, context: Context = {}) {
  const diagnostics: { code: string; level: string; details: unknown }[] = [];
  const f = createFeaturevisor({
    datafile: {
      schemaVersion: "4",
      revision: "1",
      segments: {},
      features: {},
      variables,
      schemas,
    } as unknown as DatafileContent,
    context,
    logLevel: "debug",
    onDiagnostic: ({ code, level, details }) => diagnostics.push({ code, level, details }),
  });
  jest.spyOn(console, "log").mockImplementation(() => undefined);
  return { f, s: createSchemas(f), diagnostics };
}

afterEach(() => jest.restoreAllMocks());

describe("keywords that read their value, on a handle", () => {
  test("constraints follow the instance's context without a view, and a view's with one", () => {
    const { f, s } = setup();
    const handle = s.get("checkout");

    expect(handle.constraints.total).toEqual({ min: 1000, step: 1 });
    // A limit not there yet is left out, whether it fails or skips when it validates.
    expect(handle.constraints.deposit).toEqual({ step: 1 });
    expect(handle.constraints.tip).toEqual({ step: 1 });

    f.setContext({ country: "nl", depositLimit: 500, tipLimit: 50 });
    expect(handle.constraints.total).toEqual({ min: 1500, step: 1 });
    expect(handle.constraints.deposit).toEqual({ max: 500, step: 1 });
    expect(handle.field("tip").constraints).toEqual({ max: 50, step: 1 });

    const view = handle.withInput({}, { context: { country: "us", depositLimit: 200 } });
    expect(view.constraints.total).toEqual({ min: 1000, step: 1 });
    expect(view.field("deposit").constraints).toEqual({ max: 200, step: 1 });
  });

  test("a member keeps its object until the context changes", () => {
    const { f, s } = setup();
    const handle = s.get("checkout");
    const first = handle.constraints;

    expect(handle.constraints).toBe(first);
    f.setContext({ country: "nl" });
    expect(handle.constraints).not.toBe(first);
  });

  test("choices looked up by another field follow a view's input, with their titles", () => {
    const { s } = setup();
    const handle = s.get("checkout");
    const dutch = handle.withInput({ country: "nl" });

    expect(dutch.field("kind").options).toEqual([
      { value: "passport", title: "Passport" },
      { value: "idCard", title: "ID card" },
    ]);
    expect(dutch.options.kind).toEqual(dutch.field("kind").options);
    expect(handle.withInput({ country: "us" }).field("kind").options).toHaveLength(1);
    // Without a country, or without a view at all, there is no list to choose from.
    expect(handle.withInput({}).field("kind").options).toEqual([]);
    expect(handle.field("kind").options).toEqual([]);
    expect(dutch.field("kind").validate("driversLicense").issues).toEqual([
      expect.objectContaining({ code: "enum", path: [] }),
    ]);

    expect(handle.reads).toEqual(["country"]);
    expect(handle.dependents("country")).toEqual(["kind"]);
  });

  test("a default is read, and left out without a value", () => {
    const { s } = setup();
    const handle = s.get("checkout");

    expect(handle.field("country").annotations).toEqual({ title: "Country", default: "nl" });

    const form: DatafileSchema = {
      hash: "f1",
      type: "object",
      properties: {
        name: { type: "string", annotations: { default: { attribute: "name" } as never } },
        plan: {
          type: "string",
          annotations: { default: { attribute: "plan", ifMissing: { value: "free" } } as never },
        },
        // An object's default is an object, whatever its keys are called.
        read: {
          type: "object",
          properties: { variable: { type: "string" } },
          annotations: { default: { variable: "x" } },
        },
      },
    };
    const other = setup({ form }).s.get("form");
    expect(other.field("name").annotations).toEqual({});
    expect(other.field("plan").annotations).toEqual({ default: "free" });
    expect(other.field("read").annotations).toEqual({ default: { variable: "x" } });
  });

  test("a missing limit is an error once, and one that is skipped is told each time, for telemetry", () => {
    const { s, diagnostics } = setup();
    const of = (code: string) => diagnostics.filter((diagnostic) => diagnostic.code === code);

    for (let run = 0; run < 2; run++) s.validate("checkout", { deposit: 1, tip: 1 });

    expect(of("schema_read_missing")).toEqual([
      {
        code: "schema_read_missing",
        level: "error",
        details: {
          schemaKey: "checkout",
          keyword: "maximum",
          read: 'attribute "depositLimit"',
        },
      },
    ]);
    expect(of("schema_read_skipped")).toHaveLength(2);
    expect(of("schema_read_skipped")[0]).toEqual({
      code: "schema_read_skipped",
      level: "debug",
      details: { schemaKey: "checkout", keyword: "maximum", read: 'attribute "tipLimit"' },
    });
    // Describing a form reports nothing.
    diagnostics.length = 0;
    void s.get("checkout").constraints;
    expect(diagnostics.filter(({ code }) => /^schema_/.test(code))).toEqual([]);
  });

  test("an SDK whose evaluations read nothing for a package fails closed only what needs it", () => {
    const form: DatafileSchema = {
      hash: "s1",
      type: "object",
      properties: {
        deposit: { type: "integer", maximum: { attribute: "depositLimit" } as never },
        method: { type: "string" },
        discount: {
          type: "integer",
          maximum: { lookup: { table: { gift: 10 } }, key: { input: "method" } } as never,
        },
        tip: { type: "integer", maximum: 30 },
      },
      mutations: [
        {
          key: "small",
          conditions: "*",
          operations: [{ op: "tighten", path: ["properties", "tip", "maximum"], value: 5 }],
        },
      ],
    };
    const { f, diagnostics } = setup({ form }, { depositLimit: 5 });
    const { getStore } = jest.requireActual("./store") as typeof import("./store");
    const { api } = getStore(f);
    for (const method of ["evaluate", "read"] as const) {
      const own = api[method] as (request: never, callback: unknown) => unknown;
      (api as unknown as Record<string, unknown>)[method] = (
        request: never,
        callback: (scope: object) => unknown,
      ) => own(request, (scope: object) => callback({ ...scope, read: undefined }));
    }
    const s = createSchemas(f);

    const value = { deposit: 1, method: "gift", discount: 11, tip: 6 };
    expect(
      s
        .validate("form", value)
        .issues!.map(({ code, path, mutation }) => [code, path[0], mutation]),
    ).toEqual([
      ["refineError", "deposit", undefined],
      ["maximum", "discount", undefined],
      ["maximum", "tip", "small"],
    ]);
    expect(diagnostics.map(({ code }) => code)).toContain("schema_keyword_unsupported");
    expect(s.get("form").withInput(value).constraints).toMatchObject({
      deposit: { step: 1 },
      discount: { max: 10 },
      tip: { max: 5 },
    });
  });

  test("a variable that reads itself fails the whole value closed, as it does in a condition", () => {
    const { s, diagnostics } = setup({
      checkout: {
        hash: "l1",
        type: "object",
        properties: { total: { type: "integer", minimum: { variable: "loop" } as never } },
      },
    });

    expect(s.validate("checkout", { total: 5 }).issues).toEqual([
      expect.objectContaining({ code: "refineError", path: [] }),
    ]);
    expect(diagnostics.map(({ code }) => code)).toContain("evaluation_error");
    // A form still draws, without the limit.
    expect(s.get("checkout").constraints).toEqual({ total: { step: 1 } });
  });
});

describe("tighten", () => {
  const cap = (key: string, value: unknown, message?: string) => ({
    key,
    conditions: "*" as const,
    operations: [
      { op: "tighten", path: ["properties", "discount", "maximum"], value },
      ...(message === undefined
        ? []
        : [{ op: "set", path: ["messages", "discount", "maximum"], value: message }]),
    ],
  });
  const form = (mutations: unknown[]) =>
    ({
      hash: "t1",
      type: "object",
      properties: { discount: { type: "integer", maximum: 30 } },
      messages: { discount: { maximum: "At most {maximum} percent" } },
      mutations,
    }) as unknown as DatafileSchema;
  const words = (mutations: unknown[], discount: number) => {
    const { s } = setup({ form: form(mutations) });
    return s
      .validate("form", { discount })
      .issues?.map(({ message, mutation }) => [message, mutation]);
  };

  test("the message of the mutation that wins is shown, and of one that loses never", () => {
    const gift = cap("gift", 10, "Gift cards take at most {maximum} percent off");
    const loose = cap("loose", 40, "Never shown");

    expect(words([gift, loose], 11)).toEqual([["Gift cards take at most 10 percent off", "gift"]]);
    expect(words([loose], 31)).toEqual([["At most 30 percent", undefined]]);
    expect(words([loose, gift], 11)).toEqual([["Gift cards take at most 10 percent off", "gift"]]);
    expect(words([cap("plain", 10)], 11)).toEqual([["At most 10 percent", "plain"]]);
  });

  test("a view's constraints show the cap that binds", () => {
    const { s } = setup({ form: form([cap("gift", 10), cap("loose", 40)]) });

    expect(s.get("form").withInput({}).constraints).toEqual({ discount: { max: 10, step: 1 } });
    expect(s.get("form").constraints).toEqual({ discount: { max: 30, step: 1 } });
  });

  test("a message further out still wins over the winner's", () => {
    const outer: DatafileSchema = {
      hash: "o1",
      type: "object",
      properties: { order: form([cap("gift", 10, "Inner")]) as never },
      messages: { order: { discount: { maximum: "Outer {maximum}" } } },
    };
    const { s } = setup({ outer });

    expect(s.validate("outer", { order: { discount: 11 } }).issues![0]).toMatchObject({
      message: "Outer 10",
      mutation: "gift",
    });
  });
});
