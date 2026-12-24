import * as React from "react";
import { Link } from "react-router-dom";

import type { ActivityDay } from "../types";
import { MarkField } from "./marks";

const DAY = 24 * 60 * 60 * 1000;

// Days of history are UTC days, so their names are written in UTC too
const formatters = {
  day: new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", timeZone: "UTC" }),
  dayAndYear: new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" }),
  month: new Intl.DateTimeFormat(undefined, { month: "short", timeZone: "UTC" }),
  monthAndYear: new Intl.DateTimeFormat(undefined, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }),
  year: new Intl.DateTimeFormat(undefined, { year: "numeric", timeZone: "UTC" }),
};

type Unit = "day" | "week" | "month";

/** A stretch of the history as one bar */
export interface ActivityPeriod {
  /** Its first and last day, as "2026-11-16" */
  from: string;
  to: string;
  commits: number;
  definitions: number;
  /** "16 to 22 Nov 2026" */
  label: string;
}

const parseDay = (day: string) => Date.parse(`${day}T00:00:00Z`);
const toDay = (time: number) => new Date(time).toISOString().slice(0, 10);

function startOf(time: number, unit: Unit) {
  if (unit === "day") return time;
  const date = new Date(time);
  if (unit === "month") return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  // Weeks start on Monday
  return time - ((date.getUTCDay() + 6) % 7) * DAY;
}

function next(time: number, unit: Unit) {
  if (unit === "day") return time + DAY;
  if (unit === "week") return time + 7 * DAY;
  const date = new Date(time);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
}

function describePeriod(from: number, to: number, unit: Unit) {
  if (unit === "month") return formatters.monthAndYear.format(from);
  if (unit === "day") return formatters.dayAndYear.format(from);
  return `${formatters.day.format(from)} to ${formatters.dayAndYear.format(to)}`;
}

/** A chosen period in words: a day, a whole month, or its first and last day */
export function describePeriodRange(period: { from: string; to: string }) {
  const from = parseDay(period.from);
  const to = parseDay(period.to);
  const unit: Unit =
    from === to
      ? "day"
      : from === startOf(from, "month") && to + DAY === next(from, "month")
        ? "month"
        : "week";
  return describePeriod(from, to, unit);
}

/**
 * The history in bars of a day, a week or a month, whichever draws it in no more than `limit`,
 * empty ones included, since a quiet stretch is part of the picture.
 */
export function getActivityPeriods(activity: ActivityDay[], limit: number, until?: string) {
  if (activity.length === 0) return { unit: "day" as Unit, periods: [] as ActivityPeriod[] };
  const first = parseDay(activity[0][0]);
  const latest = parseDay(activity[activity.length - 1][0]);
  // Up to the day the Catalog was made, so a project that went quiet looks quiet
  const today = until ? parseDay(until.slice(0, 10)) : NaN;
  const last = today > latest ? today : latest;
  const days = (last - first) / DAY + 1;
  const unit: Unit = days <= limit ? "day" : days <= limit * 7 - 7 ? "week" : "month";

  const periods: ActivityPeriod[] = [];
  // A short history keeps its bars as thin as a long one's, with the quiet days before it
  const spare = unit === "day" ? Math.max(0, Math.min(limit, 28) - days) : 0;
  let position = 0;
  for (let time = startOf(first - spare * DAY, unit); time <= last; time = next(time, unit)) {
    const end = next(time, unit) - DAY;
    const period: ActivityPeriod = {
      from: toDay(time),
      to: toDay(end),
      commits: 0,
      definitions: 0,
      label: describePeriod(time, end, unit),
    };
    while (position < activity.length && activity[position][0] <= period.to) {
      period.commits += activity[position][1];
      period.definitions += activity[position][2];
      position++;
    }
    periods.push(period);
  }
  return { unit, periods };
}

/** Where the axis says a date: the first bar of a month, or of a year when bars are months */
function getAxisLabels(periods: ActivityPeriod[], unit: Unit) {
  const labels: Array<{ index: number; text: string }> = [];
  let previous: string | undefined;
  periods.forEach((period, index) => {
    // A week belongs to the month it ends in
    const day = unit === "week" ? period.to : period.from;
    const mark = unit === "month" ? day.slice(0, 4) : day.slice(0, 7);
    if (mark !== previous) {
      const time = parseDay(day);
      const january = day.slice(5, 7) === "01";
      labels.push({
        index,
        text:
          unit === "month" || january
            ? formatters.year.format(time)
            : formatters.month.format(time),
      });
    }
    previous = mark;
  });
  // The first one may open with a stretch too short for its name, which the next would run into
  return labels.filter(
    (label, index) =>
      !labels[index + 1] || (labels[index + 1].index - label.index) / periods.length > 0.055,
  );
}

/** The least a bar as tall as the whole chart stands for */
const LOWEST_SCALE = 4;

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

export function describeActivity(period: ActivityPeriod) {
  return `${period.label}: ${
    period.commits
      ? `${plural(period.commits, "commit")}, ${plural(period.definitions, "definition")} changed`
      : "no commits"
  }`;
}

/**
 * Commits over the whole life of a project. A bar with commits is a link to them, and the one
 * chosen keeps its colour while the others step back.
 */
export function ActivityChart(props: {
  activity: ActivityDay[];
  /** When the history was read, as a timestamp */
  until?: string;
  /** Most bars to draw, so each stays wide enough to point at */
  limit: number;
  /** Where a bar leads */
  hrefOf: (period: ActivityPeriod) => string;
  /** The chosen period, as its first and last day */
  selected?: { from: string; to: string };
  /** How tall the bars can get, in pixels */
  height?: number;
}) {
  const { unit, periods } = React.useMemo(
    () => getActivityPeriods(props.activity, props.limit, props.until),
    [props.activity, props.limit, props.until],
  );
  if (periods.length === 0) return null;
  // A single commit stays a small bar where none has more, in a chart no taller than that needs
  const most = Math.max(1, ...periods.map((period) => period.commits));
  const height = Math.round((props.height || 100) * Math.min(1, most / LOWEST_SCALE));
  const { selected } = props;
  const isSelected = (period: ActivityPeriod) =>
    !selected || (period.from <= selected.to && period.to >= selected.from);

  return (
    <div>
      <div className="relative">
        {/* One line at the top says how tall a bar can get, which is all the scale a glance needs */}
        <span
          aria-hidden="true"
          className="absolute inset-x-0 top-0 flex -translate-y-1/2 items-center gap-2 text-2xs tabular-nums text-faint"
        >
          <span className="h-px flex-1 bg-border" />
          {plural(most, "commit")}
        </span>
        <MarkField
          label={`Commits by ${unit}`}
          className="box-content flex items-end gap-[2px] border-b border-border pt-3"
          style={{ height }}
        >
          {periods.map((period) => (
            <span
              key={period.from}
              data-tip={describeActivity(period)}
              className="group/bar flex h-full min-w-0 flex-1 items-end justify-center"
            >
              {period.commits > 0 && (
                <Link
                  data-mark=""
                  data-tip={describeActivity(period)}
                  aria-label={describeActivity(period)}
                  aria-current={selected && isSelected(period) ? "true" : undefined}
                  tabIndex={-1}
                  to={props.hrefOf(period)}
                  className="flex h-full w-full items-end justify-center rounded-t-sm outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  <span
                    className={`block w-full max-w-2.5 rounded-t-[2px] transition-colors ${
                      isSelected(period)
                        ? "bg-accent group-hover/bar:bg-text"
                        : "bg-slate-300 group-hover/bar:bg-slate-400"
                    }`}
                    style={{ height: `max(3px, ${(period.commits / most) * 100}%)` }}
                  />
                </Link>
              )}
            </span>
          ))}
        </MarkField>
      </div>
      <div aria-hidden="true" className="relative mt-1.5 h-4 text-2xs leading-4 text-faint">
        {getAxisLabels(periods, unit).map((label) => (
          <span
            key={label.index}
            className="absolute whitespace-nowrap tabular-nums"
            style={
              // The last one may start too close to the edge to fit after its bar
              label.index / periods.length > 0.93
                ? { right: 0 }
                : { left: `${(label.index / periods.length) * 100}%` }
            }
          >
            {label.text}
          </span>
        ))}
      </div>
    </div>
  );
}
