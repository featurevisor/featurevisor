import type { ParsedFeature } from "@featurevisor/types";

import { type InheritEnvironments, withInheritedEntries } from "../environmentInheritance";

/**
 * How far a feature's flag reaches in one environment, as far as Catalog can tell without a
 * context: `none` when no context can get it on, `everyone` when every context does, and `some`
 * otherwise. The production dot reads it, so a feature counts as available only when the
 * features it depends on let it through.
 */
export type Reach = "none" | "some" | "everyone";

/** A condition read with three values: true, false, or undefined when context would decide. */
export type Reading = boolean | undefined;

export interface FeatureReach {
  /** By environment, or under `NO_ENVIRONMENT` in a project without environments */
  reach: Record<string, Reach>;
}

/** The key reaches are stored under in a project without environments */
export const NO_ENVIRONMENT = "";

interface SegmentLike {
  conditions?: unknown;
  archived?: boolean;
}

/** Rules a feature has in an environment, or its flat list in a project without environments */
export function getFeatureRulesForEnvironment(feature: ParsedFeature, environment: string) {
  if (Array.isArray(feature.rules)) {
    return feature.rules;
  }

  return feature.rules?.[environment] || [];
}

export function isFeatureExposedInEnvironment(feature: ParsedFeature, environment: string) {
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

/** Conditions written as JSON text, as datafiles carry them, read as trees */
function asConditions(conditions: unknown): unknown {
  if (typeof conditions === "string" && /^\s*[[{]/.test(conditions)) {
    try {
      return JSON.parse(conditions);
    } catch {
      return conditions;
    }
  }
  return conditions;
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
export function readConditions(
  conditions: unknown,
  lookup: {
    featureReach: (key: string) => Reach | undefined;
    readSegment: (key: string) => Reading;
  },
): Reading {
  const read = (input: unknown): Reading => {
    const value = asConditions(input);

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

  const all = (entries: unknown[]): Reading => {
    if (!entries.length) return false;
    const readings = entries.map(read);
    if (readings.includes(false)) return false;
    return readings.every((reading) => reading === true) ? true : undefined;
  };

  const any = (entries: unknown[]): Reading => {
    if (!entries.length) return false;
    const readings = entries.map(read);
    if (readings.includes(true)) return true;
    return readings.every((reading) => reading === false) ? false : undefined;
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

/**
 * Every feature's reach in every environment. Each feature is walked once per environment and
 * each segment read once per environment, through a memo. A cycle, which lint rejects, reads as
 * unknown, so the walk always ends.
 */
export function getFeatureReaches(input: {
  features: Record<string, ParsedFeature>;
  segments: Record<string, SegmentLike>;
  /** The project's environments, or undefined without environments */
  environments?: string[];
  inheritEnvironments?: InheritEnvironments;
}): Record<string, FeatureReach> {
  const environments = input.environments?.length ? input.environments : [NO_ENVIRONMENT];
  const resolved = new Map<string, ParsedFeature>();
  const featureOf = (key: string) => {
    if (!resolved.has(key)) {
      const feature = input.features[key];
      if (feature) resolved.set(key, withInheritedEntries(feature, input.inheritEnvironments));
    }
    return resolved.get(key);
  };

  const IN_PROGRESS = Symbol("in progress");
  // Both memos are keyed by environment, then by the feature's or the segment's key
  const walks = new Map<string, Reach | typeof IN_PROGRESS>();
  const segmentReads = new Map<string, Reading | typeof IN_PROGRESS>();

  const lookupFor = (environment: string) => {
    const lookup = {
      featureReach: (key: string) => walkFeature(key, environment),
      readSegment: (key: string): Reading => {
        const memoKey = `${environment}\u0000${key}`;
        if (segmentReads.has(memoKey)) {
          const memo = segmentReads.get(memoKey);
          return memo === IN_PROGRESS ? undefined : memo;
        }
        const segment = input.segments[key];
        // A segment Catalog cannot find is left to the context, never guessed
        if (!segment) return undefined;
        segmentReads.set(memoKey, IN_PROGRESS);
        const reading = readConditions(segment.conditions, lookup);
        segmentReads.set(memoKey, reading);
        return reading;
      },
    };
    return lookup;
  };

  function walkFeature(key: string, environment: string): Reach | undefined {
    const memoKey = `${environment}\u0000${key}`;
    const memo = walks.get(memoKey);
    if (memo === IN_PROGRESS) return undefined;
    if (memo) return memo;

    const feature = featureOf(key);
    // The SDK reads a feature missing from the datafile as disabled
    if (
      !feature ||
      feature.archived === true ||
      !isFeatureExposedInEnvironment(feature, environment)
    ) {
      walks.set(memoKey, "none");
      return "none";
    }

    walks.set(memoKey, IN_PROGRESS);
    const reach = walkRules(feature, environment, lookupFor(environment));
    walks.set(memoKey, reach);
    return reach;
  }

  function walkRules(
    feature: ParsedFeature,
    environment: string,
    lookup: ReturnType<typeof lookupFor>,
  ): Reach {
    const root =
      feature.conditions === undefined ? true : readConditions(feature.conditions, lookup);
    if (root === false) return "none";

    const rules = getFeatureRulesForEnvironment(feature, environment) as Array<{
      conditions?: unknown;
      percentage?: number;
    }>;
    let reached = false;
    let stopPercentage: number | undefined;
    let everyRuleBeforeFalse = true;

    for (const rule of rules) {
      const percentage = rule.percentage || 0;
      const reading =
        rule.conditions === undefined ? undefined : readConditions(rule.conditions, lookup);

      if (reading === false) continue;

      if (percentage > 0) reached = true;

      if (reading === true) {
        // Every context that reaches this rule stops here, so later rules are never reached
        stopPercentage = percentage;
        break;
      }

      everyRuleBeforeFalse = false;
    }

    if (!reached) return "none";

    const forces = Array.isArray(feature.force)
      ? feature.force
      : (feature.force as Record<string, Array<{ enabled?: boolean }>> | undefined)?.[
          environment
        ] || [];
    const everyone =
      root === true &&
      everyRuleBeforeFalse &&
      stopPercentage === 100 &&
      !forces.some((force) => force && force.enabled === false);

    return everyone ? "everyone" : "some";
  }

  const result: Record<string, FeatureReach> = {};
  for (const key of Object.keys(input.features)) {
    const reach: Record<string, Reach> = {};
    for (const environment of environments) {
      reach[environment] = walkFeature(key, environment) as Reach;
    }
    result[key] = { reach };
  }

  return result;
}

/** The first of the project's environments whose name starts with `prod`, as generated types find it */
export function getProductionEnvironment(environments?: string[]) {
  return environments?.find((environment) => environment.toLowerCase().startsWith("prod"));
}

/** The list dot's status, from a feature's reaches */
export function getFeatureEnvironmentStatus(
  reach: FeatureReach | undefined,
  environments?: string[],
): {
  environmentStatus?: "production" | "other" | "disabled" | "enabled";
  environmentStatusEnvironment?: string;
} {
  if (!reach) return {};

  if (!environments?.length) {
    return { environmentStatus: reach.reach[NO_ENVIRONMENT] !== "none" ? "enabled" : "disabled" };
  }

  const production = getProductionEnvironment(environments);
  if (!production) return {};

  const status =
    reach.reach[production] !== "none"
      ? "production"
      : environments.some((environment) => reach.reach[environment] !== "none")
        ? "other"
        : "disabled";

  return { environmentStatus: status, environmentStatusEnvironment: production };
}
