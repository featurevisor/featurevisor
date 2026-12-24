import * as React from "react";
import { Link } from "react-router-dom";

import type { ActivityDay } from "../types";
import { useContainerWidth } from "../useContainerWidth";
import { MarkField } from "./marks";

const DAY = 24 * 60 * 60 * 1000;

// Days of history are UTC days, so their names are written in UTC too
const formatters = {
  day: new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", timeZone: "UTC" }),
  dayAndYear: new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" }),
  month: new Intl.DateTimeFormat(undefined, { month: "short", timeZone: "UTC" }),
  wholeMonth: new Intl.DateTimeFormat(undefined, { month: "long", timeZone: "UTC" }),
  monthAndYear: new Intl.DateTimeFormat(undefined, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }),
  year: new Intl.DateTimeFormat(undefined, { year: "numeric", timeZone: "UTC" }),
};

/** What a bar can stand for, finest first */
const UNITS = ["day", "week", "month", "quarter"] as const;
type Unit = (typeof UNITS)[number];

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
  // Weeks start on Monday
  if (unit === "week") return time - ((date.getUTCDay() + 6) % 7) * DAY;
  const month = date.getUTCMonth();
  return Date.UTC(date.getUTCFullYear(), unit === "month" ? month : month - (month % 3), 1);
}

function next(time: number, unit: Unit) {
  if (unit === "day") return time + DAY;
  if (unit === "week") return time + 7 * DAY;
  const date = new Date(time);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + (unit === "month" ? 1 : 3), 1);
}

function describePeriod(from: number, to: number, unit: Unit) {
  if (unit === "month") return formatters.monthAndYear.format(from);
  if (unit === "quarter")
    return `${formatters.wholeMonth.format(from)} to ${formatters.monthAndYear.format(to)}`;
  if (unit === "day") return formatters.dayAndYear.format(from);
  return `${formatters.day.format(from)} to ${formatters.dayAndYear.format(to)}`;
}

/** A chosen period in words: a day, a whole month or quarter, or its first and last day */
export function describePeriodRange(period: { from: string; to: string }) {
  const from = parseDay(period.from);
  const to = parseDay(period.to);
  const whole = UNITS.find((unit) => startOf(from, unit) === from && next(from, unit) === to + DAY);
  return describePeriod(from, to, whole || "week");
}

/** How wide a bar is together with its gap, in pixels: at best, and at most */
const BEST_SLOT = 14;
const WIDEST_SLOT = 32;

function getStarts(first: number, last: number, unit: Unit) {
  const starts: number[] = [];
  for (let time = startOf(first, unit); time <= last; time = next(time, unit)) starts.push(time);
  return starts;
}

/**
 * The history in bars of a day, a week, a month or a quarter, whichever fills the width best: not
 * so many that they are hard to point at, nor so few that they stand far apart. Empty ones count,
 * since a quiet stretch is part of the picture.
 */
export function getActivityPeriods(activity: ActivityDay[], width: number, until?: string) {
  if (activity.length === 0) return { unit: "day" as Unit, periods: [] as ActivityPeriod[] };
  const first = parseDay(activity[0][0]);
  const latest = parseDay(activity[activity.length - 1][0]);
  // Up to the day the Catalog was made, so a project that went quiet looks quiet
  const today = until ? parseDay(until.slice(0, 10)) : NaN;
  const last = today > latest ? today : latest;

  // Twice as wide as the best is as far from it as half as wide
  const distance = (unit: Unit) =>
    Math.abs(Math.log(width / getStarts(first, last, unit).length / BEST_SLOT));
  const unit = UNITS.reduce((best, other) => (distance(other) < distance(best) ? other : best));

  // A project of a few days has the quiet days before it as well, or its bars would be blocks
  const days = (last - first) / DAY + 1;
  const spare = unit === "day" ? Math.max(0, Math.floor(width / WIDEST_SLOT) - days) : 0;
  let position = 0;
  const periods = getStarts(first - spare * DAY, last, unit).map((time): ActivityPeriod => {
    const end = next(time, unit) - DAY;
    const to = toDay(end);
    let commits = 0;
    let definitions = 0;
    while (position < activity.length && activity[position][0] <= to) {
      commits += activity[position][1];
      definitions += activity[position][2];
      position++;
    }
    return { from: toDay(time), to, commits, definitions, label: describePeriod(time, end, unit) };
  });
  return { unit, periods };
}

/** Dates that an axis can name, finest first */
const AXES: Array<{
  /** How many days apart they are, and how many pixels they have to be at least */
  days: number;
  apart: number;
  /** The room for the longest of their names */
  room: number;
  /** What days with the same name share */
  group: (day: string) => string | number;
  text: (day: string) => string;
}> = [
  {
    days: 7,
    apart: 70,
    room: 40,
    group: (day) => startOf(parseDay(day), "week"),
    text: (day) => formatters.day.format(parseDay(day)),
  },
  ...[1, 2, 3, 6].map((months) => ({
    days: 30 * months,
    apart: 42,
    room: 28,
    group: (day: string) =>
      `${day.slice(0, 4)} ${Math.floor((Number(day.slice(5, 7)) - 1) / months)}`,
    text: (day: string) =>
      (day.slice(5, 7) === "01" ? formatters.year : formatters.month).format(parseDay(day)),
  })),
  ...[1, 2, 5].map((years) => ({
    days: 365 * years,
    apart: 42,
    room: 28,
    group: (day: string) => Math.floor(Number(day.slice(0, 4)) / years),
    text: (day: string) => formatters.year.format(parseDay(day)),
  })),
];

/** The finest dates that fit below the bars, each where its week, month or year begins */
export function getAxisLabels(periods: ActivityPeriod[], unit: Unit, width: number) {
  const slot = width / periods.length;
  const pixels = slot / { day: 1, week: 7, month: 30, quarter: 91 }[unit];
  // A date for every bar or two would only count them
  const least = { day: 7, week: 30, month: 90, quarter: 365 }[unit];
  const axis =
    AXES.find(({ days, apart }) => days >= least && days * pixels >= apart) ||
    AXES[AXES.length - 1];

  const labels: Array<{ left: number; text: string }> = [];
  let previous: string | number | undefined;
  periods.forEach((period, index) => {
    // A week belongs to the month it ends in
    const day = unit === "week" ? period.to : period.from;
    const group = axis.group(day);
    if (group !== previous) labels.push({ left: index * slot, text: axis.text(day) });
    previous = group;
  });
  return labels.filter(({ left }, index) => {
    // The first may name a stretch too short for its name, and the last one too close to the end
    const following = labels[index + 1];
    return (following ? following.left - 8 : width) - left >= axis.room;
  });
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
  /** Where a bar leads */
  hrefOf: (period: ActivityPeriod) => string;
  /** The chosen period, as its first and last day */
  selected?: { from: string; to: string };
  /** How tall the bars can get, in pixels */
  height?: number;
}) {
  const [ref, measured] = useContainerWidth<HTMLDivElement>();
  const width = measured || 400;
  const { unit, periods } = React.useMemo(
    () => getActivityPeriods(props.activity, width, props.until),
    [props.activity, width, props.until],
  );
  if (periods.length === 0) return null;
  const slot = width / periods.length;
  // A single commit stays a small bar where none has more, in a chart no taller than that needs
  const most = Math.max(1, ...periods.map((period) => period.commits));
  const height = Math.round((props.height || 100) * Math.min(1, most / LOWEST_SCALE));
  const { selected } = props;
  const isSelected = (period: ActivityPeriod) =>
    !selected || (period.from <= selected.to && period.to >= selected.from);

  return (
    <div ref={ref}>
      <div className="relative">
        {/* One line at the top says how tall a bar can get and what it stands for, which is all the
            scale a glance needs */}
        <span
          aria-hidden="true"
          className="absolute inset-x-0 top-0 flex -translate-y-1/2 items-center gap-2 text-2xs tabular-nums text-faint"
        >
          <span className="h-px flex-1 bg-border" />
          {plural(most, "commit")} in a {unit}
        </span>
        <MarkField
          label={`Commits by ${unit}`}
          className="box-content flex items-end border-b border-border pt-3"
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
                    className={`block rounded-t-[2px] transition-colors ${
                      isSelected(period)
                        ? "bg-accent group-hover/bar:bg-text"
                        : "bg-slate-300 group-hover/bar:bg-slate-400"
                    }`}
                    // Whole pixels, or bars beside each other would differ by one
                    style={{
                      width: Math.max(2, Math.min(18, Math.round(slot * 0.65))),
                      height: `max(3px, ${(period.commits / most) * 100}%)`,
                    }}
                  />
                </Link>
              )}
            </span>
          ))}
        </MarkField>
      </div>
      <div aria-hidden="true" className="relative mt-1.5 h-4 text-2xs leading-4 text-faint">
        {getAxisLabels(periods, unit, width).map(({ left, text }) => (
          <span
            key={text + left}
            className="absolute whitespace-nowrap tabular-nums"
            style={{ left }}
          >
            {text}
          </span>
        ))}
      </div>
    </div>
  );
}
