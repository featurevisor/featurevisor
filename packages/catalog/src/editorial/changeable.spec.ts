import { listChangeable, toRuleAt, toTypedWay } from "./changeable";
import type { Read } from "./schemas";

const country = { type: "string", enum: ["nl", "de"], messages: { enum: "Choose one" } };
const read: Read = (_kind, key) => (key === "country" ? country : undefined);
const signUp = {
  type: "object",
  properties: {
    country: { schema: "country", annotations: { title: "Country" } },
    taxId: { type: "string", excluded: true, pattern: "^[A-Z]" },
    tags: { type: "array", items: { type: "string" } },
    address: { type: "object", properties: { city: { type: "string", minLength: 2 } } },
  },
  required: ["country"],
  messages: { taxId: { pattern: "Two letters first" } },
};
const list = (schema: Record<string, unknown> = signUp) => listChangeable(schema, schema, read);
const waysOf = (name: string, schema?: Record<string, unknown>) =>
  Object.fromEntries(
    list(schema)
      .find((each) => each.name === name)!
      .ways.map(({ says, path, value }) => [says, [path, value]]),
  );

describe("listChangeable", () => {
  test("has every field, those within others too, and then all of it", () => {
    expect(list().map(({ name }) => name)).toEqual([
      "country",
      "taxId",
      "tags",
      "address",
      "address.city",
      "",
    ]);
    expect(list()[0].detail).toBe("Country");
  });

  test("offers what is not so yet", () => {
    expect(waysOf("country")["no longer required"]).toEqual(["required:removeValue", "country"]);
    expect(waysOf("taxId").required).toEqual(["required:appendUnique", "taxId"]);
    expect(waysOf("taxId").included).toEqual(["properties.taxId.excluded", false]);
    expect(waysOf("taxId")).not.toHaveProperty("left out");
    expect(waysOf("tags")["left out"]).toEqual(["properties.tags.excluded", true]);
  });

  test("makes the list that one more is asked for in, where there is none", () => {
    expect(waysOf("address.city").required).toEqual(["properties.address.required", ["city"]]);
  });

  test("starts from what there is now", () => {
    expect(waysOf("taxId")["matches …"]).toEqual(["properties.taxId.pattern", "^[A-Z]"]);
    expect(waysOf("country")["one of …"]).toEqual(["properties.country.enum", ["nl", "de"]]);
    expect(waysOf("country")["no longer takes …"]).toEqual([
      "properties.country.enum:removeValue",
      "nl",
    ]);
  });

  test("words a message where it is worded already, and otherwise makes the place for it", () => {
    expect(waysOf("taxId")["when it fails pattern …"]).toEqual([
      "messages.taxId.pattern",
      "Two letters first",
    ]);
    expect(waysOf("address.city")["when it fails minLength …"]).toEqual([
      "properties.address.properties.city.messages",
      { minLength: "" },
    ]);
    // Those of a schema it refers to are out of reach
    expect(waysOf("country")["when it fails enum …"]).toEqual([
      "properties.country.messages",
      { enum: "" },
    ]);
  });

  test("tells the rules of what is in a list from its own", () => {
    expect(waysOf("tags")).toMatchObject({
      "at least … items": ["properties.tags.minItems", 1],
      "each up to … characters": ["properties.tags.items.maxLength", 100],
    });
  });

  test("leaves out what no mutation can change", () => {
    const paths = list().flatMap(({ ways }) => ways.map(({ path }) => path));
    expect(paths.filter((path) => /trim|blank|\boneOf$/.test(path))).toEqual([]);
    expect(paths).not.toContain("excluded");
  });

  test("says of a field which form of an object has it", () => {
    const form = (method: string, name: string) => ({
      type: "object",
      properties: { method: { type: "string", const: method }, [name]: { type: "string" } },
    });
    const payment = { type: "object", oneOf: [form("card", "holder"), form("bank", "iban")] };
    expect(list(payment).map(({ name, detail, form: of }) => [name, detail, of])).toEqual([
      ["holder", "when method is card", 1],
      ["iban", "when method is bank", 2],
      ["", undefined, undefined],
    ]);
    expect(waysOf("iban", payment)["matches …"]).toEqual(["oneOf[1].properties.iban.pattern", ""]);
  });
});

test("a rule is where the path of its change goes, in all of the schema", () => {
  expect(toRuleAt("properties.items.items.properties.sku.pattern")).toEqual([
    "properties",
    "items",
    "items",
    "properties",
    "sku",
  ]);
  expect(toRuleAt("oneOf[1].properties.iban.pattern")).toEqual(["oneOf", 1, "properties", "iban"]);
});

test("a path that is typed starts as the first of what it takes", () => {
  expect(toTypedWay(signUp, signUp, "properties.taxId.minLength", read)).toEqual({
    path: "properties.taxId.minLength",
    value: 0,
    says: "properties.taxId.minLength",
  });
});
