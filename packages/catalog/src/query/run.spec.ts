import type { DatafileContent } from "@featurevisor/types";

import { encodeDeadline, getDeadlineClock } from "../metadata";
import type { CatalogIndex, EntitySummary } from "../types";

import { parseFql } from "./fql";
import { getComparedValues } from "./engine";
import { runReport, type ResultValue } from "./run";

const nl = JSON.stringify([{ attribute: "country", operator: "equals", value: "nl" }]);

/** One feature's traffic: a share for the Dutch, then a share for everyone */
const rollout = (forNl: number | undefined, forEveryone: number) => ({
  bucketBy: "userId",
  traffic: [
    ...(forNl === undefined
      ? []
      : [{ key: "nl", conditions: "nl", percentage: forNl * 1000, allocation: [] }]),
    { key: "everyone", conditions: "*", percentage: forEveryone * 1000, allocation: [] },
  ],
});

const pricing = {
  bucketBy: "userId",
  variations: [
    { value: "control", weight: 50 },
    { value: "treatment", weight: 50, variables: { label: "Buy now" } },
  ],
  variablesSchema: { label: { type: "string", defaultValue: "Purchase" } },
  traffic: [
    {
      key: "everyone",
      conditions: "*",
      percentage: 100000,
      allocation: [
        { variation: "control", range: [0, 50000] },
        { variation: "treatment", range: [50000, 100000] },
      ],
    },
  ],
};

const datafile = (features: Record<string, unknown>) =>
  ({
    schemaVersion: "4",
    revision: "1",
    segments: { nl: { conditions: nl } },
    features,
    variables: {
      supportEmail: {
        type: "string",
        defaultValue: "help@example.com",
        overrides: [{ key: "nl", value: "hulp@example.com", conditions: "nl" }],
      },
    },
  }) as unknown as DatafileContent;

const datafiles = new Map<string | null, DatafileContent>([
  [
    "staging",
    datafile({
      checkout: rollout(undefined, 100),
      search: rollout(undefined, 100),
      legacy: rollout(undefined, 100),
      pricing,
    }),
  ],
  [
    "production",
    datafile({
      checkout: rollout(100, 50),
      search: rollout(undefined, 100),
      legacy: rollout(undefined, 0),
      pricing,
    }),
  ],
]);

const summary = (key: string, extra: Partial<EntitySummary> = {}): EntitySummary => ({
  key,
  href: key,
  ...extra,
});

const index: CatalogIndex = {
  set: "",
  counts: {} as CatalogIndex["counts"],
  entities: {
    feature: [
      summary("checkout", {
        owners: ["growth-team"],
        tags: ["web", "checkout"],
        bucketBy: "userId",
        references: ["segment:nl", "attribute:country"],
        deadlines: [encodeDeadline({ type: "remove", by: "2026-11-01T09:00:00Z" })],
        metadataTerms: ["jira=GROWTH-42"],
        lastModified: { commit: "a", author: "Ada", timestamp: "2026-11-10T10:00:00Z" },
        created: { commit: "c", author: "Carol", timestamp: "2026-10-02T09:00:00+02:00" },
      }),
      summary("search", {
        owners: ["platform-team"],
        tags: ["web"],
        bucketBy: "deviceId",
        lastModified: { commit: "b", author: "Bo", timestamp: "2026-11-14T10:00:00Z" },
        created: { commit: "d", author: "Ada", timestamp: "2026-10-02T08:30:00+02:00" },
      }),
      summary("legacy", {
        owners: ["growth-team"],
        deprecated: true,
        bucketBy: "userId",
        deadlines: [encodeDeadline({ type: "review", by: "2027-01-20T09:00:00Z" })],
      }),
      summary("pricing", {
        owners: ["growth-team"],
        bucketBy: "userId",
        variationValues: ["control", "treatment"],
        variableKeys: ["label"],
      }),
    ],
    variable: [summary("supportEmail", { owners: ["platform-team"], variableType: "string" })],
    segment: [summary("nl", { usedByCount: 2 }), summary("unused", { usedByCount: 0 })],
    attribute: [summary("country", { attributeType: "string" }), summary("userId")],
    target: [],
    schema: [],
    test: [],
  } as unknown as CatalogIndex["entities"],
};

const project = {
  environments: ["staging", "production"],
  features: { checkout: [], search: [], legacy: [], pricing: ["label"] },
  variables: ["supportEmail"],
  attributes: ["country", "userId"],
};

const clock = getDeadlineClock("2026-11-15T12:00:00Z");

/** The report's rows as text, each column's values joined by ` | ` */
function run(query: string) {
  const { report, errors } = parseFql(query, project);
  if (!report) throw new Error(errors.map((error) => error.message).join("\n"));
  const result = runReport({ report, index, datafiles, hasEnvironments: true, clock });
  const text = (value: ResultValue | ResultValue[]) =>
    Array.isArray(value) ? value.map((item) => item.text).join(" / ") : value.text;
  return {
    result,
    headings: result.columns.map((column) => column.heading.text),
    rows: result.rows.map((row) => row.values.map(text).join(" | ")),
  };
}

describe("runReport, definitions", () => {
  it("lists properties, bucketBy among them, sorted naturally with blanks last", () => {
    expect(
      run("FROM features\nSELECT key, owner, bucketBy\nORDER BY owner, key DESC").rows,
    ).toEqual([
      "pricing | growth-team | userId",
      "legacy | growth-team | userId",
      "checkout | growth-team | userId",
      "search | platform-team | deviceId",
    ]);
  });

  it("leads with the key when SELECT leaves it out, and reads metadata", () => {
    const { headings, rows } = run(
      "FROM features\nWHERE metadata.jira exists\nSELECT metadata.jira",
    );
    expect(headings).toEqual(["key", "metadata.jira"]);
    expect(rows).toEqual(["checkout | GROWTH-42"]);
  });

  it("counts by a property, a list counting once per item, most first", () => {
    expect(run("FROM features\nSELECT owner, count()\nGROUP BY owner").rows).toEqual([
      "growth-team | 3",
      "platform-team | 1",
    ]);
    expect(run("FROM features\nGROUP BY tags").rows).toEqual(["web | 2", " | 2", "checkout | 1"]);
    expect(run("FROM features\nSELECT count()").rows).toEqual(["4"]);
  });

  it("reads several kinds of rows at once", () => {
    expect(
      run("FROM features, variables\nWHERE owner = 'platform-team'\nSELECT kind, key").rows,
    ).toEqual(["feature | search", "variable | supportEmail"]);
    expect(run("FROM segments\nWHERE usedBy = 0").rows).toEqual(["unused |  |  | "]);
  });

  it("knows deadlines, overdue first, and when things changed", () => {
    expect(
      run(
        "FROM features\nWHERE deadline exists\nSELECT deadlineStatus, deadlineType\nORDER BY deadlineStatus",
      ).rows,
    ).toEqual(["checkout | overdue | remove", "legacy | later | review"]);
    expect(run("FROM features\nSELECT updatedBy\nORDER BY updated DESC\nLIMIT 1").rows).toEqual([
      "search | Bo",
    ]);
  });

  it("knows who introduced what and when, and what has no commit yet comes last", () => {
    expect(run("FROM features\nSELECT createdBy, created\nORDER BY created DESC").rows).toEqual([
      "checkout | Carol | 2026-10-02T09:00:00+02:00",
      "search | Ada | 2026-10-02T08:30:00+02:00",
      "legacy |  | ",
      "pricing |  | ",
    ]);
    expect(run("FROM features\nWHERE createdBy = 'Ada'\nSELECT key").rows).toEqual(["search"]);
    expect(run("FROM features\nWHERE created after '2026-10-02T06:45:00Z'").rows).toHaveLength(1);
    // A date is on a day, or the same moment however its timezone is written
    const count = (where: string) => run(`FROM features\nWHERE ${where}`).rows.length;
    expect(count("created = '2026-10-02'")).toBe(2);
    expect(count("created = '2026-10-01'")).toBe(0);
    expect(count("created = '2026-10-02T07:00:00Z'")).toBe(1);
    expect(count("created != '2026-10-02'")).toBe(count("key exists") - 2);
    expect(count("created in ['2026-10-01', '2026-10-02']")).toBe(2);
  });
});

describe("runReport, what people get", () => {
  it("reads each row's own feature, for everyone when CONTEXT says nobody", () => {
    const { headings, rows } = run("FROM features\nENVIRONMENT production\nSELECT feature(key)");
    expect(headings).toEqual(["key", "enabled"]);
    expect(rows).toEqual(["checkout | 50%", "search | On", "legacy | Off", "pricing | On"]);
  });

  it("filters by evaluations: rollouts in progress, and ready to ship", () => {
    expect(
      run(
        "FROM features\nWHERE rollout(feature(key)) > 0 and rollout(feature(key)) < 100\nENVIRONMENT production\nSELECT rollout(feature(key))",
      ).rows,
    ).toEqual(["checkout | 50%"]);
    expect(
      run(
        "FROM features\nWHERE rollout(feature(key, 'staging')) = 100 and rollout(feature(key, 'production')) < 100\nSELECT feature(key, 'staging'), feature(key, 'production')",
      ).rows,
    ).toEqual(["checkout | On | 50%", "legacy | On | Off"]);
    expect(
      run("FROM features\nWHERE deprecated = true and feature(key)\nENVIRONMENT staging").rows,
    ).toEqual(["legacy | On"]);
  });

  it("says what an evaluation says beside its answer, each detail as itself", () => {
    const { result, headings, rows } = run(
      "FROM features\nWHERE key in ['checkout', 'search']\nENVIRONMENT production\nSELECT feature(key), rollout(feature(key)), rule(feature(key)), reason(feature(key))",
    );
    expect(headings).toEqual(["key", "enabled", "rollout", "rule", "reason"]);
    expect(rows).toEqual([
      "checkout | 50% | 50% | everyone | rule",
      "search | On | 100% | everyone | rule",
    ]);
    expect(result.rows[1].values[2]).toMatchObject({ text: "100%", detail: "rollout" });
    expect(
      run(
        "FOR EACH country ['nl', 'de']\nENVIRONMENT production\nSELECT country, override(variable('supportEmail')), rollout(feature('checkout', 'staging'))",
      ),
    ).toMatchObject({
      headings: ["country", "supportEmail override", "checkout rollout in staging"],
      rows: ["nl | nl | 100%", "de |  | 100%"],
    });
  });

  it("sorts a flag by how much of its audience it is on for", () => {
    expect(
      run("FROM features\nENVIRONMENT production\nSELECT feature(key)\nORDER BY feature(key) DESC")
        .rows,
    ).toEqual(["search | On", "pricing | On", "checkout | 50%", "legacy | Off"]);
  });

  it("counts features by how they are rolled out, per environment", () => {
    expect(
      run(
        "FROM features\nENVIRONMENT staging, production\nSELECT feature(key), count()\nGROUP BY feature(key)",
      ).rows,
    ).toEqual([
      "staging | On | 4",
      "production | On | 2",
      "production | 50% | 1",
      "production | Off | 1",
    ]);
  });

  it("makes a row for each context, environments across the top", () => {
    const { headings, rows } = run(
      "FROM features\nWHERE key = 'checkout'\nFOR EACH country ['nl', OTHER]\nENVIRONMENT staging, production\nSELECT feature(key)\nPIVOT BY ENVIRONMENT",
    );
    expect(headings).toEqual(["key", "country", "enabled"]);
    expect(rows).toEqual(["checkout | nl | On / On", "checkout | (any other) | On / 50%"]);
  });

  it("puts one attribute's values across the top, a row for the rest of each context", () => {
    const { headings, rows, result } = run(
      [
        "FROM features",
        "WHERE key = 'checkout'",
        "FOR EACH country ['nl', OTHER], device ['mobile', 'desktop']",
        "ENVIRONMENT staging, production",
        "SELECT feature(key)",
        "PIVOT BY country",
      ].join("\n"),
    );
    expect(result).toMatchObject({ across: ["nl", "(any other)"], pivot: "country", matrix: true });
    expect(headings).toEqual(["key", "device", "environment", "enabled"]);
    expect(rows).toEqual([
      "checkout | mobile | staging | On / On",
      "checkout | mobile | production | On / 50%",
      "checkout | desktop | staging | On / On",
      "checkout | desktop | production | On / 50%",
    ]);
  });

  it("puts places in the rollout across the top, naming the context each row is", () => {
    const { headings, rows, result } = run(
      "AT 10, 90\nCONTEXT { country: 'de' }\nENVIRONMENT production\nSELECT feature('checkout')\nPIVOT BY AT",
    );
    expect(result).toMatchObject({ across: ["at 10", "at 90"], pivot: "AT" });
    expect(headings).toEqual(["context", "checkout enabled"]);
    expect(rows).toEqual(["de | On / Off"]);
  });

  it("reads an experiment's split and its variable for each variation", () => {
    expect(
      run(
        "FROM features\nWHERE variations notEmpty\nENVIRONMENT production\nSELECT feature(key).variation, feature(key).label",
      ).rows,
    ).toEqual(["pricing | control 50% · treatment 50% | control: Purchase · treatment: Buy now"]);
  });

  it("varies a rollout position, and keeps numbers and true or false as written", () => {
    expect(
      run(
        "AT 10, 90\nCONTEXT { country: 'de' }\nENVIRONMENT production\nSELECT AT, feature('checkout')",
      ),
    ).toMatchObject({ rows: ["10 | On", "90 | Off"] });
    const compared = getComparedValues([
      datafile({
        members: {
          bucketBy: "userId",
          traffic: [
            {
              key: "members",
              conditions: JSON.stringify([
                { attribute: "loggedIn", operator: "equals", value: true },
                { attribute: "seats", operator: "in", value: [10, 50] },
              ]),
              percentage: 100000,
              allocation: [],
            },
          ],
        },
      }),
    ]);
    expect(compared.get("loggedIn")).toEqual([true]);
    expect(compared.get("seats")).toEqual([10, 50]);
  });

  it("picks rows by their properties before FOR EACH finds values", () => {
    // checkout compares country, search compares nothing, so only search's own rows remain
    expect(
      run(
        "FROM features\nWHERE key = 'search' and country != 'de'\nFOR EACH country\nSELECT feature(key)",
      ).rows,
    ).toEqual(["search | (any other) | On"]);
  });

  it("compares two properties of a row", () => {
    expect(run("FROM features\nWHERE key = bucketBy\nSELECT key").rows).toEqual([]);
    expect(
      run("FROM features\nWHERE key != bucketBy and owners includes 'platform-team'\nSELECT key")
        .rows,
    ).toEqual(["search"]);
    expect(parseFql("FROM features\nWHERE key = nonsense", project).errors[0].message).toContain(
      "nonsense",
    );
    // A read compares either way round, as the row holds what it answers.
    const either = [
      "FROM features\nWHERE key != variable('supportEmail')\nSELECT key",
      "FROM features\nWHERE variable('supportEmail') != key\nSELECT key",
    ].map((source) => run(source).rows);
    expect(either[0].length).toBeGreaterThan(0);
    expect(either[0]).toEqual(either[1]);
  });

  it("leaves out of FOR EACH * what the features a report requires bucket by", () => {
    const required = datafile({
      pricing: {
        ...pricing,
        force: [
          {
            conditions: JSON.stringify([
              { attribute: "userId", operator: "equals", value: "qa-user-1" },
            ]),
            variation: "treatment",
          },
        ],
      },
    });
    const supportEmail = required.variables!.supportEmail as unknown as {
      overrides: unknown[];
    };
    supportEmail.overrides.push({
      key: "treated",
      value: "vip@example.com",
      conditions: JSON.stringify([{ feature: "pricing", variation: "treatment" }]),
    });
    const { report } = parseFql("FROM variables\nFOR EACH *\nSELECT variable(key)", project);
    const result = runReport({
      report: report!,
      index,
      datafiles: new Map([
        ["staging", required],
        ["production", required],
      ]),
      hasEnvironments: true,
      clock,
    });
    expect(result.columns.map((column) => column.heading.text)).toEqual([
      "key",
      "country",
      "value",
    ]);
    // An audience falls on both sides of pricing's split, which the value says it varies with
    expect(result.lenses.has("audience")).toBe(true);
  });

  it("evaluates only the contexts written out, OTHER as everyone else", () => {
    const { result, headings, rows } = run(
      [
        "FROM features",
        "WHERE key = 'checkout'",
        "FOR EACH [{ country: 'nl', plan: 'pro' }, { country: 'de' }, OTHER]",
        "ENVIRONMENT production",
        "SELECT feature(key)",
      ].join("\n"),
    );
    expect(headings).toEqual(["key", "country", "plan", "enabled"]);
    expect(rows).toEqual([
      "checkout | nl | pro | On",
      "checkout | de |  | 50%",
      "checkout | (any other) | (any other) | 50%",
    ]);
    expect(result.evaluations).toBe(3);
  });

  it("puts each context across the top with PIVOT BY CONTEXT, a row per environment", () => {
    const { result, headings, rows } = run(
      [
        "FROM features",
        "WHERE key in ['checkout', 'legacy']",
        "FOR EACH [{ country: 'nl' }, { country: 'de' }]",
        "ENVIRONMENT staging, production",
        "SELECT feature(key)",
        "PIVOT BY CONTEXT",
      ].join("\n"),
    );
    expect(result).toMatchObject({ across: ["nl", "de"], pivot: "CONTEXT" });
    // OTHER is named once across the top, whatever the contexts name
    const other = run(
      "FROM features\nWHERE key = 'checkout'\nFOR EACH [{ country: 'nl', plan: 'pro' }, OTHER]\nSELECT feature(key)\nPIVOT BY CONTEXT",
    );
    expect(other.result.across).toEqual(["nl · pro", "(any other)"]);
    expect(headings).toEqual(["key", "environment", "enabled"]);
    expect(rows).toEqual([
      "checkout | staging | On / On",
      "checkout | production | On / 50%",
      "legacy | staging | On / On",
      "legacy | production | Off / Off",
    ]);
  });

  it("shows the names AS gives contexts, in a column of their own and across the top", () => {
    const list =
      "FOR EACH [{ country: 'nl', plan: 'pro' } AS 'Dutch pros', { country: 'de' }, OTHER AS Elsewhere]";
    const table = run(
      [
        "FROM features",
        "WHERE key = 'checkout'",
        list,
        "ENVIRONMENT production",
        "SELECT feature(key)",
      ].join("\n"),
    );
    expect(table.headings).toEqual(["key", "context", "enabled"]);
    expect(table.rows).toEqual([
      "checkout | Dutch pros | On",
      "checkout | de | 50%",
      "checkout | Elsewhere | 50%",
    ]);
    // An attribute varied beside the list keeps its own column
    expect(
      run(
        [
          "FROM features",
          "WHERE key = 'checkout'",
          list,
          "FOR EACH device ['mobile']",
          "ENVIRONMENT production",
          "SELECT feature(key)",
        ].join("\n"),
      ).headings,
    ).toEqual(["key", "context", "device", "enabled"]);
    const matrix = run(
      [
        "FROM features",
        "WHERE key = 'checkout'",
        list,
        "ENVIRONMENT production",
        "SELECT feature(key)",
        "PIVOT BY CONTEXT",
      ].join("\n"),
    );
    expect(matrix.result.across).toEqual(["Dutch pros", "de", "Elsewhere"]);
    expect(matrix.rows).toEqual(["checkout | On / 50% / 50%"]);
  });

  it("names places in the rollout as at, and a single context by its attributes", () => {
    expect(
      run(
        "FROM features\nWHERE key = 'checkout'\nENVIRONMENT production\nAT 10, 90\nSELECT feature(key)\nPIVOT BY CONTEXT",
      ).result.across,
    ).toEqual(["at 10", "at 90"]);
    expect(run("CONTEXT { country: 'nl' }\nSELECT feature('checkout')").rows).toEqual(["nl | On"]);
    expect(run("SELECT feature('checkout')").rows).toEqual(["everyone | 50%"]);
  });

  it("makes a row per person, filtered by what they get", () => {
    const query =
      "FOR EACH country ['nl', 'de']\nENVIRONMENT production\nSELECT country, feature('checkout'), variable('supportEmail')";
    expect(run(query).rows).toEqual(["nl | On | hulp@example.com", "de | 50% | help@example.com"]);
    expect(run(`${query}\nWHERE feature('checkout')`).rows).toEqual(["nl | On | hulp@example.com"]);
  });
});

describe("runReport, attributes named as FQL's own words or as properties", () => {
  const own = {
    ...project,
    attributes: [...project.attributes, "environment", "context", "at", "owner"],
  };
  // checkout is on only for the iOS app, in a modal, at the front of the page, or for partners
  const gated = {
    bucketBy: "userId",
    traffic: [
      {
        key: "own",
        conditions: JSON.stringify({
          or: [
            { attribute: "environment", operator: "equals", value: "ios" },
            { attribute: "context", operator: "equals", value: "modal" },
            { attribute: "at", operator: "equals", value: "front" },
            { attribute: "owner", operator: "equals", value: "partner" },
          ],
        }),
        percentage: 100000,
        allocation: [],
      },
      { key: "everyone", conditions: "*", percentage: 0, allocation: [] },
    ],
  };
  const files = new Map<string | null, DatafileContent>([
    ["staging", datafile({ checkout: gated })],
    ["production", datafile({ checkout: gated })],
  ]);
  const runOwn = (query: string) => {
    const { report, errors } = parseFql(query, own);
    if (!report) throw new Error(errors.map((error) => error.message).join("\n"));
    const result = runReport({ report, index, datafiles: files, hasEnvironments: true, clock });
    return {
      across: result.across,
      headings: result.columns.map((column) => column.heading.text),
      rows: result.rows.map((row) =>
        row.values
          .map((value) =>
            Array.isArray(value) ? value.map((item) => item.text).join(" / ") : value.text,
          )
          .join(" | "),
      ),
    };
  };
  const messagesOf = (query: string) => parseFql(query, own).errors.map((error) => error.message);

  it("reads an environment attribute as the project's own, beside FQL's ENVIRONMENT", () => {
    const varied = "FROM features\nWHERE key = 'checkout'\nFOR EACH environment ['web', 'ios']";
    // Its values in its own column, and FQL's column of environments in capitals beside it
    expect(runOwn(`${varied}\nENVIRONMENT *\nSELECT feature(key)`)).toEqual({
      across: [],
      headings: ["key", "environment", "ENVIRONMENT", "enabled"],
      rows: [
        "checkout | web | staging | Off",
        "checkout | web | production | Off",
        "checkout | ios | staging | On",
        "checkout | ios | production | On",
      ],
    });
    expect(runOwn(`${varied}\nENVIRONMENT *\nSELECT feature(key)\nPIVOT BY environment`)).toEqual({
      across: ["web", "ios"],
      headings: ["key", "environment", "enabled"],
      rows: ["checkout | staging | Off / On", "checkout | production | Off / On"],
    });
    expect(runOwn(`${varied}\nENVIRONMENT *\nSELECT feature(key)\nPIVOT BY ENVIRONMENT`)).toEqual({
      across: ["staging", "production"],
      headings: ["key", "environment", "enabled"],
      rows: ["checkout | web | Off / Off", "checkout | ios | On / On"],
    });
    // WHERE compares the attribute, since ENVIRONMENT chooses environments
    expect(
      runOwn(
        "FROM features\nWHERE key = 'checkout' and environment = 'ios'\nFOR EACH environment ['web', 'ios']\nSELECT feature(key)",
      ).rows,
    ).toEqual(["checkout | ios | On"]);
  });

  it("reads a context attribute as the project's own, beside FQL's CONTEXT", () => {
    // Only the attribute's values go across, and the other attribute's make the rows
    expect(
      runOwn(
        "FROM features\nWHERE key = 'checkout'\nFOR EACH context ['modal', 'page'], country ['nl', 'de']\nSELECT feature(key)\nPIVOT BY context",
      ),
    ).toEqual({
      across: ["modal", "page"],
      headings: ["key", "country", "enabled"],
      rows: ["checkout | nl | On / Off", "checkout | de | On / Off"],
    });
    expect(
      runOwn(
        "FROM features\nWHERE key = 'checkout'\nFOR EACH context ['modal', 'page'], [{ country: 'nl' } AS 'Dutch', { country: 'de' } AS 'German']\nSELECT feature(key)",
      ),
    ).toEqual({
      across: [],
      headings: ["key", "context", "CONTEXT", "enabled"],
      rows: [
        "checkout | modal | Dutch | On",
        "checkout | modal | German | On",
        "checkout | page | Dutch | Off",
        "checkout | page | German | Off",
      ],
    });
  });

  it("reads an at attribute as the project's own, beside FQL's AT", () => {
    expect(runOwn("FOR EACH at ['front', 'back']\nAT 10, 90\nSELECT feature('checkout')")).toEqual({
      across: [],
      headings: ["at", "AT", "checkout enabled"],
      rows: ["front | 10 | On", "front | 90 | On", "back | 10 | Off", "back | 90 | Off"],
    });
    expect(runOwn("CONTEXT { at: 'front' }\nSELECT feature('checkout')").rows).toEqual([
      "front | On",
    ]);
  });

  it("keeps an attribute named as a property in a column of its own", () => {
    const varied = "FROM features\nWHERE key = 'checkout'\nFOR EACH owner ['partner', 'direct']";
    expect(runOwn(`${varied}\nSELECT key, owner AS Team, feature(key)`)).toEqual({
      across: [],
      headings: ["owner", "key", "Team", "enabled"],
      rows: ["partner | checkout | growth-team | On", "direct | checkout | growth-team | Off"],
    });
    expect(runOwn(`${varied}\nSELECT feature(key)\nPIVOT BY owner`)).toEqual({
      across: ["partner", "direct"],
      headings: ["key", "enabled"],
      rows: ["checkout | On / Off"],
    });
    // Where a bare name could be either, the query says so
    expect(messagesOf(`${varied}\nSELECT key, owner, feature(key)`)).toEqual([
      "owner is a property of these rows and an attribute FOR EACH varies, so two columns would be headed owner. Give the property a heading of its own, such as owner AS Owner.",
    ]);
    expect(
      messagesOf(
        "FROM features\nWHERE owner = 'partner'\nFOR EACH owner ['partner', 'direct']\nSELECT feature(key)",
      ),
    ).toEqual([
      "owner is a property of these rows and an attribute FOR EACH varies, so WHERE cannot tell which it compares. FOR EACH already picks the attribute's values. To compare the property, write the contexts out, such as FOR EACH [{ owner: 'partner' }, OTHER].",
    ]);
  });

  it("says how to write FQL's own words where a project has no such attribute", () => {
    expect(
      parseFql("FROM features\nWHERE environment = 'production'", project).errors[0]?.message,
    ).toBe(
      "environment is not an attribute of this project. Choose environments with ENVIRONMENT, such as ENVIRONMENT production.",
    );
    expect(
      parseFql("FROM features\nENVIRONMENT *\nSELECT feature(key)\nORDER BY environment", project)
        .errors[0]?.message,
    ).toBe(
      "environment is not an attribute of this project. FQL's own words are capitals, such as ORDER BY ENVIRONMENT.",
    );
    expect(
      parseFql(
        "FROM features\nENVIRONMENT *\nSELECT feature(key)\nORDER BY ENVIRONMENT, key",
        project,
      ).errors,
    ).toEqual([]);
    expect(
      parseFql(
        "FROM features\nENVIRONMENT *\nSELECT ENVIRONMENT, feature(key), count()\nGROUP BY ENVIRONMENT, feature(key)",
        project,
      ).errors,
    ).toEqual([]);
  });
});
