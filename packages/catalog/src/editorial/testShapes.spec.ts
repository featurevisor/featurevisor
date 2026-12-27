import type { DescribedConfig } from "@featurevisor/types";

import { HOUSE_STYLE } from "../../../core/src/formatter/style";
import { EXPECTED } from "../components/assertionParts";
import type { CatalogIndex } from "../types";
import { getChoices, shapeOf, type Read, type Schema } from "./schemas";
import {
  ASSERTION_FIELDS,
  beginCheck,
  CHECK_FIELDS,
  getAssertionSchema,
  getPartSchema,
  inPlace,
  settleCheck,
} from "./testShapes";

const address = {
  type: "object",
  properties: { city: { type: "string", minLength: 2 }, country: { type: "string", enum: ["nl"] } },
  required: ["city"],
};
const definitions: Record<string, Record<string, unknown>> = {
  "feature:checkout": {
    variations: [{ value: "control" }, { value: "new" }],
    variablesSchema: { title: { type: "string" }, address },
    rules: { staging: [{ key: "everyone" }], production: [{ key: "dutch" }, { key: "everyone" }] },
  },
  "variable:limit": { type: "integer", defaultValue: 10, description: "How many" },
  "schema:address": address,
};
const read: Read = (kind, key) => definitions[`${kind}:${key}`];
const index = {
  entities: {
    attribute: [{ key: "country", attributeType: "string" }],
    feature: [{ key: "checkout" }, { key: "gone", archived: true }],
    segment: [{ key: "netherlands" }],
    variable: [{ key: "limit" }],
    schema: [{ key: "address" }],
    target: [{ key: "web" }],
  },
} as unknown as CatalogIndex;
const config = { environments: ["staging", "production"] } as DescribedConfig;
const project = { index, config, read };

const propertiesOf = (schema: Schema | undefined) =>
  schema?.properties as Record<string, Schema & { items: Schema }>;
const describeAssertion = (test: Record<string, unknown>) =>
  propertiesOf(getAssertionSchema(project, test, {}));

describe("the order of what is written", () => {
  it("is that of fmt", () => {
    expect(ASSERTION_FIELDS).toEqual(HOUSE_STYLE.keyOrder.assertion);
    expect(CHECK_FIELDS).toEqual(HOUSE_STYLE.keyOrder.check);
  });

  it("has what is said later in its place, and leaves what was there where it is", () => {
    const whole = { variable: "limits", operator: "equals", value: 5 };
    const part = { ...whole, path: "maximum" };
    expect(Object.keys(inPlace(whole, part, CHECK_FIELDS))).toEqual([
      "variable",
      "path",
      "operator",
      "value",
    ]);
    const own = { value: 5, variable: "limits", operator: "equals" };
    expect(Object.keys(inPlace(own, { ...own, value: 6 }, CHECK_FIELDS))).toEqual(Object.keys(own));
  });
});

describe("an assertion", () => {
  test("says what its spec is about, and nothing else", () => {
    expect(describeAssertion({ feature: "checkout" })).toMatchObject({
      environment: { enum: ["staging", "production"] },
      expectedVariation: { enum: ["control", "new"] },
      expectedVariables: { properties: { title: { type: "string" } } },
    });
    expect(describeAssertion({ segment: "dutch" })).not.toHaveProperty("expectedToBeEnabled");
    expect(describeAssertion({ variable: "limit" }).expectedValue).toEqual({
      type: "integer",
      defaultValue: 10,
    });
  });

  test("expects reasons and rules by the names there are", () => {
    const { flag } = propertiesOf(describeAssertion({ feature: "checkout" }).expectedEvaluations);
    expect(propertiesOf(flag)).toMatchObject({
      reason: { enum: expect.arrayContaining(["rule", "no_match"]) },
      ruleKey: { enum: ["everyone", "dutch"] },
    });
  });

  test("has others that go on from it, but for a segment and a schema", () => {
    const { children } = describeAssertion({ feature: "checkout" });
    expect(propertiesOf(shapeOf(children.items, { context: {} }))).toHaveProperty(
      "expectedToBeEnabled",
    );
    expect(describeAssertion({ segment: "netherlands" })).not.toHaveProperty("children");
  });

  test("sets a feature beforehand by what that feature has", () => {
    const { checkout, gone } = propertiesOf(
      describeAssertion({ feature: "checkout" }).stickyFeatures,
    );
    expect(gone).toBeUndefined();
    expect(checkout.first).toEqual({ enabled: true });
    expect(propertiesOf(shapeOf(checkout, {}))).toMatchObject({
      variation: { enum: ["control", "new"] },
    });
  });

  test("gives a schema wrong values too, so nothing is asked of them", () => {
    const { value } = describeAssertion({ schema: "address" });
    expect(value.required).toBeUndefined();
    expect(shapeOf(propertiesOf(value).city, "")).not.toHaveProperty("minLength");
    expect(shapeOf(propertiesOf(value).country, "")).toMatchObject({ enum: ["nl"], isOpen: true });
  });
});

describe("a check", () => {
  const { checks } = describeAssertion({ scenario: "" });
  const describeCheck = (check: Record<string, unknown>) =>
    propertiesOf(shapeOf(checks.items, check));

  test("starts as one of what the project has", () => {
    const starts = (checks.items.starts as () => Array<{ value: string; first: unknown }>)();
    expect(starts.map(({ value }) => value)).toEqual([
      "feature:checkout",
      "variable:limit",
      "segment:netherlands",
      "or",
      "not",
    ]);
    expect(starts[0].first).toEqual({ feature: "checkout", enabled: true });
  });

  test("says other things of each", () => {
    expect(Object.keys(describeCheck({ segment: "netherlands" }))).toEqual([
      "segment",
      "matches",
      "key",
      "description",
    ]);
    expect(describeCheck({ feature: "checkout", enabled: true })).toMatchObject({
      variation: { enum: ["control", "new"] },
      variable: { enum: ["title", "address"] },
    });
    expect(describeCheck({ not: [] }).not).toMatchObject({ type: "array", noun: "check" });
  });

  test("compares a variable, or a part of it, by what it is", () => {
    const whole = describeCheck({ variable: "limit", operator: "equals", value: 1 });
    expect(getChoices(whole.operator)).toContain("greaterThan");
    expect(whole.value).toMatchObject({ type: "integer" });

    const part = describeCheck({
      feature: "checkout",
      variable: "address",
      path: "country",
      operator: "in",
    });
    expect(part.path.enum).toEqual(["city", "country"]);
    expect(part.value).toMatchObject({ type: "array", items: { enum: ["nl"] } });
    expect(describeCheck({ variable: "limit", operator: "exists" })).not.toHaveProperty("value");
  });

  test("keeps the value it had for as long as it is one", () => {
    const settle = (said: Record<string, unknown>, before: Record<string, unknown>) =>
      settleCheck(project, said, before);
    const check = { variable: "limit", operator: "equals", value: 3 };
    expect(settle({ ...check, operator: "in" }, check)).toEqual({
      ...check,
      operator: "in",
      value: [3],
    });
    expect(settle({ ...check, operator: "exists" }, check)).toEqual({
      variable: "limit",
      operator: "exists",
    });
    const filled = { ...check, value: "${{ limit }}" };
    expect(settle({ ...filled, operator: "notEquals" }, filled)).toEqual({
      ...filled,
      operator: "notEquals",
    });
    const title = { feature: "checkout", variable: "title", operator: "equals", value: "Pay" };
    expect(settle({ ...title, operator: "startsWith" }, title).value).toBe("Pay");
  });

  test("begins a new one with a value where there is one, or with whether it is there", () => {
    expect(beginCheck(project, { variable: "limit", operator: "exists" })).toMatchObject({
      variable: "limit",
      operator: "equals",
      value: expect.any(Number),
    });
    const address = { feature: "checkout", variable: "address" };
    expect(beginCheck(project, address)).toEqual({ ...address, operator: "exists" });
    expect(beginCheck(project, { ...address, path: "country" })).toEqual({
      ...address,
      path: "country",
      operator: "equals",
      value: "nl",
    });
  });

  test("begins with what a variable is by default", () => {
    const exists = { variable: "limit", operator: "exists" };
    expect(settleCheck(project, { ...exists, operator: "equals" }, exists).value).toBe(10);
    expect(settleCheck(project, { operator: "in" }, {}, "limit").value).toEqual([10]);
  });

  test("has an operator of what it compares by then", () => {
    const check = { feature: "checkout", variable: "title", operator: "startsWith", value: "a" };
    const settled = settleCheck(project, { ...check, variable: "address" }, check);
    expect(settled.operator).not.toBe("startsWith");
  });
});

describe("what is expected", () => {
  test("goes by short names, and by the paths of a schema's fields", () => {
    const { expectedIssues, expectedToBeValid } = describeAssertion({ schema: "address" });
    const properties = { expectedIssues, expectedToBeValid };
    const schema = getPartSchema(properties, EXPECTED, ["city", "owner.name.first"]);
    expect(Object.keys(propertiesOf(schema))).toEqual(["valid", "issues"]);
    expect(propertiesOf(propertiesOf(schema).issues.items).path).toMatchObject({
      // What a field is in can be missing or left out as a whole
      enum: ["city", "owner", "owner.name", "owner.name.first", "(the value)"],
    });
  });
});
