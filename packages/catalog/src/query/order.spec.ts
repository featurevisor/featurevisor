import { parseFql } from "./fql";
import { orderFql, orderOf, orderWords, startsDescending } from "./order";

const read = (query: string) => {
  const { report, errors } = parseFql(query, { environments: ["production"] });
  expect(errors).toEqual([]);
  return report!;
};
/** The query in the order of its column at an index, which still has to parse */
const by = (query: string, index: number, descending = false) => {
  const ordered = orderFql(query, read(query).columns[index], descending);
  read(ordered);
  return ordered;
};

describe("orderFql", () => {
  it("adds an order on a line of its own, or on the only line", () => {
    expect(by("FROM features\nSELECT key, created\n", 1, true)).toBe(
      "FROM features\nSELECT key, created\nORDER BY created DESC",
    );
    expect(by("FROM features SELECT key", 0)).toBe("FROM features SELECT key ORDER BY key");
  });

  it("replaces the order there is and leaves everything around it", () => {
    expect(
      by(
        "FROM features\nORDER BY owner, key DESC\n# The newest ten\nLIMIT 10\nSELECT key, created",
        1,
      ),
    ).toBe("FROM features\nORDER BY created\n# The newest ten\nLIMIT 10\nSELECT key, created");
  });

  it("goes before LIMIT and PIVOT BY, as people write them", () => {
    expect(by("FROM features\nSELECT key\nLIMIT 5", 0)).toBe(
      "FROM features\nSELECT key\nORDER BY key\nLIMIT 5",
    );
  });

  it("names a column by its heading, or by what it reads where that is no single word", () => {
    expect(by("FROM features SELECT key AS Feature", 0)).toMatch(/ORDER BY Feature$/);
    expect(by("FROM features SELECT owner, count() GROUP BY owner", 1, true)).toMatch(
      /ORDER BY count\(\) DESC$/,
    );
    expect(by("FROM features SELECT key, metadata.jira", 1)).toMatch(/ORDER BY metadata.jira$/);
    expect(
      by("FROM features\nCONTEXT { country: 'nl' }\nSELECT key, feature(key).variation", 1),
    ).toMatch(/ORDER BY feature\(key\).variation$/);
  });
});

describe("a column's order", () => {
  it("is what the report is sorted by first", () => {
    const report = read("FROM features SELECT key, created AS When ORDER BY When DESC, key");
    expect(report.columns.map((column) => orderOf(report, column))).toEqual([null, "descending"]);
    const unsorted = read("FROM features SELECT key");
    expect(orderOf(unsorted, unsorted.columns[0])).toBeNull();
  });

  it("starts where people want it to, in their words", () => {
    const { columns } = read("FROM features SELECT key, created");
    expect(columns.map(startsDescending)).toEqual([false, true]);
    expect(columns.map((column) => orderWords(column, true))).toEqual(["Z to A", "Newest first"]);
    expect(columns.map((column) => orderWords(column, false))).toEqual(["A to Z", "Oldest first"]);
  });
});
