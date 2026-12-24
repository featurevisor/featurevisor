import { Link } from "react-router-dom";

import { ROLLOUT_STATES, type RolloutState } from "../rolloutState";
import type { Rollout, SetOverview } from "../types";

/** How a state looks wherever features are counted by it */
const SAMPLES: Record<RolloutState, Rollout> = {
  everyone: [100, 100],
  partial: [50, 50],
  some: [0, 100],
  off: [0, 0],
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

interface StatesProps {
  counts: Counts;
  /** The list of the features in a state */
  linkTo?: (state: RolloutState) => string;
  /** Picks a state out of what the counts are about, while it is hovered or has focus */
  onPick?: (state: RolloutState | undefined) => void;
}

/** How many features are in each state */
export function RolloutLegend(props: StatesProps & { className?: string }) {
  const { linkTo, onPick } = props;

  return (
    <ul
      className={`flex flex-wrap gap-x-5 gap-y-1.5 text-ui leading-5 text-muted ${props.className || ""}`}
      onMouseLeave={() => onPick?.(undefined)}
    >
      {getStates(props.counts).map(({ state, count, label }) => {
        const words = (
          <>
            <span className="relative h-3 w-3">
              <RolloutFill rollout={SAMPLES[state]} />
            </span>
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

/**
 * Every state as one bar, each as wide as its share of the features. Without a label it says
 * nothing to a screen reader, for beside a legend that does.
 */
export function RolloutBar(
  props: StatesProps & { label?: boolean; picked?: RolloutState; className?: string },
) {
  const { linkTo, onPick, picked } = props;
  const states = getStates(props.counts);
  const label = props.label
    ? states.map((item) => `${item.count} ${item.label}`).join(", ")
    : undefined;

  return (
    <span
      {...(label
        ? { role: "img", "aria-label": label, "data-tip": label }
        : { "aria-hidden": true })}
      className={`flex w-full gap-[2px] ${props.className || "h-3"}`}
      onMouseLeave={() => onPick?.(undefined)}
    >
      {states.map(({ state, count }) => {
        const part = {
          className: `relative min-w-1 basis-0 transition-opacity ${picked && picked !== state ? "opacity-25" : ""}`,
          style: { flexGrow: count },
          onMouseEnter: () => onPick?.(state),
          children: <RolloutFill rollout={SAMPLES[state]} />,
        };
        // The legend has the same links with words in them, so these are for a pointer alone
        return linkTo ? (
          <Link key={state} to={linkTo(state)} tabIndex={-1} {...part} />
        ) : (
          <span key={state} {...part} />
        );
      })}
    </span>
  );
}
