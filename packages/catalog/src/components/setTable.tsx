import { Link } from "react-router-dom";

import { formatFullTimestamp, formatRelative } from "../dates";
import { encodeRouteSegment } from "../entityTypes";
import { ROLLOUT_STATES, type RolloutState } from "../rolloutState";
import type { CatalogManifest, SetOverview } from "../types";
import { RolloutSample } from "./rolloutMap";

const LABELS = Object.fromEntries(
  ROLLOUT_STATES.map(({ state, label }) => [state, label.charAt(0).toLowerCase() + label.slice(1)]),
) as Record<RolloutState, string>;

const getTotal = (rollouts: SetOverview["rollouts"]) =>
  ROLLOUT_STATES.reduce((total, { state }) => total + rollouts[state], 0);

/** Every state of a set's features as one bar, each as wide as its share of them */
function RolloutBar(props: { rollouts: SetOverview["rollouts"] }) {
  const shown = ROLLOUT_STATES.filter(({ state }) => props.rollouts[state] > 0);
  const label = shown.map(({ state }) => `${props.rollouts[state]} ${LABELS[state]}`).join(", ");

  return (
    <span role="img" aria-label={label} title={label} className="flex h-3 w-full gap-[2px]">
      {shown.map(({ state }) => (
        <span
          key={state}
          className="relative min-w-1 basis-0"
          style={{ flexGrow: props.rollouts[state] }}
        >
          <RolloutSample state={state} />
        </span>
      ))}
    </span>
  );
}

/**
 * The project's sets, for one that keeps them apart: how far each is rolled out where its
 * features end up, how many it has, and when it last changed. A row leads to its set.
 */
export function SetTable(props: { manifest: CatalogManifest }) {
  const { setKeys, setOverviews = {}, counts } = props.manifest;
  const totals = ROLLOUT_STATES.map(({ state }) => ({
    state,
    count: setKeys.reduce((sum, key) => sum + (setOverviews[key]?.rollouts[state] || 0), 0),
  })).filter(({ count }) => count > 0);

  return (
    <div className="card @container overflow-hidden">
      {totals.length > 0 && (
        <ul className="flex flex-wrap gap-x-5 gap-y-1.5 border-b border-border px-4 py-3">
          {totals.map(({ state, count }) => (
            <li key={state} className="flex items-center gap-2 text-[13px] leading-5 text-muted">
              <span className="relative h-3 w-3">
                <RolloutSample state={state} />
              </span>
              <span>
                <span className="font-medium tabular-nums text-text">{count}</span> {LABELS[state]}
              </span>
            </li>
          ))}
        </ul>
      )}
      <ul className="divide-y divide-border">
        {setKeys.map((key) => {
          const overview = setOverviews[key];
          const changed = overview?.lastModified;
          const features = counts[key]?.feature || 0;
          return (
            <li
              key={key}
              className="relative grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-2 px-4 py-3 text-[13px] leading-5 transition-colors hover:bg-raised @2xl:grid-cols-[minmax(0,1fr)_minmax(0,2.5fr)_6rem_5rem]"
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
                  <RolloutBar rollouts={overview.rollouts} />
                )}
              </span>
              <span className="text-right tabular-nums text-muted">
                {features} {features === 1 ? "feature" : "features"}
              </span>
              <span className="hidden text-right text-xs tabular-nums text-faint @2xl:block">
                {changed && (
                  <time
                    dateTime={changed.timestamp}
                    title={`${formatFullTimestamp(changed.timestamp)} by ${changed.author}`}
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
