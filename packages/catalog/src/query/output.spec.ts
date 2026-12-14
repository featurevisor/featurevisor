import type { DatafileContent } from "@featurevisor/types";

import { getDeadlineClock } from "../metadata";
import type { CatalogIndex, EntitySummary } from "../types";

import { parseFql } from "./fql";
import { toJson } from "./json";
import { toCsv } from "./csv";
import { toMarkdown } from "./markdown";
import { EVALUATION_LIMIT, datafileEnvironments, runReport } from "./run";
import { headingsOf, summaryOf } from "./summary";
import { toText, valueText } from "./text";

const nl = JSON.stringify([{ attribute: "country", operator: "equals", value: "nl" }]);

const rollout = (forNl: number | undefined, forEveryone: number) => ({
  bucketBy: "userId",
  traffic: [
    ...(forNl === undefined
      ? []
      : [{ key: "nl", conditions: "nl", percentage: forNl * 1000, allocation: [] }]),
    { key: "everyone", conditions: "*", percentage: forEveryone * 1000, allocation: [] },
  ],
});

const datafile = (features: Record<string, unknown>) =>
  ({
    schemaVersion: "4",
    revision: "1",
    segments: { nl: { conditions: nl } },
    features,
    variables: {},
  }) as unknown as DatafileContent;

const datafiles = new Map<string | null, DatafileContent>([
  ["staging", datafile({ checkout: rollout(undefined, 100), search: rollout(undefined, 100) })],
  ["production", datafile({ checkout: rollout(100, 50), search: rollout(undefined, 0) })],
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
        description: "Pay in one step",
        owners: ["growth-team", "payments"],
        tags: ["web"],
        bucketBy: "userId",
        references: ["segment:nl", "attribute:country"],
      }),
      summary("search", { owners: ["platform-team"], bucketBy: "userId", deprecated: true }),
    ],
    variable: [],
    segment: [summary("nl")],
    attribute: [summary("country"), summary("userId")],
    target: [],
    schema: [],
    test: [],
  } as unknown as CatalogIndex["entities"],
};

const project = {
  environments: ["staging", "production"],
  features: { checkout: [], search: [] },
  variables: [],
  attributes: ["country", "userId"],
};

const clock = getDeadlineClock("2026-11-15T12:00:00Z");

function run(query: string, limit?: number) {
  const { report, errors } = parseFql(query, project);
  if (!report) throw new Error(errors.map((error) => error.message).join("\n"));
  return runReport({ report, index, datafiles, hasEnvironments: true, clock, limit });
}

describe("query output", () => {
  it("prints a table of text with what it shows below it", () => {
    const result = run("FROM features SELECT key, owners, description, deprecated ORDER BY key");
    expect(toText(result)).toBe(
      [
        "key       owners                 description      deprecated",
        "checkout  growth-team, payments  Pay in one step  false",
        "search    platform-team                           true",
        "",
        "2 rows",
      ].join("\n"),
    );
  });

  it("aligns every column to its widest cell, with no space after the last", () => {
    const lines = toText(run("FROM features SELECT key, owners ORDER BY key")).split("\n");
    expect(lines[0]).toBe("key       owners");
    expect(lines.slice(0, 3).every((line) => line === line.trimEnd())).toBe(true);
  });

  it("writes booleans as true and false, lists comma separated and no value as nothing", () => {
    // Without key in SELECT, the report adds it, so every row says what it is about
    const [checkout, search] = run(
      "FROM features SELECT description, deprecated, owners ORDER BY key",
    ).rows;
    expect(checkout.values.map((value) => valueText(value as never))).toEqual([
      "checkout",
      "Pay in one step",
      "false",
      "growth-team, payments",
    ]);
    expect(valueText(search.values[1] as never)).toBe("");
  });

  it("prints evaluated cells as the page writes them, and says what the cells describe", () => {
    const text = toText(
      run("FROM features SELECT key, feature(key) ENVIRONMENT production ORDER BY key"),
    );
    expect(text).toContain("checkout  50%");
    expect(text).toContain("search    Off");
    expect(text).toContain("2 rows, 2 evaluations");
    expect(text).toContain(summaryOf(run("FROM features SELECT feature(key)")).lens!);
  });

  it("spreads a pivot's columns across, headed by what goes across", () => {
    const result = run(
      "FROM features SELECT key, feature(key) ENVIRONMENT staging, production PIVOT BY ENVIRONMENT ORDER BY key",
    );
    expect(headingsOf(result)).toEqual(["key", "enabled (staging)", "enabled (production)"]);
    // OTHER's own brackets are not doubled
    expect(
      headingsOf(
        run("FROM features SELECT feature(key) FOR EACH country ['nl', OTHER] PIVOT BY country"),
      ),
    ).toEqual(["key", "enabled (nl)", "enabled (any other)"]);
    const [heading, checkout] = toText(result).split("\n");
    expect(heading).toBe("key       enabled (staging)  enabled (production)");
    expect(checkout).toBe("checkout  On                 50%");
    expect(toJson(result, ["staging", "production"])).toMatchObject({
      pivot: "ENVIRONMENT",
      across: ["staging", "production"],
    });
  });

  it("says how many rows LIMIT left out", () => {
    expect(toText(run("FROM features SELECT key ORDER BY key LIMIT 1"))).toContain("1 of 2 rows");
  });

  it("prints only the summary when nothing matches", () => {
    expect(toText(run("FROM features WHERE key = 'nothing'"))).toBe("0 rows");
  });

  it("paints headings bold and the summary dim only when asked", () => {
    const result = run("FROM features SELECT key ORDER BY key");
    expect(toText(result)).not.toContain("\x1b[");
    const coloured = toText(result, { colour: true });
    expect(coloured.split("\n")[0]).toBe("\x1b[1mkey\x1b[22m");
    expect(coloured).toContain("\x1b[2m2 rows\x1b[22m");
  });

  it("writes the page's Markdown, splitting a pivot's columns as the table does", () => {
    const result = run(
      "FROM features SELECT key, feature(key) ENVIRONMENT staging, production PIVOT BY ENVIRONMENT ORDER BY key",
    );
    expect(toMarkdown(result)).toBe(
      [
        "| key      | enabled (staging) | enabled (production) |",
        "| -------- | ----------------- | -------------------- |",
        "| checkout | On                | 50%                  |",
        "| search   | On                | Off                  |",
      ].join("\n"),
    );
  });

  it("escapes pipes and line breaks in Markdown cells", () => {
    const pipes = {
      ...index,
      entities: {
        ...index.entities,
        feature: [summary("checkout", { description: "One | two\nthree" })],
      },
    } as CatalogIndex;
    const { report } = parseFql("FROM features SELECT key, description", project);
    const result = runReport({ report: report!, index: pipes, hasEnvironments: true, clock });
    expect(toMarkdown(result).split("\n")[2]).toBe("| checkout | One \\| two three |");
  });

  it("lines Markdown columns up, counting wide letters as two and padding empty cells", () => {
    const wide = {
      ...index,
      entities: {
        ...index.entities,
        feature: [
          summary("checkout", { description: "お支払い" }),
          summary("search", { description: "" }),
        ],
      },
    } as CatalogIndex;
    const { report } = parseFql("FROM features SELECT key, description ORDER BY key", project);
    const result = runReport({ report: report!, index: wide, hasEnvironments: true, clock });
    expect(toMarkdown(result)).toBe(
      [
        "| key      | description |",
        "| -------- | ----------- |",
        "| checkout | お支払い    |",
        "| search   |             |",
      ].join("\n"),
    );
  });

  it("writes CSV with the text table's cells, a pivot's columns split", () => {
    expect(
      toCsv(run("FROM features SELECT key, owners, description, deprecated ORDER BY key")),
    ).toBe(
      [
        "key,owners,description,deprecated",
        'checkout,"growth-team, payments",Pay in one step,false',
        "search,platform-team,,true",
      ].join("\n"),
    );
    const result = run(
      "FROM features SELECT key, feature(key) ENVIRONMENT staging, production PIVOT BY ENVIRONMENT ORDER BY key",
    );
    expect(toCsv(result)).toBe(
      ["key,enabled (staging),enabled (production)", "checkout,On,50%", "search,On,Off"].join("\n"),
    );
    expect(toCsv(run("FROM features WHERE key = 'nothing' SELECT key"))).toBe("key");
  });

  it("quotes CSV fields with commas, quotes, line breaks or space at an end", () => {
    const awkward = {
      ...index,
      entities: {
        ...index.entities,
        feature: [summary("checkout", { description: 'Say "hi", then\nleave ' })],
      },
    } as CatalogIndex;
    const { report } = parseFql("FROM features SELECT key, description", project);
    const result = runReport({ report: report!, index: awkward, hasEnvironments: true, clock });
    expect(toCsv(result)).toBe('key,description\ncheckout,"Say ""hi"", then\nleave "');
  });

  it("gives scripts each cell's value and what decided it", () => {
    const query =
      "FROM features WHERE key = 'checkout' SELECT key, feature(key) CONTEXT { country: 'nl', userId: 'user-1' } ENVIRONMENT production";
    const { report } = parseFql(query, project);
    const result = run(query);
    const json = toJson(result, datafileEnvironments(report!, true));
    expect(json.environments).toEqual(["production"]);
    expect(json.headings).toEqual(["key", "enabled"]);
    expect(json.rows).toHaveLength(1);
    expect(json.rows[0].entity).toEqual({ type: "feature", key: "checkout" });
    const [key, enabled] = json.rows[0].values as Array<{ text: string; value: unknown }>;
    expect(key).toEqual({ text: "checkout", value: "checkout", type: "text" });
    expect(enabled).toMatchObject({
      text: "On",
      value: true,
      tone: "on",
      why: { lens: "context", reason: "rule", ruleKey: "nl" },
    });
    expect(json.lenses).toEqual(["context"]);
    expect(json.pivot).toBeUndefined();
    // Plain data, so it survives JSON as it is
    expect(JSON.parse(JSON.stringify(json))).toEqual(json);
  });

  it("stops at the limit a caller gives, the page's by default", () => {
    const query =
      "FROM features SELECT key, feature(key) FOR EACH country ['nl', 'de'] ENVIRONMENT staging, production";
    expect(run(query).tooMany).toBeUndefined();
    expect(run(query, 3).tooMany).toBe(8);
    expect(EVALUATION_LIMIT).toBe(20000);
  });
});

describe("query output for scripts, with places in the rollout", () => {
  it("gives a row's place a field of its own, beside the attributes it varies", () => {
    const query =
      "FROM features WHERE key = 'checkout' FOR EACH country ['nl'] AT 10, 90 SELECT feature(key) ENVIRONMENT production";
    const { report } = parseFql(query, project);
    const json = toJson(run(query), datafileEnvironments(report!, true));
    expect(json.rows.map((row) => ({ context: row.context, at: row.at }))).toEqual([
      { context: { country: "nl" }, at: 10 },
      { context: { country: "nl" }, at: 90 },
    ]);
    // Places alone vary no attribute, so the rows have no context to list
    const places = "FROM features WHERE key = 'checkout' AT 10, 90 SELECT feature(key)";
    const alone = toJson(
      run(places),
      datafileEnvironments(parseFql(places, project).report!, true),
    );
    expect(alone.rows.map((row) => [row.context, row.at])).toEqual([
      [undefined, 10],
      [undefined, 90],
    ]);
  });
});
