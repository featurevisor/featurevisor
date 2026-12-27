import { putInside, putOutside } from "./tree";

const menu = [
  { label: "Clothing", children: [{ label: "Cloaks" }, { label: "Boots" }] },
  { label: "Food" },
  { label: "Sale" },
];

describe("a list whose items hold others", () => {
  test("puts one in the one before it, after what that has", () => {
    expect(putInside(menu, "children", 1, 1)).toEqual([
      { label: "Clothing", children: [{ label: "Cloaks" }, { label: "Boots" }, { label: "Food" }] },
      { label: "Sale" },
    ]);
    // Which it may only come to be before by being moved as well
    expect(putInside(menu, "children", 1, 2)).toEqual([
      menu[0],
      { label: "Sale", children: [{ label: "Food" }] },
    ]);
  });

  test("takes one out, to come right after what it was in", () => {
    const next = putOutside(menu, "children", 0, 1);
    expect(next.map(({ label }) => label)).toEqual(["Clothing", "Boots", "Food", "Sale"]);
    expect(next[0]).toEqual({ label: "Clothing", children: [{ label: "Cloaks" }] });
  });

  test("leaves no empty list behind, unless one is asked for", () => {
    const one = [{ label: "Food", children: [{ label: "Waybread" }] }];
    expect(putOutside(one, "children", 0, 0)[0]).toEqual({ label: "Food" });
    expect(putOutside(one, "children", 0, 0, true)[0]).toEqual({ label: "Food", children: [] });
  });
});
