import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { getProjectConfig } from "../config/projectConfig";
import { Datasource } from "../datasource";
import { lintProject } from "./lintProject";

/** Lints a project of schemas, by key, and returns what it says of each, as `<path> <message>`. */
async function lint(schemas: Record<string, string>, others: Record<string, string> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-schema-rules-"));
  const files: Record<string, string> = {
    "featurevisor.config.js": 'module.exports = { tags: ["web"], conditionExpressions: true };',
    "attributes/country.yml": "description: Country\ntype: string\n",
    ...others,
    ...Object.fromEntries(
      Object.entries(schemas).map(([key, text]) => [
        `schemas/${key}.yml`,
        `description: ${key}\n${text}`,
      ]),
    ),
  };
  try {
    for (const [file, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), content);
    }
    const projectConfig = getProjectConfig(root);
    const datasource = new Datasource(projectConfig, root);
    const result = await lintProject(
      { rootDirectoryPath: root, projectConfig, datasource, options: {} } as never,
      { json: true },
    );
    const told = (findings: { path: unknown[]; message: string; code?: string }[] = []) =>
      findings.map(({ path: at, message }) => `${at.join(".") || "root"}: ${message}`);
    return {
      errors: told(result.errors as never),
      warnings: told(result.warnings as never),
      codes: Array.from(
        new Set(((result.warnings || []) as { code: string }[]).map(({ code }) => code)),
      ),
    };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const clean = { errors: [], warnings: [], codes: [] };

describe("schema rules that do nothing", () => {
  it("warns of a keyword beside a reference, once for the node, naming the schema", async () => {
    const result = await lint({
      email: "type: string\nminLength: 3\n",
      form: `type: object
properties:
  own:
    schema: email
    type: string
    minLength: 1
    messages:
      minLength: Too short
    annotations:
      title: Email
    excluded: false
  plain:
    schema: email
`,
    });
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([
      "properties.own.type: `type` and `minLength` beside `schema` do nothing, since the rules are those of schema `email`.",
    ]);
    expect(result.codes).toEqual(["rule_without_effect"]);
  });

  it("warns of a rule beside a type it does not go with, at any depth and once for each", async () => {
    const result = await lint({
      a: `type: object
properties:
  age:
    type: integer
    minLength: 3
    pattern: ^a
  name:
    type: string
    minimum: 3
    items:
      type: string
  rows:
    type: array
    items:
      type: boolean
      uniqueItems: true
mutations:
  - key: dutch
    conditions: country == 'nl'
    mutate:
      properties.age.maxLength: 4
`,
    });
    expect(result.errors).toEqual([]);
    expect(result.codes).toEqual(["rule_without_effect"]);
    expect(result.warnings).toEqual([
      "properties.age.minLength: `minLength` goes with `type: string`, so it does nothing here.",
      "properties.age.pattern: `pattern` goes with `type: string`, so it does nothing here.",
      "properties.name.minimum: `minimum` goes with `type: integer` or `type: number`, so it does nothing here.",
      "properties.name.items: `items` goes with `type: array`, so it does nothing here.",
      "properties.rows.items.uniqueItems: `uniqueItems` goes with `type: array`, so it does nothing here.",
      'mutations.0: With mutation "dutch": `maxLength` goes with `type: string`, so it does nothing here. (at properties.age.maxLength)',
    ]);
  });

  it("warns of a rule that does nothing in a vocabulary", async () => {
    const { errors, warnings } = await lint({
      words: `type: object
properties:
  help:
    type: string
`,
      a: `annotationsSchema:
  schema: words
  additionalProperties: true
type: object
properties:
  size:
    type: string
    enum: [s, m]
    optionSchema:
      type: object
      properties:
        order:
          type: integer
          minLength: 2
`,
    });
    expect(errors).toEqual([]);
    expect(warnings).toEqual([
      "properties.size.optionSchema.properties.order.minLength: `minLength` goes with `type: string`, so it does nothing here.",
      "annotationsSchema.additionalProperties: `additionalProperties` beside `schema` does nothing, since the rules are those of schema `words`.",
    ]);
  });

  it("says nothing of what is about the file, beside a reference at its root", async () => {
    const { errors, warnings } = await lint({
      email: "type: string\n",
      alias: `tags: [web]
schema: email
annotations:
  title: Mail
`,
    });
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it("warns of an enum beside a const, and of what is listed twice", async () => {
    const { errors, warnings } = await lint({
      a: `type: object
properties:
  kind:
    type: string
    const: b
    enum: [b, c]
  size:
    type: string
    enum: [s, m, s]
required: [kind, size, kind]
`,
    });
    expect(errors).toEqual([]);
    expect(warnings).toEqual([
      "required.2: `kind` is listed twice.",
      "properties.kind.enum: `const` allows one value, so `enum` beside it does nothing.",
      "properties.size.enum.2: `s` is listed twice.",
    ]);
  });

  it("warns when a mutation words an issue that an enclosing object words already", async () => {
    const { errors, warnings } = await lint({
      a: `type: object
properties:
  seats:
    type: integer
    maximum: 10
messages:
  seats:
    maximum: At most {maximum} seats
mutations:
  - key: dutch
    conditions: country == 'nl'
    mutate:
      properties.seats.messages:
        maximum: No more than {maximum} in the Netherlands
`,
    });
    expect(errors).toEqual([]);
    expect(warnings).toEqual([
      'mutations.0: With mutation "dutch": An enclosing object\'s messages already word "maximum" for this field, and the outermost wins, so this one never shows. (at properties.seats.messages.maximum)',
    ]);
  });

  it("warns of dependentRequired keyed by a box, which form data reads as false when unticked", async () => {
    const result = await lint({
      yesNo: `type: boolean
`,
      a: `type: object
properties:
  accessibility:
    type: object
    properties:
      wheelchair:
        type: boolean
      interpreter:
        type: boolean
      interpreterLanguage:
        type: string
      hearingLoop:
        schema: yesNo
      room:
        type: string
      note:
        oneOf:
          - type: boolean
          - const: null
      consent:
        const: true
      callBack:
        enum:
          - true
          - false
    dependentRequired:
      interpreter:
        - interpreterLanguage
      room:
        - wheelchair
      note:
        - room
      consent:
        - room
      callBack:
        - room
mutations:
  - key: dutch
    conditions: country == 'nl'
    mutate:
      properties.accessibility.dependentRequired.hearingLoop:
        - room
`,
    });
    expect(result.errors).toEqual([]);
    expect(result.codes).toEqual(["dependent_required_boolean"]);
    expect(result.warnings).toEqual([
      "properties.accessibility.dependentRequired.interpreter: `interpreter` is a box, and form data reads one left unticked as `false`, which is a value, so `dependentRequired` asks every form posted for `interpreterLanguage`. Require it in a mutation whose conditions are `input('interpreter') == true` instead.",
      "properties.accessibility.dependentRequired.note: `note` is a box, and form data reads one left unticked as `false`, which is a value, so `dependentRequired` asks every form posted for `room`. Require it in a mutation whose conditions are `input('note') == true` instead.",
      "properties.accessibility.dependentRequired.consent: `consent` is a box, and form data reads one left unticked as `false`, which is a value, so `dependentRequired` asks every form posted for `room`. Require it in a mutation whose conditions are `input('consent') == true` instead.",
      "mutations.0: With mutation \"dutch\": `hearingLoop` is a box, and form data reads one left unticked as `false`, which is a value, so `dependentRequired` asks every form posted for `room`. Require it in a mutation whose conditions are `input('hearingLoop') == true` instead. (at properties.accessibility.dependentRequired.hearingLoop)",
    ]);
  });
});

describe("rules beside a `oneOf`, which judges a value by its branch alone", () => {
  const nullableText = "oneOf:\n  - type: string\n  - const: null\n";

  it("warns of them once for the node, saying where they go", async () => {
    const result = await lint({
      code: `type: string\nminLength: 2\nmaxLength: 4\n${nullableText}`,
      method: `type: object
oneOf:
  - type: object
    properties: { kind: { type: string, const: card } }
    required: [kind]
  - type: object
    properties: { kind: { type: string, const: bank } }
    required: [kind]
enum: [{ kind: card }]
`,
    });
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([
      "type: `type`, `minLength` and `maxLength` beside `oneOf` do nothing, since a value is judged by the branch it matches. Move them into the branches they are meant for, or remove them.",
      "enum: `enum` beside `oneOf` does nothing, since a value is judged by the branch it matches. Move it into the branches it is meant for, or remove it.",
    ]);
    expect(result.codes).toEqual(["rule_without_effect"]);
  });

  it("says nothing of a `type` every branch is of", async () => {
    expect(
      await lint({
        size: "type: number\noneOf:\n  - const: 1\n  - const: 2.5\n",
        word: "type: string\noneOf:\n  - enum: [a, b]\n  - type: string\n    minLength: 3\n",
      }),
    ).toEqual(clean);
  });

  it("warns of them in variables, global and of a feature, without failing", async () => {
    const result = await lint(
      {},
      {
        "variables/code.yml": `description: Code
tags: [web]
maxLength: 4
oneOf:
  - type: string
  - const: null
defaultValue: abcdef
`,
        "features/checkout.yml": `description: Checkout
tags: [web]
bucketBy: userId
variablesSchema:
  code:
    maxLength: 4
    oneOf:
      - type: string
      - const: null
    defaultValue: abcdef
rules: []
`,
        "attributes/userId.yml": "description: User\ntype: string\n",
      },
    );
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([
      expect.stringMatching(/^variablesSchema\.code\.maxLength: `maxLength` beside `oneOf`/),
      expect.stringMatching(/^maxLength: `maxLength` beside `oneOf`/),
    ]);
  });
});

describe("schemas that nothing passes", () => {
  it("fails branches of a oneOf that take the same values", async () => {
    const { errors } = await lint({
      a: `type: object
properties:
  same:
    oneOf:
      - type: string
        description: One
      - type: string
        annotations:
          title: Two
  numbers:
    oneOf:
      - type: integer
      - type: number
  apart:
    oneOf:
      - type: string
        minLength: 2
      - type: string
        pattern: ^a$
      - type: integer
        minimum: 5
`,
    });
    expect(errors).toEqual([
      "properties.same.oneOf.1: This branch takes the same values as branch 1. `oneOf` takes a value that matches exactly one branch, so neither ever passes.",
      "properties.numbers.oneOf.1: This branch takes every number, and another takes integers, so an integer matches both. `oneOf` takes a value that matches exactly one branch. Use `type: number` alone.",
    ]);
  });

  it("fails a schema that asks for itself without end, and none that can stop", async () => {
    const { errors } = await lint({
      person: `type: object
properties:
  spouse:
    schema: person
required: [spouse]
`,
      rows: `type: array
minItems: 1
items:
  type: object
  properties:
    next:
      schema: link
  required: [next]
`,
      link: `type: object
properties:
  rows:
    schema: rows
required: [rows]
`,
    });
    expect(errors).toEqual([
      'properties.rows: Nothing passes this: each value must hold another of schema "link", and so on without end. Leave it out of `required`, or let its list be empty.',
      'properties.spouse: Nothing passes this: each value must hold another of schema "person", and so on without end. Leave it out of `required`, or let its list be empty.',
      'items.properties.next: Nothing passes this: each value must hold another of schema "rows", and so on without end. Leave it out of `required`, or let its list be empty.',
    ]);

    expect(
      await lint({
        tree: `type: object
properties:
  children:
    type: array
    items:
      schema: tree
  parent:
    oneOf:
      - schema: tree
      - const: null
  other:
    schema: tree
required: [children, parent]
`,
      }),
    ).toEqual(clean);
  });

  it("fails a list of choices a mutation empties, and allows one that two would empty between them", async () => {
    const choices = (second: string) => `type: object
properties:
  size:
    type: string
    enum: [s, m]
mutations:
  - key: noSmall
    conditions: country == 'nl'
    mutate:
      properties.size.enum:removeValue: s
  - key: other
    conditions: country == 'de'
    mutate:
      ${second}
`;
    expect(await lint({ a: choices("properties.size.enum:removeValue: m") })).toEqual(clean);
    expect((await lint({ a: choices("properties.size.enum: []") })).errors).toEqual([
      'mutations.1: With mutation "other", the schema fails: `enum` lists no value, so nothing passes. (at properties.size.enum)',
    ]);
  });

  it("fails a choice that trimming leaves nothing to match", async () => {
    const { errors } = await lint({
      a: `type: object
properties:
  size:
    type: string
    trim: true
    enum: [s, "m "]
`,
    });
    expect(errors).toEqual([
      'properties.size.enum.1: `trim` reads text without the white space around it, so "m " never matches. Write it without.',
    ]);
  });
});

it("reports a rule's error once, however deep its field is", async () => {
  const field = (indent: string) =>
    [
      "size:",
      "  type: string",
      "  enum: [s, 2]",
      "slug:",
      "  type: string",
      "  pattern: ^[a-z\\_]+$",
      "count:",
      "  type: integer",
      "  minimum: 5",
      "  maximum: 2",
      "tags:",
      "  type: array",
      "  items:",
      "    type: string",
      "  minItems: 5",
      "  maxItems: 2",
    ]
      .map((line) => indent + line)
      .join("\n");
  const { errors } = await lint({
    a: `type: object\nproperties:\n${field("  ")}\n  box:\n    type: object\n    properties:\n${field("      ")}\n`,
  });
  const messages = [
    'size.enum.1: Enum value at index 1 (2) does not match type "string". All enum values must be of the same type as `type`.',
    'slug.pattern: `pattern` "^[a-z\\_]+$" compiles only without the u flag, which schemas read patterns with. Write it as "^[a-z_]+$".',
    'count.minimum: When `type` is "integer", `minimum` (5) must be less than or equal to `maximum` (2).',
    'tags.minItems: When `type` is "array", `minItems` (5) must be less than or equal to `maxItems` (2).',
  ];
  expect([...errors].sort()).toEqual(
    [
      ...messages.map((message) => `properties.${message}`),
      ...messages.map((message) => `properties.box.properties.${message}`),
    ].sort(),
  );
});

it("says what to write when a mutation's path reaches nothing", async () => {
  const { errors } = await lint({
    a: `type: object
properties:
  size:
    oneOf:
      - type: string
      - const: null
mutations:
  - key: one
    conditions: country == 'nl'
    mutate:
      properties.size.oneOf.0.minLength: 2
  - key: two
    conditions: country == 'de'
    mutate:
      required:appendUnique: size
  - key: three
    conditions: country == 'be'
    mutate:
      properties.sizes.oneOf[0].minLength: 2
`,
  });
  expect(errors.map((error) => error.split("is not there. ")[1].split(" A mutation")[0])).toEqual([
    "An item of a list is named by its index in brackets, such as `properties.size.oneOf[0]`.",
    "Write `required: []` there first, for the mutation to add to.",
    'Did you mean "size"?',
  ]);
});
