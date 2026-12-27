import { applyPatch } from "../../../core/src/instructions/patch";
import { applyChanges } from "../components/changes";
import { createPatch } from "./patch";

const rule = (key: string, percentage = 0, extra = {}) => ({
  key,
  conditions: "*",
  percentage,
  ...extra,
});

/** The patch, once Core has shown that it gets from one to the other */
function patch(before: unknown, after: unknown) {
  const operations = createPatch(before, after);
  expect(applyPatch(before, operations)).toEqual(after);
  return operations;
}

describe("createPatch", () => {
  test("writes changes anew where another order has them come to something else", () => {
    const base = { rows: [{ id: "one", rank: 1, label: "base" }] };
    for (const mutate of [
      { "rows[id=one].label": "first", "rows[rank=1].label": "second" },
      { "rows[id=one].id": "two", "rows[id=two].label": "second" },
      { "rows[id=one].label": "first", 'rows[id="one"].label': "second" },
    ]) {
      const reversed = Object.fromEntries(Object.entries(mutate).reverse());
      const override = { conditions: "*", mutate };
      const operations = patch(
        { overrides: [override] },
        { overrides: [{ ...override, mutate: reversed }] },
      );
      expect(operations).toEqual([{ op: "replace", path: "/overrides/0/mutate", value: reversed }]);
      const [given, last] = [mutate, reversed].map((each) =>
        applyChanges(base, Object.entries(each)),
      );
      expect(given).not.toEqual(last);
      // and in a rule, where they are variables with a path
      const inRule = (each: object) => ({
        variables: Object.fromEntries(
          Object.entries(each).map(([key, value]) => [`table.${key}`, value]),
        ),
      });
      expect(patch(inRule(mutate), inRule(reversed))).toEqual([
        { op: "replace", path: "/variables", value: inRule(reversed).variables },
      ]);
    }
    const [first, second] = [{ "rows[id=one].label": "a" }, { "rows[id=two].label": "b" }];
    expect(patch({ mutate: { ...first, ...second } }, { mutate: { ...second, ...first } })).toEqual(
      [],
    );
  });

  test("says nothing where nothing changed, whatever the order of properties", () => {
    expect(patch({ a: 1, b: { c: [1, 2] } }, { b: { c: [1, 2] }, a: 1 })).toEqual([]);
  });

  test("names a rule by its key", () => {
    const before = { rules: { production: [rule("spain", 100), rule("everyone", 10)] } };
    const after = { rules: { production: [rule("spain", 100), rule("everyone", 25)] } };

    expect(patch(before, after)).toEqual([
      { op: "replace", path: "/rules/production/@everyone/percentage", value: 25 },
    ]);
  });

  test("names a variation by its value", () => {
    const before = {
      variations: [
        { value: "control", weight: 50 },
        { value: "new", weight: 50 },
      ],
    };
    const after = {
      variations: [
        { value: "control", weight: 40 },
        { value: "new", weight: 60 },
      ],
    };

    expect(patch(before, after).map(({ path }) => path)).toEqual([
      "/variations/@control/weight",
      "/variations/@new/weight",
    ]);
  });

  test("renames a variable with one move", () => {
    const before = { variablesSchema: { message: { type: "string" }, size: { type: "string" } } };
    const after = { variablesSchema: { text: { type: "string" }, size: { type: "string" } } };

    expect(patch(before, after)).toEqual([
      { op: "move", from: "/variablesSchema/message", path: "/variablesSchema/text" },
    ]);
    expect(patch({ deprecated: true }, { archived: true })).toHaveLength(2);
  });

  test("renames each place of a mutation where it is", () => {
    const before = { "[key=invoice].enabled": true, "[key=invoice].fee": 0 };
    const after = { "[key=bill].enabled": true, "[key=bill].fee": 0 };

    expect(patch(before, after).map(({ op }) => op)).toEqual(["move", "move"]);
    expect(Object.keys(applyPatch(before, createPatch(before, after)) as object)).toEqual(
      Object.keys(after),
    );
  });

  test("renames what has another value as well in the place it had", () => {
    const before = { nl: { price: 3, days: 1 }, de: { price: 4, days: 2 } };
    const after = { netherlands: { price: 5, days: 1 }, de: { price: 4, days: 2 } };

    expect(patch(before, after)).toEqual([
      { op: "move", from: "/nl", path: "/netherlands" },
      { op: "replace", path: "/netherlands/price", value: 5 },
    ]);
    expect(Object.keys(applyPatch(before, createPatch(before, after)) as object)).toEqual(
      Object.keys(after),
    );
  });

  test("says of items without names which was added, taken out or moved", () => {
    const [a, b, c, d] = [2, 5, 10, 20].map((from) => ({ from, percentage: from }));
    const list = [a, b, c, d];

    expect(patch(list, [b, a, c, d])).toEqual([{ op: "move", from: "/0", path: "/1" }]);
    expect(patch(list, [a, d, b, c])).toEqual([{ op: "move", from: "/3", path: "/1" }]);
    expect(patch(list, [a, b, b, c, d])).toEqual([{ op: "add", path: "/2", value: b }]);
    expect(patch(list, [a, d])).toEqual([
      { op: "remove", path: "/1" },
      { op: "remove", path: "/1" },
    ]);
    expect(patch(list, [a, { ...b, percentage: 6 }, c, d])).toEqual([
      { op: "replace", path: "/1/percentage", value: 6 },
    ]);
    // Nothing of it is left to go by
    expect(patch([a], [b, c]).map(({ op }) => op)).toEqual(["replace"]);
  });

  test("moves a rule once, up or down", () => {
    const list = ["a", "b", "c", "d"].map((key) => rule(key));
    const [a, b, c, d] = list;

    expect(patch(list, [b, c, d, a])).toEqual([{ op: "move", from: "/@a", path: "/3" }]);
    expect(patch(list, [d, a, b, c])).toEqual([{ op: "move", from: "/@d", path: "/0" }]);
    expect(patch(list, [b, a, c, d])).toHaveLength(1);
  });

  test("adds a rule where it goes, and at the end by saying so", () => {
    const [a, b, c] = ["a", "b", "c"].map((key) => rule(key));

    expect(patch([a, c], [a, b, c])).toEqual([{ op: "add", path: "/1", value: b }]);
    expect(patch([a, b], [a, b, c])).toEqual([{ op: "add", path: "/-", value: c }]);
  });

  test("renames a rule in place, after what else changed in it", () => {
    const before = [rule("beta", 10), rule("everyone", 0)];
    const after = [rule("testers", 20), rule("everyone", 0)];

    expect(patch(before, after)).toEqual([
      { op: "replace", path: "/@beta/percentage", value: 20 },
      { op: "replace", path: "/@beta/key", value: "testers" },
    ]);
  });

  test("still sees a new name when a rule is added as well", () => {
    const before = [rule("beta", 10), rule("everyone", 0)];
    const after = [rule("new", 5), rule("testers", 10), rule("everyone", 0)];

    expect(patch(before, after)).toEqual([
      { op: "replace", path: "/@beta/key", value: "testers" },
      { op: "add", path: "/0", value: rule("new", 5) },
    ]);
  });

  test("names strings by themselves", () => {
    expect(patch({ tags: ["web", "ios"] }, { tags: ["web", "android"] })).toEqual([
      { op: "replace", path: "/tags/@ios", value: "android" },
    ]);
    expect(patch({ tags: ["web", "ios"] }, { tags: ["android"] })).toEqual([
      { op: "remove", path: "/tags/@web" },
      { op: "remove", path: "/tags/@ios" },
      { op: "add", path: "/tags/-", value: "android" },
    ]);
  });

  test("writes the properties of a schema anew once they are in another order", () => {
    const [name, email, plan] = [{ type: "string" }, { type: "string", minLength: 3 }, {}];
    const before = { type: "object", properties: { name, email } };

    expect(patch(before, { ...before, properties: { email, name } })).toEqual([
      { op: "replace", path: "/properties", value: { email, name } },
    ]);
    expect(patch(before, { ...before, properties: { name, email, plan } })).toEqual([
      { op: "add", path: "/properties/plan", value: plan },
    ]);
  });

  test("writes changes anew once those of one place are in another order", () => {
    const [append, replace, title] = [{ "tags:append": "new" }, { tags: ["old"] }, { title: "Hi" }];
    const before = { mutate: { ...append, ...replace, ...title } };
    expect(patch(before, { mutate: { ...replace, ...append, ...title } })).toEqual([
      { op: "replace", path: "/mutate", value: { ...replace, ...append, ...title } },
    ]);
    // Which it takes to see it at all
    const after = createPatch(before, { mutate: { ...replace, ...append, ...title } });
    expect(Object.keys((applyPatch(before, after) as typeof before).mutate)[0]).toBe("tags");
    expect(
      patch({ mutate: { ...title, ...replace } }, { mutate: { ...replace, ...title } }),
    ).toEqual([]);
  });

  test("goes by position where items have no names", () => {
    const before = [
      { attribute: "country", value: "nl" },
      { attribute: "age", value: 18 },
    ];
    const after = [
      { attribute: "country", value: "be" },
      { attribute: "age", value: 18 },
    ];

    expect(patch(before, after)).toEqual([{ op: "replace", path: "/0/value", value: "be" }]);
  });

  test("keeps items without names apart whatever is done to them at once", () => {
    const assertion = (country: string, extra = {}) => ({
      environment: "production",
      at: 20,
      context: { country, userId: `user-${country}` },
      expectedToBeEnabled: true,
      ...extra,
    });
    const [dutch, german, nordic] = [
      assertion("nl"),
      assertion("de", { description: "Germany ships free" }),
      assertion("se", { description: "Elsewhere one in ten" }),
    ];
    const copy = { ...dutch, context: { country: "be", userId: "user-1" } };
    const before = { assertions: [dutch, german, nordic] };

    // The last one first, a copy of the second, and the last of them taken out
    expect(patch(before, { assertions: [nordic, dutch, copy] })).toEqual([
      { op: "remove", path: "/assertions/1" },
      { op: "move", from: "/assertions/0", path: "/assertions/1" },
      { op: "add", path: "/assertions/-", value: copy },
    ]);
    // With one of them changed as well, which is still the one it was
    const later = { ...dutch, at: 30 };
    expect(patch(before, { assertions: [nordic, later, copy] })).toEqual([
      { op: "replace", path: "/assertions/0/at", value: 30 },
      { op: "remove", path: "/assertions/1" },
      { op: "move", from: "/assertions/0", path: "/assertions/1" },
      { op: "add", path: "/assertions/-", value: copy },
    ]);
  });

  test("replaces a list that names cannot tell apart", () => {
    expect(patch([rule("a"), rule("a", 5)], [rule("b", 5), rule("b")])).toEqual([
      { op: "replace", path: "/0/key", value: "b" },
      { op: "replace", path: "/1/key", value: "b" },
      { op: "move", from: "/0", path: "/1" },
    ]);
    expect(patch({ in: [1, 2, 3] }, { in: [1, 3] })).toEqual([
      { op: "replace", path: "/in", value: [1, 3] },
    ]);
    // An expression in a list of conditions is a text rather than a name
    expect(patch(["country == 'nl'", "vip"], ["vip"])).toHaveLength(1);
  });

  test("escapes names", () => {
    const before = { "a/b": 1, list: [rule("~x"), rule("@y")] };
    const after = { "a/b": 2, list: [rule("~x", 1), rule("@y", 1)] };

    expect(patch(before, after).map(({ path }) => path)).toEqual([
      "/a~1b",
      "/list/@~0x/percentage",
      "/list/@@y/percentage",
    ]);
  });

  test("gets from anything to anything", () => {
    // The same every time, so that a failure can be looked at
    let seed = 7;
    const random = (below: number) => {
      seed = (seed * 16807) % 2147483647;
      return seed % below;
    };
    const names = ["a", "b", "c", "d", "e", "f"];
    const list = (depth: number) =>
      names
        .filter(() => random(2))
        .sort(() => random(3) - 1)
        .map((name) => ({ key: name, percentage: random(3), nested: value(depth - 1) }));
    const value = (depth: number): unknown => {
      const kinds = depth > 0 ? 6 : 3;
      switch (random(kinds)) {
        case 0:
          return random(3);
        case 1:
          return names[random(6)];
        case 2:
          return names.filter(() => random(2));
        case 3:
          return list(depth);
        case 4:
          return {
            variations: names.slice(random(6)).map((name) => ({ value: name, x: random(2) })),
          };
        default:
          return Object.fromEntries(names.slice(random(6)).map((name) => [name, value(depth - 1)]));
      }
    };

    for (let round = 0; round < 3000; round++) patch({ root: value(3) }, { root: value(3) });
    for (let round = 0; round < 3000; round++) patch(list(2), list(2));

    const nameless = () => names.map(() => ({ at: random(3), nested: value(1) })).slice(random(6));
    for (let round = 0; round < 3000; round++) patch(nameless(), nameless());
  });
});
