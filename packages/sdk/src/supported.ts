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

const NONE: Lookup = Object.create(null);

const hasOwn = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);

/** The first own key of a record a lookup does not list, besides `own`. */
function unknownKey(record: Record<string, unknown>, known: Lookup, own?: string) {
  for (const key in record) if (hasOwn(record, key) && key !== own && !known[key]) return key;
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
      const found = findUnsupportedCondition(conditions[index], readers);
      if (found) return found;
    }
    return undefined;
  }
  const record = conditions as Record<string, unknown>;
  const group = hasOwn(record, "and")
    ? "and"
    : hasOwn(record, "or")
      ? "or"
      : hasOwn(record, "not")
        ? "not"
        : undefined;
  if (group) {
    const other = unknownKey(record, NONE, group);
    return other !== undefined ? `key ${other}` : findUnsupportedCondition(record[group], readers);
  }
  let kind = hasOwn(record, "attribute")
    ? "attribute"
    : hasOwn(record, "variable")
      ? "variable"
      : hasOwn(record, "feature")
        ? "feature"
        : undefined;
  if (!kind && readers) for (const key in record) if (hasOwn(readers, key)) kind = kind || key;
  if (!kind) return `comparison ${Object.keys(record)}`;
  const other = KEYS[kind] ? unknownKey(record, KEYS[kind]) : unknownKey(record, READER_KEYS, kind);
  if (other !== undefined) return `key ${other}`;
  if (typeof record.operator === "string" && !KNOWN_OPERATORS[record.operator])
    return `operator ${record.operator}`;
  const from = record.valueFrom;
  if (from === undefined) return undefined;
  const read = from && typeof from === "object" ? (from as Record<string, unknown>) : {};
  let source = hasOwn(read, "feature")
    ? "feature"
    : hasOwn(read, "attribute")
      ? "attribute"
      : hasOwn(read, "variable")
        ? "variable"
        : undefined;
  if (!source && readers) for (const key in read) if (hasOwn(readers, key)) source = source || key;
  const fits = source
    ? SOURCES[source]
      ? unknownKey(read, SOURCES[source]) === undefined
      : unknownKey(read, NONE, source) === undefined
    : false;
  return fits && (source !== "feature" || typeof read.variable === "string")
    ? undefined
    : `valueFrom ${Object.keys(read)}`;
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
