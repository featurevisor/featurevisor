import type { DescribedConfig } from "@featurevisor/types";

import type { CatalogIndex } from "../types";
import type { Read } from "./schemas";
import {
  getAssertionSchema,
  getContextSchema,
  getEmbedSchema,
  getFirstAssertion,
  getTargetSchema,
} from "./shapes";

const definitions: Record<string, Record<string, unknown>> = {
  "attribute:country": { type: "string", enum: ["nl", "de"] },
  "feature:checkout": {
    variations: [{ value: "control" }, { value: "new" }],
    variablesSchema: { title: { type: "string" } },
  },
  "variable:limit": { type: "integer", defaultValue: 10, description: "How many" },
};
const read: Read = (kind, key) => definitions[`${kind}:${key}`];
const config = { environments: ["staging", "production"], tags: ["web"] } as DescribedConfig;
const index = {
  entities: {
    attribute: [
      { key: "country", attributeType: "string" },
      { key: "userId", attributeType: "string" },
      { key: "old", archived: true },
    ],
    feature: [{ key: "checkout" }, { key: "gone", archived: true }],
    variable: [{ key: "limit" }],
    schema: [{ key: "address" }, { key: "addressStrict" }],
    target: [{ key: "web" }],
  },
} as unknown as CatalogIndex;
const project = { index, config, read };
type Shape = Record<string, { type?: string; enum?: string[]; items?: unknown }>;
const propertiesOf = (schema: Record<string, unknown>) => schema.properties as Shape;

test("a context has every attribute, those it uses in full", () => {
  const properties = propertiesOf(getContextSchema(project, { country: "nl" }));
  expect(Object.keys(properties)).toEqual(["country", "userId"]);
  expect(properties.country.enum).toEqual(["nl", "de"]);
});

describe("an assertion", () => {
  const shapeOf = (test: Record<string, unknown>) =>
    propertiesOf(getAssertionSchema(project, test, {}));

  test("says what its spec is about, and nothing else", () => {
    expect(shapeOf({ feature: "checkout" })).toMatchObject({
      environment: { enum: ["staging", "production"] },
      expectedVariation: { enum: ["control", "new"] },
      expectedVariables: { properties: { title: { type: "string" } } },
    });
    expect(shapeOf({ segment: "dutch" })).not.toHaveProperty("expectedToBeEnabled");
    expect(shapeOf({ variable: "limit" }).expectedValue).toEqual({
      type: "integer",
      defaultValue: 10,
    });
  });

  test("starts with what holds as things are, where that is known", () => {
    expect(getFirstAssertion({ variable: "limit" }, project)).toEqual({
      environment: "production",
      context: {},
      expectedValue: 10,
    });
    expect(getFirstAssertion({ segment: "dutch" }, project)).toEqual({
      context: {},
      expectedToMatch: true,
    });
    const none = { environments: false } as unknown as DescribedConfig;
    expect(
      getFirstAssertion({ feature: "checkout" }, { ...project, config: none }),
    ).not.toHaveProperty("environment");
  });

  test("starts a scenario with checks of what the project has", () => {
    expect(getFirstAssertion({ scenario: "" }, project)).toEqual({
      environment: "production",
      context: {},
      checks: [
        { feature: "checkout", enabled: true },
        { variable: "limit", operator: "exists" },
      ],
    });
  });
});

test("a schema embeds any other, in each environment", () => {
  expect(propertiesOf(getEmbedSchema(project, "address"))).toEqual({
    staging: { type: "string", enum: ["addressStrict"] },
    production: { type: "string", enum: ["addressStrict"] },
  });
});

describe("a target", () => {
  test("selects from what there is, or everything", () => {
    expect(propertiesOf(getTargetSchema(project, {})).includeFeatures).toMatchObject({
      type: "array",
      suggestions: ["*", "checkout"],
    });
  });

  test("keeps the way its tags are combined", () => {
    const { tags } = propertiesOf(getTargetSchema(project, { tags: { or: ["web"] } }));
    expect(tags).toMatchObject({ type: "object", properties: { or: { type: "array" } } });
  });
});
