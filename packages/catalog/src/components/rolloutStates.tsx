import * as React from "react";
import { Link } from "react-router-dom";

import { ROLLOUT_STATES, type RolloutState } from "../rolloutState";
import type { Rollout, SetOverview } from "../types";

/** The square that stands for a state beside a map of them */
const SAMPLES: Record<RolloutState, Rollout> = {
  everyone: [100, 100],
  partial: [50, 50],
  some: [0, 100],
  off: [0, 0],
};

/** How a state looks in a bar. The fainter it is, the fewer people have what it counts. */
const BAR_FILLS: Record<RolloutState, string> = {
  everyone: "bg-accent",
  partial: "bg-accent/60",
  some: "bg-accent/30",
  off: "bg-slate-200",
};

const FILL_CLASS = "absolute inset-0";
const MOVE_CLASS = "transition-[clip-path] duration-300 ease-in-out";

/**
 * Everyone's share fills a cell from below, and what narrower rules reach shows fainter above it.
 * Both are always there and only uncovered, so that a cell fills and drains between environments.
 */
export function RolloutFill(props: { rollout: Rollout; moves?: boolean }) {
  const [everyone, highest] = props.rollout;
  // A sliver at least, so that a rollout of 1% is not an empty cell
  const uncover = (share: number) => ({
    clipPath: `inset(${share > 0 ? 100 - Math.max(12, share) : 100}% 0 0 0)`,
  });
  const fill = props.moves ? `${FILL_CLASS} ${MOVE_CLASS}` : FILL_CLASS;
  return (
    <span
      aria-hidden="true"
      className="absolute inset-0 overflow-hidden rounded-[2px] bg-slate-200"
    >
      <span className={`${fill} bg-accent/40`} style={uncover(highest)} />
      <span className={`${fill} bg-accent`} style={uncover(everyone)} />
    </span>
  );
}

type Counts = SetOverview["rollouts"];

/** The states that have features, each with how many and in the words of a sentence */
function getStates(counts: Counts) {
  return ROLLOUT_STATES.filter(({ state }) => counts[state] > 0).map(({ state, label }) => ({
    state,
    count: counts[state],
    label: label.charAt(0).toLowerCase() + label.slice(1),
  }));
}

/** How many features are in each state, beside the squares or the bars that it explains */
export function RolloutLegend(props: {
  counts: Counts;
  marks: "squares" | "bars";
  /** The list of the features in a state */
  linkTo?: (state: RolloutState) => string;
  /** Picks a state out of what the counts are about, while it is hovered or has focus */
  onPick?: (state: RolloutState | undefined) => void;
  className?: string;
}) {
  const { linkTo, onPick } = props;

  return (
    <ul
      className={`flex flex-wrap gap-x-5 gap-y-1.5 text-ui leading-5 text-muted ${props.className || ""}`}
      onMouseLeave={() => onPick?.(undefined)}
    >
      {getStates(props.counts).map(({ state, count, label }) => {
        const words = (
          <>
            {props.marks === "squares" ? (
              <span className="relative h-3 w-3">
                <RolloutFill rollout={SAMPLES[state]} />
              </span>
            ) : (
              <span aria-hidden="true" className={`h-3 w-3 rounded-[2px] ${BAR_FILLS[state]}`} />
            )}
            <span>
              <span className="font-medium tabular-nums text-text">{count}</span> {label}
            </span>
          </>
        );
        return (
          <li key={state} onMouseEnter={() => onPick?.(state)}>
            {linkTo ? (
              <Link
                to={linkTo(state)}
                onFocus={() => onPick?.(state)}
                onBlur={() => onPick?.(undefined)}
                className="flex items-center gap-2 rounded outline-none transition-colors hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
              >
                {words}
              </Link>
            ) : (
              <span className="flex items-center gap-2">{words}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** What a bar shows, in words */
export const describeRollouts = (counts: Counts) =>
  getStates(counts)
    .map(({ count, label }) => `${count} ${label}`)
    .join(", ");

/** Every state as one bar, each part as long as its share of the features */
export function RolloutBar(props: { counts: Counts }) {
  return (
    <span role="img" aria-label={describeRollouts(props.counts)} className="flex h-3 gap-[2px]">
      {getStates(props.counts).map(({ state, count }) => (
        <span
          key={state}
          className={`min-w-1 basis-0 rounded-[2px] ${BAR_FILLS[state]}`}
          style={{ flexGrow: count }}
        />
      ))}
    </span>
  );
}

/** What tells a state from the others, which its name alone may not */
const MEANINGS: Record<RolloutState, string> = {
  everyone: "every user gets them",
  partial: "a share of users gets them so far",
  some: "only users that a rule matches get them",
  off: "nobody gets them",
};

function describeShare(count: number, total: number) {
  const share = (count / total) * 100;
  if (share > 0 && share < 1) return "Under 1%";
  if (share > 99 && share < 100) return "Over 99%";
  return `${Math.round(share)}%`;
}

/** A part this much shorter than the room it has fills it, as so small a gap looks like a mistake */
const GAP_LIMIT = 16;

/**
 * The same bar for a page with room for it, where each part has its number and its words below,
 * so there is no legend to match it with. A part starts where its words do. Words may need more
 * room than a few features would, so every part is drawn to the scale of the tightest one, and a
 * short one shows the rail behind it rather than looking longer than it is.
 */
export function RolloutShares(props: { counts: Counts; linkTo: (state: RolloutState) => string }) {
  const states = getStates(props.counts);
  const total = states.reduce((sum, { count }) => sum + count, 0);
  const ref = React.useRef<HTMLUListElement | null>(null);

  React.useLayoutEffect(() => {
    const list = ref.current;
    if (!list) return;
    const measure = () => {
      const parts = [...list.children].map((item) => ({
        item: item as HTMLElement,
        room: item.getBoundingClientRect().width,
        count: Number((item as HTMLElement).dataset.count),
      }));
      const scale = Math.min(...parts.map(({ room, count }) => room / count));
      for (const { item, room, count } of parts) {
        const length = scale * count;
        item.style.setProperty("--length", room - length < GAP_LIMIT ? "100%" : `${length}px`);
      }
    };
    measure();
    // The words change their width too, when their font arrives
    const observer = new ResizeObserver(measure);
    for (const item of list.children) observer.observe(item);
    return () => observer.disconnect();
  }, [props.counts]);

  return (
    <ul
      ref={ref}
      className="relative isolate flex before:absolute before:inset-x-0 before:top-0 before:-z-10 before:h-6 before:rounded-[3px] before:bg-slate-100/60"
    >
      {states.map(({ state, count, label }) => (
        <li
          key={state}
          data-count={count}
          className="min-w-max basis-0 [--gap:2px] last:[--gap:0px] [&:not(:last-child)>a>span]:pr-3"
          style={{ flexGrow: count }}
        >
          <Link
            to={props.linkTo(state)}
            data-mark=""
            data-tip={`${describeShare(count, total)} of features: ${MEANINGS[state]}`}
            className="group/share block outline-none"
          >
            {/* Out of the flow, or its length would keep the room from shrinking with the page. The
                parts are steps of one blue, so fading the others would make one look like another,
                and the one under the pointer grows instead. */}
            <span className="relative block h-6">
              <span
                className={`absolute inset-y-0 left-0 min-w-1 rounded-[3px] transition-[inset] duration-100 ease-out group-hover/share:-inset-y-[3px] group-focus-visible/share:z-10 group-focus-visible/share:ring-2 group-focus-visible/share:ring-accent group-focus-visible/share:ring-offset-2 group-focus-visible/share:ring-offset-slate-50 ${BAR_FILLS[state]}`}
                style={{ width: "calc(var(--length, 100%) - var(--gap))" }}
              />
            </span>
            <span className="mt-2.5 block text-base font-medium leading-6 tabular-nums text-text group-hover/share:text-primary group-focus-visible/share:text-primary">
              {count}
            </span>{" "}
            <span className="block text-ui leading-5 text-muted first-letter:uppercase group-hover/share:text-primary group-focus-visible/share:text-primary">
              {label.startsWith("on for ") ? (
                <>
                  <span className="hidden @md:inline">on for </span>
                  {label.slice("on for ".length)}
                </>
              ) : (
                label
              )}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
