import type { CatalogIndex } from "../types";
import { checkExpression, tellFinding } from "./checkExpression";

const index = {
  entities: {
    attribute: [{ key: "country" }, { key: "account" }],
    segment: [{ key: "countries.netherlands" }],
    feature: [{ key: "checkout", variableKeys: ["title"] }, { key: "search" }],
    variable: [{ key: "inviteLimit" }],
  },
} as unknown as CatalogIndex;
const settings = { namespaceCharacter: ".", input: true };
const check = (source: string) => checkExpression(source, { index }, settings);
/** The expression once what was likely meant stands there */
const fix = (source: string) => {
  const [{ start, end, fix }] = check(source);
  return source.slice(0, start) + fix?.text + source.slice(end);
};

test("nothing is wrong with what names what there is", () => {
  expect(check("")).toEqual([]);
  expect(check("*")).toEqual([]);
  expect(check("countries.netherlands and account.plan == 'pro'")).toEqual([]);
  expect(check("feature('checkout').title == 'Hello' or variable('inviteLimit') > 3")).toEqual([]);
});

test("what cannot be read is said first, at its place", () => {
  const [finding, ...others] = check("country == ");
  expect(others).toEqual([]);
  expect(finding.message).toBeTruthy();
  expect(finding.start).toBeGreaterThan(0);
});

test("what cannot be read is said with what to write instead", () => {
  expect(tellFinding(check("account.plan is 'pro'")[0])).toMatch(
    /^`is` is not an operator\. Write account\.plan == \.\.\./,
  );
  expect(tellFinding(undefined)).toBeUndefined();
});

test("a name that nothing has is said with the one that was likely meant", () => {
  expect(check("contry == 'nl'")).toEqual([
    {
      start: 0,
      end: 6,
      message: "There is no attribute contry.",
      fix: { name: "country", text: "country" },
    },
  ]);
  expect(fix("countries.netherland\nand country == 'nl'")).toBe(
    "countries.netherlands\nand country == 'nl'",
  );
  expect(fix("country == 'nl'\nand feature('chekout')")).toBe(
    "country == 'nl'\nand feature('checkout')",
  );
});

test("a name that is like none there is can be made", () => {
  const missing = (source: string) => check(source)[0].missing;
  expect(missing("hobbits")).toEqual({ type: "segment", key: "hobbits" });
  expect(missing("height < 120")).toEqual({ type: "attribute", key: "height" });
  expect(missing("feature('secondBreakfast')")).toEqual({
    type: "feature",
    key: "secondBreakfast",
  });
  // One that was meant to be another is not
  expect(missing("contry == 'nl'")).toBeUndefined();
});

test("a variable is looked for in its feature", () => {
  expect(check("feature('checkout').titel == 'Hello'")[0]).toMatchObject({
    message: "checkout has no variable titel.",
    fix: { name: "title" },
  });
  expect(check("feature('checkout').variation == 'control'")).toEqual([]);
});

test("an attribute by itself is asked what it is compared with", () => {
  expect(check("country")[0].message).toBe(
    "country is an attribute, so say what it is compared with.",
  );
});

test("names are not looked at until the project is known", () => {
  expect(checkExpression("hobbits", { index: null }, settings)).toEqual([]);
});
