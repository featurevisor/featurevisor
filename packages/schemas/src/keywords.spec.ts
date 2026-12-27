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
          operations: [{ op: "set", path: ["properties", "tip", "maximum"], value: 5 }],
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

  describe("a lookup beside a title or messages", () => {
    const table = { nl: ["passport", "idCard"], us: ["passport"] };
    const form = (kind: object, root: object = {}): DatafileSchema =>
      ({
        hash: "t1",
        type: "object",
        properties: {
          country: { type: "string" },
          kind: {
            type: "string",
            enum: { lookup: { table }, key: { input: "country" }, ifMissing: "skip" },
            ...kind,
          },
        },
        ...root,
      }) as never;

    test.each([
      ["a title", form({ annotations: { title: "Document" } })],
      ["messages", form({ messages: { enum: "Not here" } })],
      ["a title and messages around it", form({}, { annotations: { title: "Person" } })],
    ])("reads the fields around it with %s", (_name, schema) => {
      const { s } = setup({ form: schema });
      expect(s.isValid("form", { country: "nl", kind: "idCard" })).toBe(true);
      expect(s.validate("form", { country: "us", kind: "idCard" }).issues).toMatchObject([
        { code: "enum", path: ["kind"] },
      ]);
      const view = s.get("form").withInput({ country: "us" }).field("kind");
      expect(view.options).toMatchObject([{ value: "passport" }]);
      expect(view.isValid("idCard")).toBe(false);
    });
  });

  test.each<[string, Record<string, unknown>, string]>([
    [
      "a lookup's table",
      { enum: { lookup: { remote: "k" }, key: { input: "a" } } },
      "enum.lookup.remote",
    ],
    [
      "a lookup's key",
      { enum: { lookup: { variable: "k" }, key: { cookie: "a" } } },
      "enum.key.cookie",
    ],
    ["a lookup without a key", { enum: { lookup: { variable: "k" } } }, "enum.key"],
    ["an empty table", { maxLength: { lookup: {}, key: { input: "a" } } }, "maxLength.lookup"],
    ["required", { type: "object", required: { variable: "k" } }, "required"],
    [
      "dependentRequired",
      { type: "object", dependentRequired: { variable: "k" } },
      "dependentRequired.variable",
    ],
    [
      "a list of dependentRequired",
      { type: "object", dependentRequired: { a: { variable: "k" } } },
      "dependentRequired.a",
    ],
    ["oneOf", { type: undefined, oneOf: { variable: "k" } }, "oneOf"],
    ["issues", { type: "object", issues: { key: "k" } }, "issues"],
  ])("%s it cannot read fails closed, though ifMissing says skip", (_name, node, keyword) => {
    const read = (node as { enum?: object }).enum;
    const schema = {
      hash: "n1",
      type: "string",
      ...node,
      ...(read ? { enum: { ...read, ifMissing: "skip" } } : {}),
    };
    const { s, diagnostics } = setup({ form: schema as never });

    expect(s.validate("form", node.type === "object" ? { a: "x" } : "x").issues).toMatchObject([
      { code: "refineError", path: [] },
    ]);
    expect(diagnostics.filter(({ level }) => level === "error")).toMatchObject([
      { code: "schema_keyword_unsupported", details: { keyword } },
    ]);
  });

  test("subscribe hears of the datafile, and of the context its limits read", () => {
    const { f, s } = setup({}, {});
    const content = (revision: string, hash: string) =>
      ({
        schemaVersion: "4",
        revision,
        segments: {},
        features: {},
        schemas: { form: { hash, type: "integer", maximum: { attribute: "limit" } } },
      }) as never;
    f.setDatafile(content("2", "a"));
    let calls = 0;
    s.get("form").subscribe(() => calls++);

    f.setContext({ limit: 5 });
    expect(calls).toBe(1);
    f.setContext({ other: 1 });
    f.setDatafile(content("3", "a"));
    expect(calls).toBe(1);
    f.setDatafile(content("4", "b"));
    expect(calls).toBe(2);
  });

  test("reads and dependents follow what mutations write", () => {
    const kinds = { lookup: { variable: "documentKinds" }, key: { input: "country" } };
    const when = [{ input: "express", operator: "equals", value: true }];
    const { s } = setup({
      form: {
        hash: "d1",
        type: "object",
        properties: {
          country: { type: "string" },
          express: { type: "boolean" },
          kind: { type: "string" },
          other: { type: "string" },
          street: { type: "string" },
          city: { type: "string" },
          rows: {
            type: "array",
            items: { type: "object", properties: { a: { type: "string" }, b: { type: "string" } } },
          },
        },
        required: ["city"],
        dependentRequired: { street: ["city"] },
        mutations: [
          {
            key: "keyword",
            conditions: when,
            operations: [{ op: "set", path: ["properties", "kind", "enum"], value: kinds }],
          },
          {
            key: "field",
            conditions: when,
            operations: [
              { op: "set", path: ["properties", "other"], value: { type: "string", enum: kinds } },
            ],
          },
          {
            key: "brings",
            conditions: when,
            operations: [{ op: "append", path: ["dependentRequired", "street"], value: ["kind"] }],
          },
          {
            key: "row",
            conditions: when,
            operations: [
              {
                op: "set",
                path: ["properties", "rows", "items", "properties", "b", "maxLength"],
                value: { lookup: { table: { x: 1 } }, key: { input: "a" } },
              },
            ],
          },
          {
            key: "drops",
            conditions: [{ input: "kind", operator: "exists" }],
            operations: [{ op: "remove", path: ["required"] }],
          },
        ],
      } as never,
    });
    const handle = s.get("form");

    expect([...handle.reads].sort()).toEqual(["country", "express", "kind", "rows[].a", "street"]);
    expect([...handle.dependents("country")].sort()).toEqual(["kind", "other"]);
    expect([...handle.dependents("express")].sort()).toEqual(["kind", "other", "rows[].b"]);
    expect([...handle.dependents("street")].sort()).toEqual(["city", "kind"]);
    expect(handle.dependents("rows.1.a")).toEqual(["rows.1.b"]);
    expect(handle.dependents("kind")).toEqual(["city"]);
  });

  test("dependents include what reads around a field, the nearest first", () => {
    const group = (extra: object = {}) => ({
      type: "object",
      properties: { street: { type: "string" }, city: { type: "string" } },
      ...extra,
    });
    const { s } = setup({
      form: {
        hash: "a1",
        type: "object",
        properties: {
          total: { type: "string" },
          gift: { type: "string" },
          lines: {
            type: "array",
            items: { type: "object", properties: { qty: { type: "number" } } },
          },
          other: group(),
        },
        issues: [
          {
            key: "total",
            conditions: [{ input: "lines", operator: "exists" }],
            path: "total",
            message: "No",
          },
          {
            key: "gift",
            conditions: [{ input: "other", operator: "exists" }],
            path: "gift",
            message: "No",
          },
        ],
      } as never,
    });
    const handle = s.get("form");
    expect(handle.dependents("lines.0.qty")).toEqual(["total"]);
    expect(handle.dependents("other.city")).toEqual(["other.street", "gift"]);
    // What reads the whole value, or the field itself, is not around it.
    expect(handle.dependents("total")).toEqual([]);
  });

  test("a required object's fields are not each other's dependents unless the requirement can change", () => {
    const group = {
      type: "object",
      properties: { street: { type: "string" }, city: { type: "string" } },
    };
    const form = (extra: object) =>
      ({
        hash: "r1",
        type: "object",
        properties: {
          note: { type: "string" },
          billing: group,
          maybe: { oneOf: [group, { const: null }] },
        },
        required: ["billing"],
        ...extra,
      }) as never;
    const { s } = setup({
      required: form({}),
      nullable: form({ required: ["billing", "maybe"] }),
      changed: form({
        mutations: [
          {
            key: "drop",
            conditions: [{ input: "note", operator: "exists" }],
            operations: [{ op: "remove", path: ["required"] }],
          },
        ],
      }),
    });
    expect(s.get("required").dependents("billing.street")).toEqual([]);
    // An optional one still lists them, as does a required one that can be null.
    expect(s.get("required").dependents("maybe.street")).toEqual(["maybe.city"]);
    expect(s.get("nullable").dependents("maybe.street")).toEqual(["maybe.city"]);
    expect(s.get("changed").dependents("billing.street")).toEqual(["billing.city"]);
  });

  test("an entry depends on what can make a field it reads malformed, since it waits for that field", () => {
    const { s } = setup({
      form: {
        hash: "w1",
        type: "object",
        properties: {
          country: { type: "string" },
          kind: {
            type: "string",
            enum: { lookup: { variable: "documentKinds" }, key: { input: "country" } },
          },
          note: { type: "string" },
        },
        issues: [
          {
            key: "idCard",
            conditions: [{ input: "kind", operator: "equals", value: "idCard" }],
            path: "note",
            message: "No",
          },
        ],
      } as never,
    });
    const codes = (country: string) =>
      s
        .validate("form", { country, kind: "idCard" })
        .issues!.map(({ code, path }) => [code, path[0]]);

    expect(codes("nl")).toEqual([["refine", "note"]]);
    expect(codes("us")).toEqual([["enum", "kind"]]);
    expect([...s.get("form").dependents("country")].sort()).toEqual(["kind", "note"]);
  });

  test("checks and option sources see what the rules do", async () => {
    const { f } = setup({
      form: {
        hash: "c1",
        type: "object",
        properties: {
          country: { type: "string", trim: true, blank: "absent" },
          city: { type: "string", trim: true, blank: "absent" },
          company: { type: "string", excluded: true },
          seats: { type: "integer", blank: "absent" },
        },
      },
    });
    const seen: unknown[] = [];
    const tell = (value: unknown, { input }: { input: unknown }) => {
      seen.push([value, input]);
      return true;
    };
    const handle = createSchemas(f).get("form", {
      refine: ["country", "city", "company", "seats"].map((path) => ({
        key: path,
        path,
        check: tell,
      })),
      optionSources: [
        {
          key: "cities",
          path: "city",
          search: (query: string, { input }: { input: unknown }) => {
            seen.push([query, input]);
            return Promise.resolve([]);
          },
        },
      ],
    } as never) as any;
    // A number input left empty holds NaN in React Hook Form.
    const values = { country: " nl ", city: " ", company: "Acme", seats: NaN };

    expect(handle.isValid(values)).toBe(true);
    expect(seen.splice(0)).toEqual([["nl", { country: "nl" }]]);
    expect(handle.withInput(values).field("company").validate("Acme").issues).toBeUndefined();
    expect(seen).toEqual([]);
    await handle.withInput(values).field("city").search("De");
    expect(seen).toEqual([["De", { country: "nl" }]]);
  });

  test("a search with a context of its own leaves the view as it was", async () => {
    const { f } = setup({
      form: {
        hash: "c2",
        type: "object",
        properties: { city: { type: "string" }, company: { type: "string" } },
        mutations: [
          {
            key: "personal",
            conditions: [{ attribute: "plan", operator: "equals", value: "personal" }],
            operations: [{ op: "set", path: ["properties", "company", "excluded"], value: true }],
          },
        ],
      },
    });
    const search = jest.fn(() => Promise.resolve([]));
    const handle = createSchemas(f).get("form", {
      optionSources: [{ key: "cities", path: "city", search }],
    } as never) as any;
    const view = handle.withInput({ company: "Acme" });

    await view.field("city").search("De", { context: { plan: "personal" } });
    await view.field("city").search("De");
    expect(search.mock.calls.map(([, { input }]: any) => input)).toEqual([{}, { company: "Acme" }]);
    expect(view.payload).toEqual({ company: "Acme" });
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

describe("several limits on one field", () => {
  const cap = (key: string, input: string, maximum: unknown, left: string, message: string) => ({
    key,
    conditions: [{ input, operator: "equals", value: true }],
    operations: [
      { op: "set", path: ["properties", "discount", "maximum"], value: maximum },
      { op: "set", path: ["properties", "discount", "messages"], value: { maximum: message } },
      { op: "removeValue", path: ["properties", "shipping", "enum"], value: left },
    ],
  });
  const form = {
    hash: "l1",
    type: "object",
    properties: {
      member: { type: "boolean" },
      gift: { type: "boolean" },
      discount: {
        type: "integer",
        maximum: 30,
        messages: { maximum: "At most {maximum} percent" },
      },
      shipping: { type: "string", enum: ["standard", "express", "sameDay"] },
    },
    mutations: [
      cap("member", "member", { attribute: "memberCap" }, "express", "Members take {maximum}"),
      cap("gift", "gift", 10, "sameDay", "Gift cards take {maximum}"),
    ],
  } as unknown as DatafileSchema;
  test.each([
    [{}, 30, undefined, "At most 30 percent", ["standard", "express", "sameDay"]],
    [{ member: true }, 20, "member", "Members take 20", ["standard", "sameDay"]],
    [{ gift: true }, 10, "gift", "Gift cards take 10", ["standard", "express"]],
    [{ member: true, gift: true }, 10, "gift", "Gift cards take 10", ["standard"]],
  ])(
    "written from the loosest, the last that applies counts, in its own words: %j",
    (value, max, mutation, message, shipping) => {
      const { s } = setup({ form }, { memberCap: 20 });
      const view = s.get("form").withInput(value);

      const { issues } = s.validate("form", { ...value, discount: 31 });
      expect(issues!.map((issue) => [issue.code, issue.message, issue.mutation])).toEqual([
        ["maximum", message, mutation],
      ]);
      expect(s.validate("form", { ...value, discount: max }).issues).toBeUndefined();
      expect(view.constraints.discount).toEqual({ max, step: 1 });
      expect(
        view.field("shipping").options!.map((option: { value: unknown }) => option.value),
      ).toEqual(shipping);
    },
  );
});

describe("a limit looked up by another field", () => {
  const bands = { engineer: 55000, sales: 40000 };
  const onboarding: DatafileSchema = {
    hash: "o1",
    type: "object",
    properties: {
      role: { type: "string" },
      salary: {
        type: "integer",
        minimum: { lookup: { table: bands }, key: { input: "role" } },
      },
    },
    required: ["role"],
  } as never;

  test("is skipped without a diagnostic while that field has no value", () => {
    const { s, diagnostics: all } = setup({ onboarding });
    const diagnostics = {
      get list() {
        return all.filter(({ code }) => code.startsWith("schema_"));
      },
    };
    const codes = (value: unknown) =>
      (s.validate("onboarding", value).issues || []).map(({ code, path }) => [
        code,
        path.join("."),
      ]);

    expect(codes({ salary: 1 })).toEqual([["required", "role"]]);
    expect(codes({ role: null, salary: 1 })).toEqual([["type", "role"]]);
    expect(diagnostics.list).toEqual([]);
    expect(codes({ role: "engineer", salary: 1 })).toEqual([["minimum", "salary"]]);
    // A key the table lacks, without ifMissing, still fails closed and says why.
    expect(codes({ role: "pilot", salary: 1 })).toEqual([["refineError", "salary"]]);
    expect(diagnostics.list.map(({ code }) => code)).toEqual(["schema_read_missing"]);
    expect(s.get("onboarding").withInput({}).field("salary").constraints).toEqual({ step: 1 });
  });
});

describe("what a keyword may read", () => {
  const variables = (schemas: object, context: Context = {}) => {
    const diagnostics: { code: string; details: any }[] = [];
    const f = createFeaturevisor({
      datafile: {
        schemaVersion: "4",
        revision: "1",
        segments: {},
        features: {
          upload: {
            key: "upload",
            bucketBy: "userId",
            variablesSchema: {
              limit: { type: "integer", defaultValue: 3 },
              kinds: { type: "object", defaultValue: { nl: ["png"] } },
              tables: { type: "object", defaultValue: { sizes: { nl: 4 } } },
            },
            traffic: [{ key: "all", segments: "*", percentage: 100000 }],
          },
        },
        variables: { sizes: { type: "array", defaultValue: [1, 2] } },
        schemas,
      } as unknown as DatafileContent,
      context,
      logLevel: "warn",
      onDiagnostic: ({ code, details }) => diagnostics.push({ code, details }),
    });
    return { s: createSchemas(f), diagnostics };
  };
  const one = (node: object, context: Context = {}) => {
    const form = {
      hash: "k1",
      type: "object",
      properties: {
        country: { type: "string" },
        owner: { type: "object", additionalProperties: true },
        p: node,
      },
    };
    const made = variables({ form }, context);
    const said = (value: unknown, more: object = {}) =>
      (made.s.validate("form", { ...more, p: value }).issues || [])
        .filter((issue) => issue.path[0] === "p")
        .map((issue) => issue.code);
    return { ...made, said, handle: made.s.get("form") };
  };

  test.each([
    ["minimum", { type: "integer" }, 4],
    ["maximum", { type: "integer" }, 6],
    ["exclusiveMinimum", { type: "integer" }, 5],
    ["exclusiveMaximum", { type: "integer" }, 5],
    ["minLength", { type: "string" }, "abcd"],
    ["maxLength", { type: "string" }, "abcdef"],
    ["minItems", { type: "array" }, ["a", "b", "c", "d"]],
    ["maxItems", { type: "array" }, ["a", "b", "c", "d", "e", "f"]],
  ])("`%s` reads an attribute", (keyword, node, value) => {
    const { said } = one({ ...node, [keyword]: { attribute: "limit" } }, { limit: 5 });

    expect(said(value)).toEqual([keyword]);
  });

  test("a feature's variable gives a limit, and a table", () => {
    const own = one({ type: "integer", maximum: { feature: "upload", variable: "limit" } });
    expect(own.said(4)).toEqual(["maximum"]);
    expect(own.said(3)).toEqual([]);

    const looked = one(
      {
        type: "string",
        enum: { lookup: { feature: "upload", variable: "kinds" }, key: { attribute: "c" } },
      },
      { c: "nl" },
    );
    expect(looked.said("gif")).toEqual(["enum"]);
    expect(looked.said("png")).toEqual([]);

    const deep = one(
      {
        type: "integer",
        maximum: {
          lookup: { feature: "upload", variable: "tables", path: ["sizes"] },
          key: { attribute: "c" },
        },
      },
      { c: "nl" },
    );
    expect(deep.said(5)).toEqual(["maximum"]);
    expect(deep.said(4)).toEqual([]);
  });

  test.each([
    ["a map as `pattern`", { pattern: { attribute: "a" } }],
    ["a map as `uniqueItems`", { type: "array", uniqueItems: { attribute: "a" } }],
    ["a map as `type`", { type: { attribute: "a" } }],
    ["a part it does not know", { maximum: { attribute: "a", sum: 1 } }],
    ["no source", { maximum: { ifMissing: "skip" } }],
    ["a feature alone", { maximum: { feature: "upload", ifMissing: "skip" } }],
    [
      "a map without a value as `ifMissing`",
      { maximum: { attribute: "a", ifMissing: { use: 1 } } },
    ],
  ])("a field with %s fails closed", (_name, node) => {
    const { said, diagnostics } = one({ type: "string", ...node }, { a: 10 });

    expect(said("x")).not.toEqual([]);
    expect(diagnostics.map(({ code }) => code)).toContain("schema_keyword_unsupported");
  });

  test("a part it does not know is named in the diagnostic", () => {
    const { said, diagnostics } = one({ type: "integer", maximum: { attribute: "a", sum: 1 } });
    said(1);

    expect(diagnostics.map(({ details }) => details.keyword)).toEqual(["maximum.sum"]);
  });

  test.each([
    ["a bound that is infinite", "maximum", Infinity],
    ["a length that is not whole", "maxLength", 1.5],
  ])("%s is no value for a keyword", (_name, keyword, limit) => {
    const type = keyword === "maximum" ? "integer" : "string";
    const { said, diagnostics } = one({ type, [keyword]: { attribute: "limit" } }, {
      limit,
    } as Context);

    expect(said(type === "integer" ? 1 : "a")).toEqual(["refineError"]);
    expect(diagnostics.map(({ code }) => code)).toEqual(["schema_read_invalid"]);
  });

  test("a length or a count read as none is a limit", () => {
    const length = one({ type: "string", maxLength: { attribute: "limit" } }, { limit: 0 });
    expect(length.said("a")).toEqual(["maxLength"]);
    expect(length.said("")).toEqual([]);
  });

  test("a list is no key of a table", () => {
    const { said } = one(
      {
        type: "integer",
        maximum: { lookup: { table: { nl: 4 } }, key: { attribute: "countries" } },
      },
      { countries: ["nl"] },
    );

    expect(said(1)).toEqual(["refineError"]);
  });

  test.each([
    ["an attribute that has none", { attribute: "table" }],
    ["a variable that is not there", { variable: "nothing" }],
  ])("a table from %s fails closed", (_name, table) => {
    const { said } = one(
      { type: "integer", maximum: { lookup: table, key: { attribute: "c" } } },
      { c: "nl" },
    );

    expect(said(1)).toEqual(["refineError"]);
  });

  test("a table keyed by an attribute with no value fails closed", () => {
    const { said } = one({
      type: "integer",
      maximum: { lookup: { table: { nl: 4 } }, key: { attribute: "c" } },
    });

    expect(said(1)).toEqual(["refineError"]);
  });

  test("a key inside a field that holds no object is no value yet", () => {
    const node = (path: string) => ({
      type: "integer",
      maximum: { lookup: { table: { nl: 4, "3": 4 } }, key: { input: path } },
    });

    expect(one(node("owner.country")).said(9, { owner: null })).toEqual([]);
    expect(one(node("country.length")).said(9, { country: "abc" })).toEqual([]);
  });

  test("a limit a form waits for, or skips, is left out of its choices", () => {
    const waits = one({
      type: "string",
      enum: { lookup: { table: { nl: ["a"] } }, key: { input: "country" } },
    });
    expect(waits.said("b")).toEqual([]);

    const skips = one({ type: "string", enum: { attribute: "kinds", ifMissing: "skip" } });
    expect(skips.said("b")).toEqual([]);
  });

  test("a form reads the text of a choice by the choices read", () => {
    const { handle } = one({ type: "string", enum: { variable: "sizes" } });
    expect(handle.fromFormData("p=2")).toEqual({ p: "2" });

    const untyped = one({ enum: { variable: "sizes" } });
    expect(untyped.handle.fromFormData("p=2")).toEqual({ p: 2 });
  });

  test("a broken read is described in words, the first of them alone", () => {
    const read = (node: object) => {
      const { said, diagnostics } = one({ type: "integer", ...node });
      said(1, { country: "nl" });
      return diagnostics
        .filter(({ code }) => code.startsWith("schema_"))
        .map(({ details }) => [details.keyword, details.read]);
    };
    const table = { table: { us: 4 } };

    expect(read({ maximum: { attribute: "a" } })).toEqual([["maximum", 'attribute "a"']]);
    expect(read({ maximum: { variable: "v" } })).toEqual([["maximum", 'variable "v"']]);
    expect(read({ maximum: { feature: "f", variable: "v" } })).toEqual([
      ["maximum", 'variable "v" of feature "f"'],
    ]);
    expect(read({ maximum: { lookup: table, key: { input: "country" } } })).toEqual([
      ["maximum", 'the entry of a table for input "country"'],
    ]);
    expect(read({ maximum: { lookup: { variable: "v" }, key: { attribute: "a" } } })).toEqual([
      ["maximum", 'the entry of variable "v" for attribute "a"'],
    ]);
    expect(read({ minimum: { variable: "sizes" }, maximum: { variable: "sizes" } })).toEqual([
      ["minimum", 'variable "sizes"'],
    ]);
  });

  test("a `default` can be looked up by another field, and is left out while it has no value", () => {
    const looked = one({
      type: "string",
      annotations: {
        default: { lookup: { table: { nl: "euro" } }, key: { input: "country" } },
      },
    });
    const field = (value: object) => looked.handle.withInput(value).field("p").annotations;
    expect(field({ country: "nl" }).default).toBe("euro");
    expect(field({ country: "us" })).not.toHaveProperty("default");

    const attribute = one({ type: "string", annotations: { default: { attribute: "d" } } }, {
      d: null,
    } as never);
    expect(attribute.handle.field("p").annotations).not.toHaveProperty("default");
  });

  test("a map that names a source and more is the default itself", () => {
    const value = { variable: "sizes", unit: "px" };
    const { handle } = one({
      oneOf: [{ type: "object" }, { type: "string" }],
      annotations: { default: value },
    });

    expect(handle.field("p").annotations.default).toEqual(value);
  });
});
