import {
  arrange,
  findNearest,
  moveItem,
  moveKey,
  type Place,
  moveInside,
  moveOutside,
} from "./arrange";

const rows: Place[] = [40, 80, 40].map((height, index) => ({
  left: 0,
  top: [0, 40, 120][index],
  width: 300,
  height,
}));
const none = { x: 0, y: 0 };

test("an item or a property is moved to another place, and nothing else changes", () => {
  expect(moveItem(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);
  expect(moveItem(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
  expect(Object.keys(moveKey({ name: 1, email: 2, plan: 3 }, 2, 1))).toEqual([
    "name",
    "plan",
    "email",
  ]);
});

describe("rows", () => {
  test("make room by the height of the one that is moved", () => {
    const tops = arrange(rows, [1, 0, 2], "rows", none, 300).map(({ top }) => top);
    expect(tops).toEqual([80, 0, 120]);
  });

  test("keep the space between them", () => {
    const spaced = rows.map((row, index) => ({ ...row, top: row.top + index * 12 }));
    const tops = arrange(spaced, [1, 0, 2], "rows", { x: 0, y: 12 }, 300).map(({ top }) => top);
    expect(tops).toEqual([92, 0, 144]);
  });

  test("give way once something is past half of them", () => {
    const at = (top: number) => findNearest(rows, 0, { left: 0, top }, "rows", none, 300);
    expect(at(0)).toBe(0);
    expect(at(39)).toBe(0);
    expect(at(41)).toBe(1);
    expect(at(119)).toBe(2);
  });
});

describe("words", () => {
  const words: Place[] = [
    { left: 0, top: 0, width: 40, height: 24 },
    { left: 48, top: 0, width: 100, height: 24 },
    { left: 0, top: 32, width: 60, height: 24 },
  ];
  const spacing = { x: 8, y: 8 };

  test("go on to the next line where the width ends", () => {
    expect(arrange(words, [0, 1, 2], "words", spacing, 160)).toEqual([
      { left: 0, top: 0 },
      { left: 48, top: 0 },
      { left: 0, top: 32 },
    ]);
    expect(arrange(words, [0, 2, 1], "words", spacing, 160)).toEqual([
      { left: 0, top: 0 },
      { left: 0, top: 32 },
      { left: 48, top: 0 },
    ]);
  });

  test("are found on whichever line something is dragged to", () => {
    const at = (left: number, top: number) =>
      findNearest(words, 0, { left, top }, "words", spacing, 160);
    expect(at(0, 0)).toBe(0);
    expect(at(110, 2)).toBe(1);
    expect(at(70, 30)).toBe(2);
  });
});

describe("one in another", () => {
  const list = [
    { key: "a", overrides: [{ key: "x" }], description: "first" },
    { key: "b", value: 1 },
    { key: "c" },
  ];

  test("goes in the one before it, as its last", () => {
    const [a, c] = moveInside(list, "overrides", 1, 1);
    expect(a.overrides).toEqual([{ key: "x" }, { key: "b", value: 1 }]);
    expect(c).toBe(list[2]);
    // Dragged to another place first
    expect(moveInside(list, "overrides", 2, 1)[0].overrides).toEqual([{ key: "x" }, { key: "c" }]);
    expect(moveInside(list, "overrides", 0, 0)).toEqual(list);
    const named = moveInside(list, "overrides", 1, 1, (item, others) => ({
      ...item,
      key: `${item.key}-${others.length}`,
    }));
    expect((named[0].overrides as Array<{ key: string }>)[1].key).toBe("b-1");
  });

  test("comes out after the one it was in, and leaves no empty list", () => {
    const out = moveOutside(list, "overrides", 0, 0);
    expect(out.map(({ key }) => key)).toEqual(["a", "x", "b", "c"]);
    expect("overrides" in out[0]).toBe(false);
    const two = moveInside(list, "overrides", 1, 1);
    const [a, b] = moveOutside(two, "overrides", 0, 1);
    expect(Object.keys(a)).toEqual(["key", "overrides", "description"]);
    expect(b).toEqual({ key: "b", value: 1 });
  });
});
