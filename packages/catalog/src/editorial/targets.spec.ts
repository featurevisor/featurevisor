import type { ParsedFeature, ParsedVariable, Target } from "@featurevisor/types";

import { targetIncludesFeature, targetIncludesVariable } from "../../../core/src/targeting";
import { getTargetsNow, goesByTags, selects, toSelection, type Selection } from "./targets";

const target = (key: string, rest: Partial<Selection> = {}): Selection => ({ key, ...rest });

describe("what a target selects", () => {
  test("is what Core takes into it as it builds", () => {
    // The same numbers each time, so that a failure can be looked into
    let seed = 7;
    const random = (below: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % below;
    };
    const pick = <T>(items: T[]) => items[random(items.length)];
    const some = <T>(items: T[]) => items.filter(() => random(2) === 0);
    const maybe = <T>(make: () => T) => (random(3) === 0 ? make() : undefined);
    const TAGS = ["web", "ios", "android"];
    const KEYS = ["checkout", "checkout.button", "checkout.a.b", "a", "aa", "", "search"];
    const PATTERNS = ["*", "checkout", "checkout*", "*button", "checkout.*.b", "a*a", "*.*", "x"];
    const patterns = () => some(PATTERNS).slice(0, 1 + random(3));

    const answers = { yes: 0, no: 0 };
    for (let round = 0; round < 5000; round++) {
      const selection = target("any", {
        tag: maybe(() => pick(TAGS)),
        tags: maybe(() => pick([some(TAGS), { or: some(TAGS) }, { and: some(TAGS) }])),
        includeFeatures: maybe(patterns),
        excludeFeatures: maybe(patterns),
        includeVariables: maybe(patterns),
        excludeVariables: maybe(patterns),
      });
      const core: Target = { description: "", ...selection };
      const key = pick(KEYS);
      const value = { tags: maybe(() => some(TAGS)), archived: maybe(() => random(2) === 0) };
      const feature = selects(selection, "feature", key, value);
      const variable = selects(selection, "variable", key, value);
      expect(feature).toBe(targetIncludesFeature(core, key, value as ParsedFeature));
      expect(variable).toBe(targetIncludesVariable(core, key, value as ParsedVariable));
      answers[feature ? "yes" : "no"]++;
    }
    expect(Math.min(answers.yes, answers.no)).toBeGreaterThan(500);
  });

  test("is read from where each target says it", () => {
    expect(toSelection("web", { "/tag": "web", "/excludeFeatures": "internal.*" })).toEqual({
      key: "web",
      tag: "web",
      excludeFeatures: "internal.*",
    });
    expect(toSelection("all")).toEqual({ key: "all" });
  });

  test("may be everything, which takes no tag", () => {
    expect(goesByTags([target("all"), target("some", { includeFeatures: ["a*"] })])).toBe(false);
    expect(goesByTags([target("all"), target("web", { tag: "web" })])).toBe(true);
    expect(goesByTags([target("web", { tags: { or: ["web"] } })])).toBe(true);
  });
});

describe("the targets something is in as it is changed", () => {
  const targets = [target("web", { tag: "web" }), target("ios", { tag: "ios" }), target("all")];
  const now = (known: string[], before: object, after: object) =>
    getTargetsNow(known, targets, {
      type: "feature",
      key: "checkout",
      before: before as never,
      now: after as never,
    });

  test("follow its tags", () => {
    expect(now(["all", "web"], { tags: ["web"] }, { tags: ["ios"] })).toEqual(["all", "ios"]);
    expect(now(["all"], {}, { tags: ["web", "ios"] })).toEqual(["all", "ios", "web"]);
    expect(now(["all", "web"], { tags: ["web"] }, {})).toEqual(["all"]);
  });

  test("are none once it is archived", () => {
    expect(now(["all", "web"], { tags: ["web"] }, { tags: ["web"], archived: true })).toEqual([]);
  });

  test("keep those that have it because something else there needs it", () => {
    expect(now(["all", "ios", "web"], { tags: ["web"] }, {})).toEqual(["all", "ios"]);
  });

  test("leave out a target that is there no more", () => {
    expect(now(["gone", "web"], { tags: ["web"] }, { tags: ["web"] })).toEqual(["all", "web"]);
  });
});
