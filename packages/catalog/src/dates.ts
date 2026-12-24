/**
 * One date vocabulary for the whole Catalog. Pages show a medium date ("11 Sept 2026"),
 * optionally with a short time, and every visible date carries the full timestamp on hover.
 */

// Constructing an Intl formatter is far slower than using one, and lists format thousands of dates.
const formatters = {
  date: new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }),
  time: new Intl.DateTimeFormat(undefined, { timeStyle: "short" }),
  timeWithSeconds: new Intl.DateTimeFormat(undefined, { timeStyle: "medium" }),
  dateTime: new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }),
  day: new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" }),
  month: new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" }),
  full: new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeStyle: "long" }),
};

export function toDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export function formatDate(value: string) {
  const date = toDate(value);
  return date ? formatters.date.format(date) : value;
}

export function formatTime(value: string) {
  const date = toDate(value);
  return date ? formatters.time.format(date) : "";
}

/** Seconds tell watch mode refreshes apart when several happen within a minute. */
export function formatTimeWithSeconds(value: string) {
  const date = toDate(value);
  return date ? formatters.timeWithSeconds.format(date) : "";
}

export function formatDateTime(value: string) {
  const date = toDate(value);
  return date ? formatters.dateTime.format(date) : value;
}

/** Weekday, date, time with seconds and time zone, for tooltips and assistive technology. */
export function formatFullTimestamp(value: string) {
  const date = toDate(value);
  return date ? formatters.full.format(date) : value;
}

/** A day without its year, for a row under a heading that names it, such as "17 Nov" */
export function formatDay(value: string) {
  const date = toDate(value);
  return date ? formatters.day.format(date) : value;
}

/** "November 2026" */
export function formatMonth(value: string) {
  const date = toDate(value);
  return date ? formatters.month.format(date) : value;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * How long ago, while that says more than a date: "5m ago", "3h ago", "2d ago". After a week it is
 * the day, and the year too once it is another one. Always shown with the full timestamp on hover.
 */
export function formatRelative(value: string, now = Date.now()) {
  const date = toDate(value);
  if (!date) return value;
  const age = now - date.getTime();
  if (age >= 0 && age < 7 * DAY) {
    if (age < MINUTE) return "just now";
    if (age < HOUR) return `${Math.floor(age / MINUTE)}m ago`;
    if (age < DAY) return `${Math.floor(age / HOUR)}h ago`;
    return `${Math.floor(age / DAY)}d ago`;
  }
  return date.getFullYear() === new Date(now).getFullYear()
    ? formatters.day.format(date)
    : formatters.date.format(date);
}
