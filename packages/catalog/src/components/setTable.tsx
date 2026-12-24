import { Link } from "react-router-dom";

import { formatFullTimestamp, formatRelative } from "../dates";
import { encodeRouteSegment } from "../entityTypes";
import { ROLLOUT_STATES } from "../rolloutState";
import type { CatalogManifest, SetOverview } from "../types";
import { describeRollouts, RolloutBar, RolloutLegend } from "./rolloutStates";

const getTotal = (rollouts: SetOverview["rollouts"]) =>
  ROLLOUT_STATES.reduce((total, { state }) => total + rollouts[state], 0);

/**
 * The project's sets, for one that keeps them apart: how far each is rolled out where its
 * features end up, how many it has, and when it last changed. A row leads to its set.
 */
export function SetTable(props: { manifest: CatalogManifest }) {
  const { setKeys, setOverviews = {}, counts } = props.manifest;
  const totals: SetOverview["rollouts"] = { everyone: 0, partial: 0, some: 0, off: 0 };
  for (const key of setKeys)
    for (const { state } of ROLLOUT_STATES)
      totals[state] += setOverviews[key]?.rollouts[state] || 0;

  return (
    <div className="card @container overflow-hidden">
      {getTotal(totals) > 0 && (
        <RolloutLegend marks="bars" counts={totals} className="border-b border-border px-4 py-3" />
      )}
      <ul className="divide-y divide-border">
        {setKeys.map((key) => {
          const overview = setOverviews[key];
          const changed = overview?.lastModified;
          const features = counts[key]?.feature || 0;
          return (
            <li
              key={key}
              // The link lies over the whole row, so what the bar says is told by the row
              data-tip={overview && describeRollouts(overview.rollouts)}
              className="relative grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-2 px-4 py-3 text-ui leading-5 transition-colors hover:bg-raised @2xl:grid-cols-[minmax(0,1fr)_minmax(0,2.5fr)_6rem_5rem]"
            >
              <Link
                to={`/sets/${encodeRouteSegment(key)}`}
                translate="no"
                className="min-w-0 truncate font-mono font-medium text-text outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-accent"
              >
                {key}
              </Link>
              <span className="col-span-2 row-start-2 min-w-0 @2xl:col-span-1 @2xl:col-start-2 @2xl:row-start-1">
                {overview && getTotal(overview.rollouts) > 0 && (
                  <RolloutBar counts={overview.rollouts} />
                )}
              </span>
              <span className="text-right tabular-nums text-muted">
                {features} {features === 1 ? "feature" : "features"}
              </span>
              <span className="hidden text-right text-xs tabular-nums text-faint @2xl:block">
                {changed && (
                  <time
                    dateTime={changed.timestamp}
                    data-tip={`${formatFullTimestamp(changed.timestamp)} by ${changed.author}`}
                  >
                    {formatRelative(changed.timestamp)}
                  </time>
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
