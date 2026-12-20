import type { PathKey } from "./types.js";

/** Whether a key is the object's own, never one it inherits such as `constructor`. */
export function hasOwn(object: object, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

/** A map's own value for a key, or undefined for a key it lacks or only inherits, such as `constructor`. */
export function ownValue(map: object, key: PropertyKey): unknown {
  return hasOwn(map, key) ? (map as Record<PropertyKey, unknown>)[key] : undefined;
}

/**
 * Sets an own property, so a key such as `__proto__` stays a key and never reaches a prototype.
 * Only a key the object inherits needs defining, and setting any other is many times faster.
 */
export function setOwn(object: object, key: PropertyKey, value: unknown): void {
  if (!(key in object) || hasOwn(object, key)) {
    (object as Record<PropertyKey, unknown>)[key] = value;
    return;
  }
  Object.defineProperty(object, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

/**
 * Copies each source's own keys onto the target, as `setOwn` sets them, so a
 * key such as `__proto__` from a datafile stays a key. Object spread would do
 * it too, but the build compiles spread to `Object.assign`, which sets keys
 * and so lets `__proto__` replace the target's prototype.
 */
export function assignOwn<T extends object>(target: T, ...sources: unknown[]): T {
  for (const source of sources) {
    if (!source || typeof source !== "object") continue;
    for (const key of Object.keys(source))
      setOwn(target, key, (source as Record<string, unknown>)[key]);
  }
  return target;
}

/**
 * One step of a field path: an object key, an array index, every item of an
 * array (`[]`), or every value of an object that allows any key (`*`).
 */
export type PathStep =
  | { kind: "key"; key: string }
  | { kind: "index"; index: number }
  | { kind: "items" }
  | { kind: "values" };

// An index is at most nine digits, so every SDK holds it in a 32 bit integer, and a longer number is a key.
const INDEX = /^(0|[1-9][0-9]{0,8})$/;

/** Whether `parsePath` reads a key as that one key, so `2fa` does and `2`, `*` and `a.b` do not. */
export function readsAsKey(key: string): boolean {
  return key !== "" && key !== "*" && !INDEX.test(key) && !/[.[\]]/.test(key);
}

/**
 * Reads a field path as form libraries write it: `address.city`, `items.0.name`,
 * `items[0].name`, `items[].name` or `labels.*`. A number after a dot or in
 * brackets is an index, so `items.0` and `items[0]` are the same.
 */
export function parsePath(path: string): PathStep[] {
  const steps: PathStep[] = [];
  if (path === "") return steps;
  let index = 0;
  let key = "";
  // A step's text is `*`, an index or a key, read before a bracket's quotes go, so `["0"]` is the key `0`.
  const push = (text: string, name = text) =>
    steps.push(
      text === "*"
        ? { kind: "values" }
        : INDEX.test(text)
          ? { kind: "index", index: Number(text) }
          : { kind: "key", key: name },
    );
  const flushKey = () => {
    if (key !== "") push(key);
    key = "";
  };
  while (index < path.length) {
    const char = path[index];
    if (char === ".") {
      flushKey();
      index++;
    } else if (char === "[") {
      flushKey();
      const end = path.indexOf("]", index);
      const inside = end === -1 ? path.slice(index + 1) : path.slice(index + 1, end);
      if (inside === "") steps.push({ kind: "items" });
      else push(inside, inside.replace(/^["']|["']$/g, ""));
      index = end === -1 ? path.length : end + 1;
    } else {
      key += char;
      index++;
    }
  }
  flushKey();
  return steps;
}

/** A path as a field name with dots, such as `items.0.name`, the names forms give their inputs. */
export function formatPath(path: ReadonlyArray<PathKey>): string {
  if (path.length === 1) return String(path[0]);
  let text = "";
  for (let index = 0; index < path.length; index++)
    text += index === 0 ? String(path[index]) : `.${String(path[index])}`;
  return text;
}

/** Whether `inner` is `outer` or a path inside it. */
export function isAtOrInside(
  inner: ReadonlyArray<PathKey>,
  outer: ReadonlyArray<PathKey>,
): boolean {
  if (inner.length < outer.length) return false;
  for (let index = 0; index < outer.length; index++) {
    if (String(inner[index]) !== String(outer[index])) return false;
  }
  return true;
}

/** Whether a concrete path matches a path with `[]` and `*` steps, at or inside it. */
export function matchesSteps(path: ReadonlyArray<PathKey>, steps: PathStep[]): boolean {
  if (path.length < steps.length) return false;
  for (let index = 0; index < steps.length; index++) {
    const step = steps[index];
    const part = path[index];
    if (step.kind === "items" || step.kind === "values") continue;
    if (step.kind === "index" && String(part) !== String(step.index)) return false;
    if (step.kind === "key" && String(part) !== step.key) return false;
  }
  return true;
}

/**
 * Orders names by their Unicode code points, which every SDK can do whatever
 * its strings' encoding, where JavaScript's own sort compares UTF-16 units.
 */
export function compareNames(a: string, b: string): number {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const x = a.codePointAt(i)!;
    const y = b.codePointAt(j)!;
    if (x !== y) return x - y;
    i += x > 0xffff ? 2 : 1;
    j += y > 0xffff ? 2 : 1;
  }
  return (i < a.length ? 1 : 0) - (j < b.length ? 1 : 0);
}
