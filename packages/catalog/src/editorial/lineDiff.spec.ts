import { diffLines, putLinesBack } from "./lineDiff";
import { compareWords, getRows } from "./sourceChanges";

const file = `rules:
  - key: a
    percentage: 10
  - key: b
    percentage: 10
end: true
`;

/** Puts back every change there is, one at a time */
function putAllBack(now: string) {
  let text = now;
  for (let left = 20; left > 0; left--) {
    const [change] = diffLines(file, text);
    if (!change) break;
    const { from, to, text: was } = putLinesBack(text, change);
    text = text.slice(0, from) + was + text.slice(to);
  }
  return text;
}

describe("what changed in the lines of a file", () => {
  it("tells new, edited and gone lines apart", () => {
    expect(diffLines(file, file)).toEqual([]);
    expect(diffLines(file, file.replace("true", "false"))).toEqual([
      { at: 5, lines: ["end: false"], wasAt: 5, was: ["end: true"] },
    ]);
    expect(diffLines(file, file.replace("end: true\n", ""))).toEqual([
      { at: 5, lines: [], wasAt: 5, was: ["end: true"] },
    ]);
  });

  it("begins with what is furthest out, where any of alike lines could be the new ones", () => {
    const rule = "  - key: c\n    percentage: 10\n";
    const now = file.replace("  - key: b\n", `${rule}  - key: b\n`);
    expect(diffLines(file, now)).toEqual([
      { at: 3, lines: ["  - key: c", "    percentage: 10"], wasAt: 3, was: [] },
    ]);
  });

  it.each([
    ["one that is edited", file.replace("10", "20")],
    ["new ones at the start", `a: 1\nb: 2\n${file}`],
    ["new ones at the end", `${file}a: 1\nb: 2`],
    ["what is gone at the start", file.slice(7)],
    ["what is gone at the end", file.slice(0, 40)],
    ["all of it", ""],
    ["its last line break", file.trimEnd()],
    ["several", file.replace("rules", "rule").replace("  - key: b\n", "").replace("end", "\nEnd")],
  ])("puts back %s", (_, now) => {
    expect(putAllBack(now)).toBe(file);
  });
});

describe("the changes as they are read", () => {
  const toSegments = (text: string) => text.split("\n").map((line) => [{ text: line }]);

  it("has them among some lines that did not change, with the numbers of both", () => {
    const now = file.replace("rules:\n", "rules:\n  # who\n").replace("end: true", "end: false");
    const rows = getRows(diffLines(file, now), toSegments(file), toSegments(now));
    // Both are near enough to be read as one
    expect(rows).toHaveLength(1);
    expect(
      rows[0].map(({ sign, was, now, segments }) =>
        [sign, was ?? "", now ?? "", segments.map(({ text }) => text).join("")].join("|"),
      ),
    ).toEqual([
      " |1|1|rules:",
      "+||2|  # who",
      " |2|3|  - key: a",
      " |3|4|    percentage: 10",
      " |4|5|  - key: b",
      " |5|6|    percentage: 10",
      "−|6||end: true",
      "+||7|end: false",
      " |7|8|",
    ]);
  });

  it("tells the words that are not the same", () => {
    expect(compareWords("percentage: 10", "percentage: 25")).toEqual({
      was: { start: 12, end: 14 },
      now: { start: 12, end: 14 },
    });
    const words = (was: string, now: string) => {
      const found = compareWords(was, now)!;
      return [was.slice(found.was.start, found.was.end), now.slice(found.now.start, found.now.end)];
    };
    // Whole ones, however much of them is the same
    expect(words("percentage: 100", "percentage: 250")).toEqual(["100", "250"]);
    expect(words("bucketBy: userId", "bucketBuy: userId")).toEqual(["bucketBy", "bucketBuy"]);
    expect(words("sticky: true", "sticky: true # why")).toEqual(["", " # why"]);
    expect(words("- a and c", "- a and b and c")).toEqual(["", "b and "]);
    expect(compareWords("a: 1", "other: thing")).toBeUndefined();
  });
});
