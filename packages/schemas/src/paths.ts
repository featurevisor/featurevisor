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

/**
 * The most steps of a path a form name or a field can place a value by, twice
 * what a value can nest through references, so a name a request makes up never
 * runs the stack out.
 */
export const MAX_PATH_STEPS = 256;

/** Whether `parsePath` reads a key as that one key, so `2fa` does and `2`, `*` and `a.b` do not. */
export function readsAsKey(key: string): boolean {
  return key !== "" && key !== "*" && !INDEX.test(key) && !/[.[\]]/.test(key);
}

/**
 * A key in brackets, quoted as JSON quotes text, for a key `parsePath` would
 * read otherwise: one with a dot, a bracket or nothing in it, `*`, or digits
 * that read as an index.
 */
function quotedKey(key: string): string {
  return `[${JSON.stringify(key)}]`;
}

/** A path with a key after it: by a dot, or quoted in brackets where a path would read the key otherwise. */
export function joinKey(at: string, key: string): string {
  if (!readsAsKey(key)) return at + quotedKey(key);
  return at === "" ? key : `${at}.${key}`;
}

/** Two paths as one, the second written from where the first ends, which may start with a bracket. */
export function joinPaths(at: string, path: string): string {
  if (at === "" || path === "") return at + path;
  return path.charAt(0) === "[" ? at + path : `${at}.${path}`;
}

/**
 * A path as a handle writes it, the one writer of paths: keys by dots, each
 * quoted in brackets where a path would read it otherwise, such as
 * `labels["member.joined"]`, indexes by dots, `[]` for every item and `*` for
 * every value.
 */
export function formatSteps(steps: ReadonlyArray<PathStep>): string {
  let text = "";
  for (const step of steps) {
    if (step.kind === "key") text = joinKey(text, step.key);
    else if (step.kind === "index")
      text = text === "" ? String(step.index) : `${text}.${step.index}`;
    else if (step.kind === "items") text += "[]";
    else text = text === "" ? "*" : `${text}.*`;
  }
  return text;
}

/**
 * The text of a key quoted in brackets, from the quote at `start`, and where
 * the bracket after it closes, or undefined where no bracket follows the
 * closing quote. A backslash escapes the next character, and double quotes
 * read as JSON reads them.
 */
function readQuoted(path: string, start: number): { key: string; end: number } | undefined {
  const quote = path[start];
  for (let index = start + 1; index < path.length; index++) {
    const char = path[index];
    if (char === "\\") {
      index++;
      continue;
    }
    if (char !== quote) continue;
    if (path[index + 1] !== "]") return undefined;
    const inside = path.slice(start + 1, index);
    let key = inside.replace(/\\(.)/g, "$1");
    if (quote === '"')
      try {
        key = JSON.parse(`"${inside}"`) as string;
      } catch {
        // An escape JSON does not know stands for the character after it.
      }
    return { key, end: index + 1 };
  }
  return undefined;
}

/**
 * Reads a field path as form libraries write it: `address.city`, `items.0.name`,
 * `items[0].name`, `items[].name` or `labels.*`. A number after a dot or in
 * brackets is an index, so `items.0` and `items[0]` are the same. A key in
 * quotes in brackets is that key, whatever it holds, so `labels["member.joined"]`
 * and `labels["2024"]` are keys, as `formatSteps` writes them.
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
      const quoted =
        path[index + 1] === '"' || path[index + 1] === "'"
          ? readQuoted(path, index + 1)
          : undefined;
      if (quoted) {
        steps.push({ kind: "key", key: quoted.key });
        index = quoted.end + 1;
        continue;
      }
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

/**
 * A path as a field name with dots, such as `items.0.name`, the names forms
 * give their inputs: indexes by dots, and keys as `formatSteps` writes them,
 * quoted where a path would read them otherwise.
 */
export function formatPath(path: ReadonlyArray<PathKey>): string {
  if (path.length === 1 && typeof path[0] === "string" && readsAsKey(path[0])) return path[0];
  let text = "";
  for (let index = 0; index < path.length; index++) {
    const part = path[index];
    text =
      typeof part === "number"
        ? text === ""
          ? String(part)
          : `${text}.${part}`
        : joinKey(text, String(part));
  }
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

/**
 * Paths by their steps, which says whether any of them sits at or inside a
 * place without looking at each, since a long list can have as many issues as
 * it has places to ask about.
 */
export class PathTree {
  private readonly root: PathPart = { inside: new Map() };
  private any = false;

  add(path: ReadonlyArray<PathKey>): void {
    let part = this.root;
    this.any = true;
    for (const step of path) {
      const key = String(step);
      let next = part.inside.get(key);
      if (!next) part.inside.set(key, (next = { inside: new Map() }));
      part = next;
    }
  }

  /** Whether a path added is `path`, or one inside it. */
  reaches(path: ReadonlyArray<PathKey>): boolean {
    let part: PathPart | undefined = this.root;
    for (let index = 0; part && index < path.length; index++)
      part = part.inside.get(String(path[index]));
    return this.any && !!part;
  }
}

interface PathPart {
  readonly inside: Map<string, PathPart>;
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
