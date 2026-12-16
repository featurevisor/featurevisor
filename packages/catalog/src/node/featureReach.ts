import type { ParsedFeature } from "@featurevisor/types";

import { type InheritEnvironments, withInheritedEntries } from "../environmentInheritance";

/**
 * How far a feature's flag reaches in one environment, as far as Catalog can tell without a
 * context: `none` when no context can get it on, `everyone` when every context does, and `some`
 * otherwise. The production dot reads it, so a feature counts as available only when the
 * features it depends on let it through.
 */
export type Reach = "none" | "some" | "everyone";

/** A condition read with three values: true, false, or unknown when context would decide. */
export interface Reading {
  value: boolean | undefined;
  /** The features whose state decided a known value, through segments too */
  cause: string[];
}

export interface FeatureReach {
  /** By environment, or under `NO_ENVIRONMENT` in a project without environments */
  reach: Record<string, Reach>;
  /**
   * The same walk with every feature leaf unknown, what the feature's own rules allow. Worked out
   * only where `reach` is `none`, since it only tells whether dependencies hold the feature back.
   */
  own: Record<string, Reach>;
  /** Features holding it back, by environment, only where its own rules reach and it does not */
  heldBy: Record<string, string[]>;
}

/** The key reaches are stored under in a project without environments */
export const NO_ENVIRONMENT = "";

interface SegmentLike {
  conditions?: unknown;
  archived?: boolean;
}

const UNKNOWN: Reading = { value: undefined, cause: [] };
const TRUE: Reading = { value: true, cause: [] };
const FALSE: Reading = { value: false, cause: [] };

const NO_CAUSE: string[] = [];

function union(readings: Reading[]): string[] {
  // Most readings decided by attributes or `*` carry no cause, so skip the set for them
  const causes = readings.filter((reading) => reading.cause.length);
  if (!causes.length) return NO_CAUSE;
  if (causes.length === 1) return causes[0].cause;
  return Array.from(new Set(causes.flatMap((reading) => reading.cause))).sort();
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

    if (value === "*") return TRUE;
    if (typeof value === "string") return lookup.readSegment(value);
    if (Array.isArray(value)) return all(value);
    if (!value || typeof value !== "object") return UNKNOWN;

    const record = value as Record<string, unknown>;
    if (Array.isArray(record.and)) return all(record.and);
    if (Array.isArray(record.or)) return any(record.or);
    if (Array.isArray(record.not)) {
      // An empty `not` is false too, as the runtime contract says, not the opposite of an empty `and`
      if (!record.not.length) return FALSE;
      const inner = all(record.not);
      return inner.value === undefined ? UNKNOWN : { value: !inner.value, cause: inner.cause };
    }
    if (isFeatureLeaf(record)) return readFeatureLeaf(record);

    return UNKNOWN;
  };

  const all = (entries: unknown[]): Reading => {
    if (!entries.length) return FALSE;
    const readings = entries.map(read);
    const failing = readings.filter((reading) => reading.value === false);
    if (failing.length) return { value: false, cause: union(failing) };
    if (readings.every((reading) => reading.value === true))
      return { value: true, cause: union(readings) };
    return UNKNOWN;
  };

  const any = (entries: unknown[]): Reading => {
    if (!entries.length) return FALSE;
    const readings = entries.map(read);
    const passing = readings.filter((reading) => reading.value === true);
    if (passing.length) return { value: true, cause: union(passing) };
    if (readings.every((reading) => reading.value === false))
      return { value: false, cause: union(readings) };
    return UNKNOWN;
  };

  const readFeatureLeaf = (leaf: Record<string, unknown>): Reading => {
    const key = leaf.feature as string;
    const reach = lookup.featureReach(key);
    if (reach === undefined) return UNKNOWN;

    const variation = leaf.variation !== undefined;
    const cause = [key];

    if (leaf.enabled === false) {
      // Asks for the flag off, as in the priority pattern of mutually exclusive experiments
      if (reach === "none" && !variation) return { value: true, cause };
      if (reach === "everyone") return { value: false, cause };
      return UNKNOWN;
    }

    if (reach === "none") return { value: false, cause };
    if (reach === "everyone" && !variation) return { value: true, cause };
    return UNKNOWN;
  };

  return read(conditions);
}

/**
 * Every feature's reach in every environment, with its own reach and what holds it back. Each
 * feature is walked once per environment and each segment read once per environment, through
 * a memo. A cycle, which lint rejects, reads as unknown, so the walk always ends.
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

  type Walk = { reach: Reach; heldBy: string[] };
  const IN_PROGRESS = Symbol("in progress");
  // One memo per environment and mode: `full` reads feature leaves, `own` leaves them unknown
  const walks = new Map<string, Walk | typeof IN_PROGRESS>();
  const segmentReads = new Map<string, Reading | typeof IN_PROGRESS>();

  const lookupFor = (environment: string, full: boolean) => {
    const lookup = {
      featureReach: (key: string): Reach | undefined => {
        if (!full) return undefined;
        const walk = walkFeature(key, environment, true);
        return walk === undefined ? undefined : walk.reach;
      },
      readSegment: (key: string): Reading => {
        const memoKey = `${full ? "full" : "own"}\u0000${environment}\u0000${key}`;
        const memo = segmentReads.get(memoKey);
        if (memo === IN_PROGRESS) return UNKNOWN;
        if (memo) return memo;
        const segment = input.segments[key];
        // A segment Catalog cannot find is left to the context, never guessed
        if (!segment) return UNKNOWN;
        segmentReads.set(memoKey, IN_PROGRESS);
        const reading = readConditions(segment.conditions, lookup);
        segmentReads.set(memoKey, reading);
        return reading;
      },
    };
    return lookup;
  };

  function walkFeature(key: string, environment: string, full: boolean): Walk | undefined {
    const memoKey = `${full ? "full" : "own"}\u0000${environment}\u0000${key}`;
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
      const walk: Walk = { reach: "none", heldBy: [] };
      walks.set(memoKey, walk);
      return walk;
    }

    walks.set(memoKey, IN_PROGRESS);
    const lookup = lookupFor(environment, full);
    const walk = walkRules(feature, environment, lookup);
    walks.set(memoKey, walk);
    return walk;
  }

  function walkRules(
    feature: ParsedFeature,
    environment: string,
    lookup: ReturnType<typeof lookupFor>,
  ): Walk {
    const root =
      feature.conditions === undefined ? TRUE : readConditions(feature.conditions, lookup);
    if (root.value === false) return { reach: "none", heldBy: root.cause };

    const rules = getFeatureRulesForEnvironment(feature, environment) as Array<{
      conditions?: unknown;
      percentage?: number;
    }>;
    const passedOver: Reading[] = [];
    let reached = false;
    let stoppedBy: { reading: Reading; percentage: number } | undefined;
    let everyRuleBeforeFalse = true;

    for (const rule of rules) {
      const percentage = rule.percentage || 0;
      const reading =
        rule.conditions === undefined ? UNKNOWN : readConditions(rule.conditions, lookup);

      if (reading.value === false) {
        // A rule above 0% that its conditions shut is part of why a feature is held back
        if (percentage > 0) passedOver.push(reading);
        continue;
      }

      if (percentage > 0) reached = true;

      if (reading.value === true) {
        // Every context that reaches this rule stops here, so later rules are never reached
        stoppedBy = { reading, percentage };
        break;
      }

      everyRuleBeforeFalse = false;
    }

    if (!reached) {
      const stopCause = stoppedBy && stoppedBy.percentage === 0 ? [stoppedBy.reading] : [];
      return { reach: "none", heldBy: union([...stopCause, ...passedOver]) };
    }

    const forces = Array.isArray(feature.force)
      ? feature.force
      : (feature.force as Record<string, Array<{ enabled?: boolean }>> | undefined)?.[
          environment
        ] || [];
    const everyone =
      root.value === true &&
      everyRuleBeforeFalse &&
      stoppedBy !== undefined &&
      stoppedBy.percentage === 100 &&
      !forces.some((force) => force && force.enabled === false);

    return { reach: everyone ? "everyone" : "some", heldBy: [] };
  }

  const result: Record<string, FeatureReach> = {};
  for (const key of Object.keys(input.features)) {
    const entry: FeatureReach = { reach: {}, own: {}, heldBy: {} };
    for (const environment of environments) {
      const full = walkFeature(key, environment, true) as Walk;
      entry.reach[environment] = full.reach;
      if (full.reach !== "none") continue;
      const own = walkFeature(key, environment, false) as Walk;
      entry.own[environment] = own.reach;
      if (own.reach !== "none" && full.heldBy.length) {
        entry.heldBy[environment] = full.heldBy;
      }
    }
    result[key] = entry;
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
  environmentStatusHeldBy?: string[];
} {
  if (!reach) return {};

  if (!environments?.length) {
    const available = reach.reach[NO_ENVIRONMENT] !== "none";
    const heldBy = reach.heldBy[NO_ENVIRONMENT];
    return {
      environmentStatus: available ? "enabled" : "disabled",
      ...(heldBy ? { environmentStatusHeldBy: heldBy } : {}),
    };
  }

  const production = getProductionEnvironment(environments);
  if (!production) return {};

  const heldBy = reach.heldBy[production];
  const status =
    reach.reach[production] !== "none"
      ? "production"
      : environments.some((environment) => reach.reach[environment] !== "none")
        ? "other"
        : "disabled";

  return {
    environmentStatus: status,
    environmentStatusEnvironment: production,
    ...(heldBy ? { environmentStatusHeldBy: heldBy } : {}),
  };
}
