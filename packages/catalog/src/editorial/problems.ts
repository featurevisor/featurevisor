import { prefersStill } from "../platform";
import type { Definition } from "./client";
import { findFirst } from "./parts";
import { fromPointer } from "./patch";
import { identityOf, type Path } from "./values";

/** Which tab of its page shows what is at a place of a definition, by the part of the path it has */
const TABS: Partial<Record<Definition["kind"], Record<string, string>>> = {
  feature: {
    variations: "variations",
    variablesSchema: "variables",
    disabledVariationValue: "variations",
    rules: "rules",
    force: "force",
  },
  variable: { overrides: "overrides" },
  schema: { mutations: "mutations", issues: "issues" },
};

/** Lists that have a tab of their own for each environment they are split by */
const SPLIT = ["rules", "force", "overrides"];

/** The tab, below its page, that shows what is at a place of a definition. The first has the rest. */
export function getTabOf(kind: Definition["kind"], pointer: string | undefined): string {
  const [part, environment] = fromPointer(pointer || "");
  const tab = TABS[kind]?.[part];
  if (!tab) return "";
  // One of a list, by its place or its name, is within one that is not split
  const isSplit = SPLIT.includes(part) && environment && !/^(\d+|@.*)$/.test(environment);
  return isSplit ? `/${tab}/${encodeURIComponent(environment)}` : `/${tab}`;
}

/** Where a problem is, with its items by their places rather than by name, or nowhere by now */
export function toPlace(value: unknown, pointer: string): Path | undefined {
  const place: (string | number)[] = [];
  let now = value;
  for (const part of fromPointer(pointer)) {
    let at: string | number = part;
    if (Array.isArray(now)) {
      at = part.startsWith("@")
        ? now.findIndex((item) => identityOf(item, place[place.length - 1]) === part.slice(1))
        : Number(part);
    }
    if (at === -1 || now === null || typeof now !== "object") return undefined;
    place.push(at);
    now = (now as Record<string | number, unknown>)[at];
  }
  return place;
}

const TRIES = 30;
const PAUSE = 50;

/** The mark on the page that is about a problem, the innermost where several are, or on any other */
export function findMark(pointer?: string): HTMLElement | undefined {
  const marks = [...document.querySelectorAll<HTMLElement>("main [data-problem]")];
  if (pointer === undefined) return marks[0];
  return marks.filter((mark) => mark.dataset.problem === pointer).pop();
}

/** The same on a page that is only just opened, for as long as that may take to show it */
export async function waitForMark(find: () => HTMLElement | undefined) {
  for (let tries = 0; tries < TRIES; tries++) {
    const mark = find();
    if (mark) return mark;
    await new Promise((done) => window.setTimeout(done, PAUSE));
  }
  return undefined;
}

/** Brings what is marked into view, with the keyboard where it can be put right */
export function goToMark(mark: HTMLElement | undefined) {
  mark?.scrollIntoView({ block: "center", behavior: prefersStill() ? "instant" : "smooth" });
  const place = mark?.parentElement;
  // Where it is read, it is changed only once that is open
  const opener =
    place?.matches("[data-area]") && place.querySelector<HTMLElement>(":scope > button");
  // In a file's source, a press brings the caret to it
  if (mark instanceof HTMLButtonElement) mark.click();
  else if (opener) opener.click();
  else if (place) findFirst(place)?.focus({ preventScroll: true });
  return Boolean(mark);
}
