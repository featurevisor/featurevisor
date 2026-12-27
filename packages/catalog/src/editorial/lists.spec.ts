import { compareLists, orderLike } from "./lists";
import { merge } from "./merge";

const rule = (key: string, percentage = 100) => ({ key, percentage });
const [dutch, german, nordic, everyone] = ["dutch", "german", "nordic", "everyone"].map((key) =>
  rule(key),
);
const file = [dutch, german, nordic, everyone];

const compare = (now: unknown[], list = "rules", before: unknown[] = file) => {
  const { gone, moved } = compareLists(before, now, list);
  return { gone, moved: [...moved] };
};

test("nothing is gone or moved where items were only changed or added", () => {
  const nothing = { gone: [], moved: [] };
  expect(compare(file)).toEqual(nothing);
  expect(compare([dutch, rule("german", 5), nordic, everyone])).toEqual(nothing);
  expect(compare([dutch, german, rule("swiss"), nordic, everyone])).toEqual(nothing);
});

test("one that is gone is told by the one it stood before", () => {
  expect(compare([dutch, nordic, everyone]).gone).toEqual([{ from: 1, before: 1, name: "german" }]);
  expect(compare([dutch, everyone]).gone).toEqual([
    { from: 1, before: 1, name: "german" },
    { from: 2, before: 1, name: "nordic" },
  ]);
  expect(compare([dutch, german, nordic]).gone).toEqual([{ from: 3, before: 3, name: "everyone" }]);
  // Also with another in its place, though not when it only goes by another name
  expect(compare([dutch, rule("swiss", 5), nordic, everyone]).gone).toHaveLength(1);
  expect(compare([dutch, rule("deutsch"), nordic, everyone]).gone).toEqual([]);
});

test("a variation is not gone by being called otherwise and given another share", () => {
  const before = [
    { value: "control", weight: 50 },
    { value: "roomy", weight: 50 },
  ];
  const airy = { value: "airy", weight: 60 };
  expect(compare([{ value: "control", weight: 40 }, airy], "variations", before).gone).toEqual([]);
  expect(compare([airy], "variations", before).gone).toHaveLength(2);
});

test("one without a name is told by what it says", () => {
  const entries = [{ conditions: "a" }, { conditions: "b" }, { conditions: "c" }];
  expect(compare([entries[0], entries[2]], "force", entries).gone).toEqual([
    { from: 1, before: 1 },
  ]);
  const changed = [entries[0], { conditions: "d" }, entries[2]];
  expect(compare(changed, "force", entries).gone).toEqual([]);
});

test("only what was moved is, and both of two that swapped", () => {
  expect(compare([everyone, dutch, german, nordic]).moved).toEqual([[0, 3]]);
  expect(compare([german, nordic, dutch, everyone]).moved).toEqual([[2, 0]]);
  expect(compare([german, dutch, nordic, everyone]).moved).toEqual([
    [1, 0],
    [0, 1],
  ]);
});

test("what is gone can be put back without what else was changed", () => {
  const now = [rule("nordic", 5), dutch, everyone];
  const without = file.filter((each) => each !== german);
  expect(merge(without, now, file).value).toEqual([rule("nordic", 5), dutch, german, everyone]);
  expect(compare(now).moved).toEqual([
    [1, 0],
    [0, 2],
  ]);
});

test("the order can be put back without what else was changed", () => {
  const now = [everyone, rule("dutch", 5), nordic];
  const before = orderLike(file, now, "rules");
  expect(before).toEqual([everyone, dutch, nordic, german]);
  expect(merge(before, now, file).value).toEqual([rule("dutch", 5), nordic, everyone]);
});
