import type { CatalogIndex } from "../types";
import { getSources } from "./composition";

jest.mock("./state", () => ({}));

test("a variable is made of whatever comes to a value", () => {
  const index = {
    entities: {
      variable: [
        { key: "own" },
        { key: "limit", description: "How many" },
        { key: "old", archived: true },
      ],
      feature: [{ key: "sale", hasVariations: true, variableKeys: ["title"] }, { key: "plain" }],
    },
  } as unknown as CatalogIndex;
  expect(getSources(index, "own").map(({ value, label }) => [label, JSON.parse(value)])).toEqual([
    ["limit", { variable: "limit" }],
    ["sale", { feature: "sale" }],
    ["sale / variation", { feature: "sale", variation: true }],
    ["sale / title", { feature: "sale", variable: "title" }],
    ["plain", { feature: "plain" }],
  ]);
  expect(getSources(null)).toEqual([]);
});
