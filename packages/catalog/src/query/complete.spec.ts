import { matchLabel, takeItem } from "../completion";
import { completeFql, type CompletionSource } from "./complete";
import { PROPERTIES } from "./report";

const project: CompletionSource = {
  environments: ["staging", "production"],
  features: [
    { key: "foo", description: "Foo", variables: ["bar", "baz"], variations: ["on", "off"] },
    { key: "allowSignup", variables: [] },
  ],
  variables: [{ key: "checkoutSettings" }, { key: "headerMessage" }],
  segments: ["nl", "eu"],
  attributes: [
    { key: "country", type: "string" },
    { key: "device" },
    { key: "userId" },
    { key: "age", type: "integer" },
    { key: "loggedIn", type: "boolean" },
  ],
  tags: ["web", "checkout"],
  owners: ["growth-team"],
  values: { country: ["nl", "de"], device: ["mobile"], loggedIn: [true] },
  scenarios: [
    {
      key: "scenarios/writer",
      description: "A writer",
      context: { userId: "writer", permissions: ["read", "admin"], "plan.tier": "it's paid" },
      at: 50,
    },
  ],
};

/** The completion at `|` */
function complete(query: string) {
  const caret = query.indexOf("|");
  const source = query.replace("|", "");
  return completeFql(source, caret, project);
}

const labels = (query: string) => complete(query)?.items.map((item) => item.label) || [];

/** The query after choosing the item labelled `label` */
function choose(query: string, label: string) {
  const caret = query.indexOf("|");
  const source = query.replace("|", "");
  const completion = completeFql(source, caret, project)!;
  const item = completion.items.find((candidate) => candidate.label === label)!;
  const { from, to, text } = takeItem(source, completion, item);
  return source.slice(0, from) + text + source.slice(to);
}

const attributes = project.attributes.map(({ key }) => key);
const featureProperties = Object.entries(PROPERTIES)
  .filter(([, property]) => property.subjects.includes("feature"))
  .map(([name]) => name);

describe("completeFql", () => {
  it("offers clauses to start with, then those yet to be written", () => {
    expect(labels("|")).toEqual([
      "FROM",
      "WHERE",
      "CONTEXT",
      "AT",
      "FOR EACH",
      "ENVIRONMENT",
      "SELECT",
      "GROUP BY",
      "ORDER BY",
      "LIMIT",
      "PIVOT BY",
    ]);
    expect(choose("or|", "ORDER BY")).toBe("ORDER BY ");
    expect(labels("FROM features\nSELECT key\n|")).not.toContain("SELECT");
    expect(labels("FROM |")).toEqual(["features", "variables", "segments", "attributes"]);
    expect(labels("FROM features, |")).toEqual(["variables", "segments", "attributes"]);
  });

  it("offers the rows' properties and reads of the row's own feature", () => {
    const items = labels("FROM features\nSELECT |");
    expect(items.slice(0, featureProperties.length)).toEqual(featureProperties);
    expect(items).toEqual(
      expect.arrayContaining([
        "metadata.…",
        "feature(key)",
        "feature(key).variation",
        "rollout(…)",
        "count()",
      ]),
    );
    expect(items).not.toContain("variable(key)");
    expect(labels("FROM variables\nSELECT bu|")).not.toContain("bucketBy");
    expect(labels("FROM features\nSELECT buc|")).toEqual(["bucketBy"]);
  });

  it("completes a read's key, its environment, and what follows its dot", () => {
    expect(labels("FROM features\nSELECT feature(|")).toEqual(["key", "'…'"]);
    expect(choose("FROM features\nSELECT feature(|", "key")).toBe(
      "FROM features\nSELECT feature(key)",
    );
    expect(labels("SELECT feature(|")).toEqual(["'…'"]);
    expect(labels("SELECT feature('|")).toEqual(["foo", "allowSignup"]);
    expect(choose("SELECT feature('f|o'), country", "foo")).toBe("SELECT feature('foo'), country");
    expect(labels("FROM features\nSELECT feature(key, |")).toEqual(["'staging'", "'production'"]);
    expect(labels("SELECT feature('foo', 'p|")).toEqual(["production"]);
    expect(labels("SELECT feature('foo').|")).toEqual(["variation", "bar", "baz"]);
    expect(labels("FROM features\nSELECT feature(key).|")).toEqual(["variation", "bar", "baz"]);
    expect(labels("SELECT variable('checkoutSettings').|")).toEqual([]);
  });

  it("offers what a detail reads inside its brackets", () => {
    expect(labels("FROM features\nSELECT rollout(|")).toEqual(["feature(key)", "feature('…')"]);
    expect(labels("FROM variables\nSELECT override(|")).toEqual(
      expect.arrayContaining(["variable(key)", "variable('…')"]),
    );
  });

  it("offers a heading after a column, and a direction after a sort", () => {
    const heading = complete("SELECT feature('foo') |")!.items[0];
    expect(heading).toMatchObject({ label: "AS '…'", insert: "AS ''", cursor: 4 });
    expect(labels("SELECT feature('foo') AS |")).toEqual([]);
    // A heading in quotes is written freely
    expect(labels("FROM features\nSELECT owner AS 'Te|")).toEqual([]);
    expect(labels("FROM features\nORDER BY owner |").slice(0, 2)).toEqual(["DESC", "ASC"]);
    expect(labels("FROM features\nGROUP BY owner\nORDER BY c|")).toContain("count()");
  });

  it("offers SELECT's headings of one word where WHERE and ORDER BY can name them", () => {
    const query =
      "FROM features\nSELECT rollout(feature(key)) AS share, owner AS 'team', tags AS 'Its tags'";
    expect(labels(`${query}\nORDER BY |`).slice(0, 3)).toEqual(["share", "team", "key"]);
    expect(labels(`${query}\nWHERE |`).slice(0, 3)).toEqual(["share", "team", "key"]);
    expect(labels(`${query}\nWHERE sh|`)).toEqual(["share"]);
  });

  it("offers what PIVOT BY can put across the top", () => {
    expect(labels("FROM features\nSELECT feature(key)\nPIVOT |")).toEqual(["BY"]);
    // FQL's own in capitals, then what FOR EACH varies
    expect(labels("FROM features\nSELECT feature(key)\nPIVOT BY |")).toEqual([
      "ENVIRONMENT",
      "CONTEXT",
    ]);
    expect(
      labels("FROM features\nFOR EACH country, device ['mobile']\nAT 10, 90\nPIVOT BY |"),
    ).toEqual(["ENVIRONMENT", "CONTEXT", "AT", "country", "device"]);
    expect(labels("FROM features\nFOR EACH [{ country: 'nl' }]\nPIVOT BY |")).toEqual([
      "ENVIRONMENT",
      "CONTEXT",
    ]);
    // FQL's own columns where several environments or places make rows
    expect(labels("FROM features\nENVIRONMENT *\nSELECT feature(key)\nORDER BY |")).toContain(
      "ENVIRONMENT",
    );
    expect(labels("FROM features\nAT 10, 90\nSELECT feature(key)\nGROUP BY |")).toContain("AT");
    expect(labels("FROM features\nSELECT feature(key)\nORDER BY |")).not.toContain("ENVIRONMENT");
    // A capital after BY stays in its clause, so the editor still completes it
    expect(labels("FROM features\nSELECT feature(key)\nPIVOT BY ENV|")).toEqual(["ENVIRONMENT"]);
  });

  it("offers attributes, environments, contexts and limits where clauses take them", () => {
    expect(labels("FOR |")).toEqual(["EACH"]);
    expect(labels("FOR EACH |")).toEqual(["*", "[{ … }]", ...attributes]);
    // A context in FOR EACH's list takes attribute keys, as CONTEXT's does
    expect(choose("FOR EACH [{ country: 'nl', dev|", "device")).toBe(
      "FOR EACH [{ country: 'nl', device: ",
    );
    // A context in the list takes a name for its column
    expect(complete("FOR EACH [{ country: 'nl' } |")!.items[0]).toMatchObject({
      label: "AS '…'",
      insert: "AS ''",
      cursor: 4,
    });
    expect(labels("FOR EACH [{ country: 'nl' }, OTHER |")).toEqual(["AS '…'"]);
    expect(labels("FOR EACH [{ country: 'nl' }, OTHER] , [{ plan: 'pro' } |")).toEqual(["AS '…'"]);
    // An attribute's values, and lists inside a context, take no names
    expect(labels("FOR EACH country ['nl', OTHER |")).toEqual([]);
    expect(labels("FOR EACH [{ tags: ['web'] |")).toEqual([]);
    expect(labels("FOR EACH country, d|")).toEqual(["device"]);
    // an environment listed is not offered again, nor every environment beside it
    expect(labels("ENVIRONMENT staging, |")).toEqual(["production"]);
    expect(labels("CONTEXT |")).toEqual(["{}", "{ … }", "scenarios/writer"]);
    expect(choose("CONTEXT { country: 'nl', dev|", "device")).toBe(
      "CONTEXT { country: 'nl', device: ",
    );
    expect(labels("FROM features\nLIMIT |")).toEqual(["10", "20", "50", "100"]);
  });

  it("completes WHERE by each property's type, and values from the project", () => {
    expect(labels("FROM features\nWHERE tags |")).toEqual([
      "includes",
      "notIncludes",
      "includesAny",
      "empty",
      "notEmpty",
    ]);
    expect(labels("FROM features\nWHERE usedBy |")).toEqual(["=", "!=", ">", ">=", "<", "<="]);
    expect(labels("FROM features\nWHERE deadline |")).toEqual([
      "=",
      "before",
      "after",
      "exists",
      "notExists",
    ]);
    expect(labels("FROM features\nWHERE rollout(feature(key)) |").slice(0, 2)).toEqual(["=", "!="]);
    // a flag alone is a condition, so it continues with AND or OR
    expect(labels("FROM features\nWHERE feature(key) |").slice(0, 2)).toEqual(["AND", "OR"]);
    expect(labels("FROM features\nWHERE key = '|")).toEqual(["foo", "allowSignup"]);
    // Not again what the list has
    expect(labels("FROM segments\nWHERE key in ['nl', '|")).toEqual(["eu"]);
    expect(labels("FROM features\nWHERE deadlineStatus = '|")).toEqual([
      "overdue",
      "today",
      "upcoming",
      "later",
      "done",
    ]);
    expect(choose("FROM features\nWHERE tags includes 'w|", "web")).toBe(
      "FROM features\nWHERE tags includes 'web'",
    );
    expect(labels("FROM features\nWHERE archived |").slice(0, 2)).toEqual(["AND", "OR"]);
    expect(labels("FROM features\nWHERE archived = true |")).toEqual(
      expect.arrayContaining(["AND", "OR", "SELECT", "ORDER BY"]),
    );
  });

  it("offers test scenarios as contexts, with their place in the rollout", () => {
    expect(labels("FROM features\nCONTEXT |")).toEqual(["{}", "{ … }", "scenarios/writer"]);
    expect(choose("FROM features\nCONTEXT |", "scenarios/writer")).toBe(
      "FROM features\nCONTEXT { userId: 'writer', permissions: ['read', 'admin'], 'plan.tier': 'it\\'s paid' }\nAT 50",
    );
    expect(choose("FROM features\nAT 20\nCONTEXT |", "scenarios/writer")).toBe(
      "FROM features\nAT 20\nCONTEXT { userId: 'writer', permissions: ['read', 'admin'], 'plan.tier': 'it\\'s paid' }",
    );
    expect(labels("FROM features\nAT |")).toEqual(["0", "25", "50", "75", "100"]);
  });

  it("offers nothing where it has no names to give", () => {
    const { values, ...withoutValues } = project;
    expect(values).toBeDefined();
    expect(completeFql("CONTEXT { country: '", 21, withoutValues)).toBeNull();
  });

  it("writes AND, OR and NOT in capitals, and starts a condition after any of them", () => {
    const query = "FROM features\nWHERE owner = 'growth-team' ";
    expect(labels(`${query}|`).slice(0, 2)).toEqual(["AND", "OR"]);
    for (const logic of ["AND", "OR", "and"]) {
      expect(labels(`${query}${logic} |`)).toEqual(
        expect.arrayContaining(["owner", "deprecated", "feature(key)", "NOT"]),
      );
    }
    expect(labels(`${query}AND NOT |`)).toEqual(expect.arrayContaining(["deprecated"]));
    expect(labels(`${query}AND NOT |`)).not.toContain("NOT");
    expect(labels("FROM features\nWHERE |")).toContain("NOT");
  });

  it("compares a heading as what its column holds, and names a column once", () => {
    const query = "FROM features\nSELECT key, rollout(feature(key)) AS share, feature(key) AS live";
    expect(labels(`${query}\nWHERE share |`)).toEqual(["=", "!=", ">", ">=", "<", "<="]);
    expect(labels(`${query}\nWHERE live |`).slice(0, 2)).toEqual(["AND", "OR"]);
    expect(labels("FROM features\nSELECT key AS k |")).not.toContain("AS '…'");
    expect(labels("FROM features\nSELECT key AS k, owner |")[0]).toBe("AS '…'");
    // A heading of one word in quotes compares as its column holds, as a bare one does
    const quoted = "FROM features\nSELECT key, rollout(feature(key)) AS 'share'";
    expect(labels(`${quoted}\nWHERE share |`)).toEqual(["=", "!=", ">", ">=", "<", "<="]);
  });

  it("offers the values the project's conditions compare, wherever a value goes", () => {
    expect(labels("CONTEXT { country: |")).toEqual(["'nl'", "'de'"]);
    expect(labels("CONTEXT { country: '|")).toEqual(["nl", "de"]);
    expect(choose("CONTEXT { country: 'n|", "nl")).toBe("CONTEXT { country: 'nl'");
    expect(labels("FOR EACH [{ loggedIn: |")).toEqual(["true"]);
    expect(labels("FOR EACH country [|")).toEqual(["'nl'", "'de'", "OTHER"]);
    expect(labels("FOR EACH country ['nl', |")).toEqual(["'nl'", "'de'", "OTHER"]);
    expect(labels("FOR EACH country ['|")).toEqual(["nl", "de"]);
    expect(labels("FROM features\nFOR EACH device\nWHERE country = |")).toEqual(["'nl'", "'de'"]);
    expect(labels("FOR EACH country\nWHERE country = '|")).toEqual(["nl", "de"]);
    expect(labels("FOR EACH country\nWHERE country exists |")).not.toContain("'nl'");
    // an attribute alone varies by every value compared, or by those listed
    expect(labels("FROM features\nFOR EACH country |")[0]).toBe("[ … ]");
  });

  it("leaves out what a context names already, and offers another context or any other", () => {
    expect(labels("CONTEXT { country: 'nl', |")).toEqual(attributes.slice(1));
    expect(labels("FOR EACH [|")).toEqual(["{ … }", "OTHER"]);
    expect(labels("FOR EACH [{ country: 'nl' } AS Dutch, |")).toEqual(["{ … }", "OTHER"]);
  });

  it("matches a name by its letters in order, and counts what the list leaves out", () => {
    expect(labels("SELECT feature('alSig|")).toEqual(["allowSignup"]);
    expect(labels("SELECT feature('xyz|")).toEqual([]);
    const many: CompletionSource = {
      ...project,
      features: Array.from({ length: 150 }, (_, index) => ({ key: `f${index}`, variables: [] })),
    };
    const completion = completeFql("SELECT feature('", 16, many)!;
    expect(completion.items).toHaveLength(100);
    expect(completion.more).toBe(50);
  });

  it("ranks letters at the starts of words above letters anywhere, and says which matched", () => {
    const words = ["growth.flexibleProfile", "mobile.expressFlow", "payments.expressProfile"];
    const ranked = completeFql("SELECT feature('expFl", 21, {
      ...project,
      features: words.map((key) => ({ key, variables: [] })),
    })!.items.map((item) => item.label);
    expect(ranked).toEqual([
      "mobile.expressFlow",
      "growth.flexibleProfile",
      "payments.expressProfile",
    ]);

    const marked = (typed: string, label: string) => {
      const letters = matchLabel(typed, label)?.letters || [];
      return label
        .split("")
        .map((character, at) => (letters.includes(at) ? character.toUpperCase() : character))
        .join("");
    };
    expect(marked("expFl", "mobile.expressFlow")).toBe("mobile.EXPressFLow");
    expect(marked("press", "mobile.expressFlow")).toBe("mobile.exPRESSFlow");
    expect(marked("mob", "mobile.expressFlow")).toBe("MOBile.expressFlow");
    expect(marked("hm", "headerMessage")).toBe("HeaderMessage");
    expect(matchLabel("hm", "headerMessage")?.score).toBe(2);
    expect(matchLabel("x", "mobile.expressFlow")).toBeUndefined();
    expect(matchLabel("", "foo")).toEqual({ score: 0, letters: [] });
  });

  it("tells what has to follow from what only can", () => {
    const has = (query: string) => {
      const completion = complete(`${query}|`);
      return completion !== null && !completion.isWhole;
    };
    for (const query of [
      "",
      "FROM ",
      "FROM features WHERE ",
      "FROM features WHERE owner ",
      "WHERE country = ",
      "FROM features WHERE deprecated AND ",
      "FROM features SELECT key, ",
      "FROM features ORDER BY ",
      "CONTEXT { country: ",
      "FOR EACH [",
      "FROM features w",
    ])
      expect([query, has(query)]).toEqual([query, true]);
    for (const query of [
      "FROM features ",
      "FROM features",
      "FROM features WHERE owner = 'x' ",
      "FROM features WHERE deprecated ",
      "FROM features SELECT key ",
      "FROM features SELECT key AS share ",
      "FROM features ORDER BY key ",
      "FROM features ORDER BY key DESC ",
      "FROM features WHERE owner exists ",
      "FOR EACH country ",
    ])
      expect([query, has(query)]).toEqual([query, false]);
  });

  it("completes a word from anywhere within it", () => {
    // As after a letter of it was deleted, with the word it was before all others
    expect(labels("FROM feat|res")[0]).toBe("features");
    expect(choose("FROM feat|res WHERE archived", "features")).toBe("FROM features WHERE archived");
    expect(labels("FROM |eatures")).toEqual(["features"]);
    expect(labels("|ROM features")).toContain("FROM");
    // A word that is whole is no other than itself
    expect(labels("FROM feat|ures")).toEqual(["features"]);
    expect(labels("FROM features WHE|RE archived")[0]).toBe("WHERE");
    expect(labels("FROM features ENVIRONMENT stag|ing, production")).toEqual(["staging"]);
    expect(labels("FROM features ORDER|")).toEqual(["ORDER BY"]);
    expect(choose("WHERE feature('fo|).variation = 'a'", "foo")).toBe(
      "WHERE feature('foo').variation = 'a'",
    );
    expect(choose("FROM features WHERE tags contains 'w|b' AND archived", "web")).toBe(
      "FROM features WHERE tags contains 'web' AND archived",
    );
  });

  it("offers a column once", () => {
    expect(labels("FROM features SELECT key, |")).not.toContain("key");
    expect(labels("FROM features SELECT key AS 'x', |")).not.toContain("key");
    expect(labels("FROM features SELECT key, feature(key), |")).toContain("feature(key).variation");
    expect(labels("FROM features SELECT key, own|er")[0]).toBe("owner");
    expect(labels("FROM features SELECT key ORDER BY |")).toContain("key");
  });

  it("offers what a comparison takes", () => {
    expect(labels("FROM features WHERE owner = |")).toEqual(["'growth-team'"]);
    expect(labels("FROM features WHERE tags includes |")).toEqual(["'web'", "'checkout'"]);
    expect(labels("FROM features WHERE archived = |")).toEqual(["true", "false"]);
    expect(labels("FROM features WHERE usedBy > |")).toEqual([]);
    expect(labels("SELECT age WHERE age >= |")).toEqual([]);
    expect(labels("SELECT age WHERE age |").slice(0, 3)).toEqual(["=", "!=", ">"]);
    expect(labels("SELECT loggedIn WHERE loggedIn = |")).toEqual(["true", "false"]);
    expect(labels("SELECT country WHERE country = n|")).toEqual(["'nl'"]);
    expect(labels("FROM features WHERE rollout(feature(key)) > |")).toEqual([]);
    expect(labels("FROM features WHERE feature(key) = |")).toEqual(["true", "false"]);
    expect(labels("FROM features SELECT feature(key) AS live WHERE live = |")).toEqual([
      "true",
      "false",
    ]);
    expect(labels("WHERE variable('headerMessage') = |")).toEqual(["'…'"]);
    expect(labels("FROM features WHERE description contains |")).toEqual(["'…'"]);
    expect(labels("FROM features WHERE created after |")).toHaveLength(4);
    expect(labels("FROM features WHERE created after '|")).toHaveLength(4);
    expect(labels("WHERE feature('foo').variation = |")).toEqual(["'on'", "'off'"]);
    expect(labels("WHERE feature('foo').variation = 'o|")).toEqual(["on", "off"]);
    expect(choose("FROM features WHERE tags includesAny |", "[ … ]")).toBe(
      "FROM features WHERE tags includesAny []",
    );
    expect(labels("FROM features WHERE tags includesAny ['web', |]")).toEqual(["'checkout'"]);
    expect(labels("FROM features WHERE tags includesAny ['web', '|']")).toEqual(["checkout"]);
    expect(complete("FROM features WHERE tags includesAny ['web' |]")).toBeNull();
  });

  it("offers BY after the words that take it", () => {
    expect(labels("FROM features GROUP |")).toEqual(["BY"]);
    expect(labels("FROM features ORDER |")).toEqual(["BY"]);
  });

  it("offers nothing that would run into what is beside the caret", () => {
    expect(complete("FROM features WHERE owner = 'x'|")).toBeNull();
    expect(complete("FROM features WHERE feature('foo')|")).toBeNull();
    expect(complete("FROM features WHERE |'x'")).toBeNull();
  });
});
