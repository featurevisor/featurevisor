import { sortEnvironmentKeys } from "./environmentOrder";
import type { EntitySummary, Rollout } from "./types";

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

/** The project's environments as a change travels through them, which ends at production */
export function orderEnvironments(environments: string[] | undefined) {
  return [...(environments || [])].sort(sortEnvironmentKeys);
}

/** A feature's rollout in one of the project's environments, or in a project without any */
export function getRollout(
  feature: EntitySummary,
  environments: string[] | undefined,
  environment: string | undefined,
): Rollout {
  const position = environment ? (environments || []).indexOf(environment) : 0;
  return feature.rollouts?.[position] || NO_ROLLOUT;
}

/** The list filter that finds features in a state, as `rollout:production=partial` */
export function rolloutToken(state: RolloutState, environment?: string) {
  return `rollout:${environment ? `${environment}=` : ""}${state}`;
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
