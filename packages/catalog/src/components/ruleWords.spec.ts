import { readRuleChange } from "./ruleWords";

const read = (path: string, value: unknown = "x") => {
  const { choices, ...change } = readRuleChange(path, value);
  const said = choices?.find(({ isSaid }) => isSaid)?.label;
  return said === undefined ? change : { ...change, said };
};

describe("readRuleChange", () => {
  test.each([
    [
      "properties.taxId.pattern",
      "^NL",
      { field: "taxId", before: "matches", after: undefined, rule: "pattern" },
    ],
    [
      "properties.items.items.properties.quantity.minimum",
      2,
      { field: "items.quantity", before: "at least", after: undefined, rule: "minimum" },
    ],
    [
      "properties.tags.items.maxLength",
      9,
      { field: "tags", before: "each up to", after: "characters", rule: "maxLength" },
    ],
    ["properties.country.annotations.default", "de", { field: "country", name: "default" }],
    ["annotations.order", ["a"], { field: "", name: "order" }],
  ])("has the words of the rule for %s", (path, value, expected) => {
    expect(read(path, value)).toEqual({ deed: "set", ...expected });
  });

  test("says what is so of a rule that says yes or no", () => {
    expect(read("properties.seats.excluded", false)).toMatchObject({ said: "included" });
    expect(read("properties.seats.excluded", true)).toMatchObject({ said: "left out" });
    expect(read("properties.seats.format", "date")).toMatchObject({ said: "a date" });
    // Something it cannot be is told as it is written
    expect(read("properties.seats.excluded", "yes")).toMatchObject({ name: "excluded" });
  });

  test("is about the field that is asked for, rather than about what asks for it", () => {
    expect(read("required:appendUnique", "phone")).toMatchObject({
      field: "phone",
      said: "required",
    });
    expect(read("properties.address.required:removeValue", "city")).toMatchObject({
      field: "address.city",
      said: "no longer required",
    });
    expect(read("properties.address.required", ["city"])).toMatchObject({
      field: "address",
      before: "asks for",
    });
  });

  test("can say the other thing there is to say", () => {
    const { choices } = readRuleChange("required:appendUnique", "phone");
    expect(choices?.map(({ change }) => change)).toEqual([
      ["required:appendUnique", "phone"],
      ["required:removeValue", "phone"],
    ]);
  });

  test("is about the field whose message it words, wherever that is said", () => {
    const words = { field: "taxId", before: "when it fails" };
    expect(read("properties.taxId.messages.pattern")).toMatchObject({ ...words, name: "pattern" });
    expect(read("messages.taxId.pattern")).toMatchObject({ ...words, name: "pattern" });
    expect(read("messages.taxId", { pattern: "x" })).toMatchObject(words);
    expect(read("properties.taxId.messages", { pattern: "x" })).toMatchObject(words);
  });

  test("tells the forms of an object apart", () => {
    expect(read("oneOf[1].properties.iban.pattern")).toMatchObject({ field: "iban", form: 2 });
    expect(read("oneOf[1]:remove", true)).toEqual({
      field: "",
      deed: "remove",
      before: "form 2",
      hasSign: true,
    });
    expect(read("oneOf:append", {})).toMatchObject({ field: "", before: "one more form" });
  });

  test("has a sign for what there are no words for", () => {
    expect(read("properties.country.schema", "land")).toMatchObject({
      field: "country",
      name: "schema",
      hasSign: true,
    });
    expect(read("properties.country:remove", true)).toMatchObject({
      field: "country",
      deed: "remove",
      hasSign: true,
    });
  });
});
