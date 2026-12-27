import type { CatalogEntityType, EntityPromotion, EntitySummary } from "../types";
import { sortEnvironmentKeys } from "../environmentOrder";
import { ENVIRONMENT_FIELDS } from "../environmentSets";

interface PromotionFlow {
  from: string;
  to: string;
}

const getFlowsBetween = (promotionFlows: PromotionFlow[] | undefined, sets: string[]) =>
  (promotionFlows || []).filter(
    ({ from, to }) => from !== to && sets.includes(from) && sets.includes(to),
  );

/**
 * The project's sets in the order a change moves through them, when it asks for them to be shown
 * as environments, and undefined when they stay apart. Promotion flows decide the order, and
 * names where flows leave it open, lead back or are missing: development first, production last.
 */
export function getReleaseLanes(
  projectConfig: { catalogSetsAsEnvironments?: boolean; promotionFlows?: PromotionFlow[] },
  sets: string[],
): string[] | undefined {
  return projectConfig.catalogSetsAsEnvironments && sets.length > 0
    ? sortByFlows(sets, getFlowsBetween(projectConfig.promotionFlows, sets))
    : undefined;
}

/** Sets no flow leads to first, then those they lead to, and by name where flows say nothing */
function sortByFlows(sets: string[], flows: PromotionFlow[]) {
  const left = [...sets].sort(sortEnvironmentKeys);
  const sorted: string[] = [];
  while (left.length) {
    const ready = left.findIndex(
      (set) => !flows.some(({ from, to }) => to === set && left.includes(from)),
    );
    // In a loop, the one whose name comes first
    sorted.push(...left.splice(Math.max(0, ready), 1));
  }
  return sorted;
}

/** Sets a project keeps apart, in the order its promotion flows lead through them */
export function sortSetsByFlows(
  projectConfig: { promotionFlows?: PromotionFlow[] },
  sets: string[],
): string[] | undefined {
  const flows = getFlowsBetween(projectConfig.promotionFlows, sets);
  return flows.length ? sortByFlows(sets, flows) : undefined;
}

type Definition = Record<string, unknown>;

/** One definition as each environment has it */
export interface DefinitionVersions {
  /** The project's environments, in order */
  environments: string[];
  /** The environment whose definition is shown: the last one that has it */
  shown: string;
  /** For each environment, 0 without the definition, and the same number for the same one */
  versions: number[];
  /** What each environment has, without what it says for that environment alone */
  definitions: Record<string, Definition>;
}

/** The same text for definitions that say the same, in whatever order they say it */
function toCanonicalText(value: unknown): string {
  return JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item as Definition).sort(([left], [right]) => (left < right ? -1 : 1)),
        )
      : item,
  );
}

/** Whether every environment has the definition, and the same one */
export function isSameEverywhere(versions: number[]) {
  return versions.every((version) => version === versions[0]);
}

/**
 * One definition from what each environment's set has. What a definition says by environment, such
 * as a feature's rules, comes from every set, and the rest from the last environment that has it,
 * which is what users get.
 */
export function mergeDefinition<T>(
  type: CatalogEntityType,
  lanes: string[],
  byLane: Array<T | undefined>,
): { definition: T; versions: DefinitionVersions } {
  const fields = ENVIRONMENT_FIELDS[type] || [];
  const numbers = new Map<string, number>();
  const definitions: Record<string, Definition> = {};
  const byEnvironment: Record<string, Definition> = {};
  let shown = "";

  const versions = lanes.map((lane, index) => {
    const authored = byLane[index] as Definition | undefined;
    if (!authored) return 0;
    shown = lane;
    const definition = { ...authored };
    for (const field of fields) {
      if (definition[field] !== undefined) {
        (byEnvironment[field] = byEnvironment[field] || {})[lane] = definition[field];
      }
      delete definition[field];
    }
    definitions[lane] = definition;
    const text = toCanonicalText(definition);
    if (!numbers.has(text)) numbers.set(text, numbers.size + 1);
    return numbers.get(text)!;
  });

  return {
    definition: { ...definitions[shown], ...byEnvironment } as unknown as T,
    versions: { environments: lanes, shown, versions, definitions },
  };
}

/**
 * What promotions would do to a definition, for its summary: the environments whose definition is
 * on its way to the last one, and those with a change of their own that a promotion would undo.
 * `versions` comes back with -1 for an environment it was taken out of. Without a preview of the
 * promotions, or where it cannot tell the two apart, the definition is only known to differ.
 */
export function readPromotions(
  type: CatalogEntityType,
  { environments, versions }: Pick<DefinitionVersions, "environments" | "versions">,
  promotions: EntityPromotion[] | undefined,
): Pick<EntitySummary, "underway" | "undone" | "unsure"> & { versions: number[] } {
  if (!promotions) return { versions, unsure: !isSameEverywhere(versions) || undefined };
  const fields = ENVIRONMENT_FIELDS[type] || [];
  const undoes = (environment: string, isWhole?: boolean) =>
    promotions.some(
      ({ to, changes }) =>
        to === environment &&
        changes.some((change) => change.undoes && (!isWhole || change.path.length === 0)),
    );
  // Rollouts are never the same everywhere, so only what a definition says besides is on its way
  const shared = promotions.map(({ from, changes }) => ({
    from,
    changes: changes.filter(({ path }) => !fields.includes(path[0])),
  }));
  const last = versions[versions.length - 1];
  const moving = new Set(
    shared
      .filter(({ changes }) => changes.some((change) => change.undoes === false))
      .map(({ from }) => versions[environments.indexOf(from)])
      .filter((version) => version > 0 && version !== last),
  );
  // Every environment it has come to, also where the promotion that goes on leads past one
  const names = environments.filter((_, position) => moving.has(versions[position]));
  const undone = environments.filter((environment) => undoes(environment));
  const isUnsure =
    names.length === 0 &&
    undone.length === 0 &&
    shared.some(({ changes }) => changes.some((change) => change.undoes === undefined));

  return {
    versions: versions.map((version, position) =>
      version === 0 && undoes(environments[position], true) ? -1 : version,
    ),
    underway: names.length ? names : undefined,
    undone: undone.length ? undone : undefined,
    unsure: isUnsure || undefined,
  };
}
