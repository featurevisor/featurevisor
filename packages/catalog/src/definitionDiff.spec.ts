import { getDifferences } from "./definitionDiff";

describe("getDifferences", () => {
  it("goes as deep as the parts can be compared, and groups environments that agree", () => {
    expect(
      getDifferences([
        [
          "dev",
          {
            variations: [
              { value: "a", weight: 50 },
              { value: "b", weight: 50 },
            ],
          },
        ],
        [
          "staging",
          {
            variations: [
              { value: "a", weight: 80 },
              { value: "b", weight: 20 },
            ],
          },
        ],
        [
          "production",
          {
            variations: [
              { weight: 80, value: "a" },
              { value: "b", weight: 20 },
            ],
          },
        ],
      ]),
    ).toEqual([
      {
        path: ["variations", "a", "weight"],
        values: [
          { environments: ["dev"], value: 50 },
          { environments: ["staging", "production"], value: 80 },
        ],
      },
      {
        path: ["variations", "b", "weight"],
        values: [
          { environments: ["dev"], value: 50 },
          { environments: ["staging", "production"], value: 20 },
        ],
      },
    ]);
  });

  it("shows a part one environment is without as undefined there", () => {
    expect(
      getDifferences([
        ["dev", { tags: ["web"], a: 1 }],
        ["production", { a: 1 }],
      ]),
    ).toEqual([
      {
        path: ["tags"],
        values: [
          { environments: ["dev"], value: ["web"] },
          { environments: ["production"], value: undefined },
        ],
      },
    ]);
  });

  it("keeps conditions and descriptions whole", () => {
    const dev = { conditions: [{ attribute: "a", operator: "equals", value: 1 }] };
    const production = { conditions: [{ attribute: "a", operator: "equals", value: 2 }] };
    expect(
      getDifferences([
        ["dev", dev],
        ["production", production],
      ]),
    ).toMatchObject([
      {
        path: ["conditions"],
        values: [{ value: dev.conditions }, { value: production.conditions }],
      },
    ]);
  });

  it("says when only the order of a list differs, as it decides who gets what", () => {
    const [a, b] = [{ value: "a" }, { value: "b" }];
    expect(
      getDifferences([
        ["dev", { variations: [a, b] }],
        ["production", { variations: [b, a] }],
      ]),
    ).toMatchObject([{ path: ["variations"] }]);
  });

  it("finds nothing where only the order of properties differs", () => {
    expect(
      getDifferences([
        ["dev", { a: 1, b: 2 }],
        ["production", { b: 2, a: 1 }],
      ]),
    ).toEqual([]);
    expect(getDifferences([["dev", { a: 1 }]])).toEqual([]);
  });
});
