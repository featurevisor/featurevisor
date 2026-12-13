import type { Result, ResultValue } from "./run";
import { headingsOf, summaryOf } from "./summary";

export const BETA_NOTE = "FQL is in beta";

/**
 * A value as a terminal table prints it: a list comma separated, a boolean as true or false,
 * nothing for no value, and an evaluated cell as the page writes it, such as `on` or `50%`
 */
export function valueText(value: ResultValue): string {
  if (value.cell) return value.text;
  if (value.list) return value.list.join(", ");
  if (value.type === "boolean" && value.text !== "") return value.raw ? "true" : "false";
  return value.text;
}

export interface TextOptions {
  /** Bold headings and a dim summary, for a terminal that shows colour */
  colour?: boolean;
}

/** Characters as a terminal counts them, so wide letters and emoji keep the columns aligned */
function width(text: string) {
  let count = 0;
  for (const character of text) {
    const code = character.codePointAt(0)!;
    // Combining marks and variation selectors take no column of their own
    if ((code >= 0x300 && code <= 0x36f) || (code >= 0xfe00 && code <= 0xfe0f) || code === 0x200d)
      continue;
    const wide =
      (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe30 && code <= 0xfe4f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) ||
      (code >= 0x1f300 && code <= 0x1faff) ||
      (code >= 0x20000 && code <= 0x3fffd);
    count += wide ? 2 : 1;
  }
  return count;
}

/** Names joined as a sentence joins them: `a`, `b` and `c` */
function sentenceList(items: string[]) {
  return items.length === 1
    ? items[0]
    : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** A result as a table of text, with what it shows below it */
export function toText(result: Result, options: TextOptions = {}) {
  const bold = (text: string) => (options.colour ? `\x1b[1m${text}\x1b[22m` : text);
  const dim = (text: string) => (options.colour ? `\x1b[2m${text}\x1b[22m` : text);
  // One line per cell, so a value with a line break never breaks the table
  const flat = (text: string) => text.replace(/\s*\n\s*/g, " ");

  const headings = headingsOf(result).map(flat);
  const rows = result.rows.map((row) =>
    row.values.flatMap((value) =>
      (Array.isArray(value) ? value : [value]).map((item) => flat(valueText(item))),
    ),
  );
  const lines: string[] = [];

  if (rows.length) {
    const widths = headings.map((heading, column) =>
      Math.max(width(heading), ...rows.map((cells) => width(cells[column] ?? ""))),
    );
    const line = (cells: string[]) =>
      cells
        .map((cell, column) =>
          column === cells.length - 1 ? cell : cell + " ".repeat(widths[column] - width(cell)),
        )
        .join("  ")
        .replace(/\s+$/, "");
    lines.push(bold(line(headings)));
    for (const cells of rows) lines.push(line(cells));
    lines.push("");
  }

  const summary = summaryOf(result);
  const evaluations = result.evaluations
    ? `, ${result.evaluations} evaluation${result.evaluations === 1 ? "" : "s"}`
    : "";
  lines.push(dim(`${summary.shown}${evaluations} · ${BETA_NOTE}`));
  if (summary.lens) lines.push(dim(summary.lens));
  if (summary.missing) {
    const missing = summary.missing;
    const pronoun = missing.length === 1 && !/ (and|or) /.test(missing[0]) ? "it" : "them";
    lines.push(
      dim(
        `Some features bucket by ${sentenceList(missing)}, which CONTEXT does not give, so they read as shares. Add ${pronoun} to CONTEXT for one context's answer everywhere.`,
      ),
    );
  }
  return lines.join("\n");
}
