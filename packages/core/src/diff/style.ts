/**
 * How a diff report is written. One walk over a result asks a style for each kind of line,
 * so the text and diff formats always use the same words and differ only in how a line is
 * marked.
 */
export interface DiffStyle {
  /** The line naming what was compared */
  comparing(text: string): string;
  /** A warning, from one or more lines */
  warning(text: string): string[];
  /** A note that changes no definition */
  note(text: string): string[];
  /** A line that is neither added, removed nor changed */
  context(text: string): string;
  /** The heading of one entity */
  heading(kind: "added" | "removed" | "changed", entity: string, name: string): string;
  /** A group of changes, such as the rules of an environment. The suffix is not painted. */
  group(indent: string, label: string, suffix: string): string;
  /** Something added, or a line of an added value. The suffix is not painted. */
  added(indent: string, text: string, suffix?: string): string;
  /** Something removed, or a line of a removed value. The suffix is not painted. */
  removed(indent: string, text: string, suffix?: string): string;
  /** A value that changed, from before to after */
  changed(indent: string, label: string, before: string, after: string): string[];
  /** What a change means for environments that inherit */
  inheritance(indent: string, text: string): string;
}

/** The report as people read it, painted with ANSI colours when asked to */
export function textStyle(colour = false): DiffStyle {
  const paint = (value: string, code: number) => (colour ? `\x1b[${code}m${value}\x1b[0m` : value);
  return {
    comparing: (text) => text,
    warning: (text) => [paint(`Warning: ${text}`, 33)],
    note: (text) => [paint(text, 2)],
    context: (text) => text,
    heading: (kind, entity, name) => {
      const code = kind === "added" ? 32 : kind === "removed" ? 31 : 33;
      const marker = kind === "added" ? "+" : kind === "removed" ? "−" : "~";
      return paint(`${marker} ${entity} ${name}`, code);
    },
    group: (indent, label, suffix) => `${indent}${paint(label, 36)}${suffix}`,
    added: (indent, text, suffix = "") => `${indent}${paint(text, 32)}${suffix}`,
    removed: (indent, text, suffix = "") => `${indent}${paint(text, 31)}${suffix}`,
    changed: (indent, label, before, after) => [
      `${indent}${label}: ${paint(before, 31)} → ${paint(after, 32)}`,
    ],
    inheritance: (indent, text) => `${indent}${paint(text, 36)}`,
  };
}

/** A name can hold a line break, which would start a line without a marker. */
const oneLine = (text: string) => text.replace(/\r|\n/g, (char) => (char === "\n" ? "\\n" : "\\r"));

const marked = (marker: string, text: string) =>
  text.split("\n").map((line) => `${marker} ${line}`);

/**
 * The report for a code block whose language is diff. Every line starts with a marker column,
 * which highlighters colour: + added, - removed, ! warning, # note, a space for context, and
 * a heading between @@ and @@. No line holds an escape code.
 */
export const diffStyle: DiffStyle = {
  comparing: (text) => `@@ ${text} @@`,
  warning: (text) => marked("!", `Warning: ${text}`),
  note: (text) => marked("#", text),
  context: (text) => ` ${oneLine(text)}`,
  heading: (kind, entity, name) =>
    `@@ ${kind === "added" ? "Added" : kind === "removed" ? "Removed" : "Changed"} ${entity} ${oneLine(name)} @@`,
  group: (indent, label, suffix) => ` ${indent}${label}${suffix}`,
  added: (indent, text, suffix = "") => `+${indent}${text}${suffix}`,
  removed: (indent, text, suffix = "") => `-${indent}${text}${suffix}`,
  changed: (indent, label, before, after) => [
    `-${indent}${label}: ${before}`,
    `+${indent}${label}: ${after}`,
  ],
  inheritance: (indent, text) => ` ${indent}${text}`,
};
