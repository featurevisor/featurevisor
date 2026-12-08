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
      "comparison session,operator",
    );
    expect(findUnsupportedCondition({ attribute: "a", operator: "exists", strict: true })).toBe(
      "key strict",
    );
    expect(findUnsupportedCondition({ and: [], label: "x" })).toBe("key label");
    expect(
      findUnsupportedCondition({ not: [{ feature: "f", operator: "equals", value: true }] }),
    ).toBe("key operator");
  });

  it("knows a package's reads only through its readers", () => {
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
});
