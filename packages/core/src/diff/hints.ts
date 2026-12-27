import { isDeepStrictEqual } from "node:util";

import { pairAlike } from "./likeness";
import { nameOf, record, without } from "./values";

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
    | "rule_reallocated"
    | "rule_renamed"
    | "rule_added_above"
    | "rules_reordered"
    | "rule_removed"
    | "turned_off"
    | "exposure_removed"
    | "archived";
  message: string;
}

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

type Rule = {
  key?: unknown;
  percentage?: unknown;
  variationWeights?: unknown;
  enabled?: unknown;
  variation?: unknown;
};

const keyOf = (rule: unknown) =>
  record(rule) && typeof rule.key === "string" ? rule.key : undefined;

/** Whether anyone it matches gets the feature by a rule */
const reaches = (rule: Rule) =>
  rule.enabled !== false && typeof rule.percentage === "number" && rule.percentage > 0;

/** Whether an entry forces the feature off for everyone, whom no rule is asked about then */
const isTurnedOff = (force: unknown[] = []) =>
  force.some((entry) => record(entry) && entry.conditions === "*" && entry.enabled === false);

/** Two rules alike in everything but their key */
function alike(before: unknown, after: unknown) {
  if (!record(before) || !record(after)) return false;
  return isDeepStrictEqual(without(before, "key"), without(after, "key"));
}

/**
 * What a lowered rule means for its users. A rule's `enabled` decides the flag whatever the
 * bucket, unless it drops to 0%, and nobody has a feature a rule disables. Its `variation`
 * decides the variation, so allocation moves nobody. Where it was turned off for everyone, nobody
 * has a feature to lose.
 */
function lowered(
  rule: Rule,
  was: number,
  now: number,
  variations: boolean,
  wasOff: boolean,
): string | undefined {
  if (rule.enabled === false) return undefined;
  const losesFeature = !wasOff && (rule.enabled === undefined || now === 0);
  const switchesVariation = variations && rule.variation === undefined;
  const change = `goes down from ${was}% to ${now}%`;
  if (losesFeature) {
    const allocation = switchesVariation
      ? " Its allocation restarts, so users may switch variation."
      : "";
    return `${change}, so some matching users lose the feature.${allocation}`;
  }
  return switchesVariation
    ? `${change}, so its allocation restarts and users may switch variation.`
    : undefined;
}

function ruleHints(
  environment: string,
  before: unknown[],
  after: unknown[],
  variations: boolean,
  wasOff: boolean,
) {
  const hints: DiffHint[] = [];
  const previous = new Map(before.map((rule) => [keyOf(rule), rule as Rule]));
  const next = new Map(after.map((rule) => [keyOf(rule), rule as Rule]));
  if (previous.has(undefined) || next.has(undefined)) return hints;
  const renamed = new Set<string>();
  // A rule whose key changed, which is one that has most of it or else the one in its place, is a
  // new rule to the builder, whether or not anything else about it changed.
  const listNew = (rules: unknown[], known: typeof next) =>
    [...rules.keys()].filter((index) => !known.has(keyOf(rules[index])));
  const moved = pairAlike(before, after, listNew(before, next), listNew(after, previous));
  const followers = new Set(moved.values());
  before.forEach((rule, index) => {
    const key = keyOf(rule)!;
    const place = moved.get(index) ?? (followers.has(index) ? -1 : index);
    const other = after[place];
    const otherKey = keyOf(other);
    if (otherKey && !next.has(key) && !previous.has(otherKey)) {
      // a rule alike but for its key is that rule renamed. One that differs more is also new
      // to the rules below it, which the hint for a rule added above says.
      const same = alike(rule, other);
      if (same) renamed.add(key).add(otherKey);
      // without variations a rule allocates nothing, so its key decides nobody's outcome
      if (!variations) return;
      hints.push({
        code: "rule_renamed",
        message: `Rule ${nameOf(key)}${where(environment)} ${same ? "is now" : "is replaced by"} ${nameOf(otherKey)}, so the builder treats it as a new rule and allocates its users again.`,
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
    const numbers = typeof was === "number" && typeof now === "number";
    if (numbers && now < was) {
      const effect = lowered(rule as Rule, was, now, variations, wasOff);
      if (effect) {
        hints.push({
          code: "rule_percentage_lowered",
          message: `Rule ${nameOf(key)}${where(environment)} ${effect}`,
        });
      }
    }
    const weights = (rule as Rule).variationWeights;
    if (weights !== undefined && !isDeepStrictEqual(weights, old.variationWeights)) {
      hints.push({
        code: "rule_weights_set",
        message: `Rule ${nameOf(key)}${where(environment)} sets its own variation weights, so its allocation restarts on every build.`,
      });
    } else if (
      weights !== undefined &&
      numbers &&
      now > was &&
      variations &&
      (rule as Rule).variation === undefined
    ) {
      // A rule with its own weights is allocated again on every build, so raising it does not
      // build on the users it had, as raising other rules does.
      hints.push({
        code: "rule_reallocated",
        message: `Rule ${nameOf(key)}${where(environment)} goes up from ${was}% to ${now}% with its own variation weights, so its users are allocated again and some may switch variation.`,
      });
    }
  }
  before.forEach((rule, index) => {
    const key = keyOf(rule)!;
    // One that another took the place of is told above
    const isReplaced = variations && keyOf(after[index]) && !previous.has(keyOf(after[index]));
    if (next.has(key) || renamed.has(key) || isReplaced || wasOff || !reaches(rule as Rule)) return;
    const isLast = !before.slice(index + 1).some((other) => next.has(keyOf(other)));
    hints.push({
      code: "rule_removed",
      message: `Rule ${nameOf(key)}${where(environment)} is removed, so ${
        isLast
          ? "users that no other rule matches lose the feature."
          : "the users it matched go on to the rules below it."
      }`,
    });
  });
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
    // no tags at all is no tagged datafile
    if (!now.length) {
      if (Array.isArray(was) && !was.length) return [];
      return [
        {
          code: "exposure_removed",
          message: `Now exposed to no tags${where(environment)}, so every tagged datafile leaves it out.`,
        },
      ];
    }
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

/**
 * A bucketBy as the bucket key it builds: one attribute alone, in a list or as the only choice
 * of `or`, builds the same key (sdk/src/bucketer.ts)
 */
function bucketKeyOf(value: unknown): unknown {
  if (typeof value === "string") return [value];
  if (record(value) && Array.isArray(value.or) && value.or.length === 1) return value.or;
  return value;
}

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
  if (
    !isDeepStrictEqual(
      bucketKeyOf(before.bucketBy ?? defaultBucketBy),
      bucketKeyOf(after.bucketBy ?? defaultBucketBy),
    )
  ) {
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
  const were = weights(before.variations);
  // The first variations of a feature allocate nobody again, as nobody has one yet
  if (were.length > 0 && !isDeepStrictEqual(were, weights(after.variations))) {
    hints.push({
      code: "variations_changed",
      message:
        "Variations changed, so allocation restarts in every rule and users may switch variation.",
    });
  }
  const previous = byEnvironment(before.rules);
  const next = byEnvironment(after.rules);
  const [forced, forces] = [byEnvironment(before.force), byEnvironment(after.force)];
  for (const environment of Object.keys(next)) {
    const rules = previous[environment];
    if (!rules) continue;
    const wasOff = isTurnedOff(forced[environment]);
    if (!wasOff && isTurnedOff(forces[environment]) && (rules as Rule[]).some(reaches)) {
      hints.push({
        code: "turned_off",
        message: `Turned off${where(environment)}, so everyone its rules gave it to loses the feature.`,
      });
    }
    hints.push(...ruleHints(environment, rules, next[environment], variations, wasOff));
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
