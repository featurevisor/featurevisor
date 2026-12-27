import {
  applyChanges,
  getGiven,
  getSettings,
  isOrdered,
  readChange,
  toDifference,
  type Change,
} from "./changes";

describe("changes of a value", () => {
  it.each([
    ["title", { place: "title", deed: "set", side: undefined }],
    ["sections[id=recommended].title", { place: "sections.recommended.title", deed: "set" }],
    ["[0].title", { place: "[0].title", deed: "set" }],
    ["badges:append", { place: "badges", deed: "add" }],
    ["badges:prepend", { place: "badges", deed: "add", side: "start of" }],
    [":appendUnique", { place: "", deed: "add" }],
    ['[id="a.b"]:after', { place: "a.b", deed: "add", side: "after" }],
    ["badges:removeValue", { place: "badges", deed: "take" }],
    ["[id=sale]:remove", { place: "sale", deed: "remove" }],
  ])("reads %s", (path, expected) => {
    expect(readChange(path)).toEqual({ side: undefined, ...expected });
  });

  it.each([
    ["cta.label", "Buy", { path: ["cta", "label"], value: "Buy" }],
    ["[key=a.b].fee", 0, { path: ["a.b", "fee"], value: 0 }],
    ["tags:append", "new", { path: ["tags"], with: ["new"] }],
    ["tags:removeValue", "old", { path: ["tags"], without: ["old"] }],
    ["cta.url:remove", null, { path: ["cta"], without: ["url"] }],
    ["[key=card]:after", { key: "ideal", fee: 0 }, { path: [], with: ["ideal"] }],
  ])("is a difference of what %s says", (path, value, expected) => {
    expect(toDifference([path, value])).toEqual(expected);
  });

  it("comes to what datafiles have, and leaves out what cannot be done", () => {
    const value = { a: { b: 1 }, list: [{ id: 1, n: 1 }, { id: "two" }], tags: ["x"] };
    expect(
      applyChanges(value, [
        ["a.b", 2],
        ["list[id=1].n", 3],
        ["list[id=two]:remove", null],
        ["tags:appendUnique", "x"],
        ["tags:prepend", "w"],
        ["a.b.c", 1],
        ["a:append", 1],
      ]),
    ).toEqual({ a: { b: 2 }, list: [{ id: 1, n: 3 }], tags: ["w", "x"] });
    expect(value.a.b).toBe(1);
    expect(applyChanges(value, [["", 5]])).toBe(5);
    expect(applyChanges(undefined, [["a", 1]])).toBeUndefined();
  });

  it("knows where an order matters", () => {
    expect(isOrdered(["title", "cta.label", "[id=a].x", "[id=b]:remove"])).toBe(false);
    expect(isOrdered(["badges:append", "badges:prepend"])).toBe(true);
    expect(isOrdered(["cta", "cta.label"])).toBe(true);
    expect(isOrdered(["[0].x", "[id=b]:remove"])).toBe(true);
    expect(isOrdered(["[0].x", "title"])).toBe(true);
  });

  const base = {
    title: "Rows",
    rows: [
      { id: "one", rank: 1, label: "First", cells: [{ id: "a", size: 1 }] },
      { id: "two", rank: 2, label: "Second", cells: [{ id: "a", size: 2 }] },
    ],
  };
  const inOrder = (changes: Change[]) => applyChanges(base, changes);
  const added = { id: "two", rank: 3, label: "Added" };

  it.each<[string, Change, Change]>([
    ["two properties", ["rows[id=one].label", "A"], ["rows[rank=1].label", "B"]],
    ["two spellings", ["rows[id=one].label", "A"], ['rows[id="one"].label', "B"]],
    ["one that is chosen by another word", ["rows[id=one].id", "x"], ["rows[id=x].label", "B"]],
    ["one that is not there any more", ["rows[id=one].id", "x"], ["rows[id=one].label", "B"]],
    ["one that is another by now", ["rows[id=one]", added], ["rows[id=two].label", "B"]],
    ["one that comes before it", ["rows[id=one]:before", added], ["rows[id=two].label", "B"]],
    [
      "a list within one",
      ["rows[id=one].cells[id=a].id", "b"],
      ["rows[id=one].cells[id=b].size", 9],
    ],
  ])("goes by the order of changes to %s", (_, one, other) => {
    expect(inOrder([one, other])).not.toEqual(inOrder([other, one]));
    expect(isOrdered([one[0], other[0]])).toBe(true);
  });

  it.each<[string, Change, Change]>([
    ["two items", ["rows[id=one].label", "A"], ["rows[id=two].label", "B"]],
    ["two parts of one", ["rows[id=one].label", "A"], ['rows[id="one"].rank', 5]],
    ["one and the removal of another", ["rows[id=one].label", "A"], ["rows[id=two]:remove", true]],
    ["lists of two", ["rows[id=one].cells[id=a].size", 5], ["rows[id=two].cells[id=a].size", 6]],
    ["two places", ["title", "A"], ["rows[id=one].label", "B"]],
  ])("does not go by the order of changes to %s", (_, one, other) => {
    expect(inOrder([one, other])).toEqual(inOrder([other, one]));
    expect(isOrdered([one[0], other[0]])).toBe(false);
  });
});

describe("what a rule sets", () => {
  const feature = {
    variablesSchema: { hero: { defaultValue: { a: 1, b: { c: 1 } } }, "hero.old": {}, size: {} },
  };
  const row = {
    variables: { size: 2, "hero.b.c": 5, unknown: 1, "hero.old": 3, "hero.a": 4 },
    variableOverrides: { colour: [{ conditions: "*", value: "red" }], hero: [{ conditions: "x" }] },
  };

  it("is a variable at a time, in the order of its file", () => {
    const settings = getSettings(feature, row);
    expect(settings.map(({ name }) => name)).toEqual([
      "size",
      "hero",
      "unknown",
      "hero.old",
      "colour",
    ]);
    expect(settings[1]).toEqual({
      name: "hero",
      entries: [
        { key: "hero.b.c", path: "b.c", value: 5 },
        { key: "hero.a", path: "a", value: 4 },
      ],
      overrides: [{ conditions: "x" }],
    });
    expect(getGiven(settings[1], { a: 1, b: { c: 1 } })).toEqual({ a: 4, b: { c: 5 } });
    expect(getSettings(feature, undefined)).toEqual([]);
  });
});
