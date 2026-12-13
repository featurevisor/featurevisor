import {
  CLI_COLOR_CYAN,
  CLI_COLOR_DIM,
  CLI_COLOR_GREEN,
  CLI_COLOR_RED,
  CLI_COLOR_YELLOW,
  colorize,
} from "../tester/cliFormat";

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
  /**
   * The heading of one entity, its type in words. A renamed entity names its new key in
   * `renamedTo`, and one that could not be compared is `broken`.
   */
  heading(kind: HeadingKind, entity: string, name: string, renamedTo?: string): string;
  /** A group of changes, such as the rules of an environment. The suffix is not painted. */
  group(indent: string, label: string, suffix: string): string;
  /** Something added, or a line of an added value. The suffix is not painted. */
  added(indent: string, text: string, suffix?: string): string;
  /** Something removed, or a line of a removed value. The suffix is not painted. */
  removed(indent: string, text: string, suffix?: string): string;
  /** A value that changed, from before to after */
  changed(indent: string, label: string, before: string, after: string): string[];
  /** Names added to and removed from a list whose order means nothing */
  items(indent: string, label: string, added: string[], removed: string[]): string[];
  /** A line of a value written as a block: kept, removed or added */
  line(indent: string, kind: " " | "-" | "+", text: string): string;
  /** What a change means for environments that inherit */
  inheritance(indent: string, text: string): string;
  /** A hint for the reviewer */
  hint(indent: string, text: string): string;
  /** Why an entity could not be compared */
  error(indent: string, text: string): string;
}

export type HeadingKind = "added" | "removed" | "changed" | "renamed" | "broken";

/** Each kind of heading's marker and colour in text, and its word in a diff block */
const HEADINGS: Record<HeadingKind, { marker: string; colour: number; word: string }> = {
  added: { marker: "+", colour: CLI_COLOR_GREEN, word: "Added" },
  removed: { marker: "−", colour: CLI_COLOR_RED, word: "Removed" },
  changed: { marker: "~", colour: CLI_COLOR_YELLOW, word: "Changed" },
  renamed: { marker: "→", colour: CLI_COLOR_CYAN, word: "Renamed" },
  broken: { marker: "!", colour: CLI_COLOR_RED, word: "Broken" },
};

/** An entity type as a heading starts it: Feature, Test spec */
const capitalised = (entity: string) => entity.charAt(0).toUpperCase() + entity.slice(1);

/** The report as people read it, painted with ANSI colours when asked to */
export function textStyle(colour = false): DiffStyle {
  const paint = (value: string, code: number) => (colour ? colorize(value, code) : value);
  return {
    comparing: (text) => text,
    warning: (text) => [paint(`Warning: ${text}`, CLI_COLOR_YELLOW)],
    note: (text) => [paint(text, CLI_COLOR_DIM)],
    context: (text) => text,
    heading: (kind, entity, name, renamedTo) => {
      const { marker, colour } = HEADINGS[kind];
      const what = renamedTo === undefined ? name : `${name} renamed to ${renamedTo}`;
      return paint(`${marker} ${capitalised(entity)} ${what}`, colour);
    },
    group: (indent, label, suffix) => `${indent}${paint(label, CLI_COLOR_CYAN)}${suffix}`,
    added: (indent, text, suffix = "") => `${indent}${paint(text, CLI_COLOR_GREEN)}${suffix}`,
    removed: (indent, text, suffix = "") => `${indent}${paint(text, CLI_COLOR_RED)}${suffix}`,
    changed: (indent, label, before, after) => [
      `${indent}${label}: ${paint(before, CLI_COLOR_RED)} → ${paint(after, CLI_COLOR_GREEN)}`,
    ],
    items: (indent, label, added, removed) => [
      `${indent}${label}: ${[
        ...added.map((name) => paint(`+ ${name}`, CLI_COLOR_GREEN)),
        ...removed.map((name) => paint(`− ${name}`, CLI_COLOR_RED)),
      ].join(", ")}`,
    ],
    line: (indent, kind, text) =>
      kind === " "
        ? `${indent}  ${text}`
        : `${indent}${paint(`${kind === "+" ? "+" : "−"} ${text}`, kind === "+" ? CLI_COLOR_GREEN : CLI_COLOR_RED)}`,
    inheritance: (indent, text) => `${indent}${paint(text, CLI_COLOR_CYAN)}`,
    hint: (indent, text) => `${indent}${paint(`! ${text}`, CLI_COLOR_YELLOW)}`,
    error: (indent, text) => `${indent}${paint(text, CLI_COLOR_RED)}`,
  };
}

/**
 * A name or a value can hold a line break, which would start a line without a marker, so every
 * single line keeps it as `\n`. Warnings and notes are messages, and mark each of their lines.
 */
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
  heading: (kind, entity, name, renamedTo) =>
    `@@ ${HEADINGS[kind].word} ${entity} ${oneLine(renamedTo === undefined ? name : `${name} to ${renamedTo}`)} @@`,
  group: (indent, label, suffix) => ` ${indent}${oneLine(label + suffix)}`,
  added: (indent, text, suffix = "") => `+${indent}${oneLine(text + suffix)}`,
  removed: (indent, text, suffix = "") => `-${indent}${oneLine(text + suffix)}`,
  changed: (indent, label, before, after) => [
    `-${indent}${oneLine(`${label}: ${before}`)}`,
    `+${indent}${oneLine(`${label}: ${after}`)}`,
  ],
  items: (indent, label, added, removed) => [
    ...(removed.length ? [`-${indent}${oneLine(`${label} removed: ${removed.join(", ")}`)}`] : []),
    ...(added.length ? [`+${indent}${oneLine(`${label} added: ${added.join(", ")}`)}`] : []),
  ],
  line: (indent, kind, text) => `${kind}${indent}  ${oneLine(text)}`,
  inheritance: (indent, text) => ` ${indent}${oneLine(text)}`,
  hint: (indent, text) => `!${indent}${oneLine(text)}`,
  error: (indent, text) => `!${indent}${oneLine(text)}`,
};
