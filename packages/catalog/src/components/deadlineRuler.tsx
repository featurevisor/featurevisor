import * as React from "react";
import { Link } from "react-router-dom";

import { formatDate } from "../dates";
import { getEntityRoute } from "../entityTypes";
import {
  getDeadlineLabel,
  getDeadlineTimestamp,
  type DeadlineClock,
  type DeadlineStatus,
  type ProjectDeadline,
} from "../metadata";
import { useContainerWidth } from "../useContainerWidth";
import { MARK_CLASS, MarkField } from "./marks";
import { describeDeadline } from "./metadata";

const DAY = 24 * 60 * 60 * 1000;

const STATUS_COLORS: Record<DeadlineStatus, string> = {
  overdue: "bg-danger",
  today: "bg-warning",
  upcoming: "bg-accent",
  later: "bg-slate-400",
  done: "bg-success",
};

const monthFormatter = new Intl.DateTimeFormat(undefined, { month: "short" });

/** The first of every month in a range, thinned until their names fit side by side */
function getMonths(from: number, to: number, width: number) {
  const first = new Date(from);
  const months: Date[] = [];
  for (
    let month = new Date(first.getFullYear(), first.getMonth() + 1, 1);
    month.getTime() <= to;
    month = new Date(month.getFullYear(), month.getMonth() + 1, 1)
  ) {
    months.push(month);
  }
  const step = [1, 3, 6, 12, 24, 60].find((size) => (months.length / size) * 44 <= width) || 120;
  return months.filter((month) => (month.getFullYear() * 12 + month.getMonth()) % step === 0);
}

/** Points closer than this pile up instead of covering each other */
const POINT_SPACE = 14;

/**
 * Deadlines on one line of time with today marked on it, so what is late, what is close and
 * what comes in a bunch shows before any of it is read. The list below says the same in words.
 */
export function DeadlineRuler(props: {
  items: ProjectDeadline[];
  clock: DeadlineClock;
  setKey?: string;
}) {
  const [ref, width] = useContainerWidth<HTMLDivElement>();
  const now = props.clock.now;
  const dated = props.items
    .map((item) => ({ item, time: getDeadlineTimestamp(item.deadline.by) }))
    .filter((entry): entry is { item: ProjectDeadline; time: number } => entry.time !== null)
    .sort((a, b) => a.time - b.time);
  if (dated.length < 2) return null;

  const earliest = Math.min(now, dated[0].time);
  const latest = Math.max(now, dated[dated.length - 1].time);
  const margin = Math.max(5 * DAY, (latest - earliest) * 0.04);
  const from = earliest - margin;
  const to = latest + margin;
  const at = (time: number) => ((time - from) / (to - from)) * width;

  // Each point goes on top of those already standing where it would
  const heights = new Map<number, number>();
  const points = dated.map(({ item, time }) => {
    const column = Math.round(at(time) / POINT_SPACE);
    const height = heights.get(column) || 0;
    heights.set(column, height + 1);
    return { item, left: column * POINT_SPACE, bottom: height * POINT_SPACE };
  });
  const tallest = Math.max(1, ...heights.values());

  return (
    <div ref={ref} className="relative select-none">
      {width > 0 && (
        <>
          <MarkField
            label="Deadlines by date"
            className="relative border-b border-edge"
            style={{ height: tallest * POINT_SPACE + 34 }}
          >
            <span
              aria-hidden="true"
              className="absolute bottom-0 top-0 w-px bg-text"
              style={{ left: at(now) }}
            />
            <span
              aria-hidden="true"
              className={`absolute top-0 whitespace-nowrap px-2 text-[11px] font-medium leading-4 text-text ${at(now) > width - 60 ? "-translate-x-full" : ""}`}
              style={{ left: at(now) }}
            >
              Today
            </span>
            {points.map(({ item, left, bottom }) => {
              const label = `${item.entity.key}: ${getDeadlineLabel(item.deadline.type).toLowerCase()} by ${formatDate(item.deadline.by)}, ${describeDeadline(item.deadline, props.clock).long.toLowerCase()}`;
              return (
                <Link
                  key={`${item.type}:${item.entity.key}:${item.deadline.type}`}
                  to={getEntityRoute(item.type, item.entity.key, props.setKey)}
                  data-mark=""
                  data-tip={label}
                  aria-label={label}
                  tabIndex={-1}
                  className={`${MARK_CLASS} !absolute h-2.5 w-2.5 -translate-x-1/2 rounded-full before:absolute before:-inset-[3px] ${item.status ? STATUS_COLORS[item.status] : "bg-slate-400"}`}
                  style={{ left, bottom: bottom + 7 }}
                />
              );
            })}
          </MarkField>
          <div aria-hidden="true" className="relative h-5 text-[11px] leading-5 text-faint">
            {getMonths(from, to, width)
              .filter((month) => at(month.getTime()) < width - 36)
              .map((month) => (
                <span
                  key={month.getTime()}
                  className="absolute top-0 whitespace-nowrap border-l border-edge pl-1.5"
                  style={{ left: at(month.getTime()) }}
                >
                  {month.getMonth() === 0 ? month.getFullYear() : monthFormatter.format(month)}
                </span>
              ))}
          </div>
        </>
      )}
    </div>
  );
}
