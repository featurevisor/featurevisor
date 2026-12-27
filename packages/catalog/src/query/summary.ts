import type { Result } from "./run";

export interface ResultSummary {
  /** How many rows or groups it shows, such as `2 rows` or `3 of 10 groups` */
  shown: string;
  /** What the cells describe, when the report evaluates anything */
  lens?: string;
  /** What features bucket by that CONTEXT does not give, when some cells are shares because of it */
  missing?: string[];
}

/** What the page says above a result, and the command below it */
export function summaryOf(result: Result): ResultSummary {
  const grouped = result.columns.some((column) => column.column.expr.kind === "count");
  const noun = grouped ? "group" : "row";
  const shown =
    result.rows.length < result.total
      ? `${result.rows.length} of ${result.total} ${noun}s`
      : `${result.total} ${noun}${result.total === 1 ? "" : "s"}`;
  const { lenses } = result;
  const lens = !result.evaluations
    ? undefined
    : lenses.has("audience")
      ? lenses.has("context")
        ? "Mixed: some cells describe audiences, others one context"
        : "Audience: a share of everyone matching each row, as rollouts give it"
      : lenses.has("context")
        ? "One context: the exact answer for each row's context"
        : "Exact: everyone matching each row gets the same value";
  // Some answers are one context's and some are shares: say what CONTEXT lacks for the rest
  const missing =
    lenses.has("audience") && lenses.has("context") && result.missing.length
      ? result.missing
      : undefined;
  return { shown, lens, missing };
}

/** Each heading, with a pivot's spread columns split by what goes across, as the table splits them */
export function headingsOf(result: Result): string[] {
  // Split as the table splits: only when more than one environment, context or value goes across
  const split = result.matrix && result.across.length > 1;
  return result.columns.flatMap((column) =>
    column.spread && split
      ? result.across.map((label) =>
          // `(any other)` keeps its own brackets, rather than gaining a second pair
          /^\(.*\)$/.test(label ?? "")
            ? `${column.heading.text} ${label}`
            : `${column.heading.text} (${label ?? "none"})`,
        )
      : [column.heading.text],
  );
}
