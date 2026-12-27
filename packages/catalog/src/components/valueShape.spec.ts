import {
  getColumns,
  getDifferences,
  getIdentity,
  getShape,
  needsQuotes,
  readJson,
  readMutation,
} from "./valueShape";

const methods = [
  { key: "card", label: "Card", fee: 0 },
  { key: "ideal", label: "iDEAL", fee: 0.29, isNew: true },
];

describe("how a value is laid out", () => {
  test("goes by what is in it", () => {
    expect(getShape("text").kind).toBe("plain");
    expect(getShape(null).kind).toBe("plain");
    expect(getShape({}).kind).toBe("empty");
    expect(getShape([]).kind).toBe("empty");
    expect(getShape(["nl", "de"]).kind).toBe("words");
    expect(getShape({ title: "Hello", cta: { label: "Go" } }).kind).toBe("rows");
    expect(getShape([["a"], ["b"]]).kind).toBe("items");
  });

  test("is no tree where what is within one of them is something else", () => {
    const words = [
      { key: "a", options: [{ key: "b" }] },
      { key: "c", options: ["x", "y"] },
    ];
    expect(getShape(words).kind).not.toBe("table");
  });

  test("is not read from JSON with numbers that would come to be others", () => {
    expect(readJson('{"id":12345678901234567890}')).toBeUndefined();
    expect(readJson('{"id":"12345678901234567890","share":0.1,"at":1735000000000}')).toBeDefined();
  });

  test("puts objects that are alike in a table, by their names where they have them", () => {
    expect(getShape(methods)).toEqual({
      kind: "table",
      columns: ["key", "label", "fee", "isNew"],
    });
    expect(getShape({ nl: { price: 5, days: 1 }, be: { price: 6, days: 2 } })).toEqual({
      kind: "table",
      columns: ["price", "days"],
      names: ["nl", "be"],
    });
    // One thing in common is what any two objects may have
    expect(getShape({ image: { url: "/a" }, link: { url: "/b" } }).kind).toBe("rows");
  });

  test("keeps a tree in one table", () => {
    const menu = [
      { label: "Food", url: "/food", children: [{ label: "Bread", url: "/food/bread" }] },
      { label: "Sale", url: "/sale" },
    ];
    expect(getShape(menu)).toEqual({
      kind: "table",
      columns: ["label", "url"],
      nest: "children",
    });
  });

  test("puts what a cell has no room for one below another", () => {
    expect(getShape([{ text: "x".repeat(400) }]).kind).toBe("items");
    expect(getShape([{ text: "two\nlines" }]).kind).toBe("items");
    const wide = Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`c${index}`, 1]));
    expect(getShape([wide]).kind).toBe("items");
    expect(getShape([{ a: 1 }, { b: 1 }, { c: 1 }]).kind).toBe("items");
  });

  test("has each column where the rows that have it do", () => {
    expect(
      getColumns([
        { kind: 1, text: 1 },
        { kind: 1, width: 1 },
      ]),
    ).toEqual(["kind", "text", "width"]);
    expect(getColumns([{ a: 1, c: 1 }, { a: 1, b: 1, c: 1 }, { d: 1 }])).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
  });
});

describe("text", () => {
  test("needs quotes only where it reads as something else, or as nothing", () => {
    for (const each of ["", "true", "null", "12", "-1.5", " a", "a ", "\n"])
      expect(needsQuotes(each)).toBe(true);
    for (const each of ["a", "12px", "true story", "a, b", "1.2.3", "a\nb"])
      expect(needsQuotes(each)).toBe(false);
  });
});

describe("how one value differs from another", () => {
  test("is told by what items go by", () => {
    expect(getIdentity(methods)).toBe("key");
    expect(getIdentity([{ key: "a" }, { key: "a" }])).toBeUndefined();
    const other = [
      { key: "invoice", label: "Invoice", fee: 1 },
      { ...methods[0], fee: 2 },
    ];
    expect(getDifferences(other, methods)).toEqual([
      { path: [], with: ["invoice"] },
      { path: ["card", "fee"], value: 2 },
      { path: [], without: ["ideal"] },
    ]);
  });

  test("goes no further than what is different", () => {
    expect(getDifferences(methods, structuredClone(methods))).toEqual([]);
    expect(getDifferences({ a: { b: 1, c: 2 } }, { a: { b: 1, c: 3 } })).toEqual([
      { path: ["a", "c"], value: 2 },
    ]);
    expect(getDifferences({ a: 1 }, { a: 1, b: 2 })).toEqual([{ path: [], without: ["b"] }]);
    expect(getDifferences(["a"], ["a", "b"])).toEqual([{ path: [], without: ["b"] }]);
    // Another order is all there is to say
    expect(getDifferences(["b", "a"], ["a", "b"])).toEqual([{ path: [], value: ["b", "a"] }]);
  });

  test("is what a mutation says", () => {
    expect(readMutation("cta.label", "Buy")).toEqual({ path: ["cta", "label"], value: "Buy" });
    expect(readMutation("[key=a.b].fee", 0)).toEqual({ path: ["a.b", "fee"], value: 0 });
    expect(readMutation("tags:append", "new")).toEqual({ path: ["tags"], with: ["new"] });
    expect(readMutation("tags:removeValue", "old")).toEqual({ path: ["tags"], without: ["old"] });
    expect(readMutation("cta.url:remove", null)).toEqual({ path: ["cta"], without: ["url"] });
    expect(readMutation("[key=card]:after", methods[1])).toEqual({ path: [], with: ["ideal"] });
  });
});
