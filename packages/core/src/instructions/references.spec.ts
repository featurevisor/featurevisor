import type { EntityType } from "@featurevisor/types";

import { formatPointer } from "./pointer";
import { patternsLeft, referencesIn, renameReferences, type ReferenceOptions } from "./references";

const options: ReferenceOptions = {
  namespaceCharacter: ".",
  input: true,
  fql: { environments: ["staging", "production"], attributes: ["country", "plan", "nation"] },
};

const rename = (type: EntityType, from: string, to: string, conditions: string) =>
  (
    renameReferences("segment", { description: "x", conditions }, { type, from, to }, options) as
      | { conditions: unknown }
      | undefined
  )?.conditions;

describe("renaming inside condition expressions", () => {
  const source = [
    "# signed in",
    "loggedIn == true",
    "",
    "# and in a market",
    "and (markets.benelux or account.country in [",
    "  'dk', # Denmark",
    "  'fi'",
    "])",
    "and accountType == 'pro'",
    "and feature('checkout').layout == 'compact'",
    "and feature('checkout').variation == 'b'",
    "and feature('signup').variation == 'b'",
    "and variable('maintenanceMode') == false",
    "",
  ].join("\n");

  it("changes only the key, keeping every comment, blank line and line break", () => {
    expect(rename("segment", "markets.benelux", "markets.lowCountries", source)).toBe(
      source.replace("markets.benelux", "markets.lowCountries"),
    );
    expect(rename("attribute", "account", "customer", source)).toBe(
      source.replace("account.country", "customer.country"),
    );
    expect(rename("feature", "checkout", "purchase", source)).toBe(
      source.replace(/feature\('checkout'\)/g, "feature('purchase')"),
    );
    expect(rename("variable", "maintenanceMode", "downtime", source)).toBe(
      source.replace("variable('maintenanceMode')", "variable('downtime')"),
    );
  });

  it("changes a key read on either side of a comparison, and never a value that looks like one", () => {
    const compared = [
      "# account and limits are words here",
      "account.country != homeCountry",
      "and appVersion < semver( minimum.version )",
      "and variable('limits').low < feature('limits').high",
      "and plan != 'account' and plan != 'limits'",
      "and account.country == account.region",
    ].join("\n");
    expect(rename("attribute", "account", "customer", compared)).toBe(
      compared.replace(/account\./g, "customer."),
    );
    expect(rename("attribute", "homeCountry", "home", compared)).toBe(
      compared.replace("homeCountry", "home"),
    );
    expect(rename("attribute", "minimum", "lowest", compared)).toBe(
      compared.replace("minimum.version", "lowest.version"),
    );
    expect(rename("variable", "limits", "bounds", compared)).toBe(
      compared.replace("variable('limits')", "variable('bounds')"),
    );
    expect(rename("feature", "limits", "bounds", compared)).toBe(
      compared.replace("feature('limits')", "feature('bounds')"),
    );
  });

  it("writes the expression again from its tree when the new key cannot be written bare", () => {
    const renamed = rename("segment", "markets.benelux", "not", source);
    expect(renamed).toBeDefined();
    expect(JSON.stringify(renamed)).not.toContain("# signed in");
    expect(JSON.stringify(renamed)).toContain('"not"');
  });
});

it("renames once in what a YAML anchor puts in two places", () => {
  const anchored = (attribute: string) => {
    const condition = { attribute, operator: "equals", value: "nl" };
    return { conditions: [condition, condition] };
  };
  const renamed = { type: "attribute" as const, from: "account", to: "customer" };
  expect(renameReferences("segment", anchored("account.country"), renamed, options)).toEqual(
    anchored("customer.country"),
  );
});

describe("the definitions a schema refers to", () => {
  // each key is written nowhere else, so replacing its text is what a rename must do
  const signUp = {
    description: "Sign up",
    annotationsSchema: { schema: "vocabularySchema" },
    type: "object",
    properties: {
      country: { schema: "countrySchema" },
      plan: { type: "string", enum: ["free", "pro"], optionSchema: { schema: "optionsSchema" } },
      seats: {
        type: "integer",
        minimum: { feature: "seatsFeature", variable: "minimum" },
        maximum: {
          lookup: { variable: "seatsVariable" },
          key: { attribute: "tierAttribute.name" },
        },
      },
      invites: { type: "array", items: { oneOf: [{ schema: "inviteSchema" }, { const: null }] } },
    },
    mutations: {
      production: [
        {
          key: "teams",
          conditions: "feature('teamsFeature') and input('country') == homeAttribute.country",
          mutate: {
            "properties.country.schema": "nextSchema",
            "properties.address": {
              type: "object",
              properties: { street: { schema: "deepSchema" } },
            },
          },
          mutations: [
            {
              key: "nested",
              conditions: [
                { input: "plan", operator: "equals", valueFrom: { variable: "planVariable" } },
                "nestedSegment",
              ],
              mutate: [{ "properties.manager": { schema: "managerSchema" } }],
            },
          ],
        },
      ],
    },
    issues: [
      {
        key: "limit",
        conditions: { not: ["issueSegment"] },
        params: { stickyFeatures: { attribute: "limitAttribute" } },
        message: "No",
      },
    ],
  };

  it("finds them in its fields, vocabularies, reads, mutations and issues", () => {
    expect(
      referencesIn("schema", signUp, options)
        .map(({ type, key, path }) => `${type} ${key} ${formatPointer(path)}`)
        .sort(),
    ).toEqual([
      "attribute homeAttribute /mutations/production/0/conditions",
      "attribute limitAttribute /issues/0/params/stickyFeatures/attribute",
      "attribute tierAttribute /properties/seats/maximum/key/attribute",
      "feature seatsFeature /properties/seats/minimum/feature",
      "feature teamsFeature /mutations/production/0/conditions",
      "schema countrySchema /properties/country/schema",
      "schema deepSchema /mutations/production/0/mutate/properties.address/properties/street/schema",
      "schema inviteSchema /properties/invites/items/oneOf/0/schema",
      "schema managerSchema /mutations/production/0/mutations/0/mutate/0/properties.manager/schema",
      "schema nextSchema /mutations/production/0/mutate/properties.country.schema",
      "schema optionsSchema /properties/plan/optionSchema/schema",
      "schema vocabularySchema /annotationsSchema/schema",
      "segment issueSegment /issues/0/conditions/not/0",
      "segment nestedSegment /mutations/production/0/mutations/0/conditions/1",
      "variable planVariable /mutations/production/0/mutations/0/conditions/0/valueFrom/variable",
      "variable seatsVariable /properties/seats/maximum/lookup/variable",
    ]);
  });

  it("renames each where it is named, and nothing else", () => {
    const before = structuredClone(signUp);
    for (const { type, key } of referencesIn("schema", signUp, options)) {
      const renamed = { type, from: key, to: "renamedKey" };
      expect(renameReferences("schema", signUp, renamed, options)).toEqual(
        JSON.parse(JSON.stringify(signUp).split(key).join("renamedKey")),
      );
    }
    expect(signUp).toEqual(before);
  });

  it("finds and renames the schema each environment embeds", () => {
    const embeds = { description: "Sign up", embed: { staging: "next", production: "current" } };
    expect(referencesIn("schema", embeds, options).map(({ key, path }) => [key, path])).toEqual([
      ["next", ["embed", "staging"]],
      ["current", ["embed", "production"]],
    ]);
    expect(
      renameReferences("schema", embeds, { type: "schema", from: "next", to: "v2" }, options),
    ).toEqual({ ...embeds, embed: { staging: "v2", production: "current" } });
  });
});

describe("the definitions specs and Targets refer to", () => {
  it("renames the schema a spec is about, and the one a Target delivers by key", () => {
    const schema = { type: "schema" as const, from: "address", to: "place" };
    expect(
      renameReferences("test", { schema: "address", assertions: [] }, schema, options),
    ).toEqual({ schema: "place", assertions: [] });

    const target = { includeSchemas: ["address", "add*"], excludeSchemas: ["address", "other"] };
    expect(renameReferences("target", target, schema, options)).toEqual({
      includeSchemas: ["place", "add*"],
      excludeSchemas: ["place", "other"],
    });
    expect(patternsLeft(target, schema)).toEqual([["includeSchemas", 1]]);
    expect(patternsLeft(target, { ...schema, type: "segment" })).toEqual([]);
    // Which matches it by both keys, so nothing changes
    expect(patternsLeft(target, { ...schema, to: "addresses" })).toEqual([]);
  });

  it("renames the Target a spec or scenario asks for, by key or from a matrix", () => {
    const web = { type: "target" as const, from: "web", to: "browsers" };
    const spec = (key: string) => ({
      feature: "checkout",
      assertions: [
        { target: key, at: 5 },
        { target: "${{ target }}", matrix: { target: ["ios", key], country: ["web"] } },
        { target: "ios", context: { target: "web" } },
        // the context would change with it
        { target: "${{ app }}", matrix: { app: ["web"] }, context: { platform: "${{ app }}" } },
      ],
    });
    expect(renameReferences("test", spec("web"), web, options)).toEqual(spec("browsers"));
    expect(referencesIn("test", spec("web"), options).filter((r) => r.type === "target")).toEqual([
      { type: "target", key: "web", path: ["assertions", 0, "target"], form: "value" },
      { type: "target", key: "ios", path: ["assertions", 1, "matrix", "target", 0], form: "value" },
      { type: "target", key: "web", path: ["assertions", 1, "matrix", "target", 1], form: "value" },
      { type: "target", key: "ios", path: ["assertions", 2, "target"], form: "value" },
    ]);
    expect(renameReferences("scenario", { target: "web", checks: [] }, web, options)).toEqual({
      target: "browsers",
      checks: [],
    });
  });

  it("renames what a spec's expected evaluations name, which lint does not read", () => {
    const spec = (segment: string, feature: string, attribute: string) => ({
      feature,
      assertions: [
        {
          expectedEvaluations: {
            flag: {
              featureKey: feature,
              conditions: [segment, { not: [{ feature, enabled: true }] }],
              traffic: { key: "everyone", conditions: { attribute, operator: "exists" } },
            },
            // a variable of the feature, which no global variable's rename touches
            variables: { theme: { variableKey: "theme", force: { conditions: segment } } },
          },
          children: [{ expectedEvaluations: { variation: { conditions: { or: [segment] } } } }],
        },
      ],
    });
    const before = spec("beta", "checkout", "device");
    const rename = (type: EntityType, from: string, to: string) =>
      renameReferences("test", before, { type, from, to }, options);
    expect(rename("segment", "beta", "early")).toEqual(spec("early", "checkout", "device"));
    expect(rename("feature", "checkout", "pay")).toEqual(spec("beta", "pay", "device"));
    expect(rename("attribute", "device", "screen")).toEqual(spec("beta", "checkout", "screen"));
    expect(rename("variable", "theme", "look")).toBeUndefined();

    const variable = (key: string) => ({
      variable: key,
      assertions: [{ expectedEvaluation: { type: "variable", variableKey: key } }],
    });
    expect(
      renameReferences(
        "test",
        variable("theme"),
        { type: "variable", from: "theme", to: "look" },
        options,
      ),
    ).toEqual(variable("look"));
  });

  it("follows an attribute in the paths a feature buckets by", () => {
    const user = { type: "attribute" as const, from: "user", to: "person" };
    for (const [before, after] of [
      ["user.id", "person.id"],
      ["user", "person"],
      [
        ["user.id", "userId"],
        ["person.id", "userId"],
      ],
      [{ or: ["user.id", "device"] }, { or: ["person.id", "device"] }],
    ]) {
      expect(renameReferences("feature", { bucketBy: before }, user, options)).toEqual({
        bucketBy: after,
      });
    }
  });

  it("renames an attribute in contexts, and leaves a value's own `context` alone", () => {
    const value = { context: { country: "nl" }, list: [{ context: { country: "nl" } }] };
    const spec = (key: string) => ({
      schema: "event",
      assertions: [
        { context: { plan: "pro", [key]: "nl", age: 5 }, value, expectedToBeValid: true },
        { value, children: [{ context: { [key]: "de" } }] },
      ],
    });
    const country = { type: "attribute" as const, from: "country", to: "nation" };
    const renamed = renameReferences("test", spec("country"), country, options);
    expect(renamed).toEqual(spec("nation"));
    // the renamed key keeps its place
    expect(Object.keys((renamed as ReturnType<typeof spec>).assertions[0].context!)).toEqual([
      "plan",
      "nation",
      "age",
    ]);
    expect(
      renameReferences("test", { schema: "event", assertions: [{ value }] }, country, options),
    ).toBeUndefined();
    expect(renameReferences("target", { context: { country: "nl" } }, country, options)).toEqual({
      context: { nation: "nl" },
    });
    expect(
      renameReferences(
        "scenario",
        { context: {}, checks: [], children: [{ context: { country: "nl" }, checks: [] }] },
        country,
        options,
      ),
    ).toEqual({ context: {}, checks: [], children: [{ context: { nation: "nl" }, checks: [] }] });
  });
});

describe("the definitions a query names", () => {
  const query = {
    description: "Who gets the new checkout",
    query: [
      "# checkout, by country",
      "FROM features",
      "WHERE key = 'checkout' and segments includes 'country'",
      "FOR EACH country ['nl', OTHER]",
      "SELECT feature(key), feature('checkout').variation AS checkout",
      "",
    ].join("\n"),
  };
  const renamed = (type: EntityType, from: string, to: string) =>
    renameReferences("query", query, { type, from, to }, options);

  it("finds them, each at the query", () => {
    expect(referencesIn("query", query, options)).toEqual([
      { type: "feature", key: "checkout", path: ["query"], form: "query" },
      { type: "segment", key: "country", path: ["query"], form: "query" },
      { type: "attribute", key: "country", path: ["query"], form: "query" },
      { type: "feature", key: "checkout", path: ["query"], form: "query" },
    ]);
  });

  it("renames each in the query's own text", () => {
    expect(renamed("feature", "checkout", "pay")).toEqual({
      ...query,
      query: query.query.replace(/'checkout'/g, "'pay'"),
    });
    expect(renamed("attribute", "country", "nation")).toEqual({
      ...query,
      query: query.query.replace("EACH country", "EACH nation"),
    });
    expect(renamed("segment", "country", "markets.nl")).toEqual({
      ...query,
      query: query.query.replace("'country'", "'markets.nl'"),
    });
    expect(renamed("variable", "checkout", "pay")).toBeUndefined();
  });

  it("leaves a query alone when FQL would read the new key as something else", () => {
    // no FQL name starts with a digit
    expect(renamed("attribute", "country", "2nd")).toBeUndefined();
    // a column of features called owner is their owner, not the attribute
    const column = {
      query: "FROM features\nFOR EACH country ['nl']\nSELECT country, feature(key)",
    };
    expect(
      renameReferences(
        "query",
        column,
        { type: "attribute", from: "country", to: "owner" },
        { ...options, fql: { ...options.fql, attributes: ["country", "owner"] } },
      ),
    ).toBeUndefined();
  });
});
