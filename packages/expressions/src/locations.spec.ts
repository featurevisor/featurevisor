import { CONDITION_LOCATIONS, visitConditionLocations } from "./locations";

/** Every location that is visited, as `location path conditions` */
function visited(type: Parameters<typeof visitConditionLocations>[0], definition: unknown) {
  const found: string[] = [];
  visitConditionLocations(type, definition, (location, conditions, path) =>
    found.push(`${location} /${path.join("/")} ${conditions}`),
  );
  return found;
}

describe("expressions: condition locations", () => {
  it("visits a segment's conditions", () => {
    expect(visited("segment", { conditions: "a" })).toEqual(["segments /conditions a"]);
  });

  it("visits a feature's rules, force entries and overrides, by environment or not", () => {
    const rule = { conditions: "rule", variableOverrides: { color: [{ conditions: "red" }] } };
    const variations = [
      { value: "control" },
      { value: "b", variableOverrides: { color: [{ conditions: "x" }, { conditions: "y" }] } },
    ];

    expect(
      visited("feature", { conditions: "a", rules: [rule], force: [{ conditions: "f" }] }),
    ).toEqual([
      "features /conditions a",
      "rules /rules/0/conditions rule",
      "featureVariableOverrides /rules/0/variableOverrides/color/0/conditions red",
      "force /force/0/conditions f",
    ]);
    expect(
      visited("feature", {
        conditions: "a",
        rules: { staging: [{ conditions: "s" }], production: [rule] },
        force: { production: [{ conditions: "f" }] },
        variations,
      }),
    ).toEqual([
      "features /conditions a",
      "rules /rules/staging/0/conditions s",
      "rules /rules/production/0/conditions rule",
      "featureVariableOverrides /rules/production/0/variableOverrides/color/0/conditions red",
      "force /force/production/0/conditions f",
      "featureVariableOverrides /variations/1/variableOverrides/color/0/conditions x",
      "featureVariableOverrides /variations/1/variableOverrides/color/1/conditions y",
    ]);
  });

  it("visits a global variable's overrides, and those inside them", () => {
    const overrides = [{ conditions: "outer", overrides: [{ conditions: "inner" }] }];

    expect(visited("variable", { conditions: "a", overrides })).toEqual([
      "variables /conditions a",
      "variableOverrides /overrides/0/conditions outer",
      "variableOverrides /overrides/0/overrides/0/conditions inner",
    ]);
    expect(visited("variable", { conditions: "a", overrides: { production: overrides } })).toEqual([
      "variables /conditions a",
      "variableOverrides /overrides/production/0/conditions outer",
      "variableOverrides /overrides/production/0/overrides/0/conditions inner",
    ]);
  });

  it("visits a schema's mutations and issues, at every node and inside each other", () => {
    expect(
      visited("schema", {
        mutations: { production: [{ conditions: "m", mutations: [{ conditions: "mm" }] }] },
        issues: [{ conditions: "i", issues: [{ conditions: "ii" }] }],
        properties: { name: { issues: [{ conditions: "property" }] } },
        items: { issues: [{ conditions: "item" }] },
        additionalProperties: { issues: [{ conditions: "other" }] },
        oneOf: [{ type: "string" }, { mutations: [{ conditions: "branch" }] }],
      }),
    ).toEqual([
      "schemas /mutations/production/0/conditions m",
      "schemas /mutations/production/0/mutations/0/conditions mm",
      "schemas /issues/0/conditions i",
      "schemas /issues/0/issues/0/conditions ii",
      "schemas /properties/name/issues/0/conditions property",
      "schemas /items/issues/0/conditions item",
      "schemas /additionalProperties/issues/0/conditions other",
      "schemas /oneOf/1/mutations/0/conditions branch",
    ]);
  });

  it("passes over what is not as a definition should be, for lint to say", () => {
    for (const nothing of [undefined, null, "text", []]) {
      expect(visited("feature", nothing)).toEqual([]);
    }
    expect(
      visited("feature", {
        rules: { production: "all", staging: [null, "all"] },
        force: "none",
        variations: ["control", { variableOverrides: { color: "red", size: [null] } }],
      }),
    ).toEqual(["features /conditions undefined"]);
    expect(visited("schema", { properties: { name: "string" }, oneOf: ["string"] })).toEqual([]);
  });

  it("names no location that `allowedConditions` does not have", () => {
    const definition = {
      conditions: "a",
      rules: [{ variableOverrides: { color: [{}] } }],
      force: [{}],
      overrides: [{}],
      issues: [{}],
    };
    const found = (["segment", "feature", "variable", "schema"] as const).flatMap((type) =>
      visited(type, definition).map((line) => line.split(" ")[0]),
    );

    expect([...new Set(found)].sort()).toEqual([...CONDITION_LOCATIONS].sort());
  });
});
