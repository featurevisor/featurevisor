import {
  applyChanges,
  getGiven,
  getSettings,
  isOrdered,
  readChange,
  toDifference,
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
