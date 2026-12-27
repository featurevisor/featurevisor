import { countChanges } from "./SaveBar";
import type { Entry } from "./drafts";
import type { Value } from "./values";

jest.mock("./state", () => ({}));

const toEntry = (before: Value, after: Value) =>
  ({ draft: { base: { value: before }, value: after } }) as unknown as Entry;

describe("what the bar counts", () => {
  it("takes an expression for one change, however many of its conditions are others", () => {
    const rule = (conditions: unknown, percentage = 10) => ({
      rules: { production: [{ key: "everyone", conditions, percentage }] },
    });
    const is = (attribute: string, value: string) => ({ attribute, operator: "equals", value });
    const before = rule({ and: [is("country", "nl"), is("plan", "free")] });
    const after = rule({ and: [is("country", "de"), is("plan", "pro"), is("device", "ios")] });
    expect(countChanges(toEntry(before, after))).toBe(1);
    expect(countChanges(toEntry(before, rule(is("country", "de"), 20)))).toBe(2);
  });

  it("takes a value that is told in another way for one, and two parts of it for two", () => {
    const row = (variables: Value, override: Value = {}) => ({
      variables: { size: 1, ...variables },
      variableOverrides: { hero: [{ conditions: "*", ...override }] },
    });
    const whole = row({ hero: { title: "Hi", label: "Buy" } }, { value: { title: "Hi" } });
    const parts = row({ "hero.title": "Hi", "hero.label": "Buy" }, { mutate: { title: "Hi" } });
    expect(countChanges(toEntry(whole, parts))).toBe(2);
    const others = row({ "hero.title": "Yo", "hero.label": "Get" }, { mutate: { title: "Hi" } });
    expect(countChanges(toEntry(parts, others))).toBe(2);
    expect(countChanges(toEntry(parts, row({}, { mutate: { title: "Hi" } })))).toBe(2);
    const override = (given: Value) => ({ overrides: [{ key: "nl", conditions: "*", ...given }] });
    const maximum = { limits: { minimum: 1, maximum: 5 }, note: "", steps: ["address", "review"] };
    const differs = override({ mutate: { "limits.maximum": 5, steps: ["address"] } });
    expect(countChanges(toEntry(override({ value: maximum }), differs))).toBe(1);
  });
});
