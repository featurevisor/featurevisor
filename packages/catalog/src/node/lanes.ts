import type { CatalogEntityType } from "../types";
import {
  compareEnvironmentGroups,
  isEnvironmentName,
  orderEnvironments,
} from "../environmentOrder";
import { ENVIRONMENT_FIELDS } from "../environmentSets";

interface PromotionFlow {
  from: string;
  to: string;
}

/** The flows as one line through every set, or undefined when they are anything else */
function followFlows(sets: string[], flows: PromotionFlow[]) {
  const next = new Map<string, string>();
  const targets = new Set<string>();
  for (const { from, to } of flows) {
    // A second way out of a set, or into one, is a branch
    if ((next.has(from) && next.get(from) !== to) || (targets.has(to) && next.get(from) !== to)) {
      return undefined;
    }
    next.set(from, to);
    targets.add(to);
  }
  const line = sets.filter((set) => next.has(set) && !targets.has(set)).slice(0, 1);
  while (line.length && line.length <= sets.length) {
    const following = next.get(line[line.length - 1]);
    if (following === undefined) break;
    line.push(following);
  }
  return line.length === sets.length && sets.every((set) => line.includes(set)) ? line : undefined;
}

/** Whether flows join every set to every other, whichever way they point */
function areConnected(sets: string[], flows: PromotionFlow[]) {
  const reached = new Set(sets.slice(0, 1));
  let size = 0;
  while (reached.size !== size) {
    size = reached.size;
    for (const { from, to } of flows) {
      if (reached.has(from)) reached.add(to);
      if (reached.has(to)) reached.add(from);
    }
  }
  return sets.every((set) => reached.has(set));
}

/**
 * The project's sets in the order a change moves through them, when they stand for environments,
 * and undefined when they are projects of their own, such as a storefront and an admin tool.
 *
 * Promotion flows that form one line through every set say so, whatever the sets are called.
 * Flows that branch or lead back, such as a hotfix from production to staging, and a project
 * without any flows, only do when every set has the name of an environment. Sets with environments
 * inside them never stand for environments themselves.
 */
export function getReleaseLanes(
  projectConfig: { environments?: unknown; promotionFlows?: PromotionFlow[] },
  sets: string[],
): string[] | undefined {
  if (sets.length < 2 || Array.isArray(projectConfig.environments)) return undefined;
  const flows = (projectConfig.promotionFlows || []).filter(
    ({ from, to }) => from !== to && sets.includes(from) && sets.includes(to),
  );
  const line = followFlows(sets, flows);
  if (line) return line;
  if (!sets.every(isEnvironmentName)) return undefined;
  if (flows.length && !areConnected(sets, flows)) return undefined;
  return orderEnvironments(sortByFlows(sets, flows));
}

/** Sets no flow leads to first, then those they lead to, and by name where flows say nothing */
function sortByFlows(sets: string[], flows: PromotionFlow[]) {
  const left = [...sets].sort((a, b) => compareEnvironmentGroups(a, b) || a.localeCompare(b));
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
  const flows = (projectConfig.promotionFlows || []).filter(
    ({ from, to }) => from !== to && sets.includes(from) && sets.includes(to),
  );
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
