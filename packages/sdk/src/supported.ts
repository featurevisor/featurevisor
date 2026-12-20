import { OPERATORS } from "./conditions.js";
import type { FeaturevisorDiagnostic } from "./diagnostics.js";

/**
 * Conditions this SDK can read. A comparison of a kind, with an operator, or with a key it
 * does not know was written for a newer release. Matching it anyway would answer without
 * that part, and `not` around such an answer would match everyone, so its whole conditions
 * block does not match instead, as unparseable conditions do.
 *
 * Only shapes a newer release could write count. Segment keys, `*` and values that are not
 * objects keep the answers they have always had. Lists are written as space separated text,
 * which keeps the bundle small, and turned into lookups once, which keeps the check cheap.
 */

type Lookup = Record<string, 1>;

const lookup = (list: string): Lookup => {
  const result: Lookup = Object.create(null);
  for (const name of list.split(" ")) if (name) result[name] = 1;
  return result;
};

const KNOWN_OPERATORS = lookup(OPERATORS);

const GROUPS = ["and", "or", "not"];
const KINDS = ["attribute", "variable", "feature"];

/** The keys each kind of comparison may have. */
const KEYS: Record<string, Lookup> = {
  attribute: lookup("attribute operator value valueFrom regexFlags"),
  variable: lookup("variable feature path operator value valueFrom regexFlags"),
  feature: lookup("feature enabled variation"),
};

/** What `valueFrom` reads, with the keys each source takes. */
const SOURCES: Record<string, Lookup> = {
  attribute: lookup("attribute"),
  variable: lookup("variable path"),
  feature: lookup("feature variable path"),
};

/** A package's reads, such as `input`, take these beside their own key. */
const READER_KEYS = lookup("operator value valueFrom regexFlags");

/**
 * A bit for each kind of comparison, 1, 2 and 4 in the order kinds are tried, and 8 for a
 * group. `ALLOWED` gives every key the bits of what may have it, and `KIND` each kind's own key
 * its bit, so one pass over a record's keys tells whether its shape is a common one.
 */
const ALLOWED: Record<string, number> = Object.create(null);
const KIND: Record<string, number> = Object.create(null);
KINDS.forEach((kind, index) => {
  KIND[kind] = 1 << index;
  for (const key in KEYS[kind]) ALLOWED[key] |= 1 << index;
});
for (const group of GROUPS) ALLOWED[group] = 8;

const NONE: Lookup = Object.create(null);

const hasOwn = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);

/**
 * Whether one key comes before another by Unicode code points, the order every SDK can
 * follow whatever its strings' encoding or its maps keep, where `sort` compares UTF-16 units.
 */
function before(a: string, b: string): number {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const x = a.codePointAt(i)!;
    const y = b.codePointAt(j)!;
    if (x !== y) return x - y;
    i += x > 0xffff ? 2 : 1;
    j += y > 0xffff ? 2 : 1;
  }
  return (i < a.length ? 1 : 0) - (j < b.length ? 1 : 0);
}

/** A record's own keys in order of code points, since several languages keep no written order. */
const keysOf = (record: Record<string, unknown>) => Object.keys(record).sort(before);

/**
 * The first of `names` a record has as its own key, in that order, or else the first key, in
 * order of code points, a package's reader answers.
 */
function firstKey(record: Record<string, unknown>, names: string[], readers?: object) {
  for (const name of names) if (hasOwn(record, name)) return name;
  if (readers) for (const key of keysOf(record)) if (hasOwn(readers, key)) return key;
  return undefined;
}

// `{ feature, variable }` reads a feature's variable, so `feature` decides first.
const SOURCE_KINDS = ["feature", "attribute", "variable"];

/** The first own key of a record, in order of code points, a lookup does not list, besides `own`. */
function unknownKey(record: Record<string, unknown>, known: Lookup, own?: string) {
  for (const key of keysOf(record)) if (key !== own && !known[key]) return key;
  return undefined;
}

/**
 * The first construct in `conditions` this SDK does not know, described for a diagnostic, or
 * undefined when it knows them all. `readers` are the package reads a caller answers.
 */
export function findUnsupportedCondition(
  conditions: unknown,
  readers?: Record<string, unknown>,
): string | undefined {
  if (!conditions || typeof conditions !== "object") return undefined;
  if (Array.isArray(conditions)) {
    for (let index = 0; index < conditions.length; index++) {
      const item = conditions[index];
      const found = item && typeof item === "object" && findUnsupportedCondition(item, readers);
      if (found) return found;
    }
    return undefined;
  }
  const record = conditions as Record<string, unknown>;
  const keys = Object.keys(record);
  let allowed = 15;
  let present = 0;
  for (let index = 0; index < keys.length; index++) {
    allowed &= ALLOWED[keys[index]];
    present |= KIND[keys[index]];
  }
  // A group alone, and a comparison its kind takes every key of, with a known operator and
  // nothing to read, are almost every record a datafile holds. They answer here, in one pass
  // and with nothing built, since first reads pay for this. Anything else is described below.
  if (keys.length === 1 && allowed & 8) return findUnsupportedCondition(record[keys[0]], readers);
  const kind = present & -present;
  if (
    allowed & kind &&
    record.valueFrom === undefined &&
    (typeof record.operator !== "string" || KNOWN_OPERATORS[record.operator])
  )
    return undefined;
  return describeUnsupported(record, readers);
}

/** The first construct in a record this SDK does not know, as `findUnsupportedCondition`. */
function describeUnsupported(
  record: Record<string, unknown>,
  readers?: Record<string, unknown>,
): string | undefined {
  const group = firstKey(record, GROUPS);
  if (group) {
    const other = unknownKey(record, NONE, group);
    return other !== undefined ? `key ${other}` : findUnsupportedCondition(record[group], readers);
  }
  const kind = firstKey(record, KINDS, readers);
  if (!kind) return `comparison ${keysOf(record)}`;
  const other = KEYS[kind] ? unknownKey(record, KEYS[kind]) : unknownKey(record, READER_KEYS, kind);
  if (other !== undefined) return `key ${other}`;
  if (typeof record.operator === "string" && !KNOWN_OPERATORS[record.operator])
    return `operator ${record.operator}`;
  const from = record.valueFrom;
  if (from === undefined) return undefined;
  const read = from && typeof from === "object" ? (from as Record<string, unknown>) : {};
  const source = firstKey(read, SOURCE_KINDS, readers);
  // A source names what it reads in text, and a feature's source always names its variable.
  const fits =
    source !== undefined &&
    typeof read[source] === "string" &&
    unknownKey(read, SOURCES[source] || NONE, SOURCES[source] ? undefined : source) === undefined &&
    (source !== "feature" || typeof read.variable === "string");
  return fits ? undefined : `valueFrom ${keysOf(read)}`;
}

/** The warning for conditions with a construct this SDK does not know. */
export function unsupportedDiagnostic(
  entityType: string,
  entityKey: string | undefined,
  construct: string,
  featurevisorVersion: string | undefined,
): FeaturevisorDiagnostic {
  return {
    level: "warn",
    code: "condition_unsupported",
    message: `Conditions with ${construct} are newer than this SDK, so they do not match`,
    details: { entityType, entityKey, construct, featurevisorVersion },
  };
}
