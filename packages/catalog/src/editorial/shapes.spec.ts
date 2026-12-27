import type { DescribedConfig } from "@featurevisor/types";

import type { CatalogIndex } from "../types";
import type { Read } from "./schemas";
import {
  expectOtherwise,
  getContextSchema,
  getEmbedSchema,
  getFirstAssertion,
  getMissingAttributes,
  getTargetSchema,
  joinTags,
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

describe("a new assertion", () => {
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

test("a new test can expect the opposite, whatever it is of", () => {
  const first = { at: 50, context: {}, expectedToBeEnabled: true };
  expect(expectOtherwise({ feature: "checkout", assertions: [first] })).toEqual({
    feature: "checkout",
    assertions: [{ ...first, expectedToBeEnabled: false }],
  });
  const exists = { variable: "limit", operator: "exists" };
  expect(
    expectOtherwise({ context: {}, checks: [{ feature: "checkout", enabled: true }, exists] }),
  ).toEqual({ context: {}, checks: [{ feature: "checkout", enabled: false }, exists] });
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

  test("has its tag among its tags once it has several", () => {
    expect(joinTags({ tag: "web" })).toEqual({ tag: "web" });
    expect(joinTags({ tag: "web", tags: [] })).toEqual({ tags: ["web"] });
    expect(joinTags({ tag: "web", tags: ["ios", "web"] })).toEqual({ tags: ["web", "ios"] });
    expect(joinTags({ tags: { and: ["web"] } })).toEqual({ tags: { and: ["web"] } });
  });

  test("keeps the way its tags are combined", () => {
    const { tags } = propertiesOf(getTargetSchema(project, { tags: { or: ["web"] } }));
    expect(tags).toMatchObject({ type: "object", properties: { or: { type: "array" } } });
  });
});

it("finds what a feature buckets by that is not there yet", () => {
  const catalog = index as unknown as CatalogIndex;
  expect(getMissingAttributes("userId", catalog)).toEqual([]);
  expect(getMissingAttributes(["userId", "deviceId"], catalog)).toEqual(["deviceId"]);
  expect(getMissingAttributes({ or: ["accountId", "userId"] }, catalog)).toEqual(["accountId"]);
  // An archived one is there, and is told of by lint
  expect(getMissingAttributes("old", catalog)).toEqual([]);
  // Nothing is known before the index is
  expect(getMissingAttributes("deviceId", null)).toEqual([]);
});
