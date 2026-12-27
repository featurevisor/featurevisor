import { isDeadlineStatusFilter } from "../metadata";

import type { Subject } from "./report";

/**
 * A list's search as FQL, for "Open in Query": `tag:web owner:growth-team checkout` becomes
 * `WHERE tags includes 'web' and owners includes 'growth-team' and (key contains 'checkout' or
 * description contains 'checkout')`. Where FQL has no property for a filter, the report names what
 * the list found instead, with the filter as a comment, so both always hold the same rows. A list
 * by date is a report by the same date, with who is behind it.
 */

const quote = (text: string) => `'${text.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

const WITH: Record<string, [string, string]> = {
  variations: ["variations notEmpty", "variations empty"],
  variables: ["variables notEmpty", "variables empty"],
  composition: ["composed", "not composed"],
  tests: ["tested", "not tested"],
  drift: ["differs", "not differs"],
  usage: ["usedBy > 0", "usedBy = 0"],
  dependents: ["usedBy > 0", "usedBy = 0"],
  dependencies: [
    "(segments notEmpty or attributes notEmpty or requires notEmpty)",
    "segments empty and attributes empty and requires empty",
  ],
  "deprecated-dependency": ["usesDeprecated", "not usesDeprecated"],
  targets: ["targets notEmpty", "targets empty"],
  owner: ["owner exists", "owner notExists"],
  deadlines: ["deadline exists", "deadline notExists"],
};

/** One list filter as an FQL condition, or undefined when FQL has no property for it */
export function filterToCondition(
  key: string,
  value: string,
  subject: Subject = "feature",
): string | undefined {
  const name = key.toLowerCase();
  // Only what is written by environment has these in FQL
  if ((name === "in" || name === "missing") && subject !== "feature" && subject !== "variable")
    return undefined;
  if (name.startsWith("with") && value.toLowerCase() === "drift" && subject !== "feature")
    return undefined;
  if (name === "tag") return `tags includes ${quote(value)}`;
  if (name === "target") return `targets includes ${quote(value)}`;
  if (name === "in") return `environments includes ${quote(value)}`;
  if (name === "missing") return `not environments includes ${quote(value)}`;
  if (name === "archived" || name === "deprecated")
    return value.toLowerCase() === "true" ? name : `not ${name}`;
  if (name === "type") return `type = ${quote(value)}`;
  if (name === "format") return `format = ${quote(value)}`;
  if (name === "variation") return `variations includes ${quote(value)}`;
  if (name === "variable") return `variables includes ${quote(value)}`;
  if (name === "owner") return `owners includes ${quote(value)}`;
  if (name === "deadline") {
    const status = value.toLowerCase();
    if (status === "open") return "deadlineStatus in ['overdue', 'today', 'upcoming', 'later']";
    return isDeadlineStatusFilter(status)
      ? `deadlineStatus = ${quote(status)}`
      : `deadlineType = ${quote(value)}`;
  }
  if (name === "metadata") {
    const [path, ...rest] = value.split("=");
    if (!/^[A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)*$/.test(path)) return undefined;
    return rest.length ? `metadata.${path} = ${quote(rest.join("="))}` : `metadata.${path} exists`;
  }
  if (name === "with" || name === "without") {
    const pair = WITH[value.toLowerCase()];
    return pair && pair[name === "with" ? 0 : 1];
  }
  return undefined;
}

/** A list search's filters and words, as the list reads them but keeping their case */
function tokensOf(search: string) {
  const tokens: Array<{ key?: string; value: string; text: string }> = [];
  const matcher = /(?:(\w+):"([^"]+)")|(?:(\w+):([^\s]+))|(?:"([^"]+)")|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = matcher.exec(search))) {
    const key = match[1] || match[3];
    const value = match[2] || match[4];
    if (key && value) tokens.push({ key, value, text: match[0] });
    else tokens.push({ value: match[5] || match[6], text: match[0] });
  }
  return tokens;
}

const FROM: Partial<Record<Subject, string>> = {
  feature: "features",
  variable: "variables",
  segment: "segments",
  attribute: "attributes",
};

/** What a list's order shows and sorts by, where it is not by name from A to Z */
const ORDERS: Record<string, string[]> = {
  "-name": ["ORDER BY key DESC"],
  modified: ["SELECT key, updatedBy, updated", "ORDER BY updated DESC"],
  created: ["SELECT key, createdBy, created", "ORDER BY created DESC"],
};

/** More keys than anyone would read, and more than an address should carry */
const KEY_LIMIT = 200;

/** Keys on lines short enough to read */
function listKeys(keys: string[]) {
  const lines = [""];
  for (const key of keys.map(quote)) {
    const last = lines[lines.length - 1];
    if (last && last.length + key.length > 76) lines.push(key);
    else lines[lines.length - 1] = last ? `${last}, ${key}` : key;
  }
  return lines.length === 1
    ? `key in [${lines[0]}]`
    : `key in [\n    ${lines.join(",\n    ")}\n  ]`;
}

/**
 * The FQL a list's search and order open as on the Query page, for the lists FQL reads, given the
 * keys it found.
 */
export function searchToFql(
  subject: Subject,
  search: string,
  order = "name",
  found: string[] = [],
): string {
  const conditions: string[] = [];
  const left: string[] = [];
  for (const token of tokensOf(search.trim())) {
    if (token.key === undefined) {
      const word = quote(token.value);
      conditions.push(`(key contains ${word} or description contains ${word})`);
      continue;
    }
    const condition = filterToCondition(token.key, token.value, subject);
    if (condition) conditions.push(condition);
    else left.push(token.text);
  }
  const names = left.length > 0 && found.length > 0 && found.length <= KEY_LIMIT;
  if (names) conditions.splice(0, conditions.length, listKeys(found));
  return [
    ...(left.length
      ? [`# ${names ? `What ${left.join(" ")} finds today` : `Not in FQL: ${left.join(" ")}`}`]
      : []),
    `FROM ${FROM[subject]}`,
    ...(conditions.length
      ? [`WHERE ${conditions[0]}`, ...conditions.slice(1).map((item) => `  and ${item}`)]
      : []),
    ...(ORDERS[order] || []),
  ].join("\n");
}
