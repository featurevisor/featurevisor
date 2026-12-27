import {
  getMutatedRuleSchema,
  getRuleSchema,
  listRulePaths,
  listRules,
  resolveRulePath,
} from "./rules";
import type { Read } from "./schemas";

const country = { type: "string", enum: ["nl", "de"] };
const read: Read = (_kind, key) => (key === "country" ? country : undefined);
const signUp = {
  type: "object",
  properties: {
    country: { schema: "country" },
    phones: { type: "array", items: { type: "object", properties: { code: { type: "integer" } } } },
  },
  required: ["country"],
};
const keysOf = (rules: Array<{ key: string }>) => rules.map(({ key }) => key);

describe("listRules", () => {
  test("tells the rules a schema has from those it could", () => {
    const { has, could } = listRules({ type: "string", minLength: 2 });
    expect(keysOf(has)).toEqual(["minLength"]);
    expect(keysOf(could)).toContain("pattern");
    expect(keysOf(could)).not.toContain("minimum");
  });

  test("shows what is written only in the source once it is there", () => {
    expect(keysOf(listRules({ type: "object" }).could)).not.toContain("dependentRequired");
    expect(keysOf(listRules({ type: "object", dependentRequired: {} }).has)).toContain(
      "dependentRequired",
    );
  });

  test("offers a reference only what can be said beside it", () => {
    expect(keysOf(listRules({ schema: "country" }).could)).toEqual([
      "excluded",
      "annotations",
      "messages",
    ]);
  });
});

describe("a path of a mutation", () => {
  test("leads through properties and items to a rule", () => {
    expect(resolveRulePath(signUp, "properties.country.enum:removeValue", read)).toEqual({
      node: country,
      rule: ["enum"],
      operation: "removeValue",
    });
    expect(
      resolveRulePath(signUp, "properties.phones.items.properties.code.minimum", read),
    ).toMatchObject({ node: { type: "integer" }, rule: ["minimum"] });
  });

  test("takes what the rule does, or one of it", () => {
    const get = (path: string) => getMutatedRuleSchema(signUp, path, signUp, read);
    expect(get("properties.phones.maxItems")).toEqual({ type: "integer" });
    expect(get("properties.country.enum")).toMatchObject({ type: "array" });
    expect(get("properties.country.enum:append")).toEqual({ type: "string" });
    expect(get("required:appendUnique")).toEqual({ type: "string", enum: ["country", "phones"] });
    expect(get("properties.unknown.minimum")).toEqual({ type: "any", first: {} });
  });

  test("is offered for every property, those of others included", () => {
    const paths = listRulePaths(signUp, read).map(({ value }) => value);
    expect(paths).toEqual(
      expect.arrayContaining([
        "required:appendUnique",
        "properties.country.enum",
        "properties.phones.items.properties.code.minimum",
      ]),
    );
    expect(new Set(paths).size).toBe(paths.length);
  });
});

test("messages can be given to each field and for each thing wrong with it", () => {
  const messages = getRuleSchema("messages", signUp, signUp, read) as {
    properties: Record<string, { properties: Record<string, unknown> }>;
  };
  expect(Object.keys(messages.properties)).toEqual(
    expect.arrayContaining(["required", "country", "phones"]),
  );
  expect(Object.keys(messages.properties.phones.properties)).toContain("[]");
});
