import { applyPatch } from "../../../core/src/instructions/patch";
import { merge } from "./merge";
import { createPatch } from "./patch";
import type { Value } from "./values";

const rule = (key: string, percentage: number, more: Value = {}) => ({ key, percentage, ...more });
const is = (attribute: string, value: unknown) => ({ attribute, operator: "equals", value });
const share = (value: string, weight: number) => ({ value, weight });

const said = (description: string, at: number) => ({ description, at });

describe("merge", () => {
  test.each<[string, unknown, unknown, unknown, unknown]>([
    [
      "rules by their keys, wherever they are by now",
      { rules: [rule("a", 1), rule("b", 1)] },
      { rules: [rule("a", 1), rule("b", 9)] },
      { rules: [rule("new", 3), rule("b", 1), rule("a", 1)] },
      { rules: [rule("new", 3), rule("b", 9), rule("a", 1)] },
    ],
    [
      "conditions by what they say, as they have no name",
      { conditions: [is("a", 1), is("b", 2)] },
      { conditions: [is("a", 1), is("b", 9)] },
      { conditions: [is("z", 0), is("a", 1), is("b", 2)] },
      { conditions: [is("z", 0), is("a", 1), is("b", 9)] },
    ],
    [
      "assertions by what they are called",
      { assertions: [{ description: "one", at: 1 }] },
      { assertions: [{ description: "one", at: 9 }] },
      {
        assertions: [
          { description: "none", at: 1 },
          { description: "one", at: 1 },
        ],
      },
      {
        assertions: [
          { description: "none", at: 1 },
          { description: "one", at: 9 },
        ],
      },
    ],
    [
      "one that was renamed as the one it was",
      { rules: [rule("a", 1), rule("b", 1)] },
      { rules: [rule("c", 1), rule("b", 1)] },
      { rules: [rule("a", 7), rule("b", 1)] },
      { rules: [rule("c", 7), rule("b", 1)] },
    ],
    [
      "another order with what was added in between",
      { rules: [rule("a", 1), rule("b", 1), rule("everyone", 1)] },
      { rules: [rule("b", 1), rule("a", 1), rule("everyone", 1)] },
      { rules: [rule("a", 1), rule("b", 1), rule("new", 1), rule("everyone", 1)] },
      { rules: [rule("b", 1), rule("new", 1), rule("a", 1), rule("everyone", 1)] },
    ],
    [
      "words that either of them added or took out",
      { tags: ["web", "old"] },
      { tags: ["web", "mine"] },
      { tags: ["web", "old", "theirs"] },
      { tags: ["web", "mine", "theirs"] },
    ],
    [
      "one that both added once",
      { variations: [share("a", 50)] },
      { variations: [share("a", 50), share("b", 50)] },
      { variations: [share("a", 50), share("b", 50), share("c", 0)] },
      { variations: [share("a", 50), share("b", 50), share("c", 0)] },
    ],
    [
      "which of several that go by one name",
      { assertions: [said("rollout", 10), said("rollout", 50), said("team", 90)] },
      { assertions: [said("rollout", 10), said("team", 90)] },
      { assertions: [said("team", 90), said("rollout", 50)] },
      { assertions: [said("team", 90)] },
    ],
    [
      "properties, whose order is seen in a form",
      { properties: { a: 1, b: 2 } },
      { properties: { b: 2, a: 1 } },
      { properties: { a: 1, b: 3, c: 4 } },
      { properties: { b: 3, c: 4, a: 1 } },
    ],
  ])("knows %s", (_what, base, mine, theirs, expected) => {
    const { value, conflicts } = merge(base, mine, theirs);
    expect(value).toEqual(expected);
    expect(JSON.stringify(value)).toBe(JSON.stringify(expected));
    expect(conflicts).toEqual([]);
  });

  test.each<[string, unknown, unknown, unknown, unknown, unknown]>([
    [
      "the same value",
      { rules: [rule("a", 1)], tags: ["x"] },
      { rules: [rule("a", 2)], tags: ["x", "mine"] },
      { rules: [rule("a", 3)], tags: ["x"], archived: true },
      { rules: [rule("a", 2)], tags: ["x", "mine"], archived: true },
      { rules: [rule("a", 3)], tags: ["x", "mine"], archived: true },
    ],
    [
      "one that is gone",
      { rules: [rule("a", 1), rule("b", 1)] },
      { rules: [rule("a", 2), rule("b", 1)] },
      { rules: [rule("b", 1)] },
      { rules: [rule("a", 2), rule("b", 1)] },
      { rules: [rule("b", 1)] },
    ],
    [
      "one that was taken out here",
      { rules: [rule("a", 1), rule("b", 1)] },
      { rules: [rule("b", 1)] },
      { rules: [rule("a", 2), rule("b", 1)] },
      { rules: [rule("b", 1)] },
      { rules: [rule("a", 2), rule("b", 1)] },
    ],
    [
      "the order",
      { rules: [rule("a", 1), rule("b", 1), rule("c", 1)] },
      { rules: [rule("b", 1), rule("a", 1), rule("c", 1)] },
      { rules: [rule("a", 1), rule("c", 1), rule("b", 1)] },
      { rules: [rule("b", 1), rule("a", 1), rule("c", 1)] },
      { rules: [rule("a", 1), rule("c", 1), rule("b", 1)] },
    ],
  ])("asks once where both changed %s", (_what, base, mine, theirs, kept, used) => {
    expect(merge(base, mine, theirs).conflicts).toHaveLength(1);
    expect(merge(base, mine, theirs, "mine").value).toEqual(kept);
    expect(merge(base, mine, theirs, "theirs").value).toEqual(used);
  });

  test("comes to what the patch of either side does to the other, whatever they changed", () => {
    let seed = 7;
    const random = (many: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % many;
    const make = (key: string) => rule(key, random(100), { conditions: [is("a", random(5))] });
    const edit = (value: Value, environment: string): Value => {
      const next = JSON.parse(JSON.stringify(value));
      const rules = next.rules[environment];
      const any = rules[random(rules.length)];
      const name = `${environment}-${random(99)}`;
      [
        () => rules.push(make(name)),
        () => rules.length > 1 && rules.splice(random(rules.length), 1),
        () => (any.percentage = random(100)),
        () => rules.push(rules.shift()),
        () => (next[environment] = random(9)),
        () => (any.key = name),
        () => any.conditions.push(is("b", random(9))),
      ][random(7)]();
      return next;
    };

    for (let round = 0; round < 2000; round++) {
      const lists = { staging: [make("x"), make("y"), make("z")], production: [make("x")] };
      const base: Value = { rules: lists };
      let [mine, theirs] = [base, base];
      for (let more = random(3); more >= 0; more--) mine = edit(mine, "staging");
      for (let more = random(3); more >= 0; more--) theirs = edit(theirs, "production");
      const { value, conflicts } = merge(base, mine, theirs);
      expect(conflicts).toEqual([]);
      expect(value).toEqual(applyPatch(theirs, createPatch(base, mine)));
    }
  });
});
