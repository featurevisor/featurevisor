import type { CatalogIndex } from "../types";
import { completeExpression, expectsMore } from "./completeExpression";
import type { Read } from "./schemas";

const definitions: Record<string, Record<string, unknown>> = {
  "attribute:country": { type: "string", enum: ["nl", "de"] },
  "attribute:age": { type: "integer" },
  "attribute:account": { type: "object", properties: { plan: { type: "string", enum: ["pro"] } } },
  "feature:checkout": {
    variations: [{ value: "control" }, { value: "treatment" }],
    variablesSchema: { title: { type: "string", enum: ["Hello"] } },
  },
};
const read: Read = (kind, key) => definitions[`${kind}:${key}`];
const index = {
  entities: {
    attribute: [
      { key: "country", attributeType: "string" },
      { key: "age", attributeType: "integer" },
      { key: "account", attributeType: "object" },
    ],
    segment: [{ key: "netherlands" }],
    feature: [{ key: "checkout", hasVariations: true, variableKeys: ["title"] }],
    variable: [{ key: "inviteLimit" }],
  },
} as unknown as CatalogIndex;

/** What is offered at the `|` in an expression, by its labels */
function offer(source: string, inputs?: Record<string, Record<string, unknown>>) {
  const caret = source.indexOf("|");
  const text = source.replace("|", "");
  return completeExpression(text, caret, { index, read, inputs })?.items.map(({ label }) => label);
}

/** The expression once the first of what is offered is taken */
function accept(source: string) {
  const caret = source.indexOf("|");
  const text = source.replace("|", "");
  const completion = completeExpression(text, caret, { index, read })!;
  return text.slice(0, completion.from) + completion.items[0].insert + text.slice(completion.to);
}

describe("completing an expression", () => {
  test("starts with what a condition can be about", () => {
    expect(offer("|")).toEqual(
      expect.arrayContaining(["country", "netherlands", "feature('", "variable('", "not"]),
    );
    expect(offer("ntry|")).toEqual(["country"]);
    expect(accept("ntry|")).toBe("country ");
  });

  test("offers another condition after `and`, whatever stands before it", () => {
    expect(offer("country == 'nl' and ntry|")).toEqual(["country"]);
    expect(offer("netherlands and |")).toContain("age");
    expect(offer("(country == 'nl' or |")).toContain("age");
  });

  test("offers the operators its subject's type takes", () => {
    expect(offer("country |")).toEqual(expect.arrayContaining(["==", "!=", "in"]));
    expect(offer("country |")).not.toContain(">");
    expect(offer("age |")).toContain(">");
    expect(offer("feature('checkout').title |")).toContain("contains");
  });

  test("offers the values its subject can have, in quotes once", () => {
    expect(offer("country == |")).toEqual(["'nl'", "'de'"]);
    expect(offer("country == '|")).toEqual(["nl", "de"]);
    // One that is in the list already is not offered again
    expect(offer("country in ['nl', |")).toEqual(["'de'"]);
    expect(offer("account.plan == |")).toEqual(["'pro'"]);
    expect(offer("feature('checkout').variation == |")).toEqual(["'control'", "'treatment'"]);
    expect(accept("country == '|")).toBe("country == 'nl'");
    expect(accept("country == '|'")).toBe("country == 'nl'");
  });

  test("offers keys within a read, and what a feature has after one", () => {
    expect(offer("feature('|")).toEqual(["checkout"]);
    expect(accept("feature('|")).toBe("feature('checkout')");
    expect(offer("feature('checkout').|")).toEqual(["variation", "title"]);
  });

  test("joins more on to what is said in full", () => {
    expect(offer("country == 'nl' |")).toEqual(["and", "or"]);
    expect(offer("netherlands |")).toEqual(["and", "or"]);
    expect(offer("country exists |")).toEqual(["and", "or"]);
  });

  test("offers the fields of the value within a schema, and nothing of them elsewhere", () => {
    const inputs = { accountType: { type: "string", enum: ["personal", "business"] } };
    expect(offer("acc|", inputs)).toEqual(expect.arrayContaining(["input('accountType')"]));
    expect(offer("input('|", inputs)).toEqual(["accountType"]);
    expect(offer("input('accountType') == |", inputs)).toEqual(["'personal'", "'business'"]);
    expect(offer("acc|")).toEqual(["account"]);
  });
});

test("knows where something particular follows, so that it is offered unasked", () => {
  expect(expectsMore("", 0)).toBe(true);
  expect(expectsMore("country ", 8)).toBe(true);
  expect(expectsMore("country == 'nl' and ", 20)).toBe(true);
  expect(expectsMore("country == 'nl'", 15)).toBe(false);
});
