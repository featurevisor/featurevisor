import { align, mergeLines } from "./lines";

describe("align", () => {
  const lines = (text: string) => text.split("");

  it("matches each line to its line on the longest common subsequence", () => {
    expect(align(lines("abcd"), lines("axcd"))).toEqual([0, -1, 2, 3]);
    expect(align(lines(""), lines("ab"))).toEqual([]);
    expect(align(lines("ab"), lines(""))).toEqual([-1, -1]);
  });

  it("matches a repeated line as early as it can, at either end", () => {
    expect(align(lines("xs"), lines("yss"))).toEqual([-1, 1]);
    expect(align(lines("yss"), lines("xs"))).toEqual([-1, -1, 1]);
  });

  it("aligns long texts that differ in a few lines", () => {
    const before = Array.from({ length: 20000 }, (_, index) => `line ${index}`);
    const after = [...before.slice(0, 10000), "added", ...before.slice(10000)];
    const matched = align(before, after);

    expect(matched[9999]).toBe(9999);
    expect(matched[10000]).toBe(10001);
    expect(matched[19999]).toBe(20000);
  });
});

describe("mergeLines", () => {
  it("puts new lines beside a line both renderings share, above it or below it", () => {
    // the writer moves the comment to a line of its own, so only "- a" is shared
    const source = "list: # why\n  - a\n";
    const base = "list:\n  # why\n  - a\n";
    expect(mergeLines(source, base, "list:\n  # why\n  - new\n  - a\n")).toBe(
      "list: # why\n  - new\n  - a\n",
    );
    expect(mergeLines(source, base, "list:\n  # why\n  - a\n  - new\n")).toBe(
      "list: # why\n  - a\n  - new\n",
    );
    expect(mergeLines(source, base, "list:\n  # changed\n  - a\n")).toBeUndefined();
  });

  it("replaces text the writer breaks into other lines, keeping other such text as it is", () => {
    const source = "a: >-\n  one\n  two\n\nb: >-\n  three\n  four\nc: 1\n";
    const base = "a: >-\n  one two\n\nb: >-\n  three four\nc: 1\n";
    expect(mergeLines(source, base, "a: new\n\nb: >-\n  three four\nc: 1\n")).toBe(
      "a: new\n\nb: >-\n  three\n  four\nc: 1\n",
    );
    expect(mergeLines(source, base, "a: >-\n  one two\n\nc: 1\n")).toBe(
      "a: >-\n  one\n  two\n\nc: 1\n",
    );
    expect(mergeLines("a: 1\nb: >-\n  one\n  two", "a: 1\nb: >-\n  one two", "a: 1")).toBe("a: 1");
  });

  it("replaces lines whose blank lines the writer leaves out", () => {
    const source = '{\n  "a": 1,\n\n  "b": 2\n}\n';
    expect(mergeLines(source, '{\n  "a": 1,\n  "b": 2\n}\n', '{\n  "a": 1\n}\n')).toBe(
      '{\n  "a": 1\n}\n',
    );
  });

  it("never drops a line the writer does not know, as a comment in a custom format", () => {
    const source = "# why\na = 1 # one\nb = 2\n# last\nc = 3\n";
    const base = "a = 1\nb = 2\nc = 3\n";
    expect(mergeLines(source, base, "a = 1\nb = 5\nc = 3\n")).toBe(
      "# why\na = 1 # one\nb = 5\n# last\nc = 3\n",
    );
    expect(mergeLines(source, base, "a = 5\nb = 2\nc = 3\n")).toBeUndefined();
    expect(mergeLines(source, base, "a = 1\nb = 5\nc = 6\n")).toBeUndefined();
  });
});
