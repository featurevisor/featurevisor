import type { Result } from "./run";
import { headingsOf } from "./summary";
import { valueText } from "./text";

/**
 * A field as RFC 4180 writes it, quoted with its quotes doubled when it holds a comma, a quote or
 * a line break. Space at either end is quoted too, so no reader trims it away.
 */
function field(text: string) {
  return /[",\r\n]|^\s|\s$/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * A result as CSV for spreadsheets and scripts, as `query --format=csv` writes it: the table's
 * headings, then a line for each row with its cells as the text table prints them, line breaks kept
 */
export function toCsv(result: Result) {
  const rows = result.rows.map((row) =>
    row.values.flatMap((value) =>
      (Array.isArray(value) ? value : [value]).map((item) => valueText(item)),
    ),
  );
  return [headingsOf(result), ...rows].map((cells) => cells.map(field).join(",")).join("\n");
}
