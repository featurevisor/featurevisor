import { OPERATORS } from "./conditions.js";
import type { FeaturevisorDiagnostic } from "./diagnostics.js";

/**
 * Conditions this SDK can read. A comparison of a kind, with an operator, or with a key it
 * does not know was written for a newer release. Matching it anyway would answer without
 * that part, and `not` around such an answer would match everyone, so its whole conditions
 * block does not match instead, as unparseable conditions do.
 *
 * Only shapes a newer release could write count. Segment keys, `*` and values that are not
 * objects keep the answers they have always had. Lists are space separated text, which keeps
 * the bundle small.
 */

/** The keys each kind of comparison may have. A package's reads take theirs beside their own key. */
const KEYS: Record<string, string> = {
  attribute: " attribute operator value regexFlags ",
  variable: " variable feature path operator value regexFlags ",
  feature: " feature enabled variation ",
};
const READER_KEYS = " operator value valueFrom regexFlags ";

const lists = (list: string, name: string) => list.indexOf(` ${name} `) !== -1;
const hasOwn = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);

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
    for (const entry of conditions) {
      const found = findUnsupportedCondition(entry, readers);
      if (found) return found;
    }
    return undefined;
  }
  const record = conditions as Record<string, unknown>;
  const keys = Object.keys(record);
  const group = hasOwn(record, "and")
    ? "and"
    : hasOwn(record, "or")
      ? "or"
      : hasOwn(record, "not")
        ? "not"
        : "";
  const kind = group
    ? group
    : ["attribute", "variable", "feature"].find((name) => hasOwn(record, name)) ||
      (readers && keys.find((key) => hasOwn(readers, key)));
  if (!kind) return `comparison ${keys}`;
  const allowed = group ? ` ${group} ` : KEYS[kind] || ` ${kind}${READER_KEYS}`;
  for (const key of keys) if (!lists(allowed, key)) return `key ${key}`;
  if (group) return findUnsupportedCondition(record[group], readers);
  if (typeof record.operator === "string" && !lists(OPERATORS, record.operator))
    return `operator ${record.operator}`;
  const from = record.valueFrom;
  if (from !== undefined) {
    const sources = from && typeof from === "object" ? Object.keys(from) : [];
    if (sources.length !== 1 || !readers || !hasOwn(readers, sources[0]))
      return `valueFrom ${sources}`;
  }
  return undefined;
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
