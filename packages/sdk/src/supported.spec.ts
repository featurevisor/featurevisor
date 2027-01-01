import { findUnsupportedCondition } from "./supported";

describe("sdk: findUnsupportedCondition", () => {
  it("knows every shape a released CLI writes", () => {
    for (const conditions of [
      "*",
      "dutch",
      null,
      [],
      { attribute: "country", operator: "equals", value: "nl" },
      { attribute: "email", operator: "matches", value: "^a", regexFlags: "i" },
      { variable: "plans", path: ["pro", "seats"], operator: "greaterThan", value: 3 },
      { feature: "plan", variable: "seats", operator: "equals", value: 5 },
      { feature: "checkout", enabled: false, variation: "b" },
      { and: [{ or: ["dutch", { not: [{ attribute: "a", operator: "exists" }] }] }] },
    ])
      expect(findUnsupportedCondition(conditions)).toBeUndefined();
  });

  it("names the first construct it does not know", () => {
    expect(findUnsupportedCondition({ attribute: "a", operator: "atLeast", value: 1 })).toBe(
      "operator atLeast",
    );
    expect(findUnsupportedCondition([{ session: "pages", operator: "equals" }])).toBe(
      "comparison operator,session",
    );
    expect(findUnsupportedCondition({ attribute: "a", operator: "exists", strict: true })).toBe(
      "key strict",
    );
    expect(findUnsupportedCondition({ and: [], label: "x" })).toBe("key label");
    expect(
      findUnsupportedCondition({ not: [{ feature: "f", operator: "equals", value: true }] }),
    ).toBe("key operator");
  });

  it("knows an extension's reads only through its readers", () => {
    const readers = { input: () => undefined };
    const leaf = { input: "email", operator: "equals", valueFrom: { input: "confirm" } };
    expect(findUnsupportedCondition(leaf, readers)).toBeUndefined();
    expect(findUnsupportedCondition(leaf)).toBe("comparison input,operator,valueFrom");
    expect(findUnsupportedCondition({ ...leaf, valueFrom: { session: "email" } }, readers)).toBe(
      "valueFrom session",
    );
    expect(
      findUnsupportedCondition({ ...leaf, valueFrom: { input: "confirm", trim: true } }, readers),
    ).toBe("valueFrom input,trim");
  });

  // Common shapes answer in one pass over their keys, and every other shape is described the
  // slower way. Each of these looks common at a glance, so the two must agree on it.
  it("answers shapes close to the common ones as a full walk does", () => {
    const inherited = Object.create({ attribute: "a" });
    inherited.operator = "equals";
    for (const [conditions, expected] of [
      [{ and: [], or: [] }, "key or"],
      [{}, "comparison "],
      [{ attribute: "a", variable: "b", operator: "equals" }, "key variable"],
      [{ variable: "v", feature: "f", enabled: true }, "key enabled"],
      [{ attribute: "a", operator: 5 }, undefined],
      [inherited, "comparison operator"],
      [{ attribute: "a", operator: "equals", valueFrom: { attribute: "b" } }, undefined],
      [
        { attribute: "a", operator: "equals", valueFrom: { attribute: "b", extra: 1 } },
        "valueFrom attribute,extra",
      ],
      [JSON.parse('{"__proto__": 1, "attribute": "a", "operator": "equals"}'), "key __proto__"],
      [["seg", { not: [{ attribute: "a", operator: "atLeast" }] }], "operator atLeast"],
    ] as const)
      expect(findUnsupportedCondition(conditions)).toBe(expected);
  });

  // Several languages keep no written order of a map's keys, so every SDK words a construct alike.
  it("lists a comparison's keys, and names the first key it does not know, in order of code points", () => {
    expect(findUnsupportedCondition({ session: "pages", operator: "equals" })).toBe(
      "comparison operator,session",
    );
    expect(findUnsupportedCondition({ value: 1, operator: "equals", Session: "a" })).toBe(
      "comparison Session,operator,value",
    );
    expect(
      findUnsupportedCondition({ attribute: "a", operator: "exists", strict: true, label: 1 }),
    ).toBe("key label");
    expect(findUnsupportedCondition({ or: [], label: "x", and: [] })).toBe("key label");
    const readers = { input: () => undefined };
    expect(
      findUnsupportedCondition(
        { input: "a", operator: "equals", valueFrom: { trim: true, input: "b" } },
        readers,
      ),
    ).toBe("valueFrom input,trim");
    expect(
      findUnsupportedCondition(
        { input: "a", operator: "equals", valueFrom: { session: "x", day: 1 } },
        readers,
      ),
    ).toBe("valueFrom day,session");
  });
});
