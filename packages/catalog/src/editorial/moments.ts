/*
 * Days and moments as a file has them. They are typed the way they are read, so the only thing to
 * know is what of what is typed is one already.
 */

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MOMENT = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(:\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/i;

/** Whether the calendar has it, which a month of 31 days that has 30 is not in */
const isDay = (day: string) => {
  const time = Date.parse(`${day}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(day);
};

/** A day alone, one with its time, or whichever is given */
export type Takes = "day" | "time" | "either";

/** The day or the moment that was typed, or nothing while it is none. Hours are in UTC by default. */
export function readMoment(typed: string, takes: Takes): string | undefined {
  const text = typed.trim();
  if (takes !== "time" && DAY.test(text) && isDay(text)) return text;
  if (takes === "day") return undefined;
  const [, day, minutes, seconds = ":00", zone = "Z"] = MOMENT.exec(text) || [];
  if (!day || !isDay(day)) return undefined;
  const moment = `${day}T${minutes}${seconds}${zone.toUpperCase()}`;
  return Number.isNaN(Date.parse(moment)) ? undefined : moment;
}

const DAY_LENGTH = 24 * 60 * 60 * 1000;
/** How far from today the days are that are likely meant */
export const SOON: Array<[string, number]> = [
  ["today", 0],
  ["tomorrow", 1],
  ["in a week", 7],
  ["in 30 days", 30],
];

/** Such days as a file has them, each with how far it is */
export const listDays = (days: Array<[string, number]>, isAlone = false) =>
  days.map(([about, count]) => {
    const day = new Date(Date.now() + count * DAY_LENGTH).toISOString().slice(0, 10);
    return { value: isAlone ? day : `${day}T00:00:00Z`, about };
  });

/** What the rest of one can be, with the days that some months have and others do not */
const RESTS = ["0000-01-01T00:00:00Z", "0000-00-00T00:00:00Z", "0000-01-01T00:00:00+00:00"];

/** Whether what is typed can still become one, so that nobody is told off half way */
export const canBeMoment = (typed: string, takes: Takes): boolean => {
  const text = typed.trim();
  return RESTS.some((rest) => {
    const whole = takes === "day" ? rest.slice(0, 10) : rest;
    return readMoment(text + whole.slice(text.length), takes) !== undefined;
  });
};

/** What the browser's own picker starts from, which knows no zones: the hours are in UTC */
export function toPicked(moment: string, takes: Takes): string {
  const time = Date.parse(moment);
  return Number.isNaN(time) ? "" : new Date(time).toISOString().slice(0, takes === "day" ? 10 : 16);
}
