import { clauseStarts, lexFql } from "./fql";
import { exprText, propertyOf, writtenName } from "./report";
import type { Report, ReportColumn } from "./report";

const WORD = /^[A-Za-z_][\w-]*$/;

/** What ORDER BY calls a column: its heading, where that is one word, or what the column reads */
function orderName({ alias, expr }: ReportColumn) {
  if (alias !== undefined && WORD.test(alias)) return alias;
  return expr.kind === "property" ? writtenName(expr.name) : exprText(expr);
}

/** Whether a column is what a report is in the order of, before anything else, and which way */
export function orderOf(report: Report, column: ReportColumn): "ascending" | "descending" | null {
  const [first] = report.sort;
  if (!first || exprText(first.column.expr) !== exprText(column.expr)) return null;
  return first.descending ? "descending" : "ascending";
}

const typeOf = ({ expr }: ReportColumn) =>
  expr.kind === "count" ? "number" : expr.kind === "property" ? propertyOf(expr.name)?.type : "";

/** Dates and counts are asked for from the newest or the highest, and words from A */
export const startsDescending = (column: ReportColumn) =>
  ["date", "number"].includes(typeOf(column) || "");

/** What an order puts first, for the tooltip of the heading that asks for it */
export function orderWords(column: ReportColumn, descending: boolean) {
  const type = typeOf(column);
  if (type === "date") return descending ? "Newest first" : "Oldest first";
  if (type === "number") return descending ? "Highest first" : "Lowest first";
  return descending ? "Z to A" : "A to Z";
}

/** A query in the order of one of its columns, with all else in it as it was written */
export function orderFql(source: string, column: ReportColumn, descending: boolean) {
  const query = source.trimEnd();
  const order = `ORDER BY ${orderName(column)}${descending ? " DESC" : ""}`;
  const tokens = lexFql(query);
  const starts = [...clauseStarts(tokens)];
  const at = starts.findIndex((index) => tokens[index].text === "ORDER");
  if (at !== -1) {
    // Up to the last word of the clause, so what is between it and the next one stays
    let last = (starts[at + 1] ?? tokens.length) - 1;
    while (["space", "newline", "comment"].includes(tokens[last].type)) last--;
    const end = tokens[last].start + tokens[last].text.length;
    return query.slice(0, tokens[starts[at]].start) + order + query.slice(end);
  }
  // A line of its own where the query has several
  const gap = query.includes("\n") ? "\n" : " ";
  const next = starts.find((index) => ["LIMIT", "PIVOT"].includes(tokens[index].text));
  if (next === undefined) return query + gap + order;
  const { start } = tokens[next];
  return query.slice(0, start) + order + gap + query.slice(start);
}
