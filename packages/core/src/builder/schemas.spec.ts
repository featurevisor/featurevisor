import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import type { DatafileContent, ParsedFeature, Schema } from "@featurevisor/types";
import { parsers } from "@featurevisor/parsers";
import { createFeaturevisor } from "@featurevisor/sdk";
import { createSchemas } from "@featurevisor/schemas";

import type { ProjectConfig } from "../config";
import { getProjectConfig } from "../config/projectConfig";
import { Datasource } from "../datasource";
import { getTargetSchemaKeys, targetIncludesSchema } from "../targeting";
import { buildDatafile, getCustomDatafile } from "./buildDatafile";
import { generateHashForDatafile, generateHashFromString } from "./hashes";
import { getKeyOrder } from "../formatter/layout";
import {
  buildSchemasSection,
  resolveSchemaEnvironment,
  settleSchema,
  toDatafileSchema,
  variesByEnvironment,
} from "./schemas";

const schemas: Record<string, Schema> = {
  signUp: {
    description: "A sign up form",
    tags: ["web", "mobile"],
    type: "object",
    properties: {
      email: { type: "string", description: "Their email" },
      address: { schema: "address" },
    },
    required: ["email"],
    messages: { email: { required: "Tell us your email address" } },
  },
  address: {
    description: "An address",
    type: "object",
    properties: { city: { type: "string", minLength: 1 } },
  },
  coupon: {
    description: "A coupon",
    tags: ["web"],
    type: "string",
    pattern: "^[A-Z0-9]{8}$",
    annotations: { title: "Coupon code" },
  },
  legacyAddress: { description: "Old", tags: ["web"], type: "object" },
};
const keys = Object.keys(schemas);

describe("which schemas a target delivers", () => {
  test.each([
    [{}, []],
    [{ tag: "web" }, ["signUp", "address", "coupon", "legacyAddress"]],
    [{ tag: "mobile" }, ["signUp", "address"]],
    [{ tags: { and: ["web", "mobile"] } }, ["signUp", "address"]],
    [{ tag: "mobile", includeSchemas: ["coupon"] }, ["signUp", "address", "coupon"]],
    [{ includeSchemas: ["coupon"] }, ["coupon"]],
    [{ tag: "web", excludeSchemas: ["legacyAddress"] }, ["signUp", "address", "coupon"]],
    [
      { includeSchemas: "*" as const, excludeSchemas: ["coupon"] },
      keys.filter((k) => k !== "coupon"),
    ],
  ])("%j delivers %j", (target, expected) => {
    expect(getTargetSchemaKeys(target, keys, schemas)).toEqual(expected);
  });

  test("references come along, even excluded ones", () => {
    const target = { includeSchemas: ["signUp"], excludeSchemas: ["address"] };

    expect(targetIncludesSchema(target, "address", schemas.address)).toBe(false);
    expect(getTargetSchemaKeys(target, keys, schemas)).toEqual(["signUp", "address"]);
  });

  test("patterns select by key", () => {
    expect(getTargetSchemaKeys({ includeSchemas: ["sign*"] }, keys, schemas)).toEqual([
      "signUp",
      "address",
    ]);
  });
});

describe("the schemas section", () => {
  test("keeps rules, references and messages, without maintainer fields", () => {
    expect(toDatafileSchema(schemas.signUp)).toEqual({
      type: "object",
      properties: { email: { type: "string" }, address: { schema: "address" } },
      required: ["email"],
      messages: { email: { required: "Tell us your email address" } },
    });
  });

  test("carries annotations as written, never the vocabularies, and leaves annotations out when asked, all but readOnly and order", () => {
    const annotated: Schema = {
      description: "A plan",
      annotationsSchema: { schema: "formAnnotations" },
      optionSchema: { type: "object", properties: { tone: { type: "string" } } },
      type: "object",
      properties: {
        plan: {
          type: "string",
          enum: ["free", "pro"],
          description: "Which plan",
          annotations: {
            title: "Plan",
            options: { free: { title: "Free", description: "kept, as a value" } },
          },
        },
        tier: {
          oneOf: [
            { const: 1, annotations: { title: "One" } },
            { const: 2, annotations: { title: "Two" } },
          ],
        },
      },
      annotations: { title: "Choose a plan", order: ["tier", "plan"] },
    };

    expect(toDatafileSchema(annotated)).toEqual({
      type: "object",
      properties: {
        plan: {
          type: "string",
          enum: ["free", "pro"],
          annotations: {
            title: "Plan",
            options: { free: { title: "Free", description: "kept, as a value" } },
          },
        },
        tier: {
          oneOf: [
            { const: 1, annotations: { title: "One" } },
            { const: 2, annotations: { title: "Two" } },
          ],
        },
      },
      annotations: { title: "Choose a plan", order: ["tier", "plan"] },
    });
    expect(toDatafileSchema(annotated, { annotations: false })).toEqual({
      type: "object",
      properties: {
        plan: { type: "string", enum: ["free", "pro"], annotations: {} },
        tier: {
          oneOf: [
            { const: 1, annotations: {} },
            { const: 2, annotations: {} },
          ],
        },
      },
      annotations: { order: ["tier", "plan"] },
    });

    // A change of wording changes the hash, so datafile_set names the schema.
    const before = buildSchemasSection(["plan"], { plan: annotated });
    const reworded = buildSchemasSection(["plan"], {
      plan: { ...annotated, annotations: { title: "Pick a plan", order: ["tier", "plan"] } },
    });
    expect(reworded.plan.hash).not.toBe(before.plan.hash);
    expect(buildSchemasSection(["plan"], { plan: annotated }, { annotations: false }).plan).toEqual(
      { hash: expect.any(String), ...toDatafileSchema(annotated, { annotations: false }) },
    );
  });

  test("leaves a field's own vocabulary out at every depth", () => {
    const nested: Schema = {
      type: "object",
      properties: {
        plan: {
          type: "string",
          enum: ["free", "pro"],
          optionSchema: { type: "object", properties: { price: { type: "number" } } },
          annotations: { options: { free: { title: "Free", price: 0 } } },
        },
        items: {
          type: "array",
          items: {
            type: "object",
            optionSchema: { type: "object", properties: { inStock: { type: "boolean" } } },
            properties: { size: { type: "string", enum: ["s", "m"] } },
          },
        },
      },
    };

    expect(toDatafileSchema(nested)).toEqual({
      type: "object",
      properties: {
        plan: {
          type: "string",
          enum: ["free", "pro"],
          annotations: { options: { free: { title: "Free", price: 0 } } },
        },
        items: {
          type: "array",
          items: { type: "object", properties: { size: { type: "string", enum: ["s", "m"] } } },
        },
      },
    });
  });

  test("a hash covers every schema an entry references", () => {
    const before = buildSchemasSection(["signUp", "address", "coupon"], schemas);
    const changed = {
      ...schemas,
      address: { ...schemas.address, properties: { city: { type: "string" as const } } },
    };
    const after = buildSchemasSection(["signUp", "address", "coupon"], changed);

    expect(after.address.hash).not.toBe(before.address.hash);
    expect(after.signUp.hash).not.toBe(before.signUp.hash);
    expect(after.coupon.hash).toBe(before.coupon.hash);
  });

  test("a description alone changes no hash", () => {
    const before = buildSchemasSection(["coupon"], schemas);
    const after = buildSchemasSection(["coupon"], {
      coupon: { ...schemas.coupon, description: "Printed on the receipt" },
    });

    expect(after.coupon.hash).toBe(before.coupon.hash);
  });

  test("the order keys are written in changes neither the datafile nor a hash", () => {
    // fmt reorders a schema file's keys, which must never change a datafile. This reverses
    // every map fmt orders, and nothing it leaves as written, as examples.spec.ts does.
    const reversed = (value: unknown, at: (string | number)[] = []): unknown => {
      if (Array.isArray(value)) return value.map((item, index) => reversed(item, [...at, index]));
      if (!value || typeof value !== "object") return value;
      const record = value as Record<string, unknown>;
      const order = getKeyOrder("schema", at, Object.keys(record));
      const keys = order ? [...order].reverse() : Object.keys(record);
      return Object.fromEntries(keys.map((key) => [key, reversed(record[key], [...at, key])]));
    };
    const form: Schema = {
      description: "A form",
      tags: ["web"],
      type: "object",
      properties: {
        plan: {
          type: "string",
          enum: ["free", "paid"],
          annotations: { title: "Plan" },
          messages: { enum: "Choose a plan" },
        },
        seats: { type: "integer", minimum: 1, maximum: 10 },
      },
      required: ["plan"],
      annotations: { title: "Sign up" },
      mutations: [
        {
          key: "paid",
          conditions: [{ input: "plan", operator: "equals", value: "paid" }] as never,
          mutate: { "properties.seats.maximum": 100 },
        },
      ],
      issues: [
        {
          key: "freeSeats",
          description: "Free plans have one seat",
          conditions: [{ input: "seats", operator: "greaterThan", value: 1 }] as never,
          path: "seats",
          message: "Free plans have one seat",
        },
      ],
    };
    const written = buildSchemasSection(["form"], { form });
    const reordered = buildSchemasSection(["form"], { form: reversed(form) as Schema });

    expect(JSON.stringify(reordered)).toBe(JSON.stringify(written));
    expect(Object.keys(written.form)).toEqual([
      "hash",
      "type",
      "properties",
      "required",
      "annotations",
      "mutations",
      "issues",
    ]);
    // An entry reaches the datafile without its description.
    expect(Object.keys((written.form.issues as unknown[])[0] as object)).toEqual([
      "key",
      "conditions",
      "path",
      "message",
    ]);
  });

  test("schemas that reference each other hash without looping", () => {
    const tree: Record<string, Schema> = {
      node: {
        type: "object",
        properties: { children: { type: "array", items: { schema: "node" } } },
      },
    };

    expect(buildSchemasSection(["node"], tree).node.hash).toEqual(expect.any(String));
  });
});

describe("datafiles", () => {
  function projectConfig(): ProjectConfig {
    const root = "/project";
    return {
      featuresDirectoryPath: path.join(root, "features-missing"),
      segmentsDirectoryPath: path.join(root, "segments-missing"),
      attributesDirectoryPath: path.join(root, "attributes-missing"),
      schemasDirectoryPath: path.join(root, "schemas"),
      targetsDirectoryPath: path.join(root, "targets-missing"),
      variablesDirectoryPath: path.join(root, "variables-missing"),
      testsDirectoryPath: path.join(root, "tests-missing"),
      stateDirectoryPath: path.join(root, ".featurevisor"),
      datafilesDirectoryPath: path.join(root, "datafiles"),
      datafileNamePattern: "featurevisor-%s.json",
      revisionFileName: "REVISION",
      catalogDirectoryPath: path.join(root, "catalog"),
      setsDirectoryPath: path.join(root, "sets"),
      environments: false,
      sets: false,
      namespaceCharacter: ".",
      tags: ["web", "mobile"],
      adapter: {},
      plugins: [],
      defaultBucketBy: "userId",
      parser: parsers.yml,
      prettyState: true,
      prettyDatafile: false,
      stringify: true,
      enforceCatchAllRule: false,
    } as unknown as ProjectConfig;
  }

  const datasource = {
    listSchemas: async () => keys,
    readSchema: async (key: string) => schemas[key],
    listFeatures: async () => [],
    readFeature: async () => ({}) as ParsedFeature,
    listSegments: async () => [],
    readSegment: async () => ({}),
    listAttributes: async () => [],
    listVariables: async () => [],
    readState: async () => ({ features: {} }),
  } as any;

  const build = (options: Record<string, unknown>) =>
    buildDatafile(
      projectConfig(),
      datasource,
      { revision: "1", environment: false, ...options },
      { features: {} },
    );

  test("a target without schema selectors keeps its datafile as it was", async () => {
    const datafile = await build({});

    expect("schemas" in datafile).toBe(false);
  });

  test("a tag target delivers its schemas, hashed", async () => {
    const datafile = await build({ tag: "mobile" });

    expect(Object.keys(datafile.schemas!)).toEqual(["signUp", "address"]);
    expect(datafile.schemas!.signUp.hash).toEqual(expect.any(String));
    expect(datafile.schemas!.signUp.messages).toEqual({
      email: { required: "Tell us your email address" },
    });
  });

  test("schemas count towards a revision from hashes", async () => {
    const without = await build({});
    const withSchemas = await build({ includeSchemas: ["coupon"] });

    expect(generateHashForDatafile(withSchemas)).not.toBe(generateHashForDatafile(without));
  });

  test("annotations are delivered by default, and includeAnnotations false leaves them out", async () => {
    expect((await build({ includeSchemas: ["coupon"] })).schemas!.coupon.annotations).toEqual({
      title: "Coupon code",
    });
    const backend = await build({ includeSchemas: ["coupon"], includeAnnotations: false });
    expect(backend.schemas!.coupon.annotations).toEqual({});
  });

  test("withSchemas false delivers none", async () => {
    const datafile = await build({ tag: "web", withSchemas: false });

    expect("schemas" in datafile).toBe(false);
  });
});

describe("a mutation that repoints a reference", () => {
  const repointed: Record<string, Schema> = {
    form: {
      tags: ["web"],
      type: "object",
      properties: { kind: { type: "string" }, address: { schema: "address" } },
      mutations: [
        {
          key: "rich",
          conditions: [{ input: "kind", operator: "equals", value: "rich" }] as never,
          mutate: { "properties.address.schema": "addressNext" },
        },
      ],
    },
    address: { type: "object", properties: { city: { type: "string" } } },
    addressNext: { type: "object", properties: { street: { type: "string" } } },
  };
  const repointedKeys = Object.keys(repointed);

  test("delivers the schema it points to", () => {
    expect(getTargetSchemaKeys({ tag: "web" }, repointedKeys, repointed)).toEqual([
      "form",
      "address",
      "addressNext",
    ]);
  });

  test("covers the schema it points to in the hash", () => {
    const before = buildSchemasSection(repointedKeys, repointed);
    const after = buildSchemasSection(repointedKeys, {
      ...repointed,
      addressNext: {
        type: "object",
        properties: { street: { type: "string", maxLength: 60 } },
      },
    });

    expect(after.form.hash).not.toBe(before.form.hash);
    expect(after.address.hash).toBe(before.address.hash);
  });

  test("delivers nothing for a reference a mutation that always applies replaces", () => {
    const replaced: Record<string, Schema> = {
      ...repointed,
      form: {
        tags: ["web"],
        type: "object",
        properties: { address: { schema: "address" } },
        mutations: [
          { key: "next", conditions: "*", mutate: { "properties.address.schema": "addressNext" } },
        ],
      },
    };
    const settled = Object.fromEntries(
      Object.entries(replaced).map(([key, schema]) => [key, settleSchema(schema)]),
    );

    // Settled, the mutation is the rule itself, and only the schema it points to comes along.
    expect(settled.form).toEqual({
      tags: ["web"],
      type: "object",
      properties: { address: { schema: "addressNext" } },
    });
    expect(getTargetSchemaKeys({ tag: "web" }, repointedKeys, settled)).toEqual([
      "form",
      "addressNext",
    ]);
    expect(toDatafileSchema(settled.form)).toEqual(toDatafileSchema(replaced.form));
  });
});

describe("a schema's hash and what its conditions read", () => {
  const files: Record<string, string> = {
    "featurevisor.config.js": `module.exports = ${JSON.stringify({ tags: ["web"] })};`,
    "attributes/userId.yml": "description: User\ntype: string\n",
    "attributes/plan.yml": "description: Plan\ntype: string\n",
    "attributes/country.yml": "description: Country\ntype: string\n",
    "segments/paying.yml":
      "description: Paying\nconditions:\n  attribute: plan\n  operator: equals\n  value: paid\n",
    "segments/dutch.yml":
      "description: Dutch\nconditions:\n  attribute: country\n  operator: equals\n  value: nl\n",
    "segments/payingDutch.yml":
      "description: Paying and Dutch\nconditions:\n  - paying\n  - dutch\n",
    "features/wideNames.yml":
      "description: Wide names\nbucketBy: userId\nrules:\n  - key: everyone\n    segments: '*'\n    percentage: 0\n",
    "variables/nameLimit.yml": "description: Name limit\ntype: integer\ndefaultValue: 40\n",
    "schemas/order.yml": [
      "description: An order",
      "tags: [web]",
      "type: object",
      "properties:",
      "  name:",
      "    type: string",
      "  quantity:",
      "    type: integer",
      "mutations:",
      "  - key: payingDutch",
      "    conditions: payingDutch",
      "    mutate:",
      "      properties.name.maxLength: 80",
      "  - key: wideNames",
      "    conditions:",
      "      feature: wideNames",
      "    mutate:",
      "      properties.name.maxLength: 120",
      "issues:",
      "  - key: tooMany",
      "    conditions:",
      "      - variable: nameLimit",
      "        operator: lessThan",
      "        value: 50",
      "      - input: quantity",
      "        operator: greaterThan",
      "        value: 9",
      "    path: quantity",
      "    message: Order fewer",
      "",
    ].join("\n"),
    "schemas/cart.yml":
      "description: A cart\ntags: [web]\ntype: object\nproperties:\n  order:\n    schema: order\n",
    "schemas/plain.yml":
      "description: Plain\ntags: [web]\ntype: object\nproperties:\n  code:\n    type: string\n    maxLength: 8\n",
    "targets/web.yml": "description: Web\ntag: web\n",
  };

  /** The web datafile, its revision from hashes, after the given files change. */
  async function build(changes: Record<string, string> = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-schema-hashes-"));
    try {
      for (const [file, content] of Object.entries({ ...files, ...changes })) {
        fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        fs.writeFileSync(path.join(root, file), content);
      }
      const projectConfig = getProjectConfig(root);
      return await getCustomDatafile({
        projectConfig,
        datasource: new Datasource(projectConfig, root),
        environment: false,
        tag: "web",
        revisionFromHash: true,
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }

  test.each([
    [
      "a segment it reads through another segment",
      "segments/dutch.yml",
      "description: Dutch\nconditions:\n  attribute: country\n  operator: equals\n  value: be\n",
    ],
    [
      "a feature whose flag it reads, rolled out",
      "features/wideNames.yml",
      "description: Wide names\nbucketBy: userId\nrules:\n  - key: everyone\n    segments: '*'\n    percentage: 100\n",
    ],
    [
      "a global variable it reads",
      "variables/nameLimit.yml",
      "description: Name limit\ntype: integer\ndefaultValue: 60\n",
    ],
  ])("follows %s, in the schema and in one that references it", async (_, file, content) => {
    const before = await build();
    const after = await build({ [file]: content });

    // Nothing else in the datafile reads it, so only the schemas' hashes carry the change to the revision.
    expect(Object.keys(after.features).filter((key) => key !== "wideNames")).toEqual([]);
    expect(after.schemas!.order.hash).not.toBe(before.schemas!.order.hash);
    expect(after.schemas!.cart.hash).not.toBe(before.schemas!.cart.hash);
    expect(after.schemas!.plain.hash).toBe(before.schemas!.plain.hash);
    expect(after.revision).not.toBe(before.revision);
  });

  test("a schema whose conditions read nothing keeps the hash of its schemas alone", async () => {
    const { plain } = (await build()).schemas!;
    const { hash, ...entry } = plain;

    expect(hash).toBe(
      generateHashFromString(JSON.stringify({ key: "plain", schemas: [["plain", entry]] })),
    );
  });
});

describe("what mutations write, as a datafile carries it", () => {
  const always = [{ input: "plan", operator: "exists" }] as never;

  test("only the nodes a mutation writes lose maintainer fields, never messages or annotation values", () => {
    const form: Schema = {
      type: "object",
      properties: { plan: { type: "string" }, notes: { type: "string" } },
      mutations: [
        {
          key: "detailed",
          conditions: always,
          mutate: {
            messages: { description: { maxLength: "Keep the description short" } },
            "properties.notes.annotations.default": { title: "Notes", description: "kept" },
            "properties.extra": { type: "string", description: "For maintainers" },
            properties: {
              description: { type: "string", promotable: true },
              plan: { type: "string" },
            },
          },
        },
      ],
    };

    expect((toDatafileSchema(form).mutations as any[])[0].operations).toEqual([
      {
        op: "set",
        path: ["messages"],
        value: { description: { maxLength: "Keep the description short" } },
      },
      {
        op: "set",
        path: ["properties", "notes", "annotations", "default"],
        value: { title: "Notes", description: "kept" },
      },
      { op: "set", path: ["properties", "extra"], value: { type: "string" } },
      {
        op: "set",
        path: ["properties"],
        value: { description: { type: "string" }, plan: { type: "string" } },
      },
    ]);
  });

  test("operations that write a key a datafile leaves out of a node are left out", () => {
    const form: Schema = {
      tags: ["web"],
      type: "object",
      properties: {
        displayName: {
          type: "string",
          mutations: [
            {
              key: "short",
              conditions: always,
              mutate: { description: "Short for now", maxLength: 3 },
            },
          ],
        },
        description: { type: "string" },
      },
      mutations: [
        {
          key: "dutch",
          conditions: always,
          mutate: {
            "properties.displayName.description": "For the Dutch market",
            "properties.displayName.promotable": true,
            description: "A Dutch sign up",
            "tags:append": "nl",
            "metadata.owner": "team-nl",
            "properties.description.maxLength": 200,
            "messages.description.maxLength": "Keep it short",
            "annotations.description": "Shown under the title",
          },
        },
        {
          key: "notes",
          conditions: always,
          mutate: { "properties.displayName.description": "Only for maintainers" },
        },
      ],
    };
    const datafileSchema = toDatafileSchema(form);

    // A field, a message and an annotation named description stay.
    expect(datafileSchema.mutations).toEqual([
      {
        key: "dutch",
        conditions: always,
        operations: [
          { op: "set", path: ["properties", "description", "maxLength"], value: 200 },
          { op: "set", path: ["messages", "description", "maxLength"], value: "Keep it short" },
          { op: "set", path: ["annotations", "description"], value: "Shown under the title" },
        ],
      },
    ]);
    expect((datafileSchema.properties as any).displayName.mutations).toEqual([
      {
        key: "short",
        conditions: always,
        operations: [{ op: "set", path: ["maxLength"], value: 3 }],
      },
    ]);
  });

  test("without annotations, operations that write a node's annotations are left out", () => {
    const wording = {
      key: "wording",
      conditions: always,
      mutate: { "annotations.title": "Upgrade" },
    };
    const form: Schema = {
      type: "object",
      properties: {
        plan: { type: "string", annotations: { title: "Plan" } },
        seats: { type: "integer" },
      },
      mutations: [
        {
          key: "paid",
          conditions: always,
          mutate: {
            "properties.seats.maximum": 100,
            "properties.plan.annotations.title": "Paid plan",
            "properties.extra": { type: "string", annotations: { title: "Extra" } },
            "properties.annotations": { type: "string" },
            "messages.annotations.type": "Annotations are text",
          },
        },
        wording,
      ],
    };

    expect(toDatafileSchema(form, { annotations: false }).mutations).toEqual([
      {
        key: "paid",
        conditions: always,
        operations: [
          { op: "set", path: ["properties", "seats", "maximum"], value: 100 },
          {
            op: "set",
            path: ["properties", "extra"],
            value: { type: "string", annotations: {} },
          },
          { op: "set", path: ["properties", "annotations"], value: { type: "string" } },
          {
            op: "set",
            path: ["messages", "annotations", "type"],
            value: "Annotations are text",
          },
        ],
      },
    ]);
    expect((toDatafileSchema(form).mutations as any[]).map(({ key }) => key)).toEqual([
      "paid",
      "wording",
    ]);
    // A node whose every mutation wrote annotations has none left.
    expect(
      "mutations" in toDatafileSchema({ ...form, mutations: [wording] }, { annotations: false }),
    ).toBe(false);
  });

  // An operation whose path reaches nothing fails the value closed, so a backend would refuse
  // every value a lock applies to if the build took away the annotations the lock is written in.
  test("without annotations, a node that had some keeps an empty object, so a mutation's lock reaches it", () => {
    const form = {
      type: "object",
      properties: {
        name: { type: "string", annotations: { title: "Name" } },
        notes: { type: "string" },
      },
      mutations: [
        {
          key: "managers",
          conditions: { attribute: "role", operator: "equals", value: "manager" },
          mutate: { "properties.name.annotations.readOnly": true },
        },
      ],
    } as unknown as Schema;
    const backend = toDatafileSchema(form, { annotations: false });

    expect(backend.properties).toEqual({
      name: { type: "string", annotations: {} },
      notes: { type: "string" },
    });

    const s = createSchemas(
      createFeaturevisor({
        datafile: {
          schemaVersion: "4",
          revision: "1",
          segments: {},
          features: {},
          schemas: { form: { hash: "1", ...backend } },
        } as unknown as DatafileContent,
        logLevel: "fatal",
      }),
    );
    const context = { role: "manager" };
    expect(s.validate("form", { name: "Ada" }, { context })).toEqual({ value: { name: "Ada" } });
    expect(
      s.get("form").withInput({ name: "Ada" }, { context }).field("name").annotations.readOnly,
    ).toBe(true);
  });

  test("without annotations, readOnly and order stay, and so do the operations that write them", () => {
    const form: Schema = {
      type: "object",
      properties: {
        firstName: {
          type: "string",
          annotations: { title: "First name", readOnly: true, placeholder: "Ada" },
        },
        address: {
          type: "object",
          properties: { city: { type: "string" }, street: { type: "string" } },
          annotations: { title: "Address", order: ["street", "city"] },
        },
        notes: { type: "string", annotations: { title: "Notes" } },
        tier: {
          oneOf: [
            { const: 1, annotations: { title: "One", readOnly: true } },
            { const: 2, annotations: { title: "Two" } },
          ],
        },
      },
      annotations: { title: "Hire", order: ["firstName", "address", "notes", "tier"] },
      mutations: [
        {
          key: "review",
          conditions: always,
          mutate: {
            "properties.notes.annotations.readOnly": true,
            "properties.notes.annotations.title": "Reviewer notes",
            "annotations.order:append": "extra",
            "properties.extra": {
              type: "string",
              annotations: { title: "Extra", readOnly: true },
            },
            "properties.firstName.annotations": { title: "Name", placeholder: "Grace" },
          },
        },
        {
          key: "wording",
          conditions: always,
          mutate: { "annotations.title": "Review a hire" },
        },
      ],
    };

    expect(toDatafileSchema(form, { annotations: false })).toEqual({
      type: "object",
      properties: {
        firstName: { type: "string", annotations: { readOnly: true } },
        address: {
          type: "object",
          properties: { city: { type: "string" }, street: { type: "string" } },
          annotations: { order: ["street", "city"] },
        },
        notes: { type: "string", annotations: {} },
        tier: {
          oneOf: [
            { const: 1, annotations: { readOnly: true } },
            { const: 2, annotations: {} },
          ],
        },
      },
      annotations: { order: ["firstName", "address", "notes", "tier"] },
      mutations: [
        {
          key: "review",
          conditions: always,
          operations: [
            { op: "set", path: ["properties", "notes", "annotations", "readOnly"], value: true },
            { op: "append", path: ["annotations", "order"], value: "extra" },
            {
              op: "set",
              path: ["properties", "extra"],
              value: { type: "string", annotations: { readOnly: true } },
            },
            // Writing a node's annotations whole takes its lock and order away, as in full.
            { op: "set", path: ["properties", "firstName", "annotations"], value: {} },
          ],
        },
      ],
    });
  });
});

describe("a schema as one environment has it", () => {
  const config = { inheritEnvironments: { dev: { from: "staging" } } };
  const issue = (key: string) => ({
    key,
    conditions: [{ input: "name", operator: "exists" }],
    message: key,
  });
  const mutation = (key: string) => ({
    key,
    conditions: "*",
    mutate: { "properties.name.maxLength": 9 },
  });
  const base = { type: "object", properties: { name: { type: "string" } } };

  test("lists at the root are the same in every environment", () => {
    const schema = {
      ...base,
      mutations: [mutation("m")],
      issues: [issue("i")],
    } as unknown as Schema;
    expect(variesByEnvironment(schema)).toBe(false);
    for (const environment of ["dev", "staging", "production"])
      expect(resolveSchemaEnvironment(schema, environment, config)).toBe(schema);
  });

  test("lists by environment give each environment its own, inherited, and [] gives none", () => {
    const schema = {
      ...base,
      mutations: [mutation("everywhere")],
      issues: { staging: [issue("staged")], production: [] },
    } as unknown as Schema;
    expect(variesByEnvironment(schema)).toBe(true);
    const at = (environment: string) => resolveSchemaEnvironment(schema, environment, config);
    expect(at("staging").issues).toEqual([issue("staged")]);
    expect(at("dev").issues).toEqual([issue("staged")]);
    expect(at("production")).not.toHaveProperty("issues");
    for (const environment of ["dev", "staging", "production"])
      expect(at(environment).mutations).toEqual([mutation("everywhere")]);
  });
});
