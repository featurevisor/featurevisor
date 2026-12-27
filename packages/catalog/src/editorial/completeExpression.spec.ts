import { takeItem } from "../completion";
import type { CatalogIndex } from "../types";
import { completeExpression } from "./completeExpression";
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
  const taken = takeItem(text, completion, completion.items[0]);
  return text.slice(0, taken.from) + taken.text + text.slice(taken.to);
}

describe("completing an expression", () => {
  test("starts with what a condition can be about", () => {
    expect(offer("|")).toEqual(
      expect.arrayContaining(["country", "netherlands", "feature('", "variable('", "not"]),
    );
    expect(offer("ntry|")).toEqual(["country"]);
    expect(accept("ntry|")).toBe("country ");
  });

  test("leaves out the definition that it is a part of, which cannot depend on itself", () => {
    const of = (type: string, key: string) =>
      completeExpression("", 0, { index, read, self: { type, key } })!.items.map(
        ({ label }) => label,
      );
    expect(of("segment", "netherlands")).not.toContain("netherlands");
    expect(of("feature", "netherlands")).toContain("netherlands");
    expect(of("feature", "checkout")).not.toContain("feature('");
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

test("tells what has to follow from what only can", () => {
  const has = (text: string) =>
    completeExpression(text, text.length, { index, read })?.isWhole !== true;
  expect(has("")).toBe(true);
  expect(has("country ")).toBe(true);
  expect(has("country == ")).toBe(true);
  expect(has("country == 'nl' and ")).toBe(true);
  expect(has("country == 'nl' ")).toBe(false);
  expect(has("feature('checkout') ")).toBe(false);
  expect(has("netherlands ")).toBe(false);
});

test("completes a word from anywhere within it", () => {
  expect(offer("coun|ry == 'nl'")?.[0]).toBe("country");
  expect(accept("coun|ry == 'nl'")).toBe("country == 'nl'");
  expect(accept("country == 'n|' and netherlands")).toBe("country == 'nl' and netherlands");
  expect(accept("feature('chec|out').variation == 'control'")).toBe(
    "feature('checkout').variation == 'control'",
  );
  // The word itself is there too, which says that it is known
  expect(offer("country s|tartsWith 'n'")).toEqual(["startsWith"]);
  expect(offer("coun|try == 'nl'")?.[0]).toBe("country");
  expect(offer("country == 'n|l'")).toEqual(["nl"]);
});

test("finds a text by what it says, before a name that only starts alike", () => {
  expect(offer("country == n|")?.[0]).toBe("'nl'");
  expect(offer("country == a|")).toEqual(["age", "account"]);
  // A letter that was deleted, before names that have all of what is left somewhere
  expect(accept("a|e > 18")).toBe("age > 18");
});

test("offers nothing that is there already or would run into it", () => {
  expect(offer("country == 'nl'|")).toBeUndefined();
  expect(offer("country | == 'nl'")).toBeUndefined();
  expect(offer("country == | 'nl'")).toBeUndefined();
  expect(offer("country in ['nl' |")).toBeUndefined();
});
