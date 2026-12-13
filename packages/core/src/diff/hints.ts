import { isDeepStrictEqual } from "node:util";

import { nameOf, without } from "./values";

/**
 * A change that moves users or leaves a definition out of datafiles, which a reviewer should
 * not miss. Hints come from the definitions alone, with no evaluation, and follow the
 * builder's own rules for when allocation restarts (builder/traffic.ts).
 */
export interface DiffHint {
  code:
    | "feature_renamed"
    | "bucket_by_changed"
    | "variations_changed"
    | "rule_percentage_lowered"
    | "rule_weights_set"
    | "rule_renamed"
    | "rule_added_above"
    | "rules_reordered"
    | "exposure_removed"
    | "archived";
  message: string;
}

type RecordValue = Record<string, unknown>;
const record = (value: unknown): value is RecordValue =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** A list, or lists by environment, as lists by environment, with "" for a project without */
function byEnvironment(value: unknown): Record<string, unknown[]> {
  if (Array.isArray(value)) return { "": value };
  if (!record(value)) return {};
  const result: Record<string, unknown[]> = {};
  for (const [environment, list] of Object.entries(value)) {
    if (Array.isArray(list)) result[environment] = list;
  }
  return result;
}

const where = (environment: string) => (environment ? ` in ${nameOf(environment)}` : "");

type Rule = { key?: unknown; percentage?: unknown; variationWeights?: unknown };

const keyOf = (rule: unknown) =>
  record(rule) && typeof rule.key === "string" ? rule.key : undefined;

/** Two rules alike in everything but their key */
function alike(before: unknown, after: unknown) {
  if (!record(before) || !record(after)) return false;
  return isDeepStrictEqual(without(before, "key"), without(after, "key"));
}

function ruleHints(environment: string, before: unknown[], after: unknown[], variations: boolean) {
  const hints: DiffHint[] = [];
  const previous = new Map(before.map((rule) => [keyOf(rule), rule as Rule]));
  const next = new Map(after.map((rule) => [keyOf(rule), rule as Rule]));
  if (previous.has(undefined) || next.has(undefined)) return hints;
  const renamed = new Set<string>();
  // A rule whose key alone changed, in the same place, is a new rule to the builder.
  before.forEach((rule, index) => {
    const key = keyOf(rule)!;
    const other = after[index];
    const otherKey = keyOf(other);
    if (otherKey && !next.has(key) && !previous.has(otherKey) && alike(rule, other)) {
      renamed.add(key).add(otherKey);
      // without variations a rule allocates nothing, so its key decides nobody's outcome
      if (!variations) return;
      hints.push({
        code: "rule_renamed",
        message: `Rule ${nameOf(key)}${where(environment)} is now ${nameOf(otherKey)}, so the builder treats it as a new rule and allocates its users again.`,
      });
    }
  });
  for (const [index, rule] of after.entries()) {
    const key = keyOf(rule)!;
    if (renamed.has(key)) continue;
    const old = previous.get(key);
    if (!old) {
      const below = after
        .slice(index + 1)
        .map(keyOf)
        .find((other) => previous.has(other));
      if (below !== undefined) {
        hints.push({
          code: "rule_added_above",
          message: `Rule ${nameOf(key)} is added above rule ${nameOf(below)}${where(environment)}, so the users it matches no longer reach the rules below it.`,
        });
      }
      continue;
    }
    const { percentage: was } = old;
    const { percentage: now } = rule as Rule;
    if (typeof was === "number" && typeof now === "number" && now < was) {
      hints.push({
        code: "rule_percentage_lowered",
        message: `Rule ${nameOf(key)}${where(environment)} goes down from ${was}% to ${now}%, so some matching users lose the feature.${variations ? " Its allocation restarts, so users may switch variation." : ""}`,
      });
    }
    const weights = (rule as Rule).variationWeights;
    if (weights !== undefined && !isDeepStrictEqual(weights, old.variationWeights)) {
      hints.push({
        code: "rule_weights_set",
        message: `Rule ${nameOf(key)}${where(environment)} sets its own variation weights, so its allocation restarts on every build.`,
      });
    }
  }
  const order = (rules: unknown[], other: Map<string | undefined, unknown>) =>
    rules.map(keyOf).filter((key) => other.has(key) && !renamed.has(key!));
  if (!isDeepStrictEqual(order(before, next), order(after, previous))) {
    hints.push({
      code: "rules_reordered",
      message: `Rules${where(environment)} are reordered, so users who match more than one rule may be decided by a different one.`,
    });
  }
  return hints;
}

/** Whether, and to which tags, a feature is exposed in each environment */
function exposure(value: unknown): Record<string, unknown> {
  return record(value) ? value : value === undefined ? {} : { "": value };
}

function exposureHints(before: unknown, after: unknown): DiffHint[] {
  const previous = exposure(before);
  const next = exposure(after);
  const environments = Array.from(new Set([...Object.keys(previous), ...Object.keys(next)]));
  return environments.flatMap((environment): DiffHint[] => {
    const was = previous[environment] ?? true;
    const now = next[environment] ?? true;
    if (was !== false && now === false) {
      return [
        {
          code: "exposure_removed",
          message: `No longer exposed${where(environment)}, so its datafiles leave it out.`,
        },
      ];
    }
    // from not exposed at all, any tags expose it more, not less
    if (!Array.isArray(now) || was === false) return [];
    const lost = Array.isArray(was) ? was.filter((tag) => !now.includes(tag)) : undefined;
    if (lost && !lost.length) return [];
    const message = lost
      ? `No longer exposed to ${lost.length === 1 ? "tag" : "tags"} ${lost.map(nameOf).join(", ")}${where(environment)}, so those datafiles leave it out.`
      : `Now exposed only to ${now.length === 1 ? "tag" : "tags"} ${now.map(nameOf).join(", ")}${where(environment)}, so other datafiles leave it out.`;
    return [{ code: "exposure_removed", message }];
  });
}

/** Datafiles leave these out when archived. Attributes, schemas and the rest never reach one. */
const ARCHIVED_LEFT_OUT = ["feature", "segment", "variable"];

/** Hints for a definition that changed */
export function describeHints(
  entity: string,
  before: unknown,
  after: unknown,
  /** The project's defaultBucketBy, which a feature without its own uses */
  defaultBucketBy?: unknown,
): DiffHint[] {
  if (!record(before) || !record(after)) return [];
  const hints: DiffHint[] = [];
  if (ARCHIVED_LEFT_OUT.includes(entity) && before.archived !== true && after.archived === true) {
    hints.push({ code: "archived", message: "Archived, so every datafile leaves it out." });
  }
  if (entity !== "feature") return hints;
  if (!isDeepStrictEqual(before.bucketBy ?? defaultBucketBy, after.bucketBy ?? defaultBucketBy)) {
    hints.push({
      code: "bucket_by_changed",
      message: "Bucket by changed, so every user is bucketed again.",
    });
  }
  const variations = Array.isArray(after.variations) && after.variations.length > 0;
  const weights = (value: unknown) =>
    Array.isArray(value)
      ? value.map((variation) =>
          record(variation) ? [variation.value, variation.weight] : variation,
        )
      : [];
  if (!isDeepStrictEqual(weights(before.variations), weights(after.variations))) {
    hints.push({
      code: "variations_changed",
      message:
        "Variations changed, so allocation restarts in every rule and users may switch variation.",
    });
  }
  const previous = byEnvironment(before.rules);
  const next = byEnvironment(after.rules);
  for (const environment of Object.keys(next)) {
    if (previous[environment]) {
      hints.push(...ruleHints(environment, previous[environment], next[environment], variations));
    }
  }
  hints.push(...exposureHints(before.expose, after.expose));
  return hints;
}

/** The hint for a definition renamed */
export function describeRenameHints(entity: string): DiffHint[] {
  return entity === "feature"
    ? [
        {
          code: "feature_renamed",
          message: "A feature key is part of its bucket key, so every user is bucketed again.",
        },
      ]
    : [];
}
