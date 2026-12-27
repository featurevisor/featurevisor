import type { DatafileContent } from "@featurevisor/types";

import { getDeadlineClock } from "../metadata";
import type { CatalogIndex } from "../types";

import { parseFql } from "./fql";
import { isChanged, runUnsaved } from "./unsaved";

const isFrom = (country: string) =>
  JSON.stringify([{ attribute: "country", operator: "equals", value: country }]);

const datafiles = (rules: Record<string, number>) =>
  new Map<string | null, DatafileContent>([
    [
      null,
      {
        schemaVersion: "4",
        revision: "1",
        segments: {},
        features: {
          checkout: {
            bucketBy: "userId",
            traffic: Object.entries(rules).map(([key, percentage]) => ({
              key,
              conditions: key === "everyone" ? "*" : isFrom(key),
              percentage: percentage * 1000,
              allocation: [],
            })),
          },
        },
      } as unknown as DatafileContent,
    ],
  ]);

const index = {
  entities: { feature: [{ key: "checkout" }] },
  counts: { feature: 1 },
} as unknown as CatalogIndex;

function run(query: string, before: Record<string, number>, after: Record<string, number>) {
  const { report, errors } = parseFql(query, { environments: [] });
  expect(errors).toEqual([]);
  const input = {
    report: report!,
    index,
    datafiles: datafiles(before),
    hasEnvironments: false,
    clock: getDeadlineClock(),
  };
  const { result, changed } = runUnsaved(input, datafiles(after));
  const rows = result.rows.map(({ values }) =>
    values.flat().map(({ text, was }) => (was ? `${was.text} → ${text}` : text)),
  );
  return { rows, changed, which: result.rows.filter(isChanged).length };
}

const WHO = "FROM features\nFOR EACH *\nSELECT feature(key)";

test("an answer that is another one says what it was", () => {
  expect(run(WHO, { nl: 100, everyone: 10 }, { nl: 100, everyone: 25 })).toEqual({
    rows: [
      ["checkout", "nl", "On"],
      ["checkout", "(any other)", "10% → 25%"],
    ],
    changed: 1,
    which: 1,
  });
});

test("whoever is newly asked for has an answer from before, and whoever no longer is from after", () => {
  expect(run(WHO, { nl: 100, everyone: 10 }, { de: 50, everyone: 10 })).toEqual({
    rows: [
      ["checkout", "nl", "On → 10%"],
      ["checkout", "de", "10% → 50%"],
      ["checkout", "(any other)", "10%"],
    ],
    changed: 2,
    which: 2,
  });
});

test("nothing is said where nothing is different", () => {
  expect(run(WHO, { everyone: 10 }, { everyone: 10 }).changed).toBe(0);
});
