import { findTaker } from "./reached";
import type { Read } from "./schemas";

const SEGMENTS: Record<string, unknown> = {
  germany: { attribute: "country", operator: "equals", value: "de" },
  dach: [{ attribute: "country", operator: "in", value: ["de", "at", "ch"] }],
  benelux: "country in ['be', 'nl', 'lu']",
  staff: { attribute: "role", operator: "contains", value: "staff" },
};
const read = ((kind: string, key: string) =>
  kind === "segment" && key in SEGMENTS ? { conditions: SEGMENTS[key] } : undefined) as Read;

const take = (...conditions: unknown[]) =>
  findTaker(
    conditions.map((each) => ({ conditions: each })),
    conditions.length - 1,
    read,
    { namespaceCharacter: "." },
  );

describe("whether an entry is ever reached", () => {
  test("not where one above it is for all of its users", () => {
    expect(take("dach", "germany")).toBe(0);
    expect(take("staff", "dach", "germany")).toBe(1);
    expect(take("*", "staff")).toBe(0);
    expect(take("staff", "staff")).toBe(0);
    expect(take("country in ['de', 'fr']", "germany and platform == 'ios'")).toBe(0);
    // Every way to match has to be taken, though not by the same part
    expect(take({ or: ["dach", "benelux"] }, "country in ['de', 'nl']")).toBe(0);
    expect(take({ or: ["dach", "benelux"] }, "country == 'de' or country == 'nl'")).toBe(0);
    expect(take({ not: ["benelux"] }, "germany")).toBe(0);
    expect(take("country != 'nl'", "dach")).toBe(0);
    expect(take("staff", ["staff", "germany"])).toBe(0);
  });

  test("and nothing where some of them may be left for it", () => {
    expect(take("germany", "dach")).toBeUndefined();
    expect(take("dach", "benelux")).toBeUndefined();
    expect(take("staff", "germany")).toBeUndefined();
    expect(take(["dach", "staff"], "germany")).toBeUndefined();
    expect(take("dach", { or: ["germany", "staff"] })).toBeUndefined();
    expect(take("dach", { not: ["benelux"] })).toBeUndefined();
    // What is not known, or not said yet, says nothing
    expect(take("dach", "unknown")).toBeUndefined();
    expect(take(undefined, "germany")).toBeUndefined();
    expect(take("dach", "")).toBeUndefined();
    expect(take("dach", "country ==")).toBeUndefined();
    expect(take("germany")).toBeUndefined();
  });

  test("nor where the one above goes on to the next", () => {
    const items = [{ conditions: "dach", continue: true }, { conditions: "germany" }];
    expect(findTaker(items, 1, read, {})).toBeUndefined();
  });

  test("gives up where there is too much to look into", () => {
    const any = (name: string) => ({
      or: Array.from({ length: 9 }, (_, value) => ({ attribute: name, operator: "equals", value })),
    });
    expect(take("dach", ["germany", any("a"), any("b")])).toBeUndefined();
    SEGMENTS.loop = "loop";
    expect(take("dach", "loop")).toBeUndefined();
  });
});
