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
