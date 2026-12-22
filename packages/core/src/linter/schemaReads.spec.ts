import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { createSchemas } from "@featurevisor/schemas";
import { createFeaturevisor } from "@featurevisor/sdk";

import { getCustomDatafile } from "../builder/buildDatafile";
import { getProjectConfig } from "../config/projectConfig";
import { Datasource } from "../datasource";
import { describeSchemaWidening } from "../diff/schemaWidening";
import { findEngineConstructs } from "../engines";
import { findAllUsageInSchemas } from "../find-usage";
import { generateTypeScriptCodeForProject } from "../generate-code/typescript";
import { lintProject } from "./lintProject";

const project: Record<string, string> = {
  "featurevisor.config.js": 'module.exports = { tags: ["web"] };',
  "targets/web.yml": "description: Web\ntag: web\n",
  "attributes/country.yml": "description: Country\ntype: string\nenum: [nl, us]\n",
  "attributes/depositLimit.yml": "description: Limit\ntype: integer\n",
  "attributes/rate.yml": "description: Rate\ntype: number\n",
  "attributes/statuses.yml":
    "description: Statuses\ntype: array\nitems:\n  type: string\n  enum: [open, closed]\n",
  "attributes/limits.yml":
    "description: Limits\ntype: object\nproperties:\n  deposit:\n    type: integer\n",
  "variables/minimumOrderTotal.yml": `description: The smallest order
type: integer
defaultValue: 1000
overrides:
  - key: nl
    conditions:
      - attribute: country
        operator: equals
        value: nl
    value: 1500
`,
  "variables/countries.yml": `description: Where we ship
type: array
items:
  type: string
defaultValue: [nl, de]
overrides:
  - key: us
    conditions:
      - attribute: country
        operator: equals
        value: us
    value: [us]
`,
  "variables/kinds.yml": `description: Documents by country
type: object
additionalProperties:
  type: array
  items:
    type: string
defaultValue:
  nl: [passport, idCard]
  us: [passport, license]
`,
};

/** A schema of one form, whose fields and the rest of the file are given as YAML. */
const form = (fields: string, rest = "") => ({
  "schemas/form.yml": `description: A form

tags:
  - web

type: object

properties:
${fields.replace(/^/gm, "  ")}
${rest}`,
});

async function withProject<T>(
  files: Record<string, string>,
  use: (deps: any) => Promise<T>,
): Promise<T> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-schema-reads-"));
  try {
    for (const [file, content] of Object.entries({ ...project, ...files })) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), content);
    }
    const projectConfig = getProjectConfig(root);
    const datasource = new Datasource(projectConfig, root);
    return await use({ rootDirectoryPath: root, projectConfig, datasource, options: {} });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const lint = (files: Record<string, string>) =>
  withProject(files, async (deps) => {
    const { errors, warnings } = await lintProject(deps, { json: true });
    const plain = (list: any[] = []) =>
      list.map(({ path: at, message }) => [at.join("."), message] as const);
    return { errors: plain(errors), warnings: plain(warnings) };
  });

const working = form(
  `total:
  type: integer
  minimum:
    variable: minimumOrderTotal
deposit:
  type: integer
  maximum:
    attribute: limits.deposit
    ifMissing: skip
status:
  type: string
  enum:
    attribute: statuses
    ifMissing:
      value: [open]
country:
  type: string
  enum: [nl, us]
  annotations:
    default:
      attribute: country
ship:
  type: string
  enum:
    variable: countries
kind:
  type: string
  enum:
    lookup:
      variable: kinds
    key:
      input: country
  optionSchema:
    type: object
    properties:
      icon:
        type: string
  annotations:
    options:
      passport:
        title: Passport
        icon: book
fee:
  type: integer
  maximum:
    lookup:
      table:
        nl: 10
        us: 20
    key:
      attribute: country`,
  `
mutations:
  - key: gift
    conditions:
      - input: status
        operator: equals
        value: open
    mutate:
      properties.fee.maximum: 5
      properties.fee.messages:
        maximum: At most {maximum}

issues:
  - key: low
    conditions:
      - input: total
        operator: lessThan
        value: 1
    path: total
    params:
      least:
        variable: minimumOrderTotal
    message: At least {least}
`,
);

describe("lint of values a schema reads", () => {
  it("takes limits, lists, defaults and params from variables, attributes and tables", async () => {
    expect(await lint(working)).toEqual({ errors: [], warnings: [] });
  });

  it.each([
    [
      "maximum:\n    attribute: depositLimt",
      "maximum.attribute",
      'No attribute is called "depositLimt"',
    ],
    ["maximum:\n    variable: nothing", "maximum.variable", 'nothing"'],
    ["maximum:\n    attribute: country", "maximum", 'attribute "country" is not a number'],
    ["maximum: {}", "maximum", "Read one thing"],
    ["maximum:\n    input: other", "maximum", 'Unknown key "input"'],
    [
      "maximum:\n    attribute: depositLimit\n    variable: minimumOrderTotal",
      "maximum",
      "Read one thing",
    ],
    [
      "maximum:\n    attribute: depositLimit\n    path: a",
      "maximum.path",
      "`path` goes with a `variable`",
    ],
    [
      "maximum:\n    attribute: depositLimit\n    ifMissing: warn",
      "maximum.ifMissing",
      "`fail`, `skip`",
    ],
    [
      "maximum:\n    attribute: depositLimit\n    ifMissing:\n      value: ten",
      "maximum.ifMissing.value",
      "is not a number",
    ],
    ["multipleOf:\n    attribute: depositLimit", "multipleOf", "expected number"],
    ["minLength:\n    attribute: depositLimit", "minLength", "judges no value of this field"],
    ["maximum:\n    lookup:\n      variable: kinds", "maximum.key", "needs the `key`"],
    [
      "maximum:\n    attribute: depositLimit\n    key:\n      input: other",
      "maximum.key",
      "goes with a `lookup`",
    ],
    [
      "maximum:\n    lookup:\n      variable: countries\n    key:\n      input: other",
      "maximum.lookup",
      "is not an object",
    ],
    [
      "maximum:\n    lookup:\n      table:\n        a: 1\n    key:\n      input: nope",
      "maximum.key.input",
      "names no field beside this one, whose fields are amount, other",
    ],
    [
      "maximum:\n    lookup:\n      table:\n        a: 1\n    key:\n      input: other",
      "maximum.lookup.table",
      'no entry for "b"',
    ],
    [
      "maximum:\n    lookup:\n      table:\n        a: 1\n        b: two\n    key:\n      input: other",
      "maximum.lookup.table.b",
      "This entry is not a number",
    ],
    [
      "annotations:\n    default:\n      attribute: country",
      "annotations.default",
      'attribute "country" is string',
    ],
  ])("refuses %j", async (rule, at, message) => {
    const { errors } = await lint(
      form(`amount:\n  type: integer\n  ${rule}\nother:\n  type: string\n  enum: [a, b]`),
    );
    expect(errors).toEqual([[`properties.amount.${at}`, expect.stringContaining(message)]]);
  });

  it("looks up by a field beside a variant, and never by another variant's", async () => {
    const variants = (key: string) => ({
      "schemas/payment.yml": `description: A payment
type: object
properties:
  currency:
    type: string
    enum: [eur, sek]
oneOf:
  - type: object
    properties:
      method:
        const: card
      cardType:
        type: string
        enum: [eur, sek]
  - type: object
    properties:
      method:
        const: bank
      amount:
        type: integer
        maximum:
          lookup:
            table:
              eur: 10
              sek: 100
          key:
            input: ${key}
`,
    });
    expect((await lint(variants("currency"))).errors).toEqual([]);
    expect((await lint(variants("cardType"))).errors).toEqual([
      [
        "oneOf.1.properties.amount.maximum.key.input",
        expect.stringContaining(
          "names no field beside this one, whose fields are currency, method, amount",
        ),
      ],
    ]);
  });

  it("refuses a fraction for a count, a list of other values, and a lookup with no object around it", async () => {
    const { errors } = await lint({
      ...form(
        `name:\n  type: string\n  maxLength:\n    attribute: rate\nsize:\n  type: integer\n  enum:\n    attribute: statuses`,
      ),
      "schemas/code.yml":
        "description: A code\ntype: string\nenum:\n  lookup:\n    variable: kinds\n  key:\n    input: country\n",
    });
    expect(errors).toEqual([
      ["enum.key.input", expect.stringContaining("there is none in this file")],
      ["properties.name.maxLength", expect.stringContaining("can hold a fraction")],
      ["properties.size.enum", expect.stringContaining("is a list of string values")],
    ]);
  });

  it("checks what a mutation writes, under the mutation", async () => {
    const { errors } = await lint(
      form(
        `total:\n  type: integer\n  maximum: 5`,
        `
mutations:
  - key: market
    conditions:
      - attribute: country
        operator: equals
        value: nl
    mutate:
      properties.total.maximum:
        attribute: country
`,
      ),
    );
    expect(errors).toEqual([
      [
        "mutations.0",
        'With mutation "market": attribute "country" is not a number, and `maximum` takes one. (at properties.total.maximum)',
      ],
    ]);
  });

  it("keeps a variable from using a schema whose limits are read, which is not the same for everyone", async () => {
    const { errors } = await lint({
      "schemas/amount.yml":
        "description: An amount\ntype: integer\nmaximum:\n  attribute: depositLimit\n",
      "variables/price.yml": "description: A price\nschema: amount\ndefaultValue: 5\n",
    });
    expect(errors).toEqual([
      ["schema", expect.stringContaining("varies by environment or under conditions")],
    ]);
  });
});

describe("a mutation that reaches a read", () => {
  const change = (mutate: string) =>
    lint(
      form(
        `total:
  type: integer
  minimum:
    variable: minimumOrderTotal
  annotations:
    default:
      variable: minimumOrderTotal`,
        `
mutations:
  - key: market
    conditions:
      - attribute: country
        operator: equals
        value: nl
    mutate:
      ${mutate}
`,
      ),
    );

  it.each([
    ["properties.total.minimum.ifMissing: skip", "properties.total.minimum"],
    [
      "properties.total.annotations.default.variable: countries",
      "properties.total.annotations.default",
    ],
  ])("cannot change a part of it: %s", async (mutate, read) => {
    expect((await change(mutate)).errors).toEqual([
      [
        `mutations.0.mutate.${mutate.split(":")[0]}`,
        `\`${read}\` reads its value, and a mutation writes a read whole. Set \`${read}\` to the source it reads instead.`,
      ],
    ]);
  });

  it.each([
    "properties.total.minimum: { attribute: depositLimit }",
    "properties.total.minimum: 5",
    "properties.total.annotations: { title: Total, default: { attribute: depositLimit } }",
  ])("can write it whole: %s", async (mutate) => {
    expect(await change(mutate)).toEqual({ errors: [], warnings: [] });
  });

  it("finds what is wrong with a default in annotations written whole", async () => {
    const { errors } = await change(
      "properties.total.annotations: { default: { variable: gone } }",
    );
    expect(errors).toEqual([["mutations.0", expect.stringContaining("gone")]]);
  });
});

describe("what reads bring along", () => {
  const datafileOf = (files: Record<string, string>) =>
    withProject(files, (deps) =>
      getCustomDatafile({ ...deps, includeSchemas: ["*"] }),
    ) as Promise<any>;

  it("delivers the variables a schema reads, and its hash covers them", async () => {
    const datafile = await datafileOf(working);
    expect(Object.keys(datafile.variables).sort()).toEqual([
      "countries",
      "kinds",
      "minimumOrderTotal",
    ]);
    expect(datafile.schemas.form.mutations[0].operations[0]).toEqual({
      op: "set",
      path: ["properties", "fee", "maximum"],
      value: 5,
    });

    const changed = await datafileOf({
      ...working,
      "variables/kinds.yml": project["variables/kinds.yml"].replace("license", "greenCard"),
    });
    expect(changed.schemas.form.hash).not.toBe(datafile.schemas.form.hash);
  });

  it("writes a path into a variable in parts, wherever a schema reads one", async () => {
    const limits = { variable: "limits", path: "deposit.max" };
    const compiled = { variable: "limits", path: ["deposit", "max"] };
    const datafile = await datafileOf({
      "variables/limits.yml": `description: Limits
type: object
properties:
  deposit:
    type: object
    properties:
      max:
        type: integer
  kinds:
    type: object
    additionalProperties:
      type: array
      items:
        type: string
defaultValue:
  deposit:
    max: 500
  kinds:
    nl: [passport]
`,
      "schemas/form.yml": JSON.stringify({
        description: "A form",
        tags: ["web"],
        type: "object",
        properties: {
          deposit: { type: "integer", maximum: limits, annotations: { default: limits } },
          country: { type: "string" },
          kind: {
            type: "string",
            enum: { lookup: { variable: "limits", path: "kinds" }, key: { input: "country" } },
          },
          fee: { type: "integer" },
        },
        mutations: [
          {
            key: "m",
            conditions: [{ input: "country", operator: "equals", value: "nl" }],
            mutate: {
              "properties.fee.maximum": limits,
              "properties.fee.annotations": { title: "Fee", default: limits },
              "properties.tip": { type: "integer", maximum: limits },
            },
          },
        ],
        issues: [
          {
            key: "i",
            conditions: [{ input: "fee", operator: "greaterThan", valueFrom: limits }],
            params: { max: limits },
            message: "At most {max}",
          },
        ],
      }),
    });
    const { properties, mutations, issues } = datafile.schemas.form;

    expect(properties.deposit).toMatchObject({
      maximum: compiled,
      annotations: { default: compiled },
    });
    expect(properties.kind.enum.lookup).toEqual({ variable: "limits", path: ["kinds"] });
    expect(mutations[0].operations.map(({ value }: any) => value)).toEqual([
      compiled,
      { title: "Fee", default: compiled },
      expect.objectContaining({ maximum: compiled }),
    ]);
    expect(issues[0].params).toEqual({ max: compiled });

    const f = createFeaturevisor({ datafile, logLevel: "fatal" });
    const s = createSchemas(f);
    expect(s.get("form").withInput({ country: "nl" }).field("fee").annotations).toEqual({
      title: "Fee",
      default: 500,
    });
    const codes = (value: object) =>
      (s.validate("form", value).issues || []).map(({ code, path: at }) => [code, at.join(".")]);
    expect(codes({ deposit: 500, country: "nl", kind: "passport", fee: 500, tip: 1 })).toEqual([]);
    expect(codes({ deposit: 501, country: "nl", kind: "idCard", fee: 501, tip: 501 })).toEqual([
      ["maximum", "deposit"],
      ["enum", "kind"],
      ["maximum", "fee"],
      ["maximum", "tip"],
    ]);
  });

  it("counts them as used by the schema", async () => {
    const usage = await withProject(working, (deps) => findAllUsageInSchemas(deps));
    expect([...usage.form.attributes].sort()).toEqual(["country", "limits", "statuses"]);
    expect([...usage.form.variables].sort()).toEqual(["countries", "kinds", "minimumOrderTotal"]);
  });

  it("needs a release that reads them", () => {
    const found = findEngineConstructs("schema", {
      type: "object",
      properties: {
        total: { type: "integer", minimum: { variable: "a" }, maximum: { attribute: "b" } },
        kind: { type: "string", enum: { lookup: { table: {} }, key: { input: "total" } } },
      },
    });
    expect(found.map(({ construct, path: at }) => [construct, at.join(".")])).toEqual([
      ["schema.readVariable", "properties.total.minimum"],
      ["schema.readAttribute", "properties.total.maximum"],
      ["schema.lookup", "properties.kind.enum"],
    ]);
  });

  it("types a field by every value its list can hold", async () => {
    const schemas = await withProject(working, async (deps) => {
      const out = path.join(deps.rootDirectoryPath, "src");
      fs.mkdirSync(out);
      jest.spyOn(console, "log").mockImplementation(() => undefined);
      await generateTypeScriptCodeForProject(deps, out, {} as never);
      jest.restoreAllMocks();
      return fs.readFileSync(path.join(out, "schemas.ts"), "utf8");
    });
    expect(schemas).toContain('status?: "open" | "closed"');
    expect(schemas).toContain('ship?: "nl" | "de" | "us"');
    // Its list waits for a country, which is optional, so a value could be any text.
    expect(schemas).toContain("kind?: string");
    expect(schemas).toContain("total?: number");
  });
});

describe("diff of values a schema reads", () => {
  const limit = (maximum: unknown) => ({ type: "integer", maximum });

  it.each([
    [5, { variable: "a" }, ['maximum changed from 5 to variable "a"']],
    [{ variable: "a" }, 5, ['maximum changed from variable "a" to 5']],
    [{ variable: "a" }, { attribute: "b" }, ['maximum changed from variable "a" to attribute "b"']],
    [{ variable: "a" }, undefined, ['maximum variable "a" removed']],
    [undefined, { variable: "a" }, []],
    [{ variable: "a" }, { variable: "a" }, []],
    [
      { variable: "a" },
      { variable: "a", ifMissing: "skip" },
      ['maximum is skipped when variable "a" is missing'],
    ],
    [{ variable: "a", ifMissing: "skip" }, { variable: "a" }, []],
    [
      { variable: "a" },
      { variable: "a", ifMissing: { value: 9 } },
      ['maximum uses 9 when variable "a" is missing'],
    ],
  ])("from %j to %j", (before, after, reasons) => {
    expect(describeSchemaWidening(limit(before), limit(after))).toEqual(reasons);
  });

  it("names a list that is read", () => {
    const list = (values: unknown) => ({ type: "string", enum: values });
    expect(describeSchemaWidening(list(["a"]), list({ attribute: "b" }))).toEqual([
      'enum changed from a list of 1 to attribute "b"',
    ]);
  });
});
