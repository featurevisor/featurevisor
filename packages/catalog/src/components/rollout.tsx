import { getAbsence, type Absence } from "../environmentSets";
import { getRollout } from "../rolloutState";
import type { EntitySummary, Rollout } from "../types";
import { KindIcon } from "./icons";

/**
 * How far a feature is rolled out, as twenty ticks. A tick is one in twenty users, everywhere,
 * so ticks always stand for people and any two rollouts compare at a glance. Whatever is not a
 * share of people, such as passed tests or a datafile's size, is a plain bar.
 */
export const TICKS = 20;

/**
 * Ticks lit for a percentage. Any rollout above none lights one, and only everyone lights all, so
 * 1% never looks off and 99% never looks done. The number beside them says the rest.
 */
export function countTicks(percentage: number) {
  if (!(percentage > 0)) return 0;
  if (percentage >= 100) return TICKS;
  return Math.min(TICKS - 1, Math.max(1, Math.round((percentage / 100) * TICKS)));
}

const SIZES = {
  /** In a table's row */
  sm: "h-2.5 [--tick:2px] [--tick-gap:2px]",
  /** Beside a rule */
  md: "h-3 [--tick:3px] [--tick-gap:2px]",
  /** On its own, as the point of the page */
  lg: "h-5 [--tick:5px] [--tick-gap:3px]",
};

/**
 * The ticks alone, always beside words or a number that say the same. The lighter ones after
 * the lit ones are what narrower rules reach beyond everyone's share.
 */
export function Ticks(props: {
  everyone: number;
  highest?: number;
  size?: keyof typeof SIZES;
  /** Light up one after another when they first appear, on a page about one feature */
  animate?: boolean;
  className?: string;
}) {
  const lit = countTicks(props.everyone);
  const reached = countTicks(props.highest ?? props.everyone);
  const width = (ticks: number) => `calc(var(--tick-step) * ${ticks})`;

  return (
    <span
      aria-hidden="true"
      className={`ticks relative block shrink-0 bg-slate-200 ${SIZES[props.size || "sm"]} ${props.className || ""}`}
    >
      <span className={`absolute inset-0 ${props.animate ? "ticks-light" : ""}`}>
        {reached > lit && (
          <span
            className="absolute inset-y-0 left-0 bg-accent/40"
            style={{ width: width(reached) }}
          />
        )}
        {lit > 0 && (
          <span className="absolute inset-y-0 left-0 bg-accent" style={{ width: width(lit) }} />
        )}
      </span>
    </span>
  );
}

/** A percentage without noise: 12.5%, and never 33.333333% */
export function formatPercentage(value: number) {
  return `${Math.round(value * 100) / 100}%`;
}

/**
 * What a rollout comes to, beside its ticks: everyone's share, or, where only users matching a
 * rule can get the feature, the largest share of those, marked with the segment's icon.
 */
export function RolloutValue(props: { rollout: Rollout; className?: string }) {
  const [everyone, highest] = props.rollout;
  const some = everyone === 0 && highest > 0;
  return (
    <span
      className={`inline-flex items-center gap-1 tabular-nums ${highest === 0 ? "text-faint" : some ? "text-muted" : "text-text"} ${props.className || ""}`}
    >
      {highest === 0 ? "Off" : formatPercentage(everyone || highest)}
      {some && <KindIcon kind="segment" className="h-3 w-3 text-faint" />}
    </span>
  );
}

/** The same in a sentence, for a tooltip and for who cannot see the ticks */
export function describeRollout([everyone, highest]: Rollout, environment?: string) {
  const where = environment ? ` in ${environment}` : "";
  if (highest === 0) return `Off for everyone${where}`;
  if (everyone === 0) return `${formatPercentage(highest)} of users matching its rules${where}`;
  if (everyone === highest) {
    return `${everyone === 100 ? "On for everyone" : `${formatPercentage(everyone)} of everyone`}${where}`;
  }
  return `${formatPercentage(everyone)} of everyone${where}, up to ${formatPercentage(highest)} for users matching a rule`;
}

/** A feature's rollout in one environment, or that the environment does not have the feature */
export function describeFeatureRollout(
  feature: EntitySummary,
  environments: string[] | undefined,
  environment: string | undefined,
) {
  const absence = getAbsence(feature.versions, environments, environment);
  if (absence === "removed") return `Removed from ${environment}`;
  return absence
    ? `Not in ${environment}${absence === "yet" ? " yet" : ""}`
    : describeRollout(getRollout(feature, environments, environment), environment);
}

/** In place of ticks where an environment does not have the feature, which is not the same as off */
export function NoRollout(props: { absence: Absence; className?: string }) {
  return (
    <span className={`text-faint ${props.className || ""}`}>{ABSENCE_LABELS[props.absence]}</span>
  );
}

const ABSENCE_LABELS: Record<Absence, string> = {
  yet: "Not yet",
  gone: "Not there",
  removed: "Removed",
};

/** One environment's rollout in a row: its ticks, then what they come to */
export function RolloutCell(props: { rollout: Rollout; environment?: string }) {
  const [everyone, highest] = props.rollout;
  const label = describeRollout(props.rollout, props.environment);
  return (
    <span
      role="img"
      aria-label={label}
      data-tip={label}
      className="inline-flex items-center gap-2 leading-5"
    >
      <Ticks everyone={everyone} highest={highest} />
      {/* Half a pixel down, onto the line of the row's larger text */}
      <RolloutValue rollout={props.rollout} className="pt-px text-xs" />
    </span>
  );
}
