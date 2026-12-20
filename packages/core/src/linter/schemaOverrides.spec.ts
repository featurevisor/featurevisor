import type { Schema } from "@featurevisor/types";

import { toDatafileSchema } from "../builder/schemas";
import { findSchemaConstructs } from "../engines";
import { widenSchemaMutations } from "../generate-code/widenMutations";
import { getSchemaMutationFindings } from "./schemaMutations";
import { getSchemaZodSchema } from "./schema";
import { getConditionsZodSchema } from "./conditionSchema";

const text = { type: "string" };
const when = (input: string, value: unknown) => [{ input, operator: "equals", value }];

const person = {
  description: "A person",
  tags: ["web"],
  type: "object",
  properties: {
    name: { type: "string", minLength: 2 },
    contact: {
      type: "string",
      enum: ["email", "phone", "post"],
      annotations: {
        default: "email",
        options: { email: { title: "Email" }, phone: { title: "Phone" }, post: { title: "Post" } },
      },
    },
    birthDate: { type: "string", format: "date" },
    vip: { type: "boolean" },
  },
  required: ["name", "birthDate"],
  mutations: [
    {
      key: "vip",
      conditions: when("vip", true),
      mutate: { "required:appendUnique": "contact" },
    },
  ],
};
/** A chain of references, since a use of `owner` is a use of `person`. */
const owner = { description: "An owner", schema: "person" };

const account = (mutations: unknown[]) => ({
  type: "object",
  properties: {
    strict: { type: "boolean" },
    holder: { schema: "person", messages: { name: { minLength: "Too short" } } },
    owner: { schema: "owner" },
    guests: { type: "array", items: { schema: "person" } },
  },
  mutations,
});
const always = (mutate: object) => account([{ key: "m", conditions: "*", mutate }]);
const schemasByKey = { person, owner } as unknown as Record<string, Schema>;

const GUEST = "properties.guests.items";

describe("changing one use of a schema", () => {
  const lint = (root: object) => {
    const projectConfig = { tags: ["web"] } as never;
    return getSchemaMutationFindings(root, {
      projectConfig,
      schemasByKey,
      schemaZodSchema: getSchemaZodSchema(["person", "owner"], schemasByKey, projectConfig),
      conditionsZodSchema: getConditionsZodSchema(projectConfig, {}, schemasByKey, {}, {}, [], {
        input: true,
      }) as never,
    }).map(({ path, message }) => `${path.join(".")}: ${message}`);
  };

  test.each([
    ["a list of choices that have titles", { [`${GUEST}.properties.contact.enum`]: ["email"] }],
    ["what it requires", { [`${GUEST}.required:removeValue`]: "birthDate" }],
    ["a limit", { "properties.holder.properties.name.maxLength": 40 }],
    ["a limit tightened", { "properties.holder.properties.name.minLength:tighten": 3 }],
    ["through a chain of references", { "properties.owner.properties.name.maxLength": 40 }],
    ["a field left out", { [`${GUEST}.properties.birthDate.excluded`]: true }],
    ["what is written beside the reference", { "properties.holder.messages.name.minLength": "No" }],
  ])("takes %s", (_name, mutate) => {
    expect(lint(always(mutate))).toEqual([]);
  });

  test("a mutation nested under another reaches what it changed", () => {
    expect(
      lint(
        account([
          {
            key: "strict",
            conditions: when("strict", true),
            mutate: { [`${GUEST}.properties.nickname`]: text },
            mutations: [
              {
                key: "short",
                conditions: "*",
                mutate: { [`${GUEST}.properties.nickname.maxLength`]: 5 },
              },
            ],
          },
        ]),
      ),
    ).toEqual([]);
  });

  test.each([
    [
      "a field the schema does not have",
      { [`${GUEST}.properties.contactWay.enum`]: ["email"] },
      /reaches nothing: `properties\.guests\.items\.properties\.contactWay` is not there/,
    ],
    [
      "another type",
      { "properties.holder.properties.name": { type: "integer" } },
      /cannot change a `type`.*which has type "string"/,
    ],
    [
      "a default the use no longer takes",
      { "properties.holder.properties.contact.enum": ["phone"] },
      /the `default` at properties\.holder\.properties\.contact\.annotations\.default does not pass/,
    ],
    [
      "the schema's own mutations",
      { "properties.holder.mutations:append": { key: "x", conditions: "*" } },
      /cannot change `mutations` or `issues`/,
    ],
  ])("refuses %s", (_name, mutate, message) => {
    const findings = lint(always(mutate));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatch(message);
  });

  test("narrowing a field's own choices keeps what is said about the rest, and a title for no choice still fails", () => {
    const form = (options: object) => ({
      type: "object",
      properties: {
        kind: text,
        contact: { type: "string", enum: ["email", "post"], annotations: { options } },
      },
      mutations: [
        {
          key: "guest",
          conditions: when("kind", "guest"),
          mutate: { "properties.contact.enum": ["email"] },
        },
      ],
    });
    const titles = { email: { title: "Email" }, post: { title: "Post" } };

    expect(lint(form(titles))).toEqual([]);
    expect(lint(form({ ...titles, fax: { title: "Fax" } })).join()).toMatch(/fax is not one of/);
  });

  test("a datafile keeps the reference, and the mutation with every one after it", () => {
    const built = toDatafileSchema(
      account([
        { key: "first", conditions: "*", mutate: { "properties.strict.const": true } },
        { key: "use", conditions: "*", mutate: { "properties.holder.required": ["name"] } },
        { key: "last", conditions: "*", mutate: { "properties.guests.maxItems": 2 } },
      ]) as unknown as Schema,
    ) as any;

    expect(built.properties.strict).toEqual({ type: "boolean", const: true });
    expect(built.properties.holder.schema).toBe("person");
    expect(built.mutations.map(({ key }: { key: string }) => key)).toEqual(["use", "last"]);
  });

  test("a target whose SDKs are older is told, and not of a change beside the reference", () => {
    const found: string[] = [];
    findSchemaConstructs(
      account([
        {
          key: "m",
          conditions: "*",
          mutate: {
            "properties.holder.required": ["name"],
            "properties.holder.annotations": { title: "Holder" },
            "properties.guests.items": { schema: "owner" },
          },
        },
      ]),
      (construct, path) => found.push(`${construct} ${path.join(".")}`),
    );
    expect(found).toEqual([
      "schema.referenceOverride mutations.0.mutate.properties.holder.required",
    ]);
  });

  test("the use has a type of its own, and every other keeps the schema's", () => {
    const typed = widenSchemaMutations(
      account([
        {
          key: "guests",
          conditions: "*",
          mutate: {
            [`${GUEST}.properties.contact.enum`]: ["email"],
            [`${GUEST}.required:removeValue`]: "birthDate",
          },
        },
        {
          key: "strict",
          conditions: when("strict", true),
          mutate: { [`${GUEST}.properties.contact.enum`]: ["phone"] },
        },
      ]) as unknown as Schema,
      schemasByKey,
    ) as any;
    const guest = typed.properties.guests.items;

    expect(typed.properties.holder.schema).toBe("person");
    expect(guest.schema).toBeUndefined();
    expect(guest.required).toEqual(["name"]);
    // Every mutation but the one that always applies may not match.
    expect(guest.properties.contact.enum).toEqual(["email", "phone"]);
  });
});
