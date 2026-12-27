import type { Schema } from "@featurevisor/types";

import { describeSchemaWidening } from "../diff/schemaWidening";
import { findSchemaConstructs } from "../engines";
import { withEveryField } from "../schemaNodes";
import { getConditionsZodSchema } from "./conditionSchema";
import { valueMatchesSchema } from "./featureSchema";
import { getSchemaZodSchema } from "./schema";
import { getSchemaAnnotationFindings } from "./schemaAnnotations";
import { getSchemaMutationFindings } from "./schemaMutations";

const text = { type: "string" };
const branch = (method: unknown, properties: object = {}, more: object = {}) => ({
  type: "object",
  properties: { method: { const: method }, ...properties },
  required: ["method"],
  ...more,
});
const payment = (more: object = {}) => ({
  type: "object",
  properties: { amount: { type: "integer", minimum: 1 } },
  required: ["amount"],
  oneOf: [branch("card", { cardToken: text }), branch("bank", { iban: text })],
  ...more,
});

describe("variants of a schema", () => {
  const schemasByKey = {
    payment: payment(),
    card: branch("card"),
    bank: branch("bank"),
    bankWithMutation: branch(
      "bank",
      { iban: text },
      {
        mutations: [
          {
            key: "long",
            conditions: [{ input: "iban", operator: "exists" }],
            mutate: { "properties.iban.minLength": 15 },
          },
        ],
      },
    ),
  } as never;
  const projectConfig = { tags: ["web"] } as never;
  const schemaZodSchema = getSchemaZodSchema(
    ["payment", "card", "bank", "bankWithMutation"],
    schemasByKey,
    projectConfig,
  );

  const lint = (schema: object) => {
    const parsed = schemaZodSchema.safeParse(schema);
    if (!parsed.success)
      return parsed.error.issues.map(({ path, message }) => `${path.join(".")}: ${message}`);
    return getSchemaMutationFindings(schema, {
      projectConfig,
      schemasByKey,
      schemaZodSchema,
      conditionsZodSchema: getConditionsZodSchema(projectConfig, {}, schemasByKey, {}, {}, [], {
        input: true,
      }) as never,
    }).map(({ path, message }) => `${path.join(".")}: ${message}`);
  };

  test.each([
    ["fields that every variant shares", payment()],
    [
      "variants in schemas of their own",
      payment({ oneOf: [{ schema: "card" }, { schema: "bank" }] }),
    ],
    [
      "a field of every variant, required beside the `oneOf`",
      payment({
        required: ["amount", "method"],
        dependentRequired: { amount: ["method"] },
        oneOf: [{ schema: "card" }, branch("bank", { iban: text })],
      }),
    ],
    [
      "words for the choice itself",
      payment({
        properties: {
          amount: { type: "integer" },
          method: { type: "string", annotations: { title: "Pay by" } },
        },
      }),
    ],
    [
      "rules, messages and an order that name any variant's fields",
      payment({
        messages: { iban: { minLength: "Too short" } },
        annotations: { order: ["method", "iban", "amount", "cardToken"] },
        mutations: [
          {
            key: "big",
            conditions: [{ input: "iban", operator: "exists" }],
            mutate: { "oneOf[1].properties.iban.minLength": 10 },
          },
        ],
        issues: [
          {
            key: "small",
            conditions: [{ input: "cardToken", operator: "exists" }],
            path: "cardToken",
            message: "No",
          },
        ],
      }),
    ],
    [
      "a variant's rules that read the fields beside it",
      payment({
        properties: {
          amount: { type: "integer", minimum: 1 },
          country: { type: "object", properties: { code: text } },
        },
        oneOf: [
          branch("card", { cardToken: text }),
          branch(
            "bank",
            { iban: text },
            {
              mutations: [
                {
                  key: "large",
                  conditions: [{ input: "amount", operator: "greaterThan", value: 100 }],
                  mutate: { "required:appendUnique": "iban" },
                },
              ],
              issues: [
                {
                  key: "elsewhere",
                  conditions: [
                    { input: "iban", operator: "startsWith", valueFrom: { input: "country.code" } },
                  ],
                  path: ["iban", "amount", "country.code"],
                  params: { given: { input: "amount" } },
                  message: "Not for {given}",
                },
              ],
            },
          ),
        ],
      }),
    ],
    [
      "a variant of a variant that reads the fields beside both",
      payment({
        oneOf: [
          branch("card"),
          branch(
            "bank",
            { iban: text },
            {
              oneOf: ["once", "monthly"].map((plan) => ({
                type: "object",
                properties: { plan: { const: plan }, day: { type: "integer" } },
                issues: [
                  {
                    key: "small",
                    conditions: [
                      { input: "amount", operator: "lessThan", value: 10 },
                      { input: "iban", operator: "exists" },
                      { input: "day", operator: "exists" },
                    ],
                    path: "amount",
                    message: "No",
                  },
                ],
              })),
            },
          ),
        ],
      }),
    ],
    [
      "a mutation inside a variant, with an order and messages beside the variants",
      payment({
        messages: { iban: { minLength: "Too short" } },
        annotations: { order: ["method", "iban"] },
        oneOf: [
          branch("card", { cardToken: text }),
          branch(
            "bank",
            { iban: text, bic: { ...text, excluded: true } },
            {
              mutations: [
                {
                  key: "foreign",
                  conditions: [{ input: "iban", operator: "startsWith", value: "DE" }],
                  mutate: {
                    "properties.bic.excluded": false,
                    "required:append": "bic",
                    "properties.iban.minLength": 15,
                  },
                },
              ],
            },
          ),
        ],
      }),
    ],
    [
      "conditions that compare the field telling variants apart with any variant's value",
      payment({
        properties: { amount: { type: "integer" }, method: { type: "string" } },
        issues: [
          {
            key: "cardOnly",
            conditions: [{ input: "method", operator: "equals", value: "card" }],
            path: "amount",
            message: "No",
          },
          {
            key: "either",
            conditions: [{ input: "method", operator: "in", value: ["card", "bank"] }],
            path: "amount",
            message: "No",
          },
        ],
      }),
    ],
    [
      "a mutation in a variant's own schema",
      payment({
        annotations: { order: ["method"] },
        oneOf: [{ schema: "card" }, { schema: "bankWithMutation" }],
      }),
    ],
    [
      "a variant that requires a field beside the oneOf",
      payment({
        required: [],
        oneOf: [
          branch("card", { cardToken: text }),
          branch("bank", { iban: text }, { required: ["method", "iban", "amount"] }),
        ],
      }),
    ],
  ])("takes %s", (_name, schema) => {
    expect(lint(schema)).toEqual([]);
  });

  test.each([
    [
      "fields beside branches that nothing tells apart",
      payment({ oneOf: [branch("card"), branch("card")] }),
      /^properties: `properties` beside a `oneOf` goes with every branch only when/,
    ],
    [
      "fields beside values",
      { ...payment(), oneOf: [text, { const: null }] },
      /^properties: `properties` beside a `oneOf`/,
    ],
    [
      "a shared field in a variant",
      payment({ oneOf: [branch("card", { amount: text }), branch("bank")] }),
      /^oneOf\.0\.properties\.amount: `amount` is beside the `oneOf` already/,
    ],
    [
      "two fields that tell them apart",
      payment({
        oneOf: [branch("card", { kind: { const: 1 } }), branch("bank", { kind: { const: 2 } })],
      }),
      /^oneOf: `kind` and `method` both tell these branches apart/,
    ],
    [
      "a choice that lists other values",
      payment({ properties: { amount: text, method: { type: "string", enum: ["card", "cash"] } } }),
      /^properties\.method\.enum: `method` lists other values than the branches have: "bank", "cash"/,
    ],
    [
      "a condition that compares the field telling variants apart with no variant's value",
      payment({
        issues: [
          {
            key: "cash",
            conditions: [{ input: "method", operator: "equals", value: "cash" }],
            path: "amount",
            message: "No",
          },
        ],
      }),
      /^issues\.0\.conditions\.0\.value: Value does not match the schema of field "method", which takes "card" or "bank"\./,
    ],
    [
      "a condition on a field no variant has",
      payment({
        mutations: [
          {
            key: "m",
            conditions: [{ input: "bic", operator: "exists" }],
            mutate: { "properties.amount.minimum": 2 },
          },
        ],
      }),
      /names no field of this node, whose fields are amount, method, cardToken, iban/,
    ],
    [
      "a variant's rule that reads another variant's field",
      payment({
        oneOf: [
          branch("card", { cardToken: text }),
          branch(
            "bank",
            { iban: text },
            {
              mutations: [
                {
                  key: "m",
                  conditions: [{ input: "cardToken", operator: "exists" }],
                  mutate: { "properties.iban.minLength": 2 },
                },
              ],
            },
          ),
        ],
      }),
      /^oneOf\.1\.mutations\.0\.conditions\.0\.input: `input\('cardToken'\)` names no field of this node, whose fields are amount, method, iban\./,
    ],
    [
      "a variant's comparison that a field beside it cannot take",
      payment({
        oneOf: [
          branch("card"),
          branch(
            "bank",
            {},
            {
              issues: [
                {
                  key: "i",
                  conditions: [{ input: "amount", operator: "equals", value: "ten" }],
                  message: "No",
                },
              ],
            },
          ),
        ],
      }),
      /^oneOf\.1\.issues\.0\.conditions\.0\.value: Value does not match the schema of field "amount", which takes /,
    ],
    [
      "a variant in a schema of its own that reads the fields of one that uses it",
      branch(
        "bank",
        { iban: text },
        {
          mutations: [
            {
              key: "m",
              conditions: [{ input: "amount", operator: "exists" }],
              mutate: { "properties.iban.minLength": 2 },
            },
          ],
        },
      ),
      /names no field of this node, whose fields are method, iban\./,
    ],
    [
      "a variant that requires a field nothing has",
      payment({
        oneOf: [
          branch("card", { cardToken: text }),
          branch("bank", { iban: text }, { required: ["method", "iban", "bic"] }),
        ],
      }),
      /^oneOf\.1\.required\.2: Unknown required field "bic"\. A variant takes no keys beyond its own `properties` and those beside the `oneOf`, so no value could have it\. Fields: method, iban, amount\.$/,
    ],
    [
      "a node that requires a field of one variant alone",
      payment({ required: ["method", "iban"] }),
      /^required\.1: Unknown required field "iban"\. This object takes no keys beyond its `properties`, so no value could have it\. Fields: amount, method\.$/,
    ],
    [
      "a variant that requires another variant's field",
      payment({
        oneOf: [
          branch("card", { cardToken: text }, { required: ["method", "cardToken", "iban"] }),
          branch("bank", { iban: text }),
        ],
      }),
      /^oneOf\.0\.required\.2: Unknown required field "iban"\. A variant takes no keys beyond its own `properties` and those beside the `oneOf`, so no value could have it\. Fields: method, cardToken, amount\.$/,
    ],
    [
      "a single branch",
      payment({ oneOf: [branch("card", { cardToken: text })] }),
      /^oneOf: `oneOf` takes a value that matches exactly one of its branches, so it needs two or more\. With one, write its rules on the node itself\.$/,
    ],
    [
      "a single branch a mutation leaves",
      payment({
        mutations: [
          {
            key: "cardOnly",
            conditions: [{ input: "amount", operator: "greaterThan", value: 100 }],
            mutate: { oneOf: [branch("card", { cardToken: text })] },
          },
        ],
      }),
      /^mutations\.0: With mutation "cardOnly", the schema fails: `oneOf` takes a value that matches exactly one of its branches, so it needs two or more\. With one, write its rules on the node itself\. \(at oneOf\)$/,
    ],
  ])("refuses %s", (_name, schema, message) => {
    const findings = lint(schema);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatch(message);
  });

  test("a variable's value is one variant with the shared fields, as it is written", () => {
    const takes = (value: object) =>
      valueMatchesSchema(payment({ required: [] }) as never, value, schemasByKey);

    expect(takes({ method: "card", amount: 1, cardToken: "a" })).toBe(true);
    expect(takes({ method: "card", amount: 0 })).toBe(false);
    expect(takes({ amount: 1 })).toBe(false);
    // A form leaves out what another choice left behind. A file writes what it means.
    expect(takes({ method: "card", iban: "NL" })).toBe(false);
  });

  test("a variable's value meets a variant whose mutations apply to no value in lint", () => {
    const withMutation = payment({
      required: [],
      oneOf: [branch("card", { cardToken: text }), { schema: "bankWithMutation" }],
    });
    const takes = (value: object) => valueMatchesSchema(withMutation as never, value, schemasByKey);

    expect(takes({ method: "bank", amount: 1, iban: "NL" })).toBe(true);
    expect(takes({ method: "bank", amount: 0 })).toBe(false);
  });

  test("every field a node can have, for checks of a name", () => {
    const names = (node: object) =>
      Object.keys(withEveryField(node, schemasByKey)?.properties || {});

    expect(names({ schema: "payment" })).toEqual(["amount", "method", "cardToken", "iban"]);
    expect(names({ oneOf: [{ schema: "payment" }, { const: null }] })).toEqual(names(payment()));
    expect(names({ oneOf: [branch("a"), text] })).toEqual([]);
    // The field that tells them apart holds any variant's value, not the last one's.
    expect(withEveryField({ schema: "payment" }, schemasByKey)?.properties).toMatchObject({
      method: { enum: ["card", "bank"] },
    });
  });

  /** A variant's rules that name the fields `names`, as written beside its own. */
  const naming = (...names: string[]) => ({
    required: ["method", ...names],
    dependentRequired: { cardToken: names },
    messages: Object.fromEntries(names.map((name) => [name, { required: "Fill it in." }])),
    annotations: { order: [...names, "cardToken", "method"] },
  });
  const findings = (schema: object) => [
    ...lint(schema),
    ...getSchemaAnnotationFindings(schema, schemasByKey).errors.map(
      ({ path, message }) => `${path.join(".")}: ${message}`,
    ),
  ];
  const nested = (more: object) =>
    payment({
      oneOf: [
        branch(
          "card",
          { brand: text },
          {
            oneOf: ["debit", "credit"].map((sort) => ({
              type: "object",
              properties: { sort: { const: sort }, cardToken: text },
              required: ["sort"],
              ...(sort === "debit" ? more : {}),
            })),
          },
        ),
        branch("bank"),
      ],
    });

  test.each([
    [
      "written in place",
      payment({
        oneOf: [branch("card", { cardToken: text }, naming("amount")), branch("bank")],
      }),
    ],
    [
      "inside another variant",
      nested({ ...naming("amount", "brand"), annotations: { order: ["amount", "brand"] } }),
    ],
    [
      "reached through a reference",
      payment({
        oneOf: [
          {
            schema: "card",
            messages: { amount: { required: "Fill it in." } },
            annotations: { order: ["amount", "method"] },
          },
          branch("bank"),
        ],
      }),
    ],
  ])("accepts a variant %s whose rules name fields beside the `oneOf`", (_name, schema) => {
    expect(findings(schema)).toEqual([]);
  });

  test("refuses a name a variant's rules give that no field has", () => {
    const found = findings(
      payment({
        oneOf: [branch("card", { cardToken: text }, naming("amont")), branch("bank")],
      }),
    ).join("\n");

    for (const at of [
      'oneOf.0.required.1: Unknown required field "amont"',
      'oneOf.0.dependentRequired.cardToken.0: Unknown field "amont"',
      'oneOf.0.messages.amont: Unknown field "amont" in messages',
      "oneOf.0.annotations.order.0: `order` names amont",
    ])
      expect(found).toContain(at);
    expect(found).toContain("Fields: method, cardToken, amount.");
  });

  test("says to leave `additionalProperties: false` out", () => {
    expect(lint({ type: "object", properties: {}, additionalProperties: false })).toEqual([
      "additionalProperties: Leave `additionalProperties: false` out, since an object with `properties` takes no other keys already. To allow others, give `true` or a schema.",
    ]);
  });

  test("a target whose SDKs are older is told of shared fields, and not of variants alone", () => {
    const found = (schema: object) => {
      const constructs: string[] = [];
      findSchemaConstructs(schema, (construct) => constructs.push(construct));
      return constructs;
    };
    expect(found(payment())).toEqual(["schema.variants"]);
    expect(found({ oneOf: [branch("card"), branch("bank")] })).toEqual([]);
  });

  test("diff weighs each variant with the shared fields, whatever order they are in", () => {
    const widening = (after: object) =>
      describeSchemaWidening(payment() as unknown as Schema, after as unknown as Schema);

    expect(widening(payment({ oneOf: [...payment().oneOf].reverse() }))).toEqual([]);
    expect(
      widening(payment({ oneOf: [...payment().oneOf, branch("cash")], required: [] })),
    ).toEqual([
      "oneOf[card].amount is no longer required",
      "oneOf[bank].amount is no longer required",
      "oneOf gains the variant cash",
    ]);
  });
});
