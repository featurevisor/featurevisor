import type { Target } from "@featurevisor/types";

import type { Value } from "./values";

/**
 * Which targets a definition is in, worked out here as it is changed, since the Catalog's own data
 * only knows how it was when it was last built.
 */

const SELECTORS = [
  "tag",
  "tags",
  "includeFeatures",
  "excludeFeatures",
  "includeVariables",
  "excludeVariables",
] as const;

export type Selection = Pick<Target, (typeof SELECTORS)[number]> & { key: string };

/** Where a target says what it selects, for reading no more of it than that */
export const SELECTOR_POINTERS = SELECTORS.map((name) => `/${name}`);

export const toSelection = (key: string, values: Record<string, unknown> = {}): Selection => ({
  key,
  ...Object.fromEntries(Object.entries(values).map(([at, value]) => [at.slice(1), value])),
});

/** What can be selected by itself, rather than coming along with what uses it */
export type Selectable = "feature" | "variable";

export const isSelectable = (type: string): type is Selectable =>
  type === "feature" || type === "variable";

/** Whether a target selects a definition itself, in the way Core does as it builds */
export function selects(target: Selection, type: Selectable, key: string, value: Value): boolean {
  if (value.archived === true) return false;
  const [included, excluded] =
    type === "feature"
      ? [target.includeFeatures, target.excludeFeatures]
      : [target.includeVariables, target.excludeVariables];
  return (
    hasTags((value.tags as string[] | undefined) || [], target) &&
    (!included || matches(key, included)) &&
    !(excluded && matches(key, excluded))
  );
}

function hasTags(tags: string[], { tag, tags: wanted }: Selection) {
  const has = (each: string) => tags.includes(each);
  if (tag && !has(tag)) return false;
  if (!wanted) return true;
  if (Array.isArray(wanted)) return wanted.some(has);
  return "or" in wanted ? wanted.or.some(has) : (wanted.and || []).every(has);
}

/** Whether a key is one of these, in which `*` stands for any characters */
function matches(key: string, patterns: string | string[]) {
  return [patterns].flat().some((pattern) => {
    const [start, ...rest] = pattern.split("*");
    if (rest.length === 0) return key === pattern;
    const end = rest.pop()!;
    let at = start.length;
    if (!key.startsWith(start)) return false;
    for (const part of rest) {
      const found = key.indexOf(part, at);
      if (found === -1) return false;
      at = found + part.length;
    }
    return at + end.length <= key.length && key.endsWith(end);
  });
}

/** Whether a tag is what it takes to be in one, in this project */
export const goesByTags = (targets: Selection[]) =>
  targets.some(({ tag, tags }) => tag !== undefined || tags !== undefined);

/**
 * The targets something is in with what was changed. Those that never selected it themselves have
 * it because something else there needs it, which a change here does not take away.
 */
export function getTargetsNow(
  known: string[],
  targets: Selection[],
  definition: { type: Selectable; key: string; before: Value; now: Value },
): string[] {
  const { type, key, before, now } = definition;
  const alongWithOthers = known.filter((name) => {
    const target = targets.find((each) => each.key === name);
    return target && !selects(target, type, key, before);
  });
  const selected = targets.filter((target) => selects(target, type, key, now));
  return [...new Set([...alongWithOthers, ...selected.map((target) => target.key)])].sort();
}
