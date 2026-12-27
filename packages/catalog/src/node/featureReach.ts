import type { ParsedFeature } from "@featurevisor/types";

import type { Rollout } from "../types";
import { type InheritEnvironments, withInheritedEntries } from "../environmentInheritance";

/**
 * How far a feature's flag reaches in one environment, as far as Catalog can tell without a
 * context: `none` when no context can get it on, `everyone` when every context does, and `some`
 * otherwise. The production dot reads it, so a feature counts as available only when the
 * features it depends on let it through.
 */
export type Reach = "none" | "some" | "everyone";

/** A feature's reach in one environment, with the shares of users its rules give it to */
export interface FeatureRollout {
  reach: Reach;
  /** The share of users no narrower rule decides for, 0 when only some contexts can get it */
  everyone: number;
  /** The largest share any rule gives the users it matches */
  highest: number;
}

const NO_ROLLOUT: FeatureRollout = { reach: "none", everyone: 0, highest: 0 };

/** A condition read with three values: true, false, or undefined when context would decide. */
export type Reading = boolean | undefined;

/** The environment reaches are read in for a project without environments */
export const NO_ENVIRONMENT = "";

interface SegmentLike {
  conditions?: unknown;
}

/** What reading conditions asks of the project, in one environment */
interface Lookup {
  featureReach: (key: string) => Reach | undefined;
  readSegment: (key: string) => Reading;
}

/** Rules a feature has in an environment, or its flat list in a project without environments */
function getFeatureRulesForEnvironment(feature: ParsedFeature, environment: string) {
  if (Array.isArray(feature.rules)) {
    return feature.rules;
  }

  return feature.rules?.[environment] || [];
}

function isFeatureExposedInEnvironment(feature: ParsedFeature, environment: string) {
  const featureExpose = feature.expose as Record<string, unknown> | boolean | undefined;
  const rules = feature.rules as Record<string, any> | any[] | undefined;
  const environmentRules = !Array.isArray(rules) ? rules?.[environment] : undefined;

  if (environmentRules?.expose === false) {
    return false;
  }

  if (featureExpose === false) {
    return false;
  }

  if (
    featureExpose &&
    typeof featureExpose === "object" &&
    !Array.isArray(featureExpose) &&
    featureExpose[environment] === false
  ) {
    return false;
  }

  return true;
}

/** Whether a leaf reads a feature's flag or variation, not one of its variables */
function isFeatureLeaf(leaf: Record<string, unknown>) {
  return (
    typeof leaf.feature === "string" &&
    !("variable" in leaf) &&
    !("operator" in leaf) &&
    !("attribute" in leaf)
  );
}

/**
 * Reads conditions with three values, by the group rules of Core's `specialize`
 * (`core/src/builder/applyContextToConditions.ts`) and the runtime contract: a list is `and`,
 * `not` negates its entries read as `and`, and an empty list or group is false. Attribute,
 * variable and input leaves are unknown. A feature leaf asks `featureReach` for that feature's
 * reach in the same environment, and a segment's key asks `readSegment` for its conditions read.
 */
export function readConditions(conditions: unknown, lookup: Lookup): Reading {
  const read = (value: unknown): Reading => {
    if (value === "*") return true;
    if (typeof value === "string") return lookup.readSegment(value);
    if (Array.isArray(value)) return all(value);
    if (!value || typeof value !== "object") return undefined;

    const record = value as Record<string, unknown>;
    if (Array.isArray(record.and)) return all(record.and);
    if (Array.isArray(record.or)) return any(record.or);
    if (Array.isArray(record.not)) {
      // An empty `not` is false too, as the runtime contract says, not the opposite of an empty `and`
      if (!record.not.length) return false;
      const inner = all(record.not);
      return inner === undefined ? undefined : !inner;
    }
    if (isFeatureLeaf(record)) return readFeatureLeaf(record);

    return undefined;
  };

  // A group stops at the first entry that decides it, as the SDK's matcher does
  const all = (entries: unknown[]): Reading => {
    if (!entries.length) return false;
    let reading: Reading = true;
    for (const entry of entries) {
      const next = read(entry);
      if (next === false) return false;
      if (next === undefined) reading = undefined;
    }
    return reading;
  };

  const any = (entries: unknown[]): Reading => {
    if (!entries.length) return false;
    let reading: Reading = false;
    for (const entry of entries) {
      const next = read(entry);
      if (next === true) return true;
      if (next === undefined) reading = undefined;
    }
    return reading;
  };

  const readFeatureLeaf = (leaf: Record<string, unknown>): Reading => {
    const reach = lookup.featureReach(leaf.feature as string);
    if (reach === undefined) return undefined;

    const variation = leaf.variation !== undefined;

    if (leaf.enabled === false) {
      // Asks for the flag off, as in the priority pattern of mutually exclusive experiments
      if (reach === "none" && !variation) return true;
      if (reach === "everyone") return false;
      return undefined;
    }

    if (reach === "none") return false;
    if (reach === "everyone" && !variation) return true;
    return undefined;
  };

  return read(conditions);
}

const IN_PROGRESS = Symbol("in progress");

/**
 * Reads how far a feature is rolled out in an environment. Each environment is walked only when first asked
 * about, then each feature and segment in it once, through a memo. A cycle, which lint rejects,
 * reads as unknown, so the walk always ends.
 */
export function createRolloutReader(input: {
  features: Record<string, ParsedFeature>;
  segments: Record<string, SegmentLike>;
  inheritEnvironments?: InheritEnvironments;
}): (key: string, environment: string) => FeatureRollout {
  const resolved = new Map<string, ParsedFeature | undefined>();
  const featureOf = (key: string) => {
    if (!resolved.has(key)) {
      const feature = input.features[key];
      resolved.set(key, feature && withInheritedEntries(feature, input.inheritEnvironments));
    }
    return resolved.get(key);
  };

  function readerFor(environment: string) {
    const walks = new Map<string, FeatureRollout | typeof IN_PROGRESS>();
    const segmentReads = new Map<string, Reading | typeof IN_PROGRESS>();
    const lookup: Lookup = { featureReach: (key) => walk(key)?.reach, readSegment };

    function readSegment(key: string): Reading {
      if (segmentReads.has(key)) {
        const memo = segmentReads.get(key);
        return memo === IN_PROGRESS ? undefined : memo;
      }
      const segment = input.segments[key];
      // A segment Catalog cannot find is left to the context, never guessed
      if (!segment) return undefined;
      segmentReads.set(key, IN_PROGRESS);
      const reading = readConditions(segment.conditions, lookup);
      segmentReads.set(key, reading);
      return reading;
    }

    function walk(key: string): FeatureRollout | undefined {
      const memo = walks.get(key);
      if (memo === IN_PROGRESS) return undefined;
      if (memo) return memo;

      const feature = featureOf(key);
      // The SDK reads a feature missing from the datafile as disabled
      if (
        !feature ||
        feature.archived === true ||
        !isFeatureExposedInEnvironment(feature, environment)
      ) {
        walks.set(key, NO_ROLLOUT);
        return NO_ROLLOUT;
      }

      walks.set(key, IN_PROGRESS);
      const rollout = walkRules(feature, environment, lookup);
      walks.set(key, rollout);
      return rollout;
    }

    return walk;
  }

  const readers = new Map<string, (key: string) => FeatureRollout | undefined>();
  return (key, environment) => {
    let reader = readers.get(environment);
    if (!reader) readers.set(environment, (reader = readerFor(environment)));
    // Only a walk in progress reads as unknown, and none is when the caller asks
    return reader(key) as FeatureRollout;
  };
}

/** The same reading for callers that need the reach alone */
export function createReachReader(
  input: Parameters<typeof createRolloutReader>[0],
): (key: string, environment: string) => Reach {
  const rolloutOf = createRolloutReader(input);
  return (key, environment) => rolloutOf(key, environment).reach;
}

interface ForceLike {
  conditions?: unknown;
  enabled?: boolean;
}

/**
 * The entries that are looked at: up to the first that is for everyone, as only the first that
 * matches counts. A kill switch is one, and has what those before it say as well.
 */
function getReachedForces(feature: ParsedFeature, environment: string, lookup: Lookup) {
  const forces = (
    Array.isArray(feature.force)
      ? feature.force
      : (feature.force as Record<string, unknown> | undefined)?.[environment] || []
  ) as ForceLike[];
  const end = forces.findIndex(
    (force) => force && readConditions(force.conditions, lookup) === true,
  );
  return {
    forEveryone: forces[end]?.enabled,
    isOffForSome: (end === -1 ? forces : forces.slice(0, end)).some(
      (force) => force?.enabled === false,
    ),
  };
}

function walkRules(feature: ParsedFeature, environment: string, lookup: Lookup): FeatureRollout {
  // Checked before what the feature requires and before its rules, for all but those let in by name
  const { forEveryone, isOffForSome } = getReachedForces(feature, environment, lookup);
  if (forEveryone === false) return NO_ROLLOUT;
  if (forEveryone)
    return { reach: isOffForSome ? "some" : "everyone", everyone: 100, highest: 100 };

  const root = feature.conditions === undefined ? true : readConditions(feature.conditions, lookup);
  if (root === false) return NO_ROLLOUT;

  const rules = getFeatureRulesForEnvironment(feature, environment) as Array<{
    conditions?: unknown;
    percentage?: number;
  }>;
  let highest = 0;
  let stopPercentage: number | undefined;
  let everyRuleBeforeFalse = true;

  for (const rule of rules) {
    const percentage = rule.percentage || 0;
    const reading =
      rule.conditions === undefined ? undefined : readConditions(rule.conditions, lookup);

    if (reading === false) continue;

    highest = Math.max(highest, percentage);

    if (reading === true) {
      // Every context that reaches this rule stops here, so later rules are never reached
      stopPercentage = percentage;
      break;
    }

    everyRuleBeforeFalse = false;
  }

  if (highest === 0) return NO_ROLLOUT;

  const everyone = root === true ? stopPercentage || 0 : 0;
  const some: FeatureRollout = { reach: "some", everyone, highest };
  if (everyone !== 100 || !everyRuleBeforeFalse) return some;

  return isOffForSome ? some : { reach: "everyone", everyone, highest };
}

/** The index's `rollouts`: one for each environment in the project's order, or one without any */
export function getRollouts(
  rolloutIn: (environment: string) => FeatureRollout,
  environments?: string[],
): Rollout[] {
  return (environments?.length ? environments : [NO_ENVIRONMENT]).map((environment) => {
    const { everyone, highest } = rolloutIn(environment);
    return [everyone, highest];
  });
}

/** The first of the project's environments whose name starts with `prod`, as generated types find it */
export function getProductionEnvironment(environments?: string[]) {
  return environments?.find((environment) => environment.toLowerCase().startsWith("prod"));
}

/**
 * The list dot's status, from a feature's reach in each environment. Other environments are read
 * only when production has none.
 */
export function getFeatureEnvironmentStatus(
  reachIn: (environment: string) => Reach,
  environments?: string[],
  /** Where users get it, when the project says so */
  production = getProductionEnvironment(environments),
): {
  environmentStatus?: "production" | "other" | "disabled" | "enabled";
  environmentStatusEnvironment?: string;
} {
  if (!environments?.length) {
    return { environmentStatus: reachIn(NO_ENVIRONMENT) !== "none" ? "enabled" : "disabled" };
  }

  if (!production) return {};

  const status =
    reachIn(production) !== "none"
      ? "production"
      : environments.some(
            (environment) => environment !== production && reachIn(environment) !== "none",
          )
        ? "other"
        : "disabled";

  return { environmentStatus: status, environmentStatusEnvironment: production };
}
