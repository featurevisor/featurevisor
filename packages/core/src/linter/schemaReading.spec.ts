import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { createFeaturevisor } from "@featurevisor/sdk";
import { createSchemas } from "@featurevisor/schemas";
import type { Schema } from "@featurevisor/types";

import { getProjectConfig } from "../config/projectConfig";
import { toDatafileSchema } from "../builder/schemas";
import { getCustomDatafile } from "../builder/buildDatafile";
import { Datasource } from "../datasource";
import { describeSchemaWidening } from "../diff/schemaWidening";
import { findSchemaConstructs } from "../engines";
import { widenSchemaMutations } from "../generate-code/widenMutations";
import { lintProject } from "./lintProject";
import { getSchemaExclusionFindings } from "./schemaReading";

const when = (input: string, value: string) => [{ input, operator: "equals", value }];
const includes = (field: string, excluded = false) => ({
  [`properties.${field}.excluded`]: excluded,
});

describe("reading what people enter", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-schema-reading-"));
    for (const directory of ["schemas", "targets", "attributes", "features"])
      fs.mkdirSync(path.join(root, directory));
    write("targets/web.yml", { description: "Web", tag: "web" });
    for (const method of ["log", "error", "warn", "info"] as const)
      jest.spyOn(console, method).mockImplementation(() => {});
  });
  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  /** YAML reads JSON, so a definition is written as the object a test holds. */
  const write = (file: string, definition: object) =>
    fs.writeFileSync(path.join(root, file), JSON.stringify(definition));
  const configure = (config: object) =>
    fs.writeFileSync(
      path.join(root, "featurevisor.config.js"),
      `module.exports = ${JSON.stringify({ tags: ["web"], environments: undefined, ...config })};`,
    );
  const form = (definition: object) => ({
    description: "A form",
    tags: ["web"],
    type: "object",
    ...definition,
  });

  async function lint(definition: object, others: Record<string, object> = {}) {
    configure({});
    write("schemas/form.yml", form(definition));
    for (const [key, other] of Object.entries(others)) write(`schemas/${key}.yml`, other);
    const projectConfig = getProjectConfig(root);
    const result = (await lintProject({
      projectConfig,
      datasource: new Datasource(projectConfig, root),
      rootDirectoryPath: root,
      options: { json: true, entityType: "schema" },
    } as never)) as any;
    const read = ({ path: at, message, code }: any) => ({
      path: (at || []).join("."),
      message,
      code,
    });
    return { errors: (result.errors || []).map(read), warnings: (result.warnings || []).map(read) };
  }

  describe("schemaInput", () => {
    test("reads a blank field as absent unless a project says otherwise, and fills in what it leaves out", () => {
      configure({});
      expect(getProjectConfig(root).schemaInput).toEqual({ blank: "absent", trim: false });
    });

    test.each([
      [{ trim: true }, { blank: "absent", trim: true }],
      [{ blank: "value" }, { blank: "value", trim: false }],
    ])("%j is %j", (given, expected) => {
      configure({ schemaInput: given });
      expect(getProjectConfig(root).schemaInput).toEqual(expected);
    });

    test.each([[{ blank: true }], [{ trim: "yes" }], [{ blanks: "absent" }], ["absent"], [null]])(
      "%j fails, and shows what it takes",
      (given) => {
        configure({ schemaInput: given });
        expect(() => getProjectConfig(root)).toThrow(/Invalid schemaInput: .*blank: "absent"/);
      },
    );
  });

  describe("what a datafile carries", () => {
    const build = (definition: object, input: object, schemasByKey: Record<string, Schema> = {}) =>
      toDatafileSchema(definition as Schema, { input, schemasByKey });

    test("the project's setting sits on each field that can be blank, and on nothing else", () => {
      const built = build(
        {
          type: "object",
          properties: {
            name: { type: "string" },
            seats: { type: "integer" },
            kind: { enum: ["a", "b"] },
            contact: { oneOf: [{ type: "string" }, { type: "integer" }] },
            either: { oneOf: [{ schema: "email" }, { type: "integer" }] },
            // `null` and empty text are answers here, so neither is read as no answer.
            nickname: { oneOf: [{ type: "string" }, { const: null }] },
            size: { type: "string", enum: ["", "s"] },
            address: { schema: "address" },
            tags: { type: "array", items: { type: "string" } },
            company: { type: "object", properties: { name: { type: "string" } } },
          },
        },
        { blank: "absent" },
        { email: { type: "string" } },
      ) as any;

      const at = (node: any) => node.blank;
      const { properties } = built;
      expect(at(built)).toBeUndefined();
      for (const field of ["name", "seats", "kind", "contact", "either"])
        expect([field, at(properties[field])]).toEqual([field, "absent"]);
      for (const field of ["nickname", "size", "address", "tags", "company"])
        expect([field, at(properties[field])]).toEqual([field, undefined]);
      expect(at(properties.tags.items)).toBeUndefined();
      expect(at(properties.contact.oneOf[0])).toBeUndefined();
      expect(at(properties.company.properties.name)).toBe("absent");
    });

    test("a field's own word wins, and reading a value as given is written as nothing", () => {
      const definition = {
        type: "object",
        properties: {
          password: { type: "string", blank: "value", trim: false },
          name: { type: "string" },
          code: { type: "string", blank: "absent", trim: true },
        },
      };
      const read = (input: object) =>
        Object.entries((build(definition, input) as any).properties).map(([key, node]: any) => [
          key,
          node.blank,
          node.trim,
        ]);

      expect(read({ blank: "absent", trim: true })).toEqual([
        ["password", undefined, undefined],
        ["name", "absent", true],
        ["code", "absent", true],
      ]);
      expect(read({ blank: "value", trim: false })).toEqual([
        ["password", undefined, undefined],
        ["name", undefined, undefined],
        ["code", "absent", true],
      ]);
    });

    test("fields a mutation writes read as the rest do", () => {
      const built = build(
        {
          type: "object",
          properties: {
            on: { type: "boolean" },
            list: { type: "array", items: { type: "string" } },
          },
          mutations: [
            {
              key: "adds",
              conditions: [{ input: "on", operator: "equals", value: true }],
              mutate: {
                "properties.name": { type: "string" },
                "properties.list.items": { type: "string", maxLength: 5 },
                "properties.address": { type: "object", properties: { city: { type: "string" } } },
                "properties.on.annotations": { title: "On" },
              },
            },
          ],
        },
        { blank: "absent", trim: true },
      ) as any;

      expect(built.mutations[0].operations.map(({ value }: any) => value)).toEqual([
        { type: "string", blank: "absent", trim: true },
        { type: "string", maxLength: 5, trim: true },
        {
          type: "object",
          properties: { city: { type: "string", blank: "absent", trim: true } },
        },
        { title: "On" },
      ]);
    });

    test("a built form validates and sends what was entered as the project says", async () => {
      configure({ schemaInput: { trim: true } });
      write(
        "schemas/form.yml",
        form({
          properties: {
            kind: { type: "string", enum: ["personal", "business"] },
            company: { type: "string", minLength: 2, excluded: true },
            email: { type: "string", pattern: "^[^@]+@[^@]+$" },
          },
          required: ["kind", "company"],
          mutations: [
            { key: "business", conditions: when("kind", "business"), mutate: includes("company") },
          ],
        }),
      );
      const projectConfig = getProjectConfig(root);
      const datafile = await getCustomDatafile({
        featureKey: undefined,
        datasource: new Datasource(projectConfig, root),
        projectConfig,
        revision: "1",
        schemaVersion: "4",
        environment: false,
        tag: "web",
      } as never);
      const handle = createSchemas(createFeaturevisor({ datafile: datafile as never })).get("form");
      const codes = (value: object) =>
        (handle.validate(value).issues || []).map(
          ({ code, path: at }) => `${at.join(".")} ${code}`,
        );

      expect(codes({ kind: "personal", company: "A", email: "" })).toEqual([]);
      expect(codes({ kind: "business", company: " ", email: "a" }).sort()).toEqual([
        "company required",
        "email pattern",
      ]);
      const view = handle.withInput({ kind: "personal", company: "Acme", email: " a@b.co " });
      expect(view.payload).toEqual({ kind: "personal", email: "a@b.co" });
    });
  });

  describe("lint", () => {
    test("takes each where it belongs", async () => {
      const { errors, warnings } = await lint(
        {
          properties: {
            kind: { type: "string", blank: "value", trim: true },
            company: { schema: "company", excluded: true },
            seats: { type: "integer", blank: "absent" },
          },
          mutations: [
            { key: "business", conditions: when("kind", "b"), mutate: includes("company") },
          ],
        },
        { company: form({ properties: { name: { type: "string" } } }) },
      );
      expect(errors).toEqual([]);
      expect(warnings).toEqual([]);
    });

    test.each([
      ["a root", { excluded: true }, "excluded", /goes on a field in `properties`/],
      [
        "a list's items",
        { properties: { a: { type: "array", items: { type: "string", excluded: true } } } },
        "properties.a.items.excluded",
        /goes on a field in `properties`/,
      ],
      [
        "a branch",
        { properties: { a: { oneOf: [{ type: "string", excluded: true }, { const: null }] } } },
        "properties.a.oneOf.0.excluded",
        /goes on a field in `properties`/,
      ],
      [
        "trim on a number",
        { properties: { a: { type: "integer", trim: true } } },
        "properties.a.trim",
        /goes with `type: string`/,
      ],
      [
        "blank on a list",
        { properties: { a: { type: "array", items: { type: "string" }, blank: "absent" } } },
        "properties.a.blank",
        /holds one value/,
      ],
      [
        "blank on a nullable field",
        { properties: { a: { oneOf: [{ type: "string" }, { const: null }], blank: "absent" } } },
        "properties.a.blank",
        /lists no `null` or empty text/,
      ],
      [
        "blank beside a reference",
        { properties: { a: { schema: "other", blank: "absent" } } },
        "properties.a.blank",
        /goes on the schema this one references/,
      ],
      [
        "a word it does not know",
        { properties: { a: { type: "string", blank: true } } },
        "properties.a.blank",
        /`blank` is `absent`/,
      ],
    ])("refuses %s", async (_name, definition, at, message) => {
      const { errors } = await lint(definition, { other: form({ properties: {} }) });
      expect(errors).toHaveLength(1);
      expect(errors[0].path).toBe(at);
      expect(errors[0].message).toMatch(message);
    });

    test.each([
      ["by its path", { "properties.a.trim": true }],
      ["in a field it writes whole", { "properties.a": { type: "string", minLength: 2 } }],
    ])("refuses a mutation that changes how a field is read, %s", async (_name, mutate) => {
      const { errors } = await lint({
        properties: { kind: { type: "string" }, a: { type: "string", blank: "value" } },
        mutations: [{ key: "m", conditions: when("kind", "b"), mutate }],
      });
      expect(errors).toHaveLength(1);
      expect(errors[0].message).toMatch(/cannot change `blank` or `trim`/);
    });

    test("a mutation that writes a field whole and reads it the same passes", async () => {
      const { errors } = await lint({
        properties: { kind: { type: "string" }, a: { type: "string", blank: "value" } },
        mutations: [
          {
            key: "m",
            conditions: when("kind", "b"),
            mutate: { "properties.a": { type: "string", minLength: 2, blank: "value" } },
          },
        ],
      });
      expect(errors).toEqual([]);
    });

    test("refuses a field whose exclusion depends on itself, and says through what", async () => {
      const { errors } = await lint({
        properties: { a: { type: "string" }, b: { type: "string" } },
        mutations: [
          { key: "noB", conditions: when("a", "x"), mutate: includes("b", true) },
          { key: "noA", conditions: when("b", "x"), mutate: includes("a", true) },
        ],
      });
      expect(errors.map(({ path: at, code }: any) => [at, code])).toEqual([
        ["mutations.0", "schema_exclusion_loop"],
        ["mutations.1", "schema_exclusion_loop"],
      ]);
      expect(errors[0].message).toMatch(
        /^Whether `b` applies depends on its own value, through `a`\./,
      );
    });

    test("warns of a field that never applies", async () => {
      const { errors, warnings } = await lint({
        properties: { a: { type: "string", excluded: true }, b: { type: "string" } },
      });
      expect(errors).toEqual([]);
      expect(warnings).toMatchObject([
        { path: "properties.a.excluded", code: "schema_field_never_applies" },
      ]);
    });
  });

  describe("exclusions that depend on one another", () => {
    const codes = (schema: object, others: Record<string, object> = {}, environments?: string[]) =>
      getSchemaExclusionFindings(schema, others, environments).map(
        ({ path: at, code }) => `${at.join(".")} ${code}`,
      );
    const text = { type: "string" };

    test("a chain that ends settles, however long", () => {
      expect(
        codes({
          type: "object",
          properties: { a: text, b: text, c: text },
          mutations: [
            { key: "b", conditions: when("a", "x"), mutate: includes("b", true) },
            { key: "c", conditions: when("b", "x"), mutate: includes("c", true) },
          ],
        }),
      ).toEqual([]);
    });

    test.each([
      [
        "its own value",
        {
          properties: { a: text },
          mutations: [{ key: "m", conditions: when("a", "x"), mutate: includes("a", true) }],
        },
        ["mutations.0"],
      ],
      [
        "a field inside it",
        {
          properties: { a: { type: "object", properties: { b: text } } },
          mutations: [{ key: "m", conditions: when("a.b", "x"), mutate: includes("a", true) }],
        },
        ["mutations.0"],
      ],
      [
        "a field written whole",
        {
          properties: { a: text },
          mutations: [
            {
              key: "m",
              conditions: when("a", "x"),
              mutate: { "properties.a": { ...text, excluded: true } },
            },
          ],
        },
        ["mutations.0"],
      ],
      [
        "the conditions it is nested under",
        {
          properties: { a: text, b: text },
          mutations: [
            {
              key: "m",
              conditions: when("a", "x"),
              mutations: [{ key: "n", conditions: when("b", "x"), mutate: includes("a", true) }],
            },
          ],
        },
        ["mutations.0.mutations.0"],
      ],
      [
        "its row's fields",
        {
          properties: {
            rows: {
              type: "array",
              items: {
                type: "object",
                properties: { a: text },
                mutations: [{ key: "m", conditions: when("a", "x"), mutate: includes("a", true) }],
              },
            },
          },
        },
        ["properties.rows.items.mutations.0"],
      ],
    ])("one that depends on %s does not", (_name, schema, places) => {
      expect(codes({ type: "object", ...schema })).toEqual(
        places.map((place) => `${place} schema_exclusion_loop`),
      );
    });

    describe("by way of what is there", () => {
      const variant = (by: string, properties: object = {}) => ({
        type: "object",
        properties: { by: { const: by }, ...properties },
        required: ["by"],
      });
      const has = (input: string, operator = "exists") => [{ input, operator }];
      const form = (mutations: object[], more: object = {}) => ({
        type: "object",
        properties: {
          note: text,
          home: { type: "object", properties: { zip: text, city: text } },
          office: { type: "object", properties: { zip: text } },
          rows: { type: "array", items: { type: "object", properties: { zip: text } } },
          pay: {
            oneOf: [
              variant("card", { zip: text, name: text }),
              variant("bank", { iban: text, name: text }),
              variant("invoice"),
            ],
          },
        },
        mutations: mutations.map((mutation, index) => ({ key: `m${index}`, ...mutation })),
        ...more,
      });

      test.each([
        [
          "a variant offered while a field of it is absent",
          has("pay.zip", "notExists"),
          { "properties.pay.oneOf:append": variant("cash", { zip: text }) },
        ],
        [
          "a variant taken away while a field it shares with another is there",
          has("pay.name"),
          { "properties.pay.oneOf[1]:remove": null },
        ],
        [
          "a variant that becomes another while a field of it is there",
          has("pay.name"),
          { "properties.pay.oneOf[1].properties.by.const": "giro" },
        ],
        [
          "a list of variants written without one",
          has("pay.name"),
          { "properties.pay.oneOf": [variant("card", { name: text }), variant("cash")] },
        ],
        [
          "a field excluded in a variant written whole",
          has("pay.iban"),
          {
            "properties.pay.oneOf[1]": variant("bank", { iban: { ...text, excluded: true } }),
          },
        ],
        [
          "a field excluded in a group written whole",
          has("home.zip"),
          {
            "properties.home": {
              type: "object",
              properties: { zip: { ...text, excluded: true }, city: text },
            },
          },
        ],
        [
          "a group that its excluded field leaves empty",
          has("home"),
          { "properties.home.properties.zip.excluded": true },
        ],
        [
          "a group asked for while it is absent",
          has("home", "notExists"),
          { "required:append": "home" },
        ],
      ])("%s never settles", (_name, conditions, mutate) => {
        expect(codes(form([{ conditions, mutate }]))).toEqual([
          "mutations.0 schema_exclusion_loop",
        ]);
      });

      test.each([
        [
          "a variant offered while a field of it is there",
          [
            {
              conditions: has("pay.zip"),
              mutate: { "properties.pay.oneOf:append": variant("cash", { zip: text }) },
            },
          ],
        ],
        [
          "a variant offered by the field that tells them apart, which is always there",
          [
            {
              conditions: has("pay.by", "notExists"),
              mutate: { "properties.pay.oneOf:append": variant("cash", { zip: text }) },
            },
          ],
        ],
        [
          "a variant taken away by the choice itself, which its own field never leaves empty",
          [{ conditions: has("pay"), mutate: { "properties.pay.oneOf[1]:remove": null } }],
        ],
        [
          "a variant taken away while a field no other has is there, which is then read as given",
          [{ conditions: has("pay.iban"), mutate: { "properties.pay.oneOf[1]:remove": null } }],
        ],
        [
          "a variant changed by another's field",
          [
            {
              conditions: has("pay.iban"),
              mutate: { "properties.pay.oneOf[0].properties.name.excluded": true },
            },
          ],
        ],
        [
          "a field that applies once its group is there",
          [
            {
              conditions: has("home"),
              mutate: { "properties.home.properties.zip.excluded": false },
            },
          ],
        ],
        [
          "a list, which stays with nothing in its rows",
          [
            {
              conditions: has("rows"),
              mutate: { "properties.rows.items.properties.zip.excluded": true },
            },
          ],
        ],
        [
          "two groups that ask for each other",
          [
            { conditions: has("home"), mutate: { "required:append": "office" } },
            { conditions: has("office"), mutate: { "required:append": "home" } },
          ],
        ],
        [
          "a condition that says the same twice negated",
          [
            {
              conditions: [{ not: has("home", "notExists") }],
              mutate: { "required:append": "home" },
            },
          ],
        ],
      ])("%s settles", (_name, mutations) => {
        expect(codes(form(mutations))).toEqual([]);
      });

      test("a group always asked for is there with nothing in it", () => {
        const mutation = {
          conditions: has("home"),
          mutate: { "properties.home.properties.zip.excluded": true },
        };
        expect(codes(form([mutation], { required: ["home"] }))).toEqual([]);
        // Until another mutation asks for something else instead.
        const other = { conditions: when("note", "x"), mutate: { required: ["office"] } };
        expect(codes(form([mutation, other], { required: ["home"] }))).toEqual([
          "mutations.0 schema_exclusion_loop",
        ]);
      });

      test("a field that brings a group decides about it as a mutation does", () => {
        const brings = { dependentRequired: { note: ["home"] } };
        const mutation = {
          conditions: has("home"),
          mutate: { "properties.note.excluded": true },
        };
        expect(codes(form([mutation], brings))).toEqual(["mutations.0 schema_exclusion_loop"]);
        expect(codes(form([mutation]))).toEqual([]);
      });

      test("schemas that hold themselves are compared once", () => {
        const tree = (more: object = {}) => ({
          type: "object",
          properties: { name: { ...text, ...more }, child: { schema: "tree" } },
        });
        const others = {
          tree: tree(),
          other: {
            type: "object",
            properties: { name: { ...text, excluded: true }, child: { schema: "other" } },
          },
        };
        const swap = (input: string) => ({
          type: "object",
          properties: { root: { schema: "tree" } },
          mutations: [
            { key: "m", conditions: has(input), mutate: { "properties.root.schema": "other" } },
          ],
        });
        expect(codes(swap("root.name"), others)).toEqual(["mutations.0 schema_exclusion_loop"]);
      });

      test("the message says what decides, and through what", () => {
        const [{ message }] = getSchemaExclusionFindings(
          form([{ conditions: has("home", "notExists"), mutate: { "required:append": "home" } }]),
          {},
          undefined,
        );
        expect(message).toBe(
          "Whether `home` is asked for depends on whether it is there. Rules read a field that does not apply as absent, and an object left empty too unless it is asked for, so it could never settle. Decide it by a field that does not depend on it.",
        );
      });
    });

    test("a loop through a referenced schema is told at the reference", () => {
      const company = {
        type: "object",
        properties: { name: text },
        mutations: [{ key: "m", conditions: when("name", "x"), mutate: includes("name", true) }],
      };
      expect(
        codes({ type: "object", properties: { company: { schema: "company" } } }, { company }),
      ).toEqual(["properties.company.schema schema_exclusion_loop"]);
    });

    test("environments are weighed apart, as each delivers its own mutations", () => {
      const noB = { key: "noB", conditions: when("a", "x"), mutate: includes("b", true) };
      const noA = { key: "noA", conditions: when("b", "x"), mutate: includes("a", true) };
      const schema = (mutations: object) => ({
        type: "object",
        properties: { a: text, b: text },
        mutations,
      });
      expect(codes(schema({ dev: [noB], production: [noA] }), {}, ["dev", "production"])).toEqual(
        [],
      );
      expect(codes(schema({ dev: [noB, noA], production: [] }), {}, ["dev", "production"])).toEqual(
        ["mutations.dev.0 schema_exclusion_loop", "mutations.dev.1 schema_exclusion_loop"],
      );
    });
  });

  test("a target whose SDKs are older is told of excluded and trim, and never of blank", () => {
    const found: string[] = [];
    findSchemaConstructs(
      {
        type: "object",
        properties: {
          a: { type: "string", excluded: true, blank: "absent" },
          b: { type: "string", trim: true },
          c: { type: "string", trim: false },
        },
      },
      (construct, at) => found.push(`${construct} ${at.join(".")}`),
    );
    expect(found).toEqual([
      "schema.excluded properties.a.excluded",
      "schema.trim properties.b.trim",
    ]);
  });

  test("diff says what reads differently, and what is no longer judged", () => {
    const of = (field: object) => ({
      type: "object",
      properties: { name: { type: "string", ...field } },
    });
    const widening = (before: object, after: object) =>
      describeSchemaWidening(of(before), of(after));

    expect(widening({}, { excluded: true })).toEqual([
      "name is excluded, so nothing about it is judged",
    ]);
    expect(widening({ excluded: true }, {})).toEqual([
      expect.stringMatching(/^name is no longer excluded, so /),
    ]);
    expect(widening({}, { blank: "absent" })).toEqual(["name reads an empty value as missing"]);
    expect(widening({ trim: true }, {})).toEqual(["name reads text as given"]);
  });

  test("generated types leave a field optional wherever it can be excluded", () => {
    const schema = (company: object, mutate?: object) =>
      widenSchemaMutations({
        type: "object",
        properties: { kind: { type: "string" }, company: { type: "string", ...company } },
        required: ["kind", "company"],
        ...(mutate ? { mutations: [{ key: "m", conditions: when("kind", "b"), mutate }] } : {}),
      } as unknown as Schema).required;

    expect(schema({})).toEqual(["kind", "company"]);
    expect(schema({ excluded: true })).toEqual(["kind"]);
    expect(schema({ excluded: true }, includes("company"))).toEqual(["kind"]);
    expect(schema({}, includes("company", true))).toEqual(["kind"]);
  });
});
