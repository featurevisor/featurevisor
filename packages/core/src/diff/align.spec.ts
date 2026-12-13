import { align } from "../rewrite/lines";
import { alignLines } from "./align";
import { lineDiff } from "./details";

/** A matching is valid when every matched pair is equal and both sides only move forward */
function expectValid(a: string[], b: string[], matched: number[]) {
  let last = -1;
  matched.forEach((to, from) => {
    if (to === -1) return;
    expect(a[from]).toBe(b[to]);
    expect(to).toBeGreaterThan(last);
    last = to;
  });
}

const matches = (matched: number[]) => matched.filter((to) => to !== -1).length;

describe("core: diff line alignment", () => {
  it("aligns as the longest common subsequence does while that is cheap", () => {
    // a seeded generator, so every run checks the same cases
    let seed = 7;
    const next = () => (seed = (seed * 48271) % 2147483647);
    for (let round = 0; round < 500; round++) {
      const lines = (length: number) => Array.from({ length }, () => `line ${next() % 6}`);
      const a = lines(next() % 30);
      const b = lines(next() % 30);
      const matched = alignLines(a, b);
      expectValid(a, b, matched);
      expect(matched).toEqual(align(a, b));
    }
  });

  it("anchors a long value changed at both ends on its unique lines, in linear memory", () => {
    const a = Array.from({ length: 30_000 }, (_, index) => `k${index}: v${index}`);
    const b = [...a];
    b[0] = "k0: changed";
    b[b.length - 1] = "k29999: changed";
    const started = Date.now();
    const matched = alignLines(a, b);
    expect(Date.now() - started).toBeLessThan(2_000);
    expectValid(a, b, matched);
    expect(matches(matched)).toBe(a.length - 2);
    const lines = lineDiff(a, b);
    expect(lines.filter((line) => line.kind !== " ")).toEqual([
      { kind: "-", text: "k0: v0" },
      { kind: "+", text: "k0: changed" },
      { kind: "-", text: "k29999: v29999" },
      { kind: "+", text: "k29999: changed" },
    ]);
    expect(lines.length).toBeLessThan(20);
  });

  it("reads a long gap with nothing unique to anchor on as removed and added", () => {
    const a = Array.from({ length: 3_000 }, (_, index) => `same ${index % 2}`);
    const b = Array.from({ length: 3_000 }, (_, index) => `other ${index % 2}`);
    const matched = alignLines(["first", ...a], ["first", ...b]);
    expect(matches(matched)).toBe(1);
  });
});
