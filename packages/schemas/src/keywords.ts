import { hasOwn, ownValue } from "./paths.js";

type Node = Record<string, unknown>;

/**
 * Reads an attribute, a global variable or a feature's variable in the schema's
 * evaluation, as a condition's `valueFrom` does, or undefined for one with no value.
 */
export type Reader = (source: Node) => unknown;

/** The keywords whose value a schema can read when it validates, rather than hold. */
export const READ_KEYWORDS: ReadonlyArray<string> = [
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "enum",
];
/** Those where the larger of two limits is the stricter. */
const LOWER: ReadonlyArray<string> = ["minimum", "exclusiveMinimum", "minLength", "minItems"];
/** Those that hold a number and cannot read one, or text, in this release. */
const FIXED_KEYWORDS: ReadonlyArray<string> = ["multipleOf", "pattern", "uniqueItems", "type"];
const SOURCE_KEYS: ReadonlyArray<string> = [
  "attribute",
  "variable",
  "feature",
  "path",
  "lookup",
  "key",
  "ifMissing",
  "tighten",
];

/**
 * One value a keyword was given, and the mutation that gave it: the strictest
 * wins, with its mutation's own message for the keyword.
 */
export interface Candidate {
  value: unknown;
  mutation?: string;
  message?: string;
  /** How many fields below the mutation's node the field sits, where its message is written. */
  depth?: number;
}

/** A keyword `:tighten` changed, with each of its candidates, in the order they were given. */
export interface Tightened {
  tighten: Candidate[];
}

/** Why a read gave no value a keyword can use. */
export interface ReadProblem {
  code: "schema_read_missing" | "schema_read_invalid";
  keyword: string;
  read: string;
}

/** A node's keywords with every read replaced by its value. */
export interface ResolvedKeywords {
  rules: Node;
  /** What won each tightened keyword, when a mutation's value did. */
  winners?: Record<string, Candidate>;
  problem?: ReadProblem;
  /** What `ifMissing: skip` left out. */
  skipped?: { keyword: string; read: string }[];
}

function isMap(value: unknown): value is Node {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether a keyword's value is a read, since no keyword that can be one holds a map otherwise. */
export function isRead(value: unknown): value is Node {
  return isMap(value);
}

/** The keywords of a node that read their value. */
export function readKeywords(node: Node): string[] {
  return READ_KEYWORDS.filter((keyword) => isRead(node[keyword]));
}

/** Whether an annotation's `default` is a read: a map that names one, on a field that is no object. */
export function isDefaultRead(node: Node): boolean {
  const annotations = node.annotations;
  const value = isMap(annotations) ? annotations.default : undefined;
  return (
    isMap(value) &&
    node.type !== "object" &&
    Object.keys(value).every((key) => SOURCE_KEYS.indexOf(key) !== -1) &&
    ["attribute", "variable", "lookup"].some((key) => hasOwn(value, key))
  );
}

/** What a source outside the schema is named by. */
const SOURCE_FIELDS: ReadonlyArray<string> = ["attribute", "variable", "feature", "path"];

/**
 * What a lookup's table or key holds that this release does not know, or
 * undefined: a source, or the one thing only it can be, a `table` or an `input`.
 */
function unsupportedPart(part: unknown, own: string): string | undefined {
  if (!isMap(part)) return "";
  const keys = Object.keys(part);
  const unknown = keys.filter((key) => key !== own && SOURCE_FIELDS.indexOf(key) === -1);
  if (unknown.length > 0) return `.${unknown[0]}`;
  return ["attribute", "variable", own].some((key) => hasOwn(part, key)) ? undefined : "";
}

/**
 * The part of a node's reads this release does not know, as a keyword's path,
 * such as `maximum.sum`, or undefined. A source, or a way to treat a missing
 * one, from a newer release fails closed, as a newer keyword does.
 */
export function unsupportedRead(node: Node): string | undefined {
  for (const keyword of FIXED_KEYWORDS) if (isMap(node[keyword])) return keyword;
  for (const keyword of readKeywords(node)) {
    const source = node[keyword] as Node;
    const candidates = Array.isArray(source.tighten)
      ? (source as unknown as Tightened).tighten.map(({ value }) => value).filter(isMap)
      : [source];
    for (const each of candidates) {
      const unknown = Object.keys(each).filter((key) => SOURCE_KEYS.indexOf(key) === -1);
      if (unknown.length > 0) return `${keyword}.${unknown[0]}`;
      if (hasOwn(each, "lookup")) {
        const table = unsupportedPart(each.lookup, "table");
        if (table !== undefined) return `${keyword}.lookup${table}`;
        const key = unsupportedPart(each.key, "input");
        if (key !== undefined) return `${keyword}.key${key}`;
      } else if (!hasOwn(each, "attribute") && !hasOwn(each, "variable")) return keyword;
      const { ifMissing } = each;
      if (
        ifMissing !== undefined &&
        ifMissing !== "fail" &&
        ifMissing !== "skip" &&
        !(isMap(ifMissing) && hasOwn(ifMissing, "value"))
      )
        return `${keyword}.ifMissing`;
    }
  }
  return undefined;
}

/** The value at a dot path inside a value, through own keys only, for `input` leaves and reads. */
export function readInput(value: unknown, path: string): unknown {
  let current = value;
  for (const part of path.split(".")) {
    if (!current || typeof current !== "object" || !hasOwn(current, part)) return undefined;
    current = (current as Node)[part];
  }
  return current;
}

/**
 * What a source gives: an input of the object around the field, an entry of a
 * table by a key of any kind, or what the SDK reads. Undefined without a value.
 */
export function readSource(source: Node, read: Reader, around: unknown): unknown {
  if (typeof source.input === "string") return readInput(around, source.input);
  if (!isMap(source.lookup)) return read(source);
  const { lookup } = source;
  const key = isMap(source.key) ? readSource(source.key, read, around) : undefined;
  if (["string", "number", "boolean"].indexOf(typeof key) === -1) return undefined;
  const table = isMap(lookup.table) ? lookup.table : read(lookup);
  return isMap(table) ? ownValue(table, String(key)) : undefined;
}

/** The fields of the object around a field that a source reads, through a lookup's key. */
export function inputsOfSource(source: unknown, found: (path: string) => void): void {
  if (!isMap(source)) return;
  if (Array.isArray(source.tighten))
    (source as unknown as Tightened).tighten.forEach(({ value }) => inputsOfSource(value, found));
  if (typeof source.input === "string") found(source.input);
  inputsOfSource(source.key, found);
}

/** A source in words, for a diagnostic. */
function describeSource(source: Node): string {
  const name = (value: unknown) => JSON.stringify(value);
  if (isMap(source.lookup)) {
    const table = isMap(source.lookup.table) ? "a table" : describeSource(source.lookup);
    return `the entry of ${table} for ${isMap(source.key) ? describeSource(source.key) : "no key"}`;
  }
  if (source.input !== undefined) return `input ${name(source.input)}`;
  if (source.attribute !== undefined) return `attribute ${name(source.attribute)}`;
  return source.feature === undefined
    ? `variable ${name(source.variable)}`
    : `variable ${name(source.variable)} of feature ${name(source.feature)}`;
}

/** Whether a value that was read can be a keyword's: a finite bound, a whole length or count, or a list. */
function fits(keyword: string, value: unknown): boolean {
  if (keyword === "enum") return Array.isArray(value);
  if (typeof value !== "number" || !Number.isFinite(value)) return false;
  return /imum$/.test(keyword) || (Number.isInteger(value) && value >= 0);
}

/**
 * A node's keywords with each read answered, and each tightened one settled on
 * its strictest candidate. It stops at the first read with no value the keyword
 * can use, unless the read says to skip the keyword or what to use instead.
 * `null` counts as no value, since no keyword takes it.
 */
export function resolveKeywords(
  node: Node,
  names: ReadonlyArray<string>,
  read: Reader,
  around: unknown,
  same: (first: unknown, second: unknown) => boolean,
): ResolvedKeywords {
  const rules: Node = { ...node };
  const resolved: ResolvedKeywords = { rules };
  /** The value, undefined for a keyword left out, or null once the problem is noted. */
  const answer = (keyword: string, value: unknown): unknown => {
    if (!isMap(value)) return value;
    let found = readSource(value, read, around);
    if (found === undefined || found === null) {
      const { ifMissing } = value;
      if (ifMissing === "skip") {
        (resolved.skipped || (resolved.skipped = [])).push({
          keyword,
          read: describeSource(value),
        });
        return undefined;
      }
      if (!isMap(ifMissing)) {
        resolved.problem = {
          code: "schema_read_missing",
          keyword,
          read: describeSource(value),
        };
        return null;
      }
      found = ifMissing.value;
    }
    if (fits(keyword, found)) return found;
    resolved.problem = { code: "schema_read_invalid", keyword, read: describeSource(value) };
    return null;
  };

  for (const keyword of names) {
    const given = node[keyword] as Node;
    const candidates = Array.isArray(given.tighten)
      ? (given as unknown as Tightened).tighten
      : [{ value: given }];
    let strictest: unknown;
    let winner: Candidate | undefined;
    for (const candidate of candidates) {
      const value = answer(keyword, candidate.value);
      if (resolved.problem) return resolved;
      if (value === undefined) continue;
      if (strictest === undefined) {
        strictest = value;
        winner = candidate;
      } else if (keyword === "enum") {
        const both = (strictest as unknown[]).filter((item) =>
          (value as unknown[]).some((other) => same(item, other)),
        );
        // On a tie, what set the keyword first keeps it.
        if (both.length < (strictest as unknown[]).length) winner = candidate;
        strictest = both;
      } else if (
        LOWER.indexOf(keyword) !== -1
          ? (value as number) > (strictest as number)
          : (value as number) < (strictest as number)
      ) {
        strictest = value;
        winner = candidate;
      }
    }
    if (strictest === undefined) delete rules[keyword];
    else rules[keyword] = strictest;
    if (winner && winner.mutation !== undefined)
      (resolved.winners || (resolved.winners = {}))[keyword] = winner;
  }
  return resolved;
}

/**
 * A node as a form reads it: each keyword with its value, and without the ones
 * whose value is missing or does not fit, which validating reports. An
 * annotation's `default` that is read is answered too, or left out.
 */
export function describeKeywords(
  node: Node,
  read: Reader,
  around: unknown,
  same: (first: unknown, second: unknown) => boolean,
): Node {
  let described = node;
  for (const keyword of readKeywords(node)) {
    const { rules, problem } = resolveKeywords(node, [keyword], read, around, same);
    if (described === node) described = { ...node };
    if (problem || rules[keyword] === undefined) delete described[keyword];
    else described[keyword] = rules[keyword];
  }
  if (isDefaultRead(node)) {
    const annotations = { ...(node.annotations as Node) };
    const source = annotations.default as Node;
    let value = readSource(source, read, around);
    if ((value === undefined || value === null) && isMap(source.ifMissing))
      value = source.ifMissing.value;
    if (value === undefined || value === null) delete annotations.default;
    else annotations.default = value;
    described = { ...described, annotations };
  }
  return described;
}
