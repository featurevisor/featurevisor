import { parseFql } from "./fql";
import { fqlReferences } from "./references";

const project = {
  environments: ["staging", "production"],
  attributes: ["country", "device", "account", "userId", "at", "owner"],
};

/** What a query names, each as its type and the text at its place in the query */
const named = (lines: string | string[]) => {
  const source = ([] as string[]).concat(lines).join("\n");
  expect(parseFql(source, project).errors).toEqual([]);
  return fqlReferences(source, project).map(({ type, key, start, end }) => {
    expect(source.slice(start, end)).toBe(key);
    return `${type} ${key}`;
  });
};

describe("fqlReferences", () => {
  it("finds the features and global variables a query reads, in every clause that reads one", () => {
    expect(
      named([
        "FROM features",
        "WHERE feature('checkout') and rollout(feature('layout', 'staging')) > 10",
        "SELECT key, feature(key), feature('checkout').variation, variable('banner').title AS 'Banner'",
        "ORDER BY feature('sorting')['label']",
      ]),
    ).toEqual([
      "feature checkout",
      "feature layout",
      "feature checkout",
      "variable banner",
      "feature sorting",
    ]);
  });

  it("finds attributes in contexts, in what varies, and as columns of what people get", () => {
    expect(
      named([
        "CONTEXT { country: 'nl', 'account': { plan: 'pro', device: 'x' }, userId: 'country' }",
        "FOR EACH device ['mobile', OTHER], [{ at: 5 } AS country, { at: 6 }]",
        "SELECT country, feature('checkout')",
        "ORDER BY device DESC",
        "PIVOT BY device",
      ]),
    ).toEqual([
      "attribute country",
      "attribute account",
      "attribute userId",
      "attribute device",
      "attribute at",
      "attribute at",
      "attribute country",
      "feature checkout",
      "attribute device",
      "attribute device",
    ]);
  });

  it("tells an attribute from a row's property, a heading, a value and FQL's own words", () => {
    expect(
      named([
        "# country is only a comment",
        "FROM features",
        "WHERE owner = 'country' and share > 5 and Country = 'nl' and device in ['userId']",
        "CONTEXT { userId: 'user-1' }",
        "FOR EACH device ['a'], country ['nl']",
        "AT 5, 50",
        "SELECT key, owner, rollout(feature(key)) AS share, country AS Country, AT",
        "ORDER BY share, Country",
      ]),
    ).toEqual([
      "attribute device",
      "attribute userId",
      "attribute device",
      "attribute country",
      "attribute country",
    ]);
  });

  it("finds the keys WHERE compares whole, and leaves out parts of one", () => {
    expect(
      named([
        "FROM features",
        "WHERE key in ['checkout', 'layout'] and segments includes 'markets.benelux'",
        "and attributes includesAny ['country'] and requires notIncludes 'signup'",
        "and bucketBy != 'account.id' and targets includes 'web'",
        "and (key startsWith 'check' or description = 'checkout')",
      ]),
    ).toEqual([
      "feature checkout",
      "feature layout",
      "segment markets.benelux",
      "attribute country",
      "feature signup",
      "attribute account",
      "target web",
    ]);
    // a key of one of several kinds could be any of them
    expect(named("FROM features, variables\nWHERE key = 'checkout'")).toEqual([
      "feature checkout",
      "variable checkout",
    ]);
  });

  it("names nothing in a query that does not parse", () => {
    expect(fqlReferences("FROM features WHERE feature('checkout'", project)).toEqual([]);
    expect(fqlReferences("", project)).toEqual([]);
  });
});
