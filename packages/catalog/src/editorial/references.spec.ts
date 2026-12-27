import { removeNamed, renameRoot, renameNamed } from "./references";

const feature = {
  variablesSchema: { title: { type: "string" }, titles: { type: "array" } },
  variations: [
    { value: "control", weight: 50 },
    {
      value: "new",
      weight: 50,
      variables: { title: "New" },
      variableOverrides: { title: [{ conditions: "*", value: "Newer" }] },
    },
  ],
  rules: {
    production: [
      { key: "a", variation: "new", variables: { "title.length": 1, titles: [] } },
      { key: "b", variationWeights: { control: 10, new: 90 } },
    ],
  },
  force: { production: [{ conditions: "*", variation: "new", variables: { title: "Forced" } }] },
  disabledVariationValue: "new",
};

describe("renaming", () => {
  test("a variable reaches every place that sets it, parts of it included", () => {
    const next = renameNamed(feature, "variable", "title", "heading") as typeof feature;

    expect(Object.keys(next.variablesSchema)).toEqual(["heading", "titles"]);
    expect(next.variations[1]).toMatchObject({
      variables: { heading: "New" },
      variableOverrides: { heading: [{ value: "Newer" }] },
    });
    expect(next.rules.production[0].variables).toEqual({ "heading.length": 1, titles: [] });
    expect(next.force.production[0].variables).toEqual({ heading: "Forced" });
  });

  test("a variation reaches rules, weights, force and what is given when disabled", () => {
    const next = renameNamed(feature, "variation", "new", "one-page") as typeof feature;

    expect(next.variations.map(({ value }) => value)).toEqual(["control", "one-page"]);
    expect(next.rules.production[0].variation).toBe("one-page");
    expect(next.rules.production[1].variationWeights).toEqual({ control: 10, "one-page": 90 });
    expect(next.force.production[0].variation).toBe("one-page");
    expect(next.disabledVariationValue).toBe("one-page");
  });

  test("a key keeps its place, and one that only starts the same stays", () => {
    expect(
      Object.keys(
        renameRoot({ "a.b": 1, ab: 2, "a[0]": 3, "a:append": 4 }, "a", "z") as Record<
          string,
          unknown
        >,
      ),
    ).toEqual(["z.b", "ab", "z[0]", "z:append"]);
  });
});

describe("removing", () => {
  test("a variable takes along what sets it, and no empty object is left", () => {
    const next = removeNamed(feature, "variable", "title") as typeof feature;

    expect(Object.keys(next.variablesSchema)).toEqual(["titles"]);
    expect(next.variations[1]).toEqual({ value: "new", weight: 50 });
    expect(next.rules.production[0].variables).toEqual({ titles: [] });
    expect(next.force.production[0]).toEqual({ conditions: "*", variation: "new" });
  });

  test("a variation leaves nothing that still gives it", () => {
    const next = removeNamed(feature, "variation", "new");
    expect(JSON.stringify(next)).not.toContain('"new"');
    expect(next).not.toHaveProperty("disabledVariationValue");
  });

  test("the last one takes the list with it", () => {
    const one = { variations: [{ value: "only" }], variablesSchema: { a: {} }, bucketBy: "userId" };
    expect(removeNamed(removeNamed(one, "variation", "only"), "variable", "a")).toEqual({
      bucketBy: "userId",
    });
  });
});
