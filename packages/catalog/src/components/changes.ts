import { applyVariableOperations } from "@featurevisor/sdk";
import type { VariableMutationOperation, VariableValue } from "@featurevisor/types";

import { getMutationEntries, joinPath, readKey, readPath, readSelector } from "./mutationPath";
import { getName, isEntries, type Difference } from "./valueShape";

/** A change of a value: where it goes, as its file writes it, and what it puts there */
export type Change = [path: string, value: unknown];

/** What an item is chosen by may be a number or the like, though it is always written as text */
function readChosen(text: string): Array<string | number | boolean | null> {
  const isNumber = text !== "" && Number.isFinite(Number(text)) && String(Number(text)) === text;
  return [
    text,
    ...(isNumber ? [Number(text)] : []),
    ...(text === "true" || text === "false" ? [text === "true"] : []),
    ...(text === "null" ? [null] : []),
  ];
}

function toOperation([path, value]: Change): VariableMutationOperation {
  const [parts, op = "set"] = readPath(path);
  const way = parts.map((part) => {
    const selector = readSelector(part);
    if (selector) return { select: { property: selector[0], values: readChosen(selector[1]) } };
    return /^\[\d+\]$/.test(part) ? Number(part.slice(1, -1)) : part;
  });
  return { op, path: way, value } as VariableMutationOperation;
}

/** What a value is once it is changed, as datafiles have it. What cannot be done is left out. */
export function applyChanges(value: unknown, changes: Change[]): unknown {
  return changes.reduce<unknown>((current, change) => {
    if (change[0] === "") return change[1];
    if (current === undefined) return current;
    try {
      return applyVariableOperations(current as VariableValue, [toOperation(change)]);
    } catch {
      // Lint has a word for it
      return current;
    }
  }, value);
}

/** What a change does there, which a sign says before what it does it with */
export type Deed = "set" | "add" | "take" | "remove";

/** A change as it is read, rather than as it is written */
interface ReadChange {
  /** Where, with items of a list by what they go by */
  place: string;
  deed: Deed;
  /** What of the place it is, where that is not all of it */
  side?: string;
}

const SIDES: Record<string, string> = { before: "before", after: "after", prepend: "start of" };

/** Where a change goes, with items of a list by what they go by */
function readPlace(path: string): [place: string[], operation?: string] {
  const [parts, operation] = readPath(path);
  return [parts.map((part) => readSelector(part)?.[1] ?? part), operation];
}

export function readChange(path: string): ReadChange {
  const [parts, operation] = readPlace(path);
  const deed =
    operation === undefined
      ? "set"
      : operation === "remove"
        ? "remove"
        : operation === "removeValue"
          ? "take"
          : "add";
  return { place: joinPath(parts), deed, side: operation && SIDES[operation] };
}

/** The same with what it puts there, as one way in which a value is not what it was */
export function toDifference([path, value]: Change): Difference {
  const [place, operation] = readPlace(path);
  switch (operation) {
    case undefined:
      return { path: place, value };
    case "removeValue":
      return { path: place, without: [getName(value)] };
    case "remove":
      return { path: place.slice(0, -1), without: place.slice(-1) };
    case "after":
    case "before":
      return { path: place.slice(0, -1), with: [getName(value)] };
    default:
      return { path: place, with: [getName(value)] };
  }
}

/** One of an array's items may be another one once the changes before it are made */
const isMovable = (part: string) => /^\[\d+\]$/.test(part);

type Way = ReturnType<typeof readPath>;

/** Whether a change can have another item go by what the one at a place of its way is chosen by */
function isChosenAnew([parts, operation]: Way, position: number, property: string): boolean {
  const next = parts[position + 1];
  return next === undefined ? operation !== "remove" : next === property;
}

/**
 * Whether changes come to something else in another order, as those of one place do. Two items of a
 * list are only known to be two where they are chosen by one property that neither change sets.
 */
export function isOrdered(paths: string[]): boolean {
  const ways = paths.map(readPath);
  return ways.some((way, index) =>
    ways.slice(index + 1).some((other) => {
      const shared = Math.min(way[0].length, other[0].length);
      for (let position = 0; position < shared; position++) {
        const parts = [way[0][position], other[0][position]];
        const [one, two] = parts.map(readSelector);
        if (one && two) {
          const [property, chosen] = one;
          const isEither = [way, other].some((each) => isChosenAnew(each, position, property));
          if (property !== two[0] || isEither) return true;
          if (chosen !== two[1]) return false;
        } else if (parts[0] !== parts[1]) return parts.some(isMovable);
      }
      return true;
    }),
  );
}

export interface VariableOverrideRecord {
  key?: string;
  description?: string;
  value?: unknown;
  mutate?: unknown;
  conditions?: unknown;
}

/** All that a variation, a rule or a force entry says of one variable */
export interface Setting {
  name: string;
  /** In `variables`, each with the key it has there. A whole value is one without a path. */
  entries: Array<{ key: string; path: string; value: unknown }>;
  /** In `variableOverrides`: another value for some of those it is given to */
  overrides: VariableOverrideRecord[];
}

/** The variable that a key sets, for one that the feature does not have */
const guessKey = (key: string): [string, string] => {
  const [name] = key.split(/[.:[]/);
  return [name, key.slice(name.length).replace(/^\./, "")];
};

/**
 * What a variation, a rule or a force entry sets, a variable at a time and in the order of its
 * file. That has their values in one place and what some get instead in another, and changes to a
 * part of one under keys of their own.
 */
export function getSettings(feature: unknown, row: unknown): Setting[] {
  const { variables, variableOverrides } = (isEntries(row) ? row : {}) as {
    variables?: unknown;
    variableOverrides?: unknown;
  };
  const settings = new Map<string, Setting>();
  const settingOf = (name: string) => {
    if (!settings.has(name)) settings.set(name, { name, entries: [], overrides: [] });
    return settings.get(name)!;
  };
  for (const [key, value] of Object.entries(isEntries(variables) ? variables : {})) {
    const [name, path] = readKey(feature, key) ?? guessKey(key);
    settingOf(name).entries.push({ key, path, value });
  }
  for (const [name, list] of Object.entries(
    isEntries(variableOverrides) ? variableOverrides : {},
  )) {
    settingOf(name).overrides.push(...(Array.isArray(list) ? list : []));
  }
  return [...settings.values()];
}

/** What an override makes of the value there is without it */
export function getOverridden({ value, mutate }: VariableOverrideRecord, base: unknown): unknown {
  return mutate === undefined ? (value ?? base) : applyChanges(base, getMutationEntries(mutate));
}

/** What those get of a variable that none of its overrides matches */
export const getGiven = (setting: Setting, defaultValue: unknown): unknown =>
  applyChanges(
    defaultValue,
    setting.entries.map(({ path, value }): Change => [path, value]),
  );
