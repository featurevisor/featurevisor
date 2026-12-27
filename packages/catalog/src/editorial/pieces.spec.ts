import {
  findRows,
  findSettings,
  findVariables,
  getSettingPiece,
  nameRows,
  readPiece,
  tellWhere,
  withRows,
  withSettings,
  writePiece,
} from "./pieces";

const feature = {
  variablesSchema: { hero: { type: "object" }, size: { type: "integer" } },
  variations: [{ value: "control" }, { value: "bold" }],
};
const rule = { key: "benelux", conditions: "country == 'nl'", percentage: 50 };

describe("a piece of a file", () => {
  it("is text that reads back as the same", () => {
    const text = writePiece([{ ...rule, variables: { "hero.title": "Hi: there" } }]);
    expect(text.split("\n")[0]).toBe("- key: benelux");
    expect(readPiece(text)).toEqual([{ ...rule, variables: { "hero.title": "Hi: there" } }]);
    expect(readPiece(writePiece(rule, "json"))).toEqual(rule);
  });

  it("is read where it was selected from its first letter on", () => {
    expect(readPiece("- key: a\n        percentage: 5\n        on: x")).toEqual([
      { key: "a", percentage: 5, on: "x" },
    ]);
    expect(readPiece("key: a\n        percentage: 5\n")).toEqual({ key: "a", percentage: 5 });
    expect(readPiece("hero:\n      title: Hi\n")).toEqual({ hero: { title: "Hi" } });
  });

  it("is not some words, nor what no parser takes", () => {
    for (const text of ["Hello there", "12", "", "{ a: ["]) {
      expect(readPiece(text)).toBeUndefined();
    }
  });
});

describe("what was copied", () => {
  it("is found under the headings it had", () => {
    expect(findRows({ rules: { production: [rule] } }, "rule")).toEqual([rule]);
    expect(findRows(rule, "rule")).toEqual([rule]);
    expect(findRows([rule, { conditions: "*" }], "rule")).toBeUndefined();
    expect(findRows([rule], "force")).toBeUndefined();
    expect(findRows([{ conditions: "*", value: 1 }], "override")).toHaveLength(1);
    expect(findVariables({ variablesSchema: { a: { type: "string" } } })).toEqual({
      a: { type: "string" },
    });
  });

  it("does not take what defines a variable for what one is given", () => {
    const feature = { variablesSchema: { hero: { type: "object" } } };
    expect(findSettings(feature, { hero: { type: "sale" } })).toBeDefined();
    expect(findSettings(feature, { hero: { type: "object", defaultValue: {} } })).toBeUndefined();
  });

  it("says something of variables, with its headings or by names that are known", () => {
    expect(findSettings(feature, { variables: { hero: {} } })).toEqual({ variables: { hero: {} } });
    expect(findSettings(feature, { "hero.title": "Hi", size: 1 })).toEqual({
      variables: { "hero.title": "Hi", size: 1 },
    });
    expect(findSettings(feature, { title: "Hi" })).toBeUndefined();
    expect(findSettings(feature, {})).toBeUndefined();
  });

  it("says where it goes", () => {
    expect(tellWhere([rule])).toMatch(/Rules tab/);
    expect(tellWhere({ conditions: "*", value: 1 })).toMatch(/Overrides tab/);
    expect(tellWhere({ variables: { size: 1 } })).toMatch(/rule or the variation/);
    expect(tellWhere({ a: 1 })).toBeUndefined();
  });

  it("is called what it is", () => {
    expect(nameRows("rule", [rule])).toBe("rule benelux");
    expect(nameRows("force", [{}, {}])).toBe("2 entries");
    expect(nameRows("variableOverride", [{ conditions: "*" }])).toBe("override");
  });
});

describe("rows that are pasted", () => {
  const everyone = { key: "everyone", conditions: "*", percentage: 100 };

  it("come after the one that was pointed at, and before the one for everyone", () => {
    const names = (list: unknown[]) => list.map((row) => (row as typeof rule).key);
    const first = withRows(feature, "rule", [rule, everyone], [rule], 0);
    expect(names(first.list)).toEqual(["benelux", "benelux-2", "everyone"]);
    expect(first.index).toBe(1);
    expect(names(withRows(feature, "rule", [rule, everyone], [rule, rule]).list)).toEqual([
      "benelux",
      "benelux-2",
      "benelux-3",
      "everyone",
    ]);
    expect(withRows(feature, "rule", [], [rule]).list).toEqual([rule]);
  });

  it("leave behind what the feature does not have, and say so", () => {
    const { list, missing } = withRows(
      feature,
      "rule",
      [],
      [
        {
          ...rule,
          variation: "calm",
          variables: { size: 2, "gone.title": "Hi" },
          variableOverrides: { gone: [{ conditions: "*", value: 1 }] },
        },
      ],
    );
    expect(list).toEqual([{ ...rule, variables: { size: 2 } }]);
    expect(missing).toEqual(["gone", "calm"]);
  });

  it("are as their new list has them", () => {
    const override = { key: "nl", conditions: "markets.nl", value: 1, continue: true };
    expect(withRows({}, "variableOverride", [], [override]).list).toEqual([
      { conditions: "markets.nl", value: 1 },
    ]);
    expect(withRows({}, "override", [], [{ conditions: "markets.nl", value: 1 }]).list).toEqual([
      { key: "nl", conditions: "markets.nl", value: 1 },
    ]);
    const variation = { value: "bold", weight: 40 };
    expect(withRows(feature, "variation", feature.variations, [variation]).list[2]).toEqual({
      value: "bold-2",
      weight: 0,
    });
  });
});

describe("variables that are pasted", () => {
  const from = {
    ...rule,
    variables: { size: 3, "hero.title": "Hi" },
    variableOverrides: { hero: [{ conditions: "vip", mutate: { title: "Yo" } }] },
  };

  it("take the place of what a row says of the same ones", () => {
    const piece = getSettingPiece(feature, from, "hero");
    expect(piece).toEqual({
      variables: { "hero.title": "Hi" },
      variableOverrides: from.variableOverrides,
    });
    const to = { ...rule, variables: { hero: { title: "Old" }, size: 1 } };
    expect(withSettings(feature, to, piece, true)).toEqual({
      row: {
        ...rule,
        variables: { "hero.title": "Hi", size: 1 },
        variableOverrides: from.variableOverrides,
      },
      names: ["hero"],
      missing: [],
    });
  });

  it("go without what some get where nobody can be told apart", () => {
    const piece = getSettingPiece(feature, from, "hero");
    expect(withSettings(feature, { conditions: "*" }, piece, false).row).toEqual({
      conditions: "*",
      variables: { "hero.title": "Hi" },
    });
  });
});
