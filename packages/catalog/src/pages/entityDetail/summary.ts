import * as React from "react";

import { useSummaryLookup } from "../../components/dependencies";
import { useCatalog } from "../../context/CatalogContext";
import { withInheritedEntries, type InheritEnvironments } from "../../environmentInheritance";
import { encodeDeadline, getDeadlines } from "../../metadata";
import type { EntityDetail, EntitySummary, Rollout } from "../../types";
import { isEveryoneSelector } from "./shared";

export interface RuleRow {
  key?: string;
  conditions?: unknown;
  percentage?: number;
  variation?: unknown;
}

interface FeatureLike {
  archived?: boolean;
  conditions?: unknown;
  expose?: unknown;
  force?: unknown;
  rules?: unknown;
}

const NOBODY: Rollout = [0, 0];
const EVERYONE: Rollout = [100, 100];

/** The part of a field that is an environment's, or all of it where a project has none */
const getIn = (field: unknown, environment?: string) =>
  environment && field && typeof field === "object" && !Array.isArray(field)
    ? (field as Record<string, unknown>)[environment]
    : field;

export const isExposedIn = (feature: FeatureLike, environment?: string) =>
  feature.expose !== false && getIn(feature.expose, environment) !== false;

/**
 * Whether force entries switch a feature on or off for everyone, as a kill switch does, or
 * undefined where its rules decide. Only the first entry that matches counts.
 */
export function getForced(feature: FeatureLike, environment?: string): boolean | undefined {
  const force = getIn(feature.force, environment);
  return Array.isArray(force)
    ? force.find((entry) => isEveryoneSelector(entry?.conditions))?.enabled
    : undefined;
}

/** What rules give by themselves, whatever a feature requires besides */
export function readRules(rules: RuleRow[], isGated = false): Rollout {
  const highest = Math.max(0, ...rules.map((rule) => rule.percentage || 0));
  const last = rules.find((rule) => isEveryoneSelector(rule.conditions));
  return [isGated ? 0 : last?.percentage || 0, highest];
}

/**
 * How far a feature reaches in an environment as it is edited. The index knows what it requires
 * lets through, so its reading holds for as long as nothing it was made of has changed, and what
 * kept everyone out still does while the feature requires the same.
 */
export function getDraftedRollout(
  draft: FeatureLike,
  saved: FeatureLike,
  environment: string | undefined,
  known: Rollout | undefined,
): Rollout {
  const read = (feature: FeatureLike) => {
    const rules = getIn(feature.rules, environment);
    return {
      rules: (Array.isArray(rules) ? rules : []) as RuleRow[],
      isOut: feature.archived === true || !isExposedIn(feature, environment),
      forced: getForced(feature, environment),
      requires: JSON.stringify(feature.conditions),
    };
  };
  const now = read(draft);
  const before = read(saved);
  if (known && JSON.stringify(now) === JSON.stringify(before)) return known;
  if (now.isOut) return NOBODY;
  if (now.forced !== undefined) return now.forced ? EVERYONE : NOBODY;
  const isHeldBack =
    known?.[1] === 0 &&
    !before.isOut &&
    before.forced === undefined &&
    readRules(before.rules)[1] > 0;
  if (isHeldBack && now.requires === before.requires) return NOBODY;
  return readRules(now.rules, draft.conditions !== undefined);
}

/** What the index says of a definition, with what is unsaved of it */
export function getDraftedSummary(
  summary: EntitySummary,
  detail: Pick<EntityDetail, "type" | "entity" | "saved">,
  environments: string[] | undefined,
  inherit: InheritEnvironments | undefined,
): EntitySummary {
  const entity = detail.entity as FeatureLike & { metadata?: unknown };
  const drafted: EntitySummary = {
    ...summary,
    archived: entity.archived === true,
    deadlines: getDeadlines(entity.metadata).map(encodeDeadline),
  };
  if (detail.type !== "feature") return drafted;

  const draft = withInheritedEntries(entity, inherit);
  const saved = withInheritedEntries(detail.saved as FeatureLike, inherit);
  const places = environments?.length ? environments : [undefined];
  const rollouts = places.map((environment, index) =>
    getDraftedRollout(draft, saved, environment, summary.rollouts?.[index]),
  );
  const isOn = ([, highest]: Rollout) => highest > 0;
  const production = summary.environmentStatusEnvironment;
  return {
    ...drafted,
    rollouts,
    environmentStatus: !environments?.length
      ? isOn(rollouts[0])
        ? "enabled"
        : "disabled"
      : production === undefined
        ? undefined
        : isOn(rollouts[environments.indexOf(production)] || NOBODY)
          ? "production"
          : rollouts.some(isOn)
            ? "other"
            : "disabled",
  };
}

/** What a definition's page says of it as a whole, which while it is edited is of the draft */
export function useShownSummary(detail: EntityDetail, setKey?: string) {
  const { environments, inheritEnvironments } = useCatalog().manifest.projectConfig;
  const summary = useSummaryLookup(setKey)(detail);
  return React.useMemo(
    () =>
      summary && detail.saved
        ? getDraftedSummary(summary, detail, environments, inheritEnvironments)
        : summary,
    [summary, detail, environments, inheritEnvironments],
  );
}
