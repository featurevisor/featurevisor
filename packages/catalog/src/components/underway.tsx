import * as React from "react";
import { Link } from "react-router-dom";

import { getEntityRoute } from "../entityTypes";
import { getDifferingEnvironments, joinWords, type Underway } from "../environmentSets";
import { KindIcon } from "./icons";
import { EntityKey, OverviewSection } from "./ui";

/** Rows before the rest wait behind a button */
const UNDERWAY_LIMIT = 6;

/** Environments the track has room to name, those nearest production */
const ENVIRONMENT_LIMIT = 4;

/** What a row says beside its key, for who reads rather than looks */
export function describeUnderway({ versions }: Underway, environments: string[]) {
  return versions[versions.length - 1] === 0
    ? `New in ${joinWords(environments.filter((_, position) => versions[position] > 0))}`
    : `Changed in ${joinWords(getDifferingEnvironments(versions, environments))}`;
}

/**
 * How far a change has come, as a stop for each environment. The line and its stops are lit as
 * far as the newest definition has travelled, a dim stop still has the one before it, and an
 * empty one has none.
 */
export function PromotionTrack(props: { versions: number[]; label: string }) {
  const { versions } = props;
  const last = versions[versions.length - 1];
  // What the first environment has is on its way, unless it is what the last one has already
  const newest = versions[0];
  const isLit = (version: number) => version > 0 && version === newest && version !== last;
  const step = 100 / versions.length;

  return (
    <span role="img" aria-label={props.label} title={props.label} className="relative block h-5">
      <span
        aria-hidden="true"
        className="absolute top-1/2 h-px -translate-y-1/2 bg-edge"
        style={{ left: "5px", right: `calc(${step}% - 5px)` }}
      />
      {versions.map((version, position) => (
        <React.Fragment key={position}>
          {position > 0 && isLit(version) && (
            <span
              aria-hidden="true"
              className="absolute top-1/2 h-0.5 -translate-y-1/2 bg-accent"
              style={{ left: `calc(${(position - 1) * step}% + 5px)`, width: `${step}%` }}
            />
          )}
          <span
            aria-hidden="true"
            className={`absolute top-1/2 h-2.5 w-2.5 -translate-y-1/2 rounded-full ring-4 ring-elevated transition-shadow group-hover/row:ring-raised ${
              isLit(version)
                ? "bg-accent"
                : version === 0
                  ? "border border-edge bg-elevated"
                  : version === last
                    ? "bg-slate-400"
                    : "bg-accent/50"
            }`}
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
  items: Underway[];
  environments: string[];
  setKey?: string;
}) {
  const [all, setAll] = React.useState(false);
  const { items, environments } = props;
  const shown = environments.slice(-ENVIRONMENT_LIMIT);
  const skipped = environments.length - shown.length;
  const last = environments[environments.length - 1];
  const rows = all ? items : items.slice(0, UNDERWAY_LIMIT);
  if (items.length === 0) return null;

  return (
    <OverviewSection
      title={`On the way to ${last}`}
      action={
        items.length > UNDERWAY_LIMIT && (
          <button
            type="button"
            aria-expanded={all}
            onClick={() => setAll(!all)}
            className="shrink-0 cursor-pointer rounded text-[13px] text-primary outline-none hover:underline hover:underline-offset-4 focus-visible:ring-2 focus-visible:ring-accent"
          >
            {all ? "Show fewer" : `All ${items.length}`}
          </button>
        )
      }
    >
      <div className="card @container overflow-hidden">
        <table className="w-full table-fixed text-left text-[13px] leading-5">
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
              const label = describeUnderway(item, environments);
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
                    <PromotionTrack versions={item.versions.slice(skipped)} label={label} />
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
