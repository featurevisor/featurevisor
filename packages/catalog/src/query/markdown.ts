import type { Result } from "./run";
import { headingsOf } from "./summary";

/** A result as a Markdown table, as the page's Copy as Markdown and `query --format=markdown` write it */
export function toMarkdown(result: Result) {
  const escape = (text: string) => text.replace(/\|/g, "\\|").replace(/\n/g, " ");
  const headings = headingsOf(result);
  const line = (cells: string[]) => `| ${cells.map(escape).join(" | ")} |`;
  return [
    line(headings),
    line(headings.map(() => "---")),
    ...result.rows.map((row) =>
      line(
        row.values.flatMap((value) =>
          (Array.isArray(value) ? value : [value]).map((item) => item.text),
        ),
      ),
    ),
  ].join("\n");
}
