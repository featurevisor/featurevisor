/**
 * How diff writes values: short ones on one line, in words where Featurevisor gives them a
 * meaning, and long ones as a block in the project's own format.
 */

/** The longest a value may be and still be written on one line */
const INLINE_WIDTH = 60;

const BARE_NAME = /^[A-Za-z0-9._\-*/]+$/;
const BARE_KEY = /^[A-Za-z_$][\w$-]*$/;

/** A key, variation value or environment in a label: bare when plain, quoted otherwise */
export function nameOf(key: unknown): string {
  const text = String(key);
  return BARE_NAME.test(text) ? text : JSON.stringify(text);
}

/** How a value of one kind reads */
export type ValueFormat =
  /** Any value, strings quoted */
  | "value"
  /** A share of traffic, as `80%` */
  | "percent"
  /** A switch, as `on` or `off` */
  | "switch"
  /** Names, written bare, such as tags, patterns and environments */
  | "names";

/** A value on one line, however long */
export function inline(value: unknown, format: ValueFormat = "value"): string {
  if (format === "percent" && typeof value === "number") return `${value}%`;
  if (format === "switch" && typeof value === "boolean") return value ? "on" : "off";
  if (format === "names") {
    if (typeof value === "boolean") return value ? "on" : "off";
    if (typeof value === "string") return nameOf(value);
    if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
      return value.length ? value.map(nameOf).join(", ") : "none";
    }
  }
  if (Array.isArray(value)) return `[${value.map((item) => inline(item)).join(", ")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value);
    if (!entries.length) return "{}";
    const fields = entries.map(
      ([key, child]) => `${BARE_KEY.test(key) ? key : JSON.stringify(key)}: ${inline(child)}`,
    );
    return `{ ${fields.join(", ")} }`;
  }
  if (value === undefined) return "nothing";
  return JSON.stringify(value);
}

/** Whether a value reads well on one line */
export function fitsOnOneLine(text: string): boolean {
  return text.length <= INLINE_WIDTH && !text.includes("\n");
}

/** Writes a value as a block, in the project's own format */
export type Stringify = (value: unknown) => string;

/** JSON with two space indents, for values a project's parser cannot write */
const stringifyJson: Stringify = (value) => JSON.stringify(value, null, 2);

/** The lines a value takes as a block */
export function blockLines(value: unknown, stringify: Stringify = stringifyJson): string[] {
  if (typeof value === "string") return value.replace(/\n$/, "").split("\n");
  let text: string;
  try {
    text = stringify(value);
  } catch {
    text = stringifyJson(value);
  }
  return text.replace(/\n+$/, "").split("\n");
}

/** Whether a value is a plain object, not null or a list */
export const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** An object without one of its keys, to compare two items alike in all but their identity */
export function without(value: Record<string, unknown>, key: string): Record<string, unknown> {
  const rest = { ...value };
  delete rest[key];
  return rest;
}
