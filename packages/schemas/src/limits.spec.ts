import { createFeaturevisor, type Featurevisor } from "@featurevisor/sdk";

import { createSchemas } from "./index";
import { mutatedRules } from "./engine";

/** A feature nobody has, unless a sticky value gives it. */
const beta = {
  key: "beta",
  bucketBy: "userId",
  traffic: [{ key: "all", segments: "*", percentage: 0, allocation: [] }],
};

const datafile = (schemas: Record<string, unknown>, revision = "1") =>
  ({
    schemaVersion: "4",
    revision,
    segments: {},
    features: { beta },
    variables: {},
    schemas,
  }) as never;

const instance = (schemas: Record<string, unknown>, options = {}) =>
  createFeaturevisor({ logLevel: "fatal", datafile: datafile(schemas), ...options });

const schemasOf = (schemas: Record<string, unknown>, options = {}) =>
  createSchemas(instance(schemas, options)) as any;

/** A tree whose nodes lead to its own schema. */
const tree = {
  hash: "t",
  type: "object",
  properties: {
    name: { type: "string" },
    children: { type: "array", items: { schema: "tree" } },
  },
};

/** How often a value's keys are listed, as every walk through it does. */
function counted(value: Record<string, unknown>) {
  let walks = 0;
  const watched = new Proxy(value, {
    ownKeys: (target) => (walks++, Reflect.ownKeys(target)),
  });
  return { watched, walks: () => walks };
}

describe("what a request can make a validation do", () => {
  test("branches that lead to the same schema try each value once", () => {
    // Without that, forty levels would take 2 to the 40th tries.
    const s = schemasOf({
      rule: {
        hash: "r",
        oneOf: [
          { type: "object", properties: { not: { schema: "rule" }, a: { type: "string" } } },
          {
            type: "object",
            properties: { not: { schema: "rule" }, b: { type: "string", trim: true } },
            required: ["b"],
          },
        ],
      },
    });
    const nest = (levels: number, inner: unknown) => {
      let value = inner;
      for (let level = 0; level < levels; level++) value = { not: value, a: "x" };
      return value;
    };
    expect(s.validate("rule", nest(40, { a: "x" })).issues).toBeUndefined();
    expect(s.validate("rule", nest(40, { b: " y " })).value).toEqual(nest(40, { b: "y" }));
    // The branches both take an empty object where nothing is required, and neither takes a number.
    expect(s.validate("rule", nest(40, { c: 1 })).issues).toEqual([
      expect.objectContaining({ path: [], code: "oneOf", params: { matches: 0 } }),
    ]);
  });

  test("a branch tried again beside another value reads what is beside it there", () => {
    const shared = ["a", "b"];
    const s = schemasOf({
      rows: {
        hash: "r",
        type: "array",
        items: {
          type: "object",
          properties: {
            size: { type: "string" },
            tags: {
              oneOf: [
                {
                  type: "array",
                  items: { type: "string" },
                  maxItems: { lookup: { table: { small: 1, large: 2 } }, key: { input: "size" } },
                },
                { type: "array", items: { type: "string" }, minItems: 9 },
              ],
            },
          },
        },
      },
    });
    const result = s.validate("rows", [
      { size: "large", tags: shared },
      { size: "small", tags: shared },
    ]);
    expect(result.issues.map(({ path }: { path: unknown }) => path)).toEqual([[1, "tags"]]);
  });

  test("a list's items read what is beside the list, in each branch around it", () => {
    const branch = (size: object) => ({
      type: "object",
      properties: { size: { type: "string", ...size }, labels: { schema: "labels" } },
    });
    const limit = { lookup: { table: { small: 1, large: 9 } }, key: { input: "size" } };
    const text = { type: "string", maxLength: limit };
    const integers = { type: "array", items: { type: "integer" } };
    for (const items of [text, { type: "array", items: text }]) {
      const s = schemasOf({
        labels: { hash: "l", oneOf: [{ type: "array", items }, integers] },
        sized: { hash: "s", oneOf: [branch({}), branch({ trim: true })] },
      });
      const labels = items === text ? ["a"] : [["a"]];
      // Untrimmed the size has no limit, and trimmed it has one the label keeps.
      const size = " small ";
      expect(s.validate("sized", { size, labels }).value).toEqual({ size: "small", labels });
    }
  });

  test("a check in code beside many failing rows looks at each issue once", () => {
    const s = schemasOf({
      team: {
        hash: "t",
        type: "object",
        properties: {
          rows: {
            type: "array",
            items: { type: "object", properties: { email: { type: "string", minLength: 3 } } },
          },
        },
      },
    });
    let asked = 0;
    const team = s.get("team", {
      refine: [{ key: "free", path: "rows[].email", check: () => ++asked > 0 }],
    });
    const rows = Array.from({ length: 20_000 }, (_, at) => ({ email: at % 2 ? "user" : "x" }));
    /** The processor time some runs take, which waiting for a busy machine adds nothing to. */
    const used = (handle: typeof team, runs: number) => {
      const before = process.cpuUsage();
      for (let run = 0; run < runs; run++)
        expect(handle.validate({ rows }).issues).toHaveLength(10_000);
      const { user, system } = process.cpuUsage(before);
      return user + system;
    };
    // Compared with the same rows without the check, so a slow machine gives the same answer as a
    // fast one: about 6 times as long, where comparing each row with every issue takes over 100.
    expect(used(team, 1)).toBeLessThan(4 * used(s.get("team"), 10));
    expect(asked).toBe(10_000);
  });

  test("a node keeps a bounded number of combinations of its mutations", () => {
    const names = Array.from({ length: 10 }, (_, at) => `f${at}`);
    const form = {
      hash: "f",
      type: "object",
      properties: Object.assign(
        {},
        ...names.map((name) => ({
          [name]: { type: "boolean" },
          [`${name}Why`]: { type: "string" },
        })),
      ),
      required: [],
      mutations: names.map((name) => ({
        key: name,
        conditions: { input: name, operator: "equals", value: true },
        operations: [{ op: "append", path: ["required"], value: `${name}Why` }],
      })),
    };
    const s = schemasOf({ form });
    for (let round = 0; round < 2; round++)
      for (let bits = 0; bits < 1024; bits++) {
        const on = names.filter((_, at) => bits & (1 << at));
        const value = Object.assign({}, ...on.map((name) => ({ [name]: true })));
        const { issues = [] } = s.validate("form", value);
        expect(issues.map(({ path }: any) => path[0])).toEqual(on.map((name) => `${name}Why`));
      }
    const first = mutatedRules(form as never, "0,");
    expect(mutatedRules(form as never, "0,")).toBe(first);
    for (let bits = 0; bits < 256; bits++)
      mutatedRules(
        form as never,
        `${names.map((_, at) => (bits & (1 << at) ? `${at},` : "")).join("")}9,`,
      );
    expect(mutatedRules(form as never, "0,")).not.toBe(first);
    expect(mutatedRules(form as never, "0,")).toEqual(first);
  });

  test("a form name is read up to 256 steps deep", () => {
    const s = schemasOf({ tree });
    const deep = (steps: number) => `${"children.0.".repeat((steps - 1) / 2)}name`;
    const keys = (name: string) => Object.keys(s.get("tree").fromFormData([[name, "leaf"]]));
    expect(keys(deep(255))).toEqual(["children"]);
    expect(keys(deep(257))).toEqual([]);
    expect(keys(deep(20_001))).toEqual([]);
  });

  test("a field's path as long as a request likes is judged alone in a view", () => {
    const s = schemasOf({ tree });
    const path = `${"children.0.".repeat(20_000)}name`;
    const view = s.get("tree").withInput({ name: "root" });
    expect(view.field(path).validate(1).issues[0].code).toBe("type");
    expect(view.field(path).isValid("leaf")).toBe(true);
    expect(view.field(path).withInput("leaf").renderAs).toBe("text");
    expect(view.dependents(path)).toEqual([]);
    expect(s.get("tree").dependents(path)).toBe(s.get("tree").dependents("name"));
  });
});

describe("what the fields of a view share", () => {
  const names = Array.from({ length: 100 }, (_, at) => `f${at}`);
  const fields = Object.assign({}, ...names.map((name) => ({ [name]: { type: "string" } })));
  const values = Object.assign({}, ...names.map((name) => ({ [name]: "x" })));

  test("the view's own values are read once for all of them", () => {
    const s = schemasOf({
      form: {
        hash: "f",
        type: "object",
        properties: { ...fields, code: { type: "string", excluded: true } },
        issues: [
          {
            key: "same",
            path: "f1",
            conditions: { input: "f0", operator: "equals", valueFrom: { input: "f1" } },
            message: "Not the same",
          },
        ],
      },
    });
    const { watched, walks } = counted({ ...values, code: "secret" });
    const view = s.get("form").withInput(watched);
    const failing = names.filter((name) => !view.field(name).isValid("x"));
    expect(failing).toEqual(["f1"]);
    expect(walks()).toBeLessThan(20);
    // A field with a value of its own is judged among the others as they are, and the view stays.
    expect(view.field("f1").isValid("y")).toBe(true);
    expect(view.field("f0").isValid("y")).toBe(true);
    expect(view.field("f1").isValid("x")).toBe(false);
  });

  test("a module's context is asked for every time", () => {
    let country = "nl";
    const s = schemasOf(
      {
        form: {
          hash: "f",
          type: "object",
          properties: { ...fields, code: { type: "string", excluded: true } },
          issues: [
            {
              key: "closed",
              path: "f1",
              conditions: { attribute: "country", operator: "equals", value: "be" },
              message: "Closed",
            },
          ],
        },
      },
      {
        modules: [
          {
            name: "country",
            beforeEvaluation: (options: any) => ({
              ...options,
              context: { ...options.context, country },
            }),
          },
        ],
      },
    );
    const view = s.get("form").withInput(values);
    expect(view.field("f1").isValid("x")).toBe(true);
    country = "be";
    expect(view.field("f1").isValid("x")).toBe(false);
    country = "nl";
    expect(view.field("f1").isValid("x")).toBe(true);
  });

  test("a field's own object is the caller's to change", () => {
    const s = schemasOf({
      form: {
        hash: "f",
        type: "object",
        properties: {
          address: { type: "object", properties: { city: { type: "string", trim: true } } },
        },
      },
    });
    const address = { city: " Utrecht " };
    const view = s.get("form").withInput({ address });
    const { value } = view.field("address").validate(address);
    expect(value).toEqual({ city: "Utrecht" });
    value.city = "changed";
    expect(view.field("address").validate(address).value).toEqual({ city: "Utrecht" });
    expect(view.field("address.city").validate(" Utrecht ").value).toBe("Utrecht");
  });

  test("a field is one handle, however its path is written or walked", () => {
    const s = schemasOf({ tree });
    for (const handle of [s.get("tree"), s.get("tree").withInput({ children: [{}, {}] })]) {
      const field = handle.field("children.1.name");
      const others = [
        handle.field("children[1].name"),
        handle.field("children").field(1).field("name"),
        handle.field("children.1").fields.find(({ name }: any) => name === "name"),
      ];
      expect(others.map((other) => other === field)).toEqual([true, true, true]);
      const row = handle.field("children.1").withInput({ name: "x" });
      expect(row.field("name") === field).toBe(false);
      expect(row.field("name").path).toBe("children.1.name");
    }
  });
});

describe("listeners registered before the schemas instance", () => {
  const form = {
    hash: "one",
    type: "object",
    properties: { vat: { type: "string" }, admin: { type: "boolean" } },
    required: [],
    mutations: [
      {
        key: "nl",
        conditions: { attribute: "country", operator: "equals", value: "nl" },
        operations: [{ op: "append", path: ["required"], value: "vat" }],
      },
      {
        key: "beta",
        conditions: { feature: "beta" },
        operations: [{ op: "set", path: ["properties", "admin", "excluded"], value: true }],
      },
    ],
  };
  const setup = (event: string) => {
    const f = instance({ form }, { context: { userId: "user-1" } }) as Featurevisor;
    const heard: unknown[] = [];
    let say = () => ({}) as unknown;
    f.on(event as never, () => heard.push(say()));
    const s = createSchemas(f) as any;
    const handle = s.get("form");
    const view = handle.withInput({});
    say = () => ({
      handle: [handle.constraints.vat.required === true, handle.field("admin").excluded],
      view: [view.constraints.vat.required === true, view.field("admin").excluded],
      issues: (s.validate("form", { admin: 1 }).issues || []).map(({ code }: any) => code),
    });
    const before = say();
    const version = handle.version;
    return { f, heard, before, handle, version };
  };

  test("a change of the context", () => {
    const { f, heard, before, handle, version } = setup("context_set");
    expect(before).toEqual({ handle: [false, false], view: [false, false], issues: ["type"] });
    f.setContext({ country: "nl" });
    expect(heard).toEqual([
      { handle: [true, false], view: [true, false], issues: ["required", "type"] },
    ]);
    expect(handle.version).not.toBe(version);
  });

  test("a change of a sticky feature", () => {
    const { f, heard } = setup("sticky_features_set");
    f.setStickyFeatures({ beta: { enabled: true } });
    expect(heard).toEqual([{ handle: [false, true], view: [false, true], issues: [] }]);
  });

  test("a constant that tells variants apart, in a schema the branches reference", () => {
    const way = (by: object, field: string) => ({
      type: "object",
      properties: { by, [field]: { type: "string" } },
      required: ["by", field],
    });
    const contact = {
      hash: "c",
      oneOf: [way({ schema: "email" }, "address"), way({ const: "phone" }, "number")],
    };
    const f = instance({ contact, email: { hash: "e", const: "email" } }) as Featurevisor;
    const handle = (createSchemas(f) as any).get("contact");
    const shown = (by: string) => handle.withInput({ by }).fieldKeys();
    expect([shown("email"), shown("mail")]).toEqual([["address", "by"], ["by"]]);

    f.setDatafile(datafile({ email: { hash: "m", const: "mail" } }, "2"));
    expect([shown("email"), shown("mail")]).toEqual([["by"], ["address", "by"]]);
  });

  test("a branch whose own branches a referenced constant tells apart", () => {
    const way = (by: object, field: string) => ({
      type: "object",
      properties: { by, [field]: { type: "string" } },
      required: ["by", field],
    });
    const signer = {
      hash: "s",
      oneOf: [
        { oneOf: [way({ schema: "role" }, "name"), way({ const: "self" }, "since")] },
        { type: "string" },
      ],
    };
    const f = instance({ signer, role: { hash: "r", type: "string" } }) as Featurevisor;
    const s = createSchemas(f) as any;
    const codes = () =>
      s.validate("signer", { by: "parent" }).issues.map((issue: any) => issue.code);
    expect(codes()).toEqual(["oneOf"]);

    f.setDatafile(datafile({ role: { hash: "p", const: "parent" } }, "2"));
    expect(codes()).toEqual(["required"]);
  });

  test("a datafile that keeps its revision and changes only a schema another one references", () => {
    const outer = { hash: "o", type: "object", properties: { in: { schema: "inner" } } };
    const inner = (more: object) => ({ hash: "i", type: "string", ...more });
    const f = instance({ outer, inner: inner({}) }) as Featurevisor;
    const heard: unknown[] = [];
    let say = () => ({}) as unknown;
    f.on("datafile_set", () => heard.push(say()));
    const s = createSchemas(f) as any;
    const handle = s.get("outer");
    say = () => [handle.constraints.in, s.validate("outer", { in: " x " })];
    expect(say()).toEqual([{}, { value: { in: " x " } }]);

    f.setDatafile(datafile({ inner: inner({ minLength: 1, trim: true }) }));
    const after = [{ minLength: 1 }, { value: { in: "x" } }];
    expect([...heard, say()]).toEqual([after, after]);
  });

  test("a new datafile, with a revision of its own or the same", () => {
    for (const revision of ["2", "1"]) {
      const { f, heard } = setup("datafile_set");
      const next = { ...form, hash: "two", required: ["vat"], mutations: undefined };
      f.setDatafile(datafile({ form: next }, revision));
      expect(heard).toEqual([
        { handle: [true, false], view: [true, false], issues: ["required", "type"] },
      ]);
    }
  });
});
