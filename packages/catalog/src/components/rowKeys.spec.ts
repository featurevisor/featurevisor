import { followRows, startRows } from "./rowKeys";

const [first, second, third] = [{ at: 1 }, { at: 2 }, { at: 3 }];
const read = (items: unknown[], from: unknown[] = [first, second, third]) =>
  followRows(startRows(from), items).keys;

describe("followRows", () => {
  test("has the very same for a list that did not change", () => {
    const rows = startRows([first, second]);
    expect(followRows(rows, [first, second])).toBe(rows);
  });

  test("keeps the key of a row that is changed in its place", () => {
    expect(read([first, { at: 9 }, third])).toEqual([0, 1, 2]);
  });

  test("gives one that comes in a new key, and the others keep theirs", () => {
    expect(read([first, { at: 9 }, second, third])).toEqual([0, 3, 1, 2]);
    expect(read([{ at: 9 }, first, second, third])).toEqual([3, 0, 1, 2]);
  });

  test("tells a copy from the one it is of, which is before it", () => {
    expect(read([first, { ...first }, second, third])).toEqual([0, 3, 1, 2]);
    expect(read([first, second, third, { ...third }])).toEqual([0, 1, 2, 3]);
  });

  test("follows those that move, and leaves out one that is gone", () => {
    expect(read([third, first, second])).toEqual([2, 0, 1]);
    expect(read([first, third])).toEqual([0, 2]);
  });

  test("knows the one that another went into, or came out of", () => {
    const holder = { overrides: [second] };
    expect(read([holder, third])).toEqual([0, 2]);
    expect(read([first, second], [holder])).toEqual([0, 1]);
    const [one, other] = [
      { key: "one", at: 1 },
      { key: "other", at: 2 },
    ];
    expect(read([{ ...other, at: 3 }], [one, other])).toEqual([1]);
  });

  test("never gives a key a second time", () => {
    const one = followRows(startRows([first, second]), [first]);
    expect(followRows(one, [first, second]).keys).toEqual([0, 2]);
  });
});
