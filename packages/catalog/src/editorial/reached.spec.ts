import { findUnreached } from "./reached";
import type { Read } from "./schemas";

const SEGMENTS: Record<string, unknown> = {
  germany: { attribute: "country", operator: "equals", value: "de" },
  dach: [{ attribute: "country", operator: "in", value: ["de", "at", "ch"] }],
  benelux: "country in ['be', 'nl', 'lu']",
  staff: { attribute: "role", operator: "contains", value: "staff" },
};
const read = ((kind: string, key: string) =>
  kind === "segment" && key in SEGMENTS ? { conditions: SEGMENTS[key] } : undefined) as Read;

const find = (items: unknown[], before?: unknown[]) =>
  Object.fromEntries(findUnreached(items, before, read, { namespaceCharacter: "." }));
const only = (...conditions: unknown[]) => conditions.map((each) => ({ conditions: each }));

/** Which one takes the users of the last of them */
const take = (...conditions: unknown[]) => {
  const last = conditions.length - 1;
  const [taker] =
    Object.entries(find(only(...conditions))).find(([, rows]) => rows.includes(last)) ?? [];
  return taker === undefined ? undefined : Number(taker);
};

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
    expect(find(items)).toEqual({});
  });

  test("gives up where there is too much to look into", () => {
    const any = (name: string) => ({
      or: Array.from({ length: 9 }, (_, value) => ({ attribute: name, operator: "equals", value })),
    });
    expect(take("dach", ["germany", any("a"), any("b")])).toBeUndefined();
    SEGMENTS.loop = "loop";
    expect(take("dach", "loop")).toBeUndefined();
  });

  test("only tells what is news since the file, by the one that takes them", () => {
    const items = only("staff", "dach", "germany", "country == 'at'", "benelux");
    expect(find(items)).toEqual({ 1: [2, 3] });
    // As the file has it already, wherever they were
    expect(find(items, only("dach", "country == 'at'", "germany"))).toEqual({});
    expect(find(items, only("dach", "germany"))).toEqual({ 1: [3] });
    expect(find([...only("*"), ...items], items)).toEqual({ 0: [1, 2, 5] });
  });

  test("looks again once a segment is there, or is another one", () => {
    const items = only("later", "germany");
    const segments: Record<string, unknown> = { germany: { conditions: SEGMENTS.germany } };
    const look = () =>
      Object.fromEntries(
        findUnreached(items, undefined, ((_: string, key: string) => segments[key]) as Read, {}),
      );
    expect(look()).toEqual({});
    segments.later = { conditions: SEGMENTS.dach };
    expect(look()).toEqual({ 0: [1] });
    segments.later = { conditions: SEGMENTS.staff };
    expect(look()).toEqual({});
  });
});
