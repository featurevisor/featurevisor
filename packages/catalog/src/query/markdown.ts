import type { Result } from "./run";
import { headingsOf } from "./summary";
import { width } from "./text";

/**
 * A result as a Markdown table, as the page's Copy as Markdown and `query --format=markdown`
 * write it. Columns are padded to line up, as Prettier formats a table, so the table reads
 * well before it is rendered and formatting it again changes nothing.
 */
export function toMarkdown(result: Result) {
  const escape = (text: string) => text.replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");
  const headings = headingsOf(result).map(escape);
  const rows = result.rows.map((row) =>
    row.values.flatMap((value) =>
      (Array.isArray(value) ? value : [value]).map((item) => escape(item.text)),
    ),
  );

  // Three at least, the dashes a delimiter row needs
  const widths = headings.map((heading) => Math.max(3, width(heading)));
  for (const cells of rows) {
    cells.forEach((cell, column) => {
      widths[column] = Math.max(widths[column] ?? 3, width(cell));
    });
  }

  const line = (cells: string[]) =>
    `| ${cells.map((cell, column) => cell + " ".repeat(widths[column] - width(cell))).join(" | ")} |`;
  return [headings, widths.map((size) => "-".repeat(size)), ...rows].map(line).join("\n");
}
