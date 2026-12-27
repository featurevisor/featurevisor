import * as React from "react";
import { Link } from "react-router-dom";

import { getEntityRoute } from "../entityTypes";
import {
  describeDifference,
  describePresence,
  joinWords,
  type VersionedEntity,
} from "../environmentSets";
import type { EntitySummary } from "../types";
import { KindIcon } from "./icons";
import { EntityKey, OverviewSection } from "./ui";

/** Rows before the rest wait behind a button */
const UNDERWAY_LIMIT = 6;

/** Environments the track has room to name, those nearest production */
const ENVIRONMENT_LIMIT = 4;

/** What a row says beside its key, for who reads rather than looks */
export function describeMovement(entity: EntitySummary, environments: string[]) {
  const { versions = [], underway = [] } = entity;
  if (underway.length > 0 && versions[versions.length - 1] === 0) {
    return `New in ${joinWords(environments.filter((_, position) => versions[position] > 0))}`;
  }
  const text = describeDifference(entity, environments) || describePresence(versions, environments);
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "";
}

type Stop = "moving" | "behind" | "arrived" | "empty";

/**
 * How far a change has come, for each environment: `moving` where it has the newest definition,
 * which is still to reach the last one, `behind` where it has another, `arrived` where it has what
 * the last one has, and `empty` where it has none.
 */
export function getStops(
  { versions = [], underway = [] }: Pick<EntitySummary, "versions" | "underway">,
  environments: string[],
): Stop[] {
  const last = versions[versions.length - 1];
  const newest = versions[environments.indexOf(underway[0])];
  return versions.map((version) =>
    version <= 0
      ? "empty"
      : version === last
        ? "arrived"
        : version === newest
          ? "moving"
          : "behind",
  );
}

const STOP_CLASSES: Record<Stop, string> = {
  moving: "bg-accent",
  // Mixed rather than see-through, since the line runs behind it
  behind: "bg-[color-mix(in_oklab,var(--mv-color-accent)_50%,var(--mv-color-elevated))]",
  arrived: "bg-slate-400",
  empty: "border border-edge bg-elevated",
};

/**
 * How far a change has come, as a stop for each environment. The line and its stops are lit as
 * far as the newest definition has travelled, a dim stop has another one, a grey one has what the
 * last environment has, and an empty one has none.
 */
export function PromotionTrack(props: { stops: Stop[]; label: string }) {
  const { stops } = props;
  const step = 100 / stops.length;

  return (
    <span role="img" aria-label={props.label} data-tip={props.label} className="relative block h-5">
      <span
        aria-hidden="true"
        className="absolute top-1/2 h-px -translate-y-1/2 bg-edge"
        style={{ left: "5px", right: `calc(${step}% - 5px)` }}
      />
      {stops.map((stop, position) => (
        <React.Fragment key={position}>
          {stop === "moving" && stops[position - 1] === "moving" && (
            <span
              aria-hidden="true"
              className="absolute top-1/2 h-0.5 -translate-y-1/2 bg-accent"
              style={{ left: `calc(${(position - 1) * step}% + 5px)`, width: `${step}%` }}
            />
          )}
          <span
            aria-hidden="true"
            className={`absolute top-1/2 h-2.5 w-2.5 -translate-y-1/2 rounded-full ring-4 ring-elevated transition-shadow group-hover/row:ring-raised ${STOP_CLASSES[stop]}`}
            style={{ left: `${position * step}%` }}
          />
        </React.Fragment>
      ))}
    </span>
  );
}

/**
 * Definitions that are not the same in every environment, each with how far it has come. Rollouts
 * always differ from one environment to the next, so only what a definition says besides counts.
 */
export function UnderwaySection(props: {
  title: string;
  items: VersionedEntity[];
  environments: string[];
  setKey?: string;
}) {
  const [all, setAll] = React.useState(false);
  const { items, environments } = props;
  const shown = environments.slice(-ENVIRONMENT_LIMIT);
  const skipped = environments.length - shown.length;
  const rows = all ? items : items.slice(0, UNDERWAY_LIMIT);
  if (items.length === 0) return null;

  return (
    <OverviewSection
      title={props.title}
      action={
        items.length > UNDERWAY_LIMIT && (
          <button
            type="button"
            aria-expanded={all}
            onClick={() => setAll(!all)}
            className="shrink-0 cursor-pointer rounded text-ui text-primary outline-none hover:underline hover:underline-offset-4 focus-visible:ring-2 focus-visible:ring-accent"
          >
            {all ? "Show fewer" : `All ${items.length}`}
          </button>
        )
      }
    >
      <div className="card @container overflow-hidden">
        <table className="w-full table-fixed text-left text-ui leading-5">
          <thead className="hidden @lg:table-header-group">
            <tr className="caption border-b border-border">
              <th scope="col" className="px-4 py-2">
                Definition
              </th>
              <th scope="col" className="w-[48%] py-2 pr-4">
                <span className="flex">
                  {shown.map((environment) => (
                    <span key={environment} translate="no" className="min-w-0 flex-1 truncate pr-2">
                      {environment}
                    </span>
                  ))}
                </span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((item) => {
              const label = describeMovement(item.entity, environments);
              return (
                <tr
                  key={`${item.type}:${item.entity.key}`}
                  className="group/row relative transition-colors hover:bg-raised"
                >
                  <td className="px-4 py-2.5">
                    <Link
                      to={getEntityRoute(item.type, item.entity.key, props.setKey)}
                      className="flex min-w-0 gap-2.5 font-mono text-text outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-accent"
                    >
                      <KindIcon kind={item.type} className="mt-0.5 h-4 w-4 text-faint" />
                      <span className="min-w-0">
                        <EntityKey value={item.entity.key} />
                      </span>
                    </Link>
                    <span className="block truncate pl-6.5 text-xs leading-5 text-muted">
                      {label}
                    </span>
                  </td>
                  <td className="hidden py-2.5 pr-4 @lg:table-cell">
                    <PromotionTrack
                      stops={getStops(item.entity, environments).slice(skipped)}
                      label={label}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </OverviewSection>
  );
}
