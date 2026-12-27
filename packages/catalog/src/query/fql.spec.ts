import { PLACE } from "./engine";
import { examplesFor, type ExampleSource } from "./examples";
import { lexFql, parseFql } from "./fql";
import { ROW_KEY, whoGetsThisQuery } from "./report";

const project = {
  environments: ["staging", "production"],
  features: { foo: ["bar", "settings"], allowSignup: [] },
  variables: ["checkoutSettings"],
  attributes: ["country", "device", "userId"],
};

const messages = (query: string) => parseFql(query, project).errors.map((error) => error.message);
const errorsOf = (query: string) => parseFql(query, project).errors;

describe("parseFql", () => {
  it("reads every clause", () => {
    const { report, errors } = parseFql(
      [
        "# Where is foo on?",
        "FROM features",
        "WHERE key = 'foo' and not archived",
        "CONTEXT { userId: 'user-1', country: 'nl' }",
        "FOR EACH device ['mobile', 'desktop', OTHER], country",
        "ENVIRONMENT *",
        "SELECT key, feature(key), feature(key).variation AS 'Variation'",
        "ORDER BY owner DESC, key",
        "LIMIT 10",
        "PIVOT BY ENVIRONMENT",
      ].join("\n"),
      project,
    );
    expect(errors).toEqual([]);
    expect(report).toMatchObject({
      subjects: ["feature"],
      person: { userId: "user-1", country: "nl" },
      vary: [
        { attribute: "device", values: ["mobile", "desktop", "(any other)"] },
        { attribute: "country", values: [] },
      ],
      environments: ["staging", "production"],
      columns: [
        { expr: { kind: "property", name: "key" } },
        { expr: { kind: "read", read: { kind: "flag", feature: ROW_KEY } } },
        {
          expr: { kind: "read", read: { kind: "variation", feature: ROW_KEY } },
          alias: "Variation",
        },
      ],
      sort: [
        { column: { expr: { kind: "property", name: "owner" } }, descending: true },
        { column: { expr: { kind: "property", name: "key" } }, descending: false },
      ],
      limit: 10,
      pivot: "ENVIRONMENT",
    });
    expect(report?.where?.conditions).toEqual([
      { attribute: "key", operator: "equals", value: "foo" },
      { not: [{ attribute: "archived", operator: "equals", value: true }] },
    ]);
  });

  it("places everyone in every rollout with AT, a row each for several places", () => {
    expect(
      parseFql("FROM features\nCONTEXT { country: 'de' }\nAT 20", project).report,
    ).toMatchObject({
      person: { country: "de", [PLACE]: 20 },
      vary: [],
    });
    expect(
      parseFql("AT 10, 90\nFOR EACH country ['nl']\nSELECT feature('foo')", project).report?.vary,
    ).toEqual([
      { attribute: "country", values: ["nl"] },
      { attribute: PLACE, values: [10, 90] },
    ]);
    expect(messages("FROM features\nAT 120")).toEqual([
      "AT takes a place in the rollout from 0 to 100, such as AT 50.",
    ]);
    expect(messages("FROM features\nCONTEXT { country: 'de', at: 20 }")).toEqual([
      "A place in the rollout is a clause of its own, as test specs write it: AT 20.",
    ]);
    expect(messages("FOR EACH at [10, 90]\nSELECT feature('foo')")).toEqual([
      "Places in the rollout are a clause of their own, a row each: AT 10, 50, 90.",
    ]);
  });

  it("makes a row for each context written out, and puts them across the top", () => {
    const { report, errors } = parseFql(
      [
        "FROM features",
        "CONTEXT { userId: 'user-1' }",
        "FOR EACH [{ country: 'nl', city: 'amsterdam' }, { country: 'gb', city: 'london' }, OTHER]",
        "SELECT feature(key)",
        "PIVOT BY CONTEXT",
      ].join("\n"),
      project,
    );
    expect(errors).toEqual([]);
    expect(report).toMatchObject({
      vary: [
        {
          attribute: "",
          people: [
            { country: "nl", city: "amsterdam" },
            { country: "gb", city: "london" },
            "(any other)",
          ],
        },
      ],
      pivot: "CONTEXT",
    });
    expect(report!.vary[0].labels).toBeUndefined();
    expect(messages("FROM features\nFOR EACH []")[0]).toMatch(/list of contexts is empty/);
    expect(messages("FROM features\nFOR EACH ['nl']")[0]).toMatch(/holds contexts/);
    expect(messages("FROM features\nFOR EACH [{ country: 'nl', at: 10 }]")[0]).toMatch(
      /AT 10, 50, 90/,
    );
    expect(
      messages("FOR EACH [{ country: 'nl' }]\nSELECT feature('foo')\nPIVOT BY CONTEXT"),
    ).toEqual([
      "PIVOT BY CONTEXT puts each context across the top, so it needs FROM for its rows, such as FROM features.",
    ]);
  });

  it("names contexts in a FOR EACH list with AS, each once", () => {
    const { report, errors } = parseFql(
      [
        "FROM features",
        "FOR EACH [",
        "  { country: 'nl', city: 'amsterdam' } AS 'Amsterdam',",
        "  { country: 'gb', city: 'london' },",
        "  OTHER AS Elsewhere",
        "]",
        "SELECT feature(key)",
      ].join("\n"),
      project,
    );
    expect(errors).toEqual([]);
    expect(report!.vary[0]).toMatchObject({
      people: [
        { country: "nl", city: "amsterdam" },
        { country: "gb", city: "london" },
        "(any other)",
      ],
      labels: ["Amsterdam", undefined, "Elsewhere"],
    });
    expect(messages("FROM features\nFOR EACH [{ country: 'nl' } AS \"Home\"]")).toEqual([
      "Names take single quotes, such as { city: 'amsterdam' } AS 'Home'.",
    ]);
    expect(
      errorsOf(
        "FROM features\nFOR EACH [{ country: 'nl' } AS 'Home', { country: 'de' } AS 'Home']",
      ),
    ).toEqual([
      {
        message: 'Two contexts are called "Home". Give each a name of its own.',
        line: 2,
        column: 61,
        start: 74,
        end: 80,
      },
    ]);
    // A name another context already goes by is taken too
    expect(
      messages("FROM features\nFOR EACH [{ country: 'nl' } AS de, { country: 'de' }]"),
    ).toEqual(['Two contexts are called "de". Give each a name of its own.']);
  });

  it("says what PIVOT BY puts across the top", () => {
    const pivot = (query: string) => parseFql(query, project).report?.pivot;
    expect(pivot("FROM features\nSELECT feature(key)\nPIVOT BY ENVIRONMENT")).toBe("ENVIRONMENT");
    expect(pivot("FROM features\nSELECT feature(key)\nPIVOT BY CONTEXT")).toBe("CONTEXT");
    expect(pivot("FROM features\nFOR EACH country\nSELECT feature(key)\nPIVOT BY country")).toBe(
      "country",
    );
    expect(pivot("AT 10, 90\nSELECT feature('foo')\nPIVOT BY AT")).toBe("AT");
    expect(pivot("FROM features\nSELECT key")).toBeUndefined();
    const says =
      "PIVOT BY says what goes across the top: ENVIRONMENT, CONTEXT, AT, or an attribute FOR EACH varies, such as PIVOT BY ENVIRONMENT.";
    expect(messages("FROM features\nSELECT feature(key)\nPIVOT")).toEqual([says]);
    expect(messages("FROM features\nSELECT feature(key)\nPIVOT BY")).toEqual([says]);
    expect(messages("FROM features\nSELECT feature(key)\nPIVOT BY country")).toEqual([
      "PIVOT BY country puts each value of country across the top, so it needs FOR EACH country.",
    ]);
    expect(messages("FROM features\nAT 50\nSELECT feature(key)\nPIVOT BY AT")).toEqual([
      "PIVOT BY AT puts places in the rollout across the top, so it needs several: AT 10, 50, 90.",
    ]);
    expect(
      messages(
        "FROM features\nFOR EACH [{ country: 'nl' }, OTHER]\nSELECT feature(key)\nPIVOT BY country",
      ),
    ).toEqual([
      "country is set by a list of contexts. PIVOT BY CONTEXT puts each of them across the top.",
    ]);
    // FQL's own words are capitals, and stay inside the clause, on one line too
    expect(messages("FROM features\nSELECT feature(key)\nPIVOT BY ENVIRONMENT")).toEqual([]);
    const oneLine = parseFql(
      "FROM features SELECT feature(key) PIVOT BY ENVIRONMENT ENVIRONMENT staging, production",
      project,
    ).report!;
    expect(oneLine).toMatchObject({
      pivot: "ENVIRONMENT",
      environments: ["staging", "production"],
    });
    // In lowercase they would be attributes, so they say how to write FQL's own
    expect(messages("FROM features\nSELECT feature(key)\nPIVOT BY environment")).toEqual([
      "Environments go across the top with PIVOT BY ENVIRONMENT.",
    ]);
    expect(
      messages("FROM features\nFOR EACH country\nSELECT feature(key)\nPIVOT BY context"),
    ).toEqual(["Contexts go across the top with PIVOT BY CONTEXT."]);
    expect(messages("AT 10, 90\nSELECT feature('foo')\nPIVOT BY at")).toEqual([
      "Places in the rollout go across the top with PIVOT BY AT.",
    ]);
    // An unfinished ORDER BY leaves the next clause its own
    expect(messages("FROM features\nORDER BY\nLIMIT 10")).toEqual(["Expected a name."]);
  });

  it("says what is invalid, and underlines it", () => {
    expect(errorsOf("FROM features\nVARY country\nSELECT feature(key)")).toEqual([
      { message: "Unexpected `VARY` after FROM.", line: 2, column: 1, start: 14, end: 26 },
    ]);
    expect(errorsOf("FROM features\nAS TABLE")).toEqual([
      { message: "Unexpected `AS` after FROM.", line: 2, column: 1, start: 14, end: 22 },
    ]);
    expect(errorsOf("FROM features\nSELECT feature(key)\nAS MATRIX BY ENVIRONMENT")).toEqual([
      { message: "Expected `,`.", line: 3, column: 11, start: 44, end: 46 },
    ]);
    expect(errorsOf("FROM features\nWHERE owner == 'growth'")).toEqual([
      {
        message: "Equality is a single `=` here, as SQL writes it.",
        line: 2,
        column: 13,
        start: 26,
        end: 28,
      },
    ]);
    // A read's key, rather than the whole read
    expect(errorsOf("SELECT feature('fooo')")).toEqual([
      { message: "No feature called fooo.", line: 1, column: 16, start: 15, end: 21 },
    ]);
    // Nothing to underline at the end of the query, so the range is empty
    expect(errorsOf("FOR EACH country")).toMatchObject([{ start: 16, end: 16 }]);
    // In the order they appear, though WHERE is read last
    expect(messages("FROM features\nWHERE owner == 'growth'\nFOR EACH")).toEqual([
      "Equality is a single `=` here, as SQL writes it.",
      "FOR EACH takes an attribute, * or a list of contexts, such as FOR EACH country.",
    ]);
    expect(errorsOf("FROM features\nFOR EACH")).toEqual([
      {
        message: "FOR EACH takes an attribute, * or a list of contexts, such as FOR EACH country.",
        line: 2,
        column: 9,
        start: 22,
        end: 22,
      },
    ]);
    expect(errorsOf('FROM features\nSELECT owner AS "Team name"')).toEqual([
      {
        message: "Names take single quotes, such as AS 'Team name'.",
        line: 2,
        column: 17,
        start: 30,
        end: 41,
      },
    ]);
    expect(messages("FROM features\nSELECT owner AS Team\nORDER BY 'Team'")).toEqual([
      "ORDER BY names a heading bare, such as ORDER BY Team.",
    ]);
    expect(messages('FROM features\nSELECT owner AS Team\nORDER BY "Team"')).toEqual([
      "ORDER BY names a heading bare, such as ORDER BY Team.",
    ]);
    expect(messages("FROM features\nSELECT owner AS 'Team name'\nORDER BY 'Team name'")).toEqual([
      "ORDER BY names a heading as one word, such as ORDER BY share, or sorts by what its column reads.",
    ]);
  });

  it("takes a context with CONTEXT, and says so for FOR alone", () => {
    expect(parseFql("FROM features\nCONTEXT { country: 'nl' }", project).report?.person).toEqual({
      country: "nl",
    });
    expect(messages("FROM features\nFOR { country: 'nl' }")).toEqual([
      "One context is written with CONTEXT, such as CONTEXT { country: 'nl' }, and a row for each value with FOR EACH, such as FOR EACH country.",
    ]);
    expect(messages("FROM features\nFOR EACH environment")).toEqual([
      "Environments are a clause of their own: ENVIRONMENT staging, production, or ENVIRONMENT *.",
    ]);
    expect(messages("FROM features\nCONTEXT 'nl'")).toEqual([
      "CONTEXT takes attributes, such as { country: 'nl' }.",
    ]);
  });

  it("orders with ORDER BY, and says so for SORT BY", () => {
    expect(parseFql("FROM features\nORDER BY key DESC", project).report?.sort).toEqual([
      { column: { expr: { kind: "property", name: "key" } }, descending: true },
    ]);
    expect(messages("FROM features\nSORT BY key")).toEqual([
      "Rows are ordered with ORDER BY, such as ORDER BY key.",
    ]);
  });

  it("writes a list's filter in WHERE as the condition it means", () => {
    expect(messages("FROM features\nWHERE tag:web")).toEqual([
      "tag:web is a list's filter. Here it is a condition: tags includes 'web'.",
    ]);
    expect(messages("FROM features\nWHERE uses:netherlands")).toEqual([
      "uses:netherlands is a list's filter, and FQL has no property for it.",
    ]);
    expect(messages("FROM features\nWHERE description = 'a:b'")).toEqual([]);
  });

  it("lists definitions without anyone to evaluate for", () => {
    const { report, errors } = parseFql("FROM variables", project);
    expect(errors).toEqual([]);
    expect(report).toMatchObject({ subjects: ["variable"], environments: ["production"] });
    expect(report?.person).toBeUndefined();
    expect(report?.columns.map((column) => column.expr)).toEqual(
      ["key", "description", "owner", "tags"].map((name) => ({ kind: "property", name })),
    );
  });

  it("evaluates for everyone once anything is read", () => {
    expect(parseFql("FROM features\nSELECT feature(key)", project).report?.person).toEqual({});
    expect(parseFql("FROM features\nWHERE feature(key)", project).report?.person).toEqual({});
  });

  it("reads in an environment of its own, and the details beside an answer", () => {
    const { report } = parseFql(
      "FROM features\nSELECT rollout(feature(key, 'staging')), rule(feature(key).variation)",
      project,
    );
    expect(report?.columns.map((column) => column.expr)).toEqual([
      {
        kind: "detail",
        detail: "rollout",
        read: { kind: "flag", feature: ROW_KEY, environment: "staging" },
      },
      { kind: "detail", detail: "rule", read: { kind: "variation", feature: ROW_KEY } },
    ]);
  });

  it("swaps WHERE's reads for names the row's answers fill", () => {
    const where = parseFql(
      "FROM features\nWHERE owner = 'growth' and rollout(feature(key)) < 100 and feature(key)",
      project,
    ).report!.where!;
    const [rollout, flag] = Object.keys(where.reads);
    expect(where.conditions).toEqual([
      { attribute: "owner", operator: "equals", value: "growth" },
      { attribute: rollout, operator: "lessThan", value: 100 },
      { attribute: flag, operator: "equals", value: true },
    ]);
    expect(where.names).toEqual(["owner"]);
  });

  it("groups and counts", () => {
    const { report, errors } = parseFql("FROM features\nGROUP BY owner", project);
    expect(errors).toEqual([]);
    expect(report?.columns.map((column) => column.expr)).toEqual([
      { kind: "property", name: "owner" },
      { kind: "count" },
    ]);
  });

  it("parses the Overview tab's link for features and variables", () => {
    for (const type of ["feature", "variable"] as const) {
      const { report, errors } = parseFql(whoGetsThisQuery(type, "it's", project.environments), {
        environments: project.environments,
      });
      expect(errors).toEqual([]);
      expect(report).toMatchObject({
        vary: [{ attribute: "*", values: [] }],
        pivot: "ENVIRONMENT",
      });
    }
  });

  it("points at what is wrong", () => {
    expect(parseFql("enabled", project).errors[0]).toMatchObject({ line: 1, column: 1 });
    expect(parseFql("FROM flags", project).errors[0]).toMatchObject({ line: 1, column: 6 });
    expect(parseFql("FROM features\nENVIRONMENT qa", project).errors[0]).toMatchObject({
      line: 2,
    });
    expect(parseFql("FROM features\nWHERE key =", project).errors[0]).toMatchObject({ line: 2 });
  });

  it("says how to read what someone gets, rather than naming it as a property", () => {
    expect(messages("FROM features\nSELECT key, enabled")).toEqual([
      "enabled is what someone gets, not a property. Read it with feature(key).",
    ]);
    expect(messages("FROM features\nSELECT variables.bar")).toEqual([
      "variables.bar is what someone gets, not a property. Read it with feature(key).bar.",
    ]);
    expect(messages("FROM features\nSELECT creator")).toEqual([
      "No property called creator. Did you mean createdBy?",
    ]);
    expect(messages("FROM features\nSELECT constructor")[0]).toMatch(/^No property .* Try key, /);
    expect(messages("FROM variables\nSELECT bucketBy")).toEqual([
      "bucketBy is a property of features only.",
    ]);
    expect(messages("FROM variables\nSELECT feature(key)")).toEqual([
      "feature(key) reads each row's own feature, so it needs FROM features.",
    ]);
  });

  it("keeps groups, sorting and layouts to what makes sense", () => {
    expect(messages("FROM features\nSELECT key, count()\nGROUP BY owner")).toEqual([
      "key is not in GROUP BY. SELECT what GROUP BY names, and count().",
    ]);
    expect(messages("FROM features\nSELECT key\nORDER BY count()")).toEqual([
      "count() counts groups, so it orders a query with GROUP BY.",
    ]);
    expect(messages("FROM features\nSELECT key\nPIVOT BY ENVIRONMENT")[0]).toMatch(/needs a read/);
    expect(
      messages(
        "FROM features\nSELECT feature(key), count()\nGROUP BY feature(key)\nPIVOT BY ENVIRONMENT",
      ),
    ).toEqual(["PIVOT BY cannot show groups. Leave out one or the other."]);
    expect(messages("FROM features\nLIMIT 0")[0]).toMatch(/LIMIT takes/);
    expect(messages("FROM features\nSELECT rollout(variable('checkoutSettings'))")[0]).toMatch(
      /rollout\(\) reads/,
    );
  });
});

describe("parseFql without FROM", () => {
  it("makes a row per context, with columns read from anywhere", () => {
    const { report, errors } = parseFql(
      [
        "FOR EACH country",
        "SELECT",
        "  country AS Country,",
        "  feature('foo') AS 'Foo on',",
        "  feature('foo').variation,",
        "  feature('foo').bar,",
        "  feature('foo').settings['limits.v2'][0],",
        "  variable('checkoutSettings').currency",
        "PIVOT BY ENVIRONMENT",
      ].join("\n"),
      project,
    );
    expect(errors).toEqual([]);
    expect(report).toMatchObject({
      subjects: [],
      person: {},
      pivot: "ENVIRONMENT",
      columns: [
        { expr: { kind: "property", name: "country" }, alias: "Country" },
        { expr: { kind: "read", read: { kind: "flag", feature: "foo" } }, alias: "Foo on" },
        { expr: { kind: "read", read: { kind: "variation", feature: "foo" } } },
        {
          expr: {
            kind: "read",
            read: { kind: "variable", feature: "foo", variable: "bar", path: [] },
          },
        },
        {
          expr: {
            kind: "read",
            read: {
              kind: "variable",
              feature: "foo",
              variable: "settings",
              path: ["limits.v2", 0],
            },
          },
        },
        {
          expr: {
            kind: "read",
            read: { kind: "global", variable: "checkoutSettings", path: ["currency"] },
          },
        },
      ],
    });
  });

  it("checks the names it reads", () => {
    expect(messages("SELECT feature('fooo')")).toEqual(["No feature called fooo."]);
    expect(messages("SELECT feature('foo').baz")).toEqual([
      "foo has no variable called baz. It has bar, settings.",
    ]);
    expect(messages("SELECT variable('foo')")).toEqual([
      "No global variable called foo. foo is a feature, read with feature('foo').",
    ]);
    expect(messages("SELECT feature('foo').variation.x")).toEqual([
      "A variation is text, so nothing can follow `.variation`.",
    ]);
    expect(messages("SELECT feature('foo', 'qa')")[0]).toMatch(/^No environment called qa/);
    expect(messages("SELECT enabled, feature('foo')")[0]).toMatch(/^No attribute called enabled\./);
    expect(messages("SELECT feature(key)")[0]).toMatch(/a row per context has none/);
    expect(messages("FOR EACH country")[0]).toMatch(/^SELECT what to read/);
  });
});

describe("SQL habits in FQL", () => {
  it("reads a name alone as true, and says so for one that is not true or false", () => {
    expect(
      parseFql("FROM features\nWHERE deprecated and not tested", project).report?.where?.conditions,
    ).toEqual([
      { attribute: "deprecated", operator: "equals", value: true },
      { not: [{ attribute: "tested", operator: "equals", value: true }] },
    ]);
    expect(messages("FROM features\nWHERE owner")).toEqual([
      "owner is text, not true or false. Compare it, such as owner exists.",
    ]);
    expect(messages("FROM features\nWHERE tags or usedBy")).toEqual([
      "tags is a list, not true or false. Compare it, such as tags notEmpty.",
      "usedBy is a number, not true or false. Compare it, such as usedBy > 0.",
    ]);
    // An attribute alone, in a row per context, is whatever the context holds
    expect(messages("FOR EACH country\nWHERE device\nSELECT feature('foo')")).toEqual([]);
  });

  it("takes AND, OR and NOT in capitals, as SQL writes them", () => {
    expect(
      parseFql("FROM features\nWHERE deprecated AND NOT tested OR archived", project).report?.where
        ?.conditions,
    ).toEqual({
      or: [
        {
          and: [
            { attribute: "deprecated", operator: "equals", value: true },
            { not: [{ attribute: "tested", operator: "equals", value: true }] },
          ],
        },
        { attribute: "archived", operator: "equals", value: true },
      ],
    });
  });

  it("compares a heading SELECT gives by its bare name", () => {
    const { report, errors } = parseFql(
      [
        "FROM features",
        "WHERE share > 0 and share < 100 and team = 'growth'",
        "SELECT key, rollout(feature(key)) AS share, owner AS 'team', tags AS 'Its tags'",
        "ORDER BY share DESC",
      ].join("\n"),
      project,
    );
    expect(errors).toEqual([]);
    const where = report!.where!;
    const [team] = Object.keys(where.reads).filter((name) => name !== "share");
    expect(where.reads.share).toEqual({
      kind: "detail",
      detail: "rollout",
      read: { kind: "flag", feature: ROW_KEY },
    });
    expect(where.reads[team]).toEqual({ kind: "property", name: "owner" });
    expect(where.names).toEqual([]);
    expect(where.conditions).toEqual([
      { attribute: "share", operator: "greaterThan", value: 0 },
      { attribute: "share", operator: "lessThan", value: 100 },
      { attribute: team, operator: "equals", value: "growth" },
    ]);
    expect(report!.sort).toEqual([
      {
        column: { expr: where.reads.share, alias: "share" },
        descending: true,
      },
    ]);
    expect(report!.columns.map((column) => column.alias)).toEqual([
      undefined,
      "share",
      "team",
      "Its tags",
    ]);
    // A heading in quotes, as SQL or AS would write it, says how to name it
    const share = "SELECT rollout(feature(key)) AS 'share'";
    expect(errorsOf(`FROM features\nWHERE "share" > 0\n${share}`)).toEqual([
      {
        message: "WHERE names a heading bare, such as share.",
        line: 2,
        column: 7,
        start: 20,
        end: 27,
      },
    ]);
    expect(errorsOf(`FROM features\nWHERE 'share' > 0\n${share}`)).toEqual([
      {
        message: "WHERE names a heading bare, such as share.",
        line: 2,
        column: 7,
        start: 20,
        end: 27,
      },
    ]);
    expect(messages(`FROM features\nWHERE owner = 'x' and 'share' > 0\n${share}`)).toEqual([
      "WHERE names a heading bare, such as share.",
    ]);
    for (const quote of ['"', "'"])
      expect(
        messages(
          `FROM features\nWHERE ${quote}Its tags${quote} includes 'web'\nSELECT key, tags AS 'Its tags'`,
        ),
      ).toEqual([
        "WHERE names a heading as one word, such as share. Give this column one, or compare what it reads.",
      ]);
    // Text that matches a heading is text where a value goes, and other text first is a value
    expect(messages(`FROM features\nWHERE owner = 'share'\n${share}`)).toEqual([]);
    expect(messages("FROM features\nWHERE 'nl' = owner")).toEqual([
      "A condition starts with a name, not a value.",
    ]);
    // A flag's heading alone means on, as the read alone does
    expect(messages("FROM features\nWHERE on\nSELECT key, feature(key) AS on")).toEqual([]);
    expect(messages("FROM features\nWHERE share\nSELECT rollout(feature(key)) AS share")).toEqual([
      "share is a number, not true or false. Compare it, such as share > 0.",
    ]);
  });

  it("keeps headings apart from properties, and from each other", () => {
    expect(messages("FROM features\nSELECT rollout(feature(key)) AS owner")).toEqual([
      "owner is already a property, so a heading of that name would hide it. Choose another, such as Owner.",
    ]);
    expect(messages("FOR EACH country\nSELECT feature('foo') AS country")).toEqual([
      "country is already an attribute, so a heading of that name would hide it. Choose another, such as Country.",
    ]);
    expect(messages("FROM features\nSELECT key AS a, owner AS a")).toEqual([
      "Two columns are headed a. Give each a heading of its own.",
    ]);
    // A property other rows have is free to use
    expect(messages("FROM features\nSELECT feature(key) AS type")).toEqual([]);
  });

  it("refuses a date conditions could not compare, which would match nothing", () => {
    expect(errorsOf("FROM features\nWHERE deadline before '2027-01-01T09:00'")).toEqual([
      {
        message:
          "A date is a day, such as '2027-01-01', or a time with a timezone, such as '2027-01-01T00:00:00Z'.",
        line: 2,
        column: 23,
        start: 36,
        end: 54,
      },
    ]);
    expect(messages("FROM features\nWHERE deadline after 'soon'")).toHaveLength(1);
    expect(messages("FROM features\nWHERE deadline after '2027-02-30'")).toHaveLength(1);
    expect(messages("FROM features\nWHERE deadline before '2027-01-01'")).toEqual([]);
    expect(messages("FROM features\nWHERE deadline before '2027-01-01T00:00:00Z'")).toEqual([]);
  });

  it("asks for a time and a timezone with a timestamp attribute's value in a context", () => {
    const dated = {
      ...project,
      attributes: [...(project.attributes || []), "date"],
      timestamps: ["date"],
    };
    const errorsIn = (query: string) => parseFql(query, dated).errors;
    const says =
      "date is a timestamp, so it takes a time and a timezone, such as '2026-11-27T00:00:00Z'.";
    expect(errorsIn("FOR EACH date ['2026-11-27']\nSELECT feature('foo')")).toEqual([
      { message: says, line: 1, column: 16, start: 15, end: 27 },
    ]);
    expect(
      errorsIn("CONTEXT { date: '2026-11-27' }\nSELECT feature('foo')").map((e) => e.message),
    ).toEqual([says]);
    expect(
      errorsIn(
        "FOR EACH [{ country: 'nl', date: '2026-11-27' }, OTHER]\nSELECT feature('foo')",
      ).map((e) => e.message),
    ).toEqual([says]);
    // A full timestamp, OTHER, and attributes that are not timestamps pass
    expect(
      errorsIn(
        "FOR EACH date ['2026-11-27T12:00:00Z', OTHER], country ['2026-11-27']\nSELECT feature('foo')",
      ),
    ).toEqual([]);
  });

  it("says text takes single quotes, and counts are not compared", () => {
    expect(messages('FROM features\nWHERE owner = "growth"')).toEqual([
      "Text takes single quotes, such as 'growth'.",
    ]);
    expect(
      messages("FROM features\nWHERE n > 1\nSELECT owner, count() AS n\nGROUP BY owner"),
    ).toEqual(["count() counts groups, so WHERE cannot compare it."]);
  });
});

describe("examplesFor", () => {
  const source: ExampleSource = {
    features: [
      { key: "checkout", variations: [], variables: [], segments: ["netherlands"], requires: [] },
      {
        key: "buyButton",
        variations: ["control", "treatment"],
        variables: ["label"],
        segments: ["germany"],
        requires: ["pricing"],
      },
    ],
    variables: ["supportEmail"],
    attributes: ["userId", "country", "plan"],
    owners: ["platform-team", "growth-team"],
    bucketBy: ["userId"],
  };
  const titles = (groups: ReturnType<typeof examplesFor>) =>
    groups.flatMap((group) => group.examples.map((example) => example.title));

  it.each(
    examplesFor(source)
      .flatMap((group) => group.examples)
      .map((example) => [example.title, example.query]),
  )("%s parses against the project it names", (_, query) => {
    const known = {
      environments: ["staging", "production"],
      features: { checkout: [], buyButton: ["label"] },
      variables: ["supportEmail"],
      attributes: ["userId", "country", "plan"],
    };
    expect(parseFql(query, known).errors).toEqual([]);
  });

  it("names the project's own team, attribute, experiment and feature", () => {
    const queries = examplesFor(source)
      .flatMap((group) => group.examples)
      .map((example) => example.query)
      .join("\n");
    expect(queries).toContain("WHERE owners includes 'platform-team'");
    expect(queries).toContain("FOR EACH country");
    expect(queries).toContain("WHERE feature('buyButton').variation = 'treatment'");
    expect(queries).toContain("WHERE key = 'checkout'");
    expect(queries).toContain("PIVOT BY country");
    expect(titles(examplesFor(source))).toContain("Who gets treatment");
  });

  it("leaves out examples a project has nothing for", () => {
    const empty = examplesFor({
      ...source,
      features: [],
      variables: [],
      owners: [],
      attributes: [],
    });
    expect(titles(empty)).not.toContain("Everything a team owns");
    expect(titles(empty)).not.toContain("Where a feature is on");
    expect(titles(empty)).not.toContain("Columns from anywhere");
    expect(titles(empty)).toContain("Features and their owners");
  });
});

describe("lexFql", () => {
  it("keeps every character, so highlighting can colour the source as it is", () => {
    const source = "FROM features\n# a comment\nWHERE tags includes 'web'\nAT 50";
    expect(
      lexFql(source)
        .map((token) => token.text)
        .join(""),
    ).toBe(source);
  });
});
