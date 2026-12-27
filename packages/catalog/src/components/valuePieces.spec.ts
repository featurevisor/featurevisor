import { getShown, readPieces, writePieces } from "./valuePieces";

const tell = (value: unknown) =>
  getShown(value)
    .map(({ text }) => text)
    .join("");

describe("a value told in short", () => {
  test("names what there is room for, and counts the rest", () => {
    expect(tell(false)).toBe("false");
    expect(tell("4.2.0")).toBe("4.2.0");
    expect(tell([{ key: "card" }, { key: "ideal" }])).toBe("[card, ideal]");
    expect(tell({ columns: 2, sticky: true })).toBe("columns 2, sticky true");
    expect(tell(Array.from({ length: 2000 }, (_, index) => ({ key: `p${index}` })))).toBe(
      "[p0, p1, p2, p3, p4, p5, p6, p7, p8 and 1991 more]",
    );
  });

  test("is the same once written to an index and read again", () => {
    for (const value of ["", "empty", 5, [], {}, { a: { b: [1, "x, y"] } }, ["nl"], "1name"]) {
      const pieces = getShown(value);
      expect(readPieces(JSON.parse(JSON.stringify(writePieces(pieces))))).toEqual(pieces);
    }
  });
});
