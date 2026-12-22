// Values, objects and options as text, for telling one from another.

import type { HandleOptions } from "@featurevisor/schemas";

/** An object's number, the same while it is the same object, for telling apart what text cannot: values, classes and SDK instances. */
const objectIds = new WeakMap<object, number>();
let lastObjectId = 0;

export function idOf(object: object): number {
  let id = objectIds.get(object);
  if (id === undefined) objectIds.set(object, (id = ++lastObjectId));
  return id;
}

/**
 * A value as text, the same for values a check cannot tell apart. JSON writes a
 * `File`, a `Map` or a class instance with private state all as `{}`, so an
 * object of a class is told apart by which object it is, and one that says how
 * it is written, such as a `Date`, by its class and that text, so the same date
 * made again is the same value.
 */
export function valueKey(value: unknown): string {
  try {
    return (
      JSON.stringify(value, function (this: Record<string, unknown>, key, written) {
        if (typeof written === "bigint") return `\u0000${written}n`;
        const own = this[key];
        if (!own || typeof own !== "object" || Array.isArray(own)) return written;
        // A plain object's prototype is `Object.prototype`, of any realm, or none.
        const prototype = Object.getPrototypeOf(own);
        if (!prototype || !Object.getPrototypeOf(prototype)) return written;
        return typeof (own as { toJSON?: unknown }).toJSON === "function"
          ? [`\u0000${idOf(prototype)}`, written]
          : `\u0000${idOf(own)}`;
      }) ?? "undefined"
    );
  } catch {
    return String(value);
  }
}

/**
 * A value's key, worked out once for the same object while the caller runs, as a
 * validation's input is for each of its rows. It is forgotten straight after,
 * since an application can change an object it gave, as React Hook Form changes
 * its values.
 */
export function keyOnce(): (value: unknown) => string {
  let last: { value: unknown; key: string } | undefined;
  return (value) => {
    if (!last || last.value !== value) {
      if (!last) void Promise.resolve().then(() => (last = undefined));
      last = { value, key: valueKey(value) };
    }
    return last.key;
  };
}

/**
 * What options say that rendering reads: the checks and sources, by what
 * they are and what they read, and the form's messages. A function, of a check
 * or of a message, is read when it runs, so only where it sits counts, and one
 * written inline renders nothing again.
 */
export function shapeOf(options: HandleOptions<any, any> | undefined): string {
  if (!options) return "";
  const refine = (options.refine || []).map((each) => [
    each.key,
    each.path,
    each.reads,
    each.message,
  ]);
  const sources = (options.optionSources || []).map((each) => [
    each.key,
    each.path,
    each.reads,
    typeof each.search,
    typeof each.lookup,
  ]);
  try {
    return JSON.stringify([refine, sources, options.messages], (_key, value) =>
      typeof value === "function" ? "\u0000" : value,
    );
  } catch {
    return String(++lastObjectId);
  }
}
