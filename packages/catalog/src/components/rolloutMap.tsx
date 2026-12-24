import * as React from "react";
import { Link } from "react-router-dom";

import { getEntityRoute } from "../entityTypes";
import { getRollout, getRolloutState, orderEnvironments, type RolloutState } from "../rolloutState";
import type { EntitySummary } from "../types";
import { MARK_CLASS, MarkField } from "./marks";
import { describeFeatureRollout } from "./rollout";
import { RolloutFill } from "./rolloutStates";

/** Past this many features the fills would drop frames, and a cell is too small to watch anyway */
const MOVING_LIMIT = 240;

interface Group {
  label?: string;
  features: EntitySummary[];
}

export type Grouping = "namespace" | "owner" | "none";

export const GROUPING_LABELS: Record<Grouping, string> = {
  namespace: "By namespace",
  owner: "By owner",
  none: "Ungrouped",
};

/** Groups with names of their own, largest first, then the features outside them all */
function groupFeatures(
  features: EntitySummary[],
  grouping: Grouping,
  namespaceCharacter?: string,
): Group[] {
  if (grouping === "none") return [{ features }];
  const groups = new Map<string, EntitySummary[]>();
  const outside: EntitySummary[] = [];
  for (const feature of features) {
    const end = namespaceCharacter ? feature.key.indexOf(namespaceCharacter) : -1;
    const name =
      grouping === "owner" ? feature.owners?.[0] : feature.key.slice(0, Math.max(0, end));
    if (!name) outside.push(feature);
    else if (groups.has(name)) groups.get(name)!.push(feature);
    else groups.set(name, [feature]);
  }
  return [
    ...[...groups]
      .map(([label, grouped]) => ({ label, features: grouped }))
      .sort((a, b) => b.features.length - a.features.length || a.label.localeCompare(b.label)),
    ...(outside.length ? [{ label: "others", features: outside }] : []),
  ];
}

/** Which ways of grouping say something: more than one group, and most features in one */
export function getGroupings(features: EntitySummary[], namespaceCharacter?: string): Grouping[] {
  const useful = (grouping: Grouping) => {
    const groups = groupFeatures(features, grouping, namespaceCharacter);
    const outside = groups.find((group) => group.label === "others")?.features.length || 0;
    return groups.length > 2 && outside < features.length / 2;
  };
  return [...(["namespace", "owner"] as const).filter(useful), "none"];
}

/** The largest at which the whole picture still fits on a screen, or close to it */
function cellSize(count: number) {
  if (count > 600) return "h-3 w-3";
  if (count > MOVING_LIMIT) return "h-4 w-4";
  return count > 80 ? "h-5.5 w-5.5" : "h-7 w-7";
}

/**
 * Every feature as a cell filled by how far it is rolled out, in one environment at a time. A
 * whole project fits in one picture, and each cell leads to its feature.
 */
export function RolloutMap(props: {
  features: EntitySummary[];
  environments?: string[];
  /** The one shown */
  environment?: string;
  grouping: Grouping;
  namespaceCharacter?: string;
  setKey?: string;
  /** The state to pick out of the picture */
  picked?: RolloutState;
}) {
  const { features, environments, environment, grouping, namespaceCharacter, picked } = props;
  // In the order of where rollouts end, whichever environment is shown. A feature keeps its place,
  // so going from one environment to another shows what differs rather than another picture.
  const groups = React.useMemo(() => {
    const last = orderEnvironments(environments).pop();
    const reach = (feature: EntitySummary) => {
      const [everyone, highest] = getRollout(feature, environments, last);
      return everyone * 1000 + highest;
    };
    return groupFeatures(features, grouping, namespaceCharacter).map((group) => ({
      ...group,
      features: [...group.features].sort(
        (a, b) => reach(b) - reach(a) || a.key.localeCompare(b.key),
      ),
    }));
  }, [features, grouping, namespaceCharacter, environments]);
  const size = cellSize(features.length);
  const named = groups.some((group) => group.label);

  return (
    <MarkField
      label={`Features by rollout${environment ? ` in ${environment}` : ""}`}
      className={
        named
          ? "grid grid-cols-[repeat(auto-fill,minmax(min(100%,14.5rem),1fr))] gap-x-8 gap-y-6"
          : undefined
      }
    >
      {groups.map((group) => (
        <div key={group.label || ""} className="min-w-0">
          {group.label && (
            <div className="mb-2 flex min-w-0 items-baseline gap-2 text-xs leading-4 text-muted">
              <span
                translate="no"
                className="min-w-0 truncate"
                data-tip={group.label}
                data-tip-cut=""
              >
                {group.label}
              </span>
              <span className="tabular-nums text-faint">{group.features.length}</span>
            </div>
          )}
          <div className="flex flex-wrap content-start gap-[3px]">
            {group.features.map((feature) => {
              const rollout = getRollout(feature, environments, environment);
              const reads = lowerFirst(describeFeatureRollout(feature, environments, environment));
              return (
                <Link
                  key={feature.key}
                  data-mark=""
                  data-tip={`${feature.key}: ${reads}`}
                  aria-label={`${feature.key}, ${reads}`}
                  tabIndex={-1}
                  to={getEntityRoute("feature", feature.key, props.setKey)}
                  className={`${MARK_CLASS} ${size} rounded-[2px] ${picked && picked !== getRolloutState(rollout) ? "opacity-20" : ""}`}
                >
                  <RolloutFill rollout={rollout} moves={features.length <= MOVING_LIMIT} />
                </Link>
              );
            })}
          </div>
        </div>
      ))}
    </MarkField>
  );
}

function lowerFirst(text: string) {
  return text.charAt(0).toLowerCase() + text.slice(1);
}
