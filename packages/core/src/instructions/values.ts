/** Small tools for JSON values, as definitions are once parsed */

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function own(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

/** An object's tag, which tells a date from a plain object whatever parser or realm made it */
const tagOf = (value: unknown) => Object.prototype.toString.call(value);

export const isDate = (value: unknown): value is Date => tagOf(value) === "[object Date]";

/**
 * A copy in which no two places share an object. A YAML anchor and its aliases parse to one
 * object, which `structuredClone` keeps as one, so a change through one place would show in all.
 * Dates, as some parsers make them, are never changed, and stay as they are.
 */
export function clone<T>(value: T): T {
  if (Array.isArray(value)) return value.map(clone) as T;
  if (tagOf(value) !== "[object Object]") return value;
  const entries = Object.entries(value as object).filter(([, item]) => item !== undefined);
  return Object.fromEntries(entries.map(([key, item]) => [key, clone(item)])) as T;
}

/** Equal as JSON values, where objects are equal whatever the order of their keys, as RFC 6902 says */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (isDate(a) || isDate(b)) return isDate(a) && isDate(b) && a.getTime() === b.getTime();
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => jsonEqual(item, b[index]))
    );
  }
  if (!isObject(a) || !isObject(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => own(b, key) && jsonEqual(a[key], b[key]))
  );
}

/** How deep a value may go, well past any definition and well short of what a parser can hold */
const DEEPEST = 100;

/**
 * The first place in a value that JSON, and so a definition's file, cannot hold, with why. A field
 * left undefined is no field, and dates are values, as some parsers make them.
 */
export function notJson(
  value: unknown,
  path: (string | number)[] = [],
): { path: (string | number)[]; why: string } | undefined {
  if (path.length > DEEPEST) return { path: [], why: `goes over ${DEEPEST} levels deep` };
  if (value === null || typeof value === "string" || typeof value === "boolean") return undefined;
  if (Number.isFinite(value) || isDate(value)) return undefined;
  const inList = Array.isArray(value);
  if (!inList && tagOf(value) !== "[object Object]") {
    return { path, why: `is ${String(value)}, which JSON has no value for` };
  }
  for (const [key, item] of Object.entries(value as object)) {
    if (item === undefined && !inList) continue;
    const found = notJson(item, [...path, inList ? Number(key) : key]);
    if (found) return found;
  }
  return undefined;
}

/** What kind of value it is, for messages: `a string`, `a list` */
export function typeName(value: unknown): string {
  if (value === null || value === undefined) return String(value);
  if (Array.isArray(value)) return "a list";
  if (value === "") return "an empty string";
  return typeof value === "object" ? "an object" : `a ${typeof value}`;
}

/** A value itself, for messages: a string in quotes, and a list or an object by its kind */
export function show(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  return typeof value === "object" ? typeName(value) : String(value);
}

/** What a value is, for messages: `a list`, or `the string "nl"` */
export function describeValue(value: unknown): string {
  return typeof value === "object" ? typeName(value) : `the ${typeof value} ${show(value)}`;
}

/** A value as JSON, for messages, cut when it is long */
export function brief(value: unknown): string {
  const text = JSON.stringify(value);
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

/** A regular expression, as text, that matches one string and nothing else */
export function exactly(text: string): string {
  return `^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`;
}
