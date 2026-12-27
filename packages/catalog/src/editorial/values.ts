import { expandConditions, visitConditionLocations } from "@featurevisor/expressions";
import type { Conditions } from "@featurevisor/types";

import { isPlain, needsQuotes, readJson } from "../components/valueShape";
import { getInheritedFrom, type InheritEnvironments } from "../environmentInheritance";

/** A definition as its file has it, which JSON can write */
export type Value = Record<string, unknown>;

/** Where something stands in a definition, such as `["rules", "production", 0, "percentage"]` */
export type Path = readonly (string | number)[];

export function isObject(value: unknown): value is Value {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** The properties of a schema, which forms show in the order they are written */
export const isOrdered = (key: string | undefined) => key === "properties";

/** Whether two values say the same. The order of an object's keys says nothing, mostly. */
export function equal(left: unknown, right: unknown, name?: string): boolean {
  if (left === right) return true;
  if (Array.isArray(left)) {
    return (
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => equal(item, right[index]))
    );
  }
  if (!isObject(left) || !isObject(right)) return false;
  const keys = Object.keys(left);
  const others = Object.keys(right);
  return (
    keys.length === others.length &&
    keys.every(
      (key, index) =>
        (isOrdered(name) ? others[index] === key : key in right) &&
        equal(left[key], right[key], key),
    )
  );
}

/**
 * The step of undo that a change of a value belongs to: one for all that is typed into the same
 * place, and one of its own for everything else, such as an item that was added or a switch.
 */
export function stepOf(before: unknown, after: unknown): string | undefined {
  const typed = typedAt(readJson(before) ?? before, readJson(after) ?? after);
  return typed && `type ${typed.join("/")}`;
}

/** Where the one plain value stands that is another now, if that is all there is to a change */
function typedAt(before: unknown, after: unknown): string[] | undefined {
  if (isPlain(before) && isPlain(after)) return typeof after === "boolean" ? undefined : [];
  if (Array.isArray(before) !== Array.isArray(after) || isPlain(before) || isPlain(after)) {
    return undefined;
  }
  const [from, to] = [before, after] as [Value, Value];
  const keys = Object.keys(to);
  const isSame = Object.keys(from).length === keys.length && keys.every((key) => key in from);
  const changed = keys.filter((key) => !equal(from[key], to[key]));
  const inner =
    isSame && changed.length === 1 ? typedAt(from[changed[0]], to[changed[0]]) : undefined;
  return inner && [changed[0], ...inner];
}

export function getAt(value: unknown, path: Path): unknown {
  let current = value;
  for (const part of path) {
    if (!current || typeof current !== "object") return undefined;
    current = (current as Record<string | number, unknown>)[part];
  }
  return current;
}

/**
 * The value with what `change` makes of the one at a path, every part on the way there copied and
 * nothing changed in place. Objects that are not there yet are made, and `undefined` takes a
 * property out, along with an object it leaves empty where `prune` says so.
 */
export function changeAt(
  value: unknown,
  path: Path,
  change: (current: unknown) => unknown,
  prune = false,
): unknown {
  if (path.length === 0) return change(value);
  const [part, ...rest] = path;
  if (Array.isArray(value)) {
    const copy = value.slice();
    copy[Number(part)] = changeAt(copy[Number(part)], rest, change, prune);
    return copy;
  }
  const copy: Value = { ...(isObject(value) ? value : {}) };
  const next = changeAt(copy[part], rest, change, prune);
  if (next === undefined || (prune && rest.length > 0 && isObject(next) && isEmpty(next))) {
    delete copy[part];
  } else {
    copy[part] = next;
  }
  return copy;
}

function isEmpty(value: Value) {
  return Object.keys(value).length === 0;
}

/** An object without some of its properties */
export function omit(value: Value, ...keys: string[]): Value {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
}

/** What has a list for each environment, which one that inherits takes from another */
const BY_ENVIRONMENT = ["rules", "force", "expose", "overrides", "mutations", "issues"];

/**
 * The definition with a list of its own for the environment a path is in, when it takes the list
 * from another so far. Changing one of its rules must not change the other environment's.
 */
export function withOwnEntry(value: Value, path: Path, inherit?: InheritEnvironments): Value {
  const [field, environment] = path;
  if (!BY_ENVIRONMENT.includes(String(field)) || typeof environment !== "string") return value;
  const from = getInheritedFrom(value[field], environment, inherit);
  if (!from) return value;
  const entries = value[field] as Value;
  return { ...value, [field]: { ...entries, [environment]: entries[from] } };
}

export interface ExpressionSettings {
  namespaceCharacter?: string;
  /** Within a schema, where conditions can read the value that is validated */
  input?: boolean;
}

const HAS_CONDITIONS = ["segment", "feature", "variable", "schema"];

/** A definition with every condition as a tree, as the Catalog's own data has it */
export function expand(kind: string, value: Value, settings: ExpressionSettings): Value {
  if (kind === "scenario") {
    const { promotable, ...assertion } = value;
    return { ...(promotable === undefined ? {} : { promotable }), assertions: [assertion] };
  }
  if (!HAS_CONDITIONS.includes(kind)) return value;
  let result: unknown = value;
  visitConditionLocations(kind as "feature", value, (_location, conditions, path) => {
    if (conditions === undefined) return;
    const expanded = expandTree(conditions, { ...settings, input: kind === "schema" });
    if (expanded !== conditions) result = changeAt(result, path, () => expanded);
  });
  return result as Value;
}

/** Conditions as a tree. What cannot be read yet, as while it is typed, stays as it is. */
export function expandTree(conditions: unknown, settings: ExpressionSettings): unknown {
  return expandConditions(conditions as Conditions, settings).conditions;
}

/** What names an item among its siblings: a key, a variation's value, or a string itself */
export function identityOf(item: unknown, list: string | number | undefined): string | undefined {
  if (typeof item === "string") return item;
  if (!isObject(item)) return undefined;
  if (typeof item.key === "string") return item.key;
  if (list === "variations" && typeof item.value === "string") return item.value;
  return undefined;
}

/** What tells an item from its siblings to a reader. An assertion goes by what it says it is. */
export function nameOf(item: unknown, list: string | number | undefined) {
  const identity = identityOf(item, list);
  if (identity !== undefined || list !== "assertions" || !isObject(item)) return identity;
  return typeof item.description === "string" ? item.description : undefined;
}

/** What an item says besides its name, so that one that was only renamed is known again */
export function withoutName(item: unknown) {
  const { key, ...rest } = item as Value;
  return key === undefined ? { ...rest, value: undefined } : rest;
}

/**
 * Whether an item is another one by a new name, and says all else as that one does. A variation in
 * its own place is so with another share too, which it has from what is done to those beside it.
 */
export function isRenamed(
  from: unknown,
  to: unknown,
  list: string | number | undefined,
  isInPlace: boolean,
) {
  if (!isObject(from) || !isObject(to)) return false;
  const [was, is] =
    isInPlace && list === "variations" ? [omit(from, "weight"), omit(to, "weight")] : [from, to];
  return equal(withoutName(was), withoutName(is));
}

/**
 * The value that stands in `other` where a path leads in `value`. In a list it is the item of the
 * same name, wherever it is, as items may have been added, removed or moved.
 */
export function getCounterpart(value: unknown, other: unknown, path: Path): unknown {
  let current = value;
  let counterpart = other;
  for (const [index, part] of path.entries()) {
    if (Array.isArray(current) && Array.isArray(counterpart)) {
      const list = path[index - 1];
      const item = current[Number(part)];
      const name = nameOf(item, list);
      const position = Number(part);
      const isAsLong = current.length === counterpart.length;
      const names = current.map((each) => nameOf(each, list));
      counterpart =
        name === undefined
          ? counterpart[position]
          : (counterpart.find((candidate) => nameOf(candidate, list) === name) ??
            // An assertion that says it is something else by now is still the one in its place
            (list === "assertions" && isAsLong
              ? counterpart[position]
              : counterpart.find(
                  (candidate, index) =>
                    !names.includes(nameOf(candidate, list)) &&
                    isRenamed(candidate, item, list, isAsLong && index === position),
                )));
      current = item;
    } else {
      current = getAt(current, [part]);
      counterpart = getAt(counterpart, [part]);
    }
  }
  return counterpart;
}

/** What text says, read as a person would: `12` is a number, and `"12"` is text that says so */
export function readLoose(text: string): unknown {
  if (!needsQuotes(text) && !/^\s*["[{]/.test(text)) return text;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export const writeLoose = (value: unknown): string =>
  typeof value === "string" && (value === "" || !needsQuotes(value))
    ? value
    : (JSON.stringify(value) ?? "");
