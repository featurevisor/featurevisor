import {
  findInheritedPropertyNames,
  findReservedSchemaNames,
  getInheritedPropertyNameError,
  getReservedSchemaNameError,
  INHERITED_PROPERTY_NAMES,
} from "./reservedNames";

describe("inherited property names", () => {
  test("covers every name a plain JavaScript object inherits", () => {
    for (const name of Object.getOwnPropertyNames(Object.prototype))
      expect(INHERITED_PROPERTY_NAMES.has(name)).toBe(true);
  });

  test("rejects reserved attribute names", () => {
    expect(getInheritedPropertyNameError("constructor", "Attribute name")).toBe(
      'Attribute name "constructor" is reserved because JavaScript objects inherit it. Choose another name.',
    );
    expect(getInheritedPropertyNameError("country", "Attribute name")).toBeNull();
  });

  test("finds reserved property names at every depth, including an own __proto__ key", () => {
    const attribute = JSON.parse(
      JSON.stringify({
        type: "object",
        properties: {
          toString: { type: "string" },
          profile: {
            type: "object",
            properties: { name: { type: "string" }, valueOf: { type: "string" } },
          },
          tags: { type: "array", items: { type: "object", properties: { constructor: {} } } },
        },
      }).replace('"name"', '"__proto__"'),
    );
    expect(findInheritedPropertyNames(attribute)).toEqual([
      { name: "toString", path: ["properties", "toString"] },
      { name: "__proto__", path: ["properties", "profile", "properties", "__proto__"] },
      { name: "valueOf", path: ["properties", "profile", "properties", "valueOf"] },
      { name: "constructor", path: ["properties", "tags", "items", "properties", "constructor"] },
    ]);
  });
});

describe("reserved names in schemas", () => {
  test("gives one message per reason", () => {
    expect(getReservedSchemaNameError("constructor", "Field name")).toBe(
      'Field name "constructor" is reserved because JavaScript objects inherit it. Choose another name.',
    );
    expect(getReservedSchemaNameError("", "Field name")).toBe(
      'Field name "" is reserved because no path can name it. Choose another name.',
    );
    for (const [name, character] of [
      ["address.city", "."],
      ["tags[0]", "["],
      ["a]", "]"],
      ["*", "*"],
    ])
      expect(getReservedSchemaNameError(name, "Field name")).toBe(
        `Field name "${name}" is reserved because "${character}" has a meaning of its own in paths, so no path can name it. Choose another name.`,
      );
    for (const name of ["2024", "0", "007"])
      expect(getReservedSchemaNameError(name, "Mutation key")).toBe(
        `Mutation key "${name}" is reserved because a name of digits only reads as a list index in paths, and as a number in YAML. Choose another name.`,
      );
  });

  test("leaves other names alone, and dots in a schema key, which separate its namespaces", () => {
    for (const name of ["email", "billing-address", "line_2", "v2", "2fa", "Ünïcode"])
      expect(getReservedSchemaNameError(name, "Field name")).toBeNull();
    expect(getReservedSchemaNameError("forms.signUp", "Schema key", { dots: true })).toBeNull();
    expect(getReservedSchemaNameError("forms.2024", "Schema key", { dots: true })).toBeNull();
    expect(getReservedSchemaNameError("toString", "Schema key", { dots: true })).toBe(
      'Schema key "toString" is reserved because JavaScript objects inherit it. Choose another name.',
    );
    expect(getReservedSchemaNameError("2024", "Schema key", { dots: true })).toContain(
      "a name of digits only",
    );
  });

  test("finds fields at every depth, in vocabularies too, and keys of mutations and issues", () => {
    const schema = JSON.parse(
      JSON.stringify({
        type: "object",
        annotationsSchema: { type: "object", properties: { "help.text": { type: "string" } } },
        properties: {
          "2024": { type: "string" },
          tags: {
            type: "array",
            items: { type: "object", properties: { "*": { type: "string" } } },
          },
          extra: {
            type: "object",
            additionalProperties: { type: "object", properties: { "": {} } },
          },
          kind: {
            oneOf: [
              { const: "a" },
              { type: "object", properties: { valueOf: { type: "string" } } },
            ],
          },
          plan: {
            type: "string",
            enum: ["free"],
            optionSchema: { type: "object", properties: { "price[eur]": { type: "number" } } },
          },
          name: {
            type: "string",
            mutations: [{ key: "v1.2", conditions: "*", mutate: {} }],
          },
          ok: { type: "string" },
        },
        mutations: {
          production: [
            { key: "toString", conditions: "*", mutations: [{ key: "7", conditions: "*" }] },
            { key: "", conditions: "*" },
          ],
        },
        issues: [{ key: "a*", conditions: "*", issues: [{ key: "fine", conditions: "*" }] }],
      }).replace('"ok"', '"__proto__"'),
    );

    expect(
      findReservedSchemaNames(schema).map(({ path, message }) => [
        path.join("."),
        message.slice(0, message.indexOf(" is reserved")),
      ]),
    ).toEqual([
      ["properties.2024", 'Field name "2024"'],
      ["properties.tags.items.properties.*", 'Field name "*"'],
      ["properties.extra.additionalProperties.properties.", 'Field name ""'],
      ["properties.kind.oneOf.1.properties.valueOf", 'Field name "valueOf"'],
      ["properties.plan.optionSchema.properties.price[eur]", 'Field name "price[eur]"'],
      ["properties.name.mutations.0.key", 'Mutation key "v1.2"'],
      ["properties.__proto__", 'Field name "__proto__"'],
      ["annotationsSchema.properties.help.text", 'Field name "help.text"'],
      ["mutations.production.0.key", 'Mutation key "toString"'],
      ["mutations.production.0.mutations.0.key", 'Mutation key "7"'],
      ["issues.0.key", 'Issue key "a*"'],
    ]);
  });
});
