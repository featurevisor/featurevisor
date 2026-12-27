import { orderEnvironments } from "./environmentOrder";
import type { CatalogIndex, EntitySummary, Rollout, SetOverview } from "./types";

/**
 * What a rollout comes to for a reader, which is what lists filter by and the overview counts:
 * all users, a share of them or of those a rule matches, all of those a rule matches, or none.
 */
export type RolloutState = "everyone" | "partial" | "some" | "off";

export const NO_ROLLOUT: Rollout = [0, 0];

export function getRolloutState([everyone, highest]: Rollout): RolloutState {
  if (highest === 0) return "off";
  if (everyone >= 100) return "everyone";
  return (everyone || highest) < 100 ? "partial" : "some";
}

export const ROLLOUT_STATES: Array<{ state: RolloutState; label: string }> = [
  { state: "everyone", label: "On for everyone" },
  { state: "partial", label: "Rolling out" },
  { state: "some", label: "On for some users" },
  { state: "off", label: "Off" },
];

export { orderEnvironments };

/** A feature's rollout in one of the project's environments, or in a project without any */
export function getRollout(
  feature: EntitySummary,
  environments: string[] | undefined,
  environment: string | undefined,
): Rollout {
  const position = environment ? (environments || []).indexOf(environment) : 0;
  return feature.rollouts?.[position] || NO_ROLLOUT;
}

/** How many features are in each state. Archived ones are over, and are in none. */
export function countRolloutStates(
  features: EntitySummary[],
  environments: string[] | undefined,
  environment: string | undefined,
) {
  const counts: SetOverview["rollouts"] = { everyone: 0, partial: 0, some: 0, off: 0 };
  for (const feature of features) {
    if (!feature.archived)
      counts[getRolloutState(getRollout(feature, environments, environment))] += 1;
  }
  return counts;
}

/** Up to this many features are a table on the overview, which says all that a page of them would */
const TABLE_LIMIT = 8;

/** The features a rollout is about, and whether they are too many for the overview's table */
export function getRolloutFeatures(index: CatalogIndex) {
  const features = (index.entities.feature || []).filter((feature) => !feature.archived);
  return { features, isTable: features.length <= TABLE_LIMIT };
}

/** The same from a count alone, for before the index is here */
export function hasRolloutsPage(features: number) {
  return features > TABLE_LIMIT;
}

/** The list filter that finds features in a state, as `rollout:production=partial` */
export function rolloutToken(state: RolloutState, environment?: string) {
  return `rollout:${environment ? `${environment}=` : ""}${state}`;
}

/**
 * The search that lists the features a count of a state stands for. An archived feature is off as
 * well, so it is left out where there are any.
 */
export function rolloutSearch(
  state: RolloutState,
  environment: string | undefined,
  index: CatalogIndex,
) {
  const token = rolloutToken(state, environment);
  const hasArchived = state === "off" && index.entities.feature?.some((item) => item.archived);
  return hasArchived ? `${token} archived:false` : token;
}

export function matchesRolloutFilter(
  feature: EntitySummary,
  value: string,
  environments: string[] | undefined,
) {
  if (!feature.rollouts) return false;
  const end = value.lastIndexOf("=");
  const state = value.slice(end + 1);
  const environment =
    end === -1
      ? orderEnvironments(environments).pop()
      : (environments || []).find((item) => item.toLowerCase() === value.slice(0, end));
  // An environment the project does not have finds nothing, as `in:` does
  if (end !== -1 && !environment) return false;
  return getRolloutState(getRollout(feature, environments, environment)) === state;
}
