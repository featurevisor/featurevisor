import type { DatafileContent } from "@featurevisor/types";

import { runReport, type Result, type ResultRow, type ResultValue, type RunInput } from "./run";

type Datafiles = Map<string | null, DatafileContent>;

/** Whether any answer of a row is another one once what is unsaved is saved */
export const isChanged = (row: ResultRow) =>
  row.values.some((value) =>
    Array.isArray(value) ? value.some(({ was }) => was) : value.was !== undefined,
  );

/**
 * A report as it would read once what is unsaved is saved, each answer that is another one now with
 * what that is. The conditions of both make the rows, so whoever is newly asked for has an answer
 * from before as well, and whoever no longer is has one from after.
 */
export function runUnsaved(
  input: RunInput & { datafiles: Datafiles },
  unsaved: Datafiles,
): { result: Result; changed: number } {
  const compared = [...input.datafiles.values(), ...unsaved.values()];
  const now = runReport({ ...input, compared });
  const result = runReport({ ...input, compared, datafiles: unsaved });
  const before = new Map(now.rows.map((row) => [row.id, row]));
  let changed = 0;
  const compare = (value: ResultValue, was: ResultValue | undefined): ResultValue => {
    if (!was || was.text === value.text) return value;
    changed++;
    return { ...value, was };
  };
  const rows = result.rows.map((row) => {
    const old = before.get(row.id);
    return {
      ...row,
      values: row.values.map((value, column) => {
        const was = old?.values[column];
        return Array.isArray(value)
          ? value.map((each, across) => compare(each, (was as ResultValue[] | undefined)?.[across]))
          : compare(value, was as ResultValue | undefined);
      }),
    };
  });
  return { result: { ...result, rows }, changed };
}
