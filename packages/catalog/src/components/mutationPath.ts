import { isPlain } from "./valueShape";

/**
 * Where a mutation goes in a value, such as `cta.label` or `methods[key=card].fee:remove`, in its
 * parts. SDKs leave a value as it is where there is nothing at the place, without a word, so
 * that is for whoever writes and reads it to be told.
 */

type Parts = Record<string, unknown>;

/** `cta.label` and `items[key=a.b]:append` in parts */
export const splitPath = (path: string) =>
  path.split(/\.(?![^[]*\])|(?=\[)|(?=:[a-zA-Z]+$)/).filter(Boolean);

/** The same without the operation at its end, such as `append`, which comes by itself */
export function readPath(path: string): [parts: string[], operation?: string] {
  const parts = splitPath(path);
  return parts[parts.length - 1]?.startsWith(":") ? [parts, parts.pop()!.slice(1)] : [parts];
}

export const joinPath = (parts: string[]) =>
  parts.reduce((path, part) => path + (path && !/^[[:]/.test(part) ? "." : "") + part, "");

/** `[key=card]` as its two words, the second of which may be in quotes */
export function readSelector(part: string): [name: string, chosen: string] | undefined {
  const [, name, chosen] = /^\[([^=\]]+)=(.*)\]$/s.exec(part) || [];
  return name === undefined
    ? undefined
    : [name.trim(), chosen.trim().replace(/^(["'])(.*)\1$/s, "$2")];
}

/** The first item that says what a selector asks for, which is the one that is changed */
export function findItem(items: unknown[], [name, chosen]: [string, string]): number {
  return items.findIndex((item) => {
    if (isPlain(item) || Array.isArray(item) || !(name in (item as Parts))) return false;
    const value = (item as Parts)[name];
    return isPlain(value) && String(value) === chosen;
  });
}

/** What is at a place, or undefined where nothing is */
export function getPlace(value: unknown, path: string): unknown {
  return splitPath(path).reduce<unknown>((current, part) => {
    if (isPlain(current)) return undefined;
    if (!Array.isArray(current)) return (current as Parts)[part];
    const selector = readSelector(part);
    return current[selector ? findItem(current, selector) : Number(part.replace(/[[\]]/g, ""))];
  }, value);
}

const ADDS = ["append", "prepend", "appendUnique"];

/** What is not there of the way a change goes, where that has it do nothing */
export function findMissing(value: unknown, path: string): string | undefined {
  const [parts, operation] = readPath(path);
  let current = value;
  for (const [index, part] of parts.entries()) {
    const isLast = index === parts.length - 1;
    // Of a kind that it does not go into, which lint has a word for
    if (current === undefined || (isPlain(current) && current !== null)) return undefined;
    if (current === null) return parts[index - 1] ?? part;
    if (Array.isArray(current)) {
      const selector = readSelector(part);
      const position = selector ? findItem(current, selector) : Number(part.replace(/[[\]]/g, ""));
      const isNext = isLast && operation === undefined && position === current.length;
      if (isNext) return undefined;
      if (position < 0 || position >= current.length) return part;
      current = current[position];
    } else {
      // What is set at the end is there from then on, and so is a list that something is added to
      const isMade = isLast && (operation === undefined || ADDS.includes(operation));
      if (!(part in (current as Parts))) return isMade ? undefined : part;
      current = (current as Parts)[part];
    }
  }
  return undefined;
}

/** Whether a change can bring in a place that others then change, as one that adds an item does */
function adds(path: string, value: unknown) {
  const [, operation] = readPath(path);
  if (operation === "remove" || operation === "removeValue") return false;
  return operation !== undefined || !isPlain(value);
}

/** Every value that a variable has somewhere, and every change that is made to one of them */
export interface Reached {
  /** Whole values, its default among them */
  values: unknown[];
  changes: Array<[path: string, value: unknown]>;
}

const partsOf = (value: unknown): Parts => (isPlain(value) ? {} : (value as Parts));

/** Each change of a mutation, which is one object or a list of them where their order matters */
export function getMutationEntries(value: unknown): Array<[string, unknown]> {
  const entries = (item: unknown): Array<[string, unknown]> =>
    Array.isArray(item) ? [] : Object.entries(partsOf(item));
  return Array.isArray(value) ? value.flatMap(entries) : entries(value);
}

/** Lists by environment, or one for all of them */
const listsOf = (value: unknown): Parts[] =>
  (Array.isArray(value) ? value : Object.values(partsOf(value)).flat()).map(partsOf);

function reachOverrides(overrides: unknown, reached: Reached) {
  for (const override of listsOf(overrides)) {
    if (override.value !== undefined) reached.values.push(override.value);
    reached.changes.push(...getMutationEntries(override.mutate));
    reachOverrides(override.overrides, reached);
  }
}

/** What is said of a variable's value in its definition, unless it takes that from others */
export function getReached(variable: unknown): Reached | undefined {
  const { defaultValue, compose, overrides } = partsOf(variable);
  if (defaultValue === undefined || compose !== undefined) return undefined;
  const reached: Reached = { values: [defaultValue], changes: [] };
  reachOverrides(overrides, reached);
  return reached;
}

/** Which variable of a feature a key is about, such as `hero` for `hero.title` */
const isAbout = (key: string, name: string) =>
  key === name || (key.startsWith(name) && /^[.:[]/.test(key.slice(name.length)));

/** The same for a variable of a feature, which its variations, rules and force entries set */
export function getReachedIn(feature: unknown, name: string): Reached | undefined {
  const { variablesSchema, variations, rules, force } = partsOf(feature);
  const { defaultValue } = partsOf(partsOf(variablesSchema)[name]);
  if (defaultValue === undefined) return undefined;
  const reached: Reached = { values: [defaultValue], changes: [] };
  for (const entry of [variations, rules, force].flatMap(listsOf)) {
    for (const [key, value] of Object.entries(partsOf(entry.variables))) {
      if (key === name) reached.values.push(value);
      else if (isAbout(key, name)) reached.changes.push([key.slice(name.length), value]);
    }
    reachOverrides(partsOf(entry.variableOverrides)[name], reached);
  }
  return reached;
}

/** The variable a key such as `hero.title` is about, and where in it */
export function readKey(feature: unknown, key: string): [name: string, path: string] | undefined {
  const names = Object.keys(partsOf(partsOf(feature).variablesSchema));
  const name = names.sort((a, b) => b.length - a.length).find((each) => isAbout(key, each));
  return name === undefined ? undefined : [name, key.slice(name.length).replace(/^\./, "")];
}

/**
 * What a change finds nothing at, said for whoever reads it. Which value it is made to depends on
 * who asks, so it is only said where none of them has the place and nothing else may bring it in.
 */
export function tellMissing({ values, changes }: Reached, path: string): string | undefined {
  const known = values.filter((value) => value !== undefined);
  if (known.length === 0) return undefined;
  const missing = known.map((value) => findMissing(value, path));
  const [first] = missing;
  if (first === undefined || missing.some((each) => each === undefined)) return undefined;
  const [root] = splitPath(path);
  const isBrought = changes.some(([other, value]) => {
    const [otherRoot = ":"] = splitPath(other);
    // `:append` and `[0]` are both about the list itself
    return adds(other, value) && (otherRoot === root || /^[:[]/.test(otherRoot));
  });
  if (isBrought) return undefined;
  const selector = readSelector(first);
  if (selector) return `No item has the ${selector[0]} ${selector[1] || "asked for"}`;
  return /^\[/.test(first) ? `There is no item ${first.slice(1, -1)}` : `There is no ${first}`;
}
