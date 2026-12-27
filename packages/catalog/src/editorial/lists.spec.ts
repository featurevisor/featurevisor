import { compareLists, getCounterpart, orderLike } from "./lists";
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

test("one that is gone stood beside those that did not move since", () => {
  // The last one went first, so where that is now says nothing of the one before it
  expect(compare([everyone, dutch, german]).gone).toEqual([{ from: 2, before: 3, name: "nordic" }]);
  expect(compare([everyone, dutch, rule("copy", 5), nordic]).gone).toEqual([
    { from: 1, before: 3, name: "german" },
  ]);
});

test("one that was copied, changed and left behind is still told from its copy", () => {
  const assertion = (country: string, at = 20) => ({ at, context: { country, userId: country } });
  const [first, second, third] = ["nl", "de", "se"].map((country) => assertion(country));
  const copy = { at: 20, context: { country: "be", userId: "nl" } };
  const now = [{ ...third, at: 5 }, { ...first, at: 30 }, copy];
  const { gone, moved } = compare(now, "assertions", [first, second, third]);
  expect(gone).toEqual([{ from: 1, before: 2, name: undefined }]);
  // Of the two that are left each is where the other one was, so either may have moved
  expect(moved.map(([, from]) => from).sort()).toEqual([0, 2]);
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

describe("getCounterpart", () => {
  test("finds an item by its name, wherever it is by now", () => {
    const before = {
      rules: [
        { key: "a", percentage: 1 },
        { key: "b", percentage: 2 },
      ],
    };
    const after = { rules: [{ key: "b", percentage: 9 }] };
    expect(getCounterpart(after, before, ["rules", 0, "percentage"])).toBe(2);
  });

  test("has none for one that is new", () => {
    expect(
      getCounterpart(
        { rules: [{ key: "new", percentage: 1 }] },
        { rules: [{ key: "old", percentage: 2 }] },
        ["rules", 0],
      ),
    ).toBeUndefined();
  });

  test("finds one that is only called otherwise, unless that one is still there", () => {
    const old = { key: "old", percentage: 2 };
    const copy = { key: "copy", percentage: 2 };
    const read = (rules: unknown[]) =>
      getCounterpart({ rules }, { rules: [{ key: "first" }, old] }, ["rules", 0]);
    expect(read([copy])).toBe(old);
    expect(read([copy, old])).toBeUndefined();
  });

  test("knows a variation in its place by another name and with another share", () => {
    const variation = (value: string, weight: number, more = {}) => ({ value, weight, ...more });
    const before = { variations: [variation("control", 50), variation("roomy", 50)] };
    const read = (variations: unknown[]) =>
      getCounterpart({ variations }, before, ["variations", variations.length - 1, "value"]);
    expect(read([variation("control", 40), variation("airy", 60)])).toBe("roomy");
    // One more after both is new, whatever it says
    expect(read([...before.variations, variation("airy", 0)])).toBeUndefined();
    expect(
      read([variation("control", 40), variation("airy", 60, { description: "Other" })]),
    ).toBeUndefined();
  });

  test("goes by what an assertion says it is, or by its place once that is rewritten", () => {
    const before = { assertions: [{ description: "One" }, { description: "Two", at: 5 }] };
    expect(
      getCounterpart({ assertions: [{ description: "Two", at: 9 }] }, before, [
        "assertions",
        0,
        "at",
      ]),
    ).toBe(5);
    expect(
      getCounterpart(
        { assertions: [{ description: "One" }, { description: "Second", at: 5 }] },
        before,
        ["assertions", 1, "description"],
      ),
    ).toBe("Two");
  });

  test("finds one without a name by what it says, whatever came before it", () => {
    const [first, second] = [
      { segments: "eu", value: 1 },
      { segments: "us", value: 2 },
    ];
    const read = (overrides: unknown[], index: number) =>
      getCounterpart({ overrides }, { overrides: [first, second] }, ["overrides", index]);
    const added = { segments: "asia", value: 9 };
    const changed = { segments: "eu", value: 5 };
    expect(read([added, first, second], 0)).toBeUndefined();
    expect(read([added, first, second], 2)).toBe(second);
    expect(read([added, changed, second], 1)).toBe(first);
    expect(read([added, changed, second], 0)).toBeUndefined();
    expect(read([changed, second], 0)).toBe(first);
    // Of two that say the same, the copy is the one that comes after
    expect(read([first, { ...first }, second], 1)).toBeUndefined();
  });

  test("has a plain value in its place for one that was changed", () => {
    expect(getCounterpart([1, 5, 3], [1, 2, 3], [1])).toBe(2);
    expect(getCounterpart([1, 5, 2, 3], [1, 2, 3], [1])).toBeUndefined();
  });
});
