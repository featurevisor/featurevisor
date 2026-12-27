import { countChanges } from "./SaveBar";
import type { Entry } from "./drafts";
import type { Value } from "./values";

jest.mock("./state", () => ({ drafts: {} }));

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

  it("counts what a text that was typed changed, or a version that it went back to", () => {
    const rule = (percentage: number, title = "Hi") => ({ title, rules: [{ percentage }] });
    const typed = (before: Value, text: Value, after = text) =>
      ({ draft: { base: { value: before }, text: { value: text }, value: after } }) as never;
    expect(countChanges(typed(rule(5), rule(10)))).toBe(1);
    expect(countChanges(typed(rule(5), rule(10, "Yo")))).toBe(2);
    expect(countChanges(typed(rule(5), rule(10), rule(10, "Yo")))).toBe(2);
    // Only a comment, or nothing that is known of it yet
    expect(countChanges(typed(rule(5), rule(5)))).toBe(1);
  });

  it("counts each that was moved, added or taken out where they have no names", () => {
    const assertion = (country: string) => ({ at: country.charCodeAt(0), context: { country } });
    const [dutch, german, nordic, swiss] = ["nl", "de", "se", "ch"].map(assertion);
    const spec = (...assertions: unknown[]) => ({ assertions });
    const before = spec(dutch, german, nordic);
    expect(countChanges(toEntry(before, spec(nordic, dutch, { ...dutch }, german)))).toBe(2);
    expect(countChanges(toEntry(before, spec(nordic, dutch, { ...dutch })))).toBe(3);
    expect(countChanges(toEntry(before, spec(nordic)))).toBe(2);
    expect(countChanges(toEntry(before, spec(dutch, german, nordic, swiss, { at: 1 })))).toBe(2);
  });

  it("takes an override that goes into another, or out of it, for one", () => {
    const phones = { key: "phones", conditions: "phones", value: 2 };
    const nl = { key: "nl", conditions: "nl", value: 1 };
    const beside = { overrides: { production: [nl, phones] } };
    const inside = { overrides: { production: [{ ...nl, overrides: [phones] }] } };
    const others = {
      overrides: { production: [{ ...nl, overrides: [{ ...phones, value: 3 }] }, phones] },
    };
    expect(countChanges(toEntry(beside, inside))).toBe(1);
    expect(countChanges(toEntry(inside, beside))).toBe(1);
    expect(countChanges(toEntry(beside, others))).toBe(1);
    const two = { overrides: { production: [{ ...nl, value: 4, overrides: [phones] }] } };
    expect(countChanges(toEntry(beside, two))).toBe(2);
  });
});
