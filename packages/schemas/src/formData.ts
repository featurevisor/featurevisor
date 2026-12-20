import { isObjectNode, nonNullBranch, takesNull } from "./derived.js";
import { isNode, isPlainObject, resolveNode, type Resolve } from "./engine.js";
import { hasOwn, ownValue, parsePath, setOwn, type PathStep } from "./paths.js";
import { locate } from "./store.js";

type Container = Record<string, unknown> | unknown[];

/** What a `number` field reads: a decimal with a point and an exponent, as number inputs post them. */
const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
/** What an `integer` field reads: a sign and digits, so `55.000` or `1e3` stay text its type refuses. */
const INTEGER = /^[+-]?\d+$/;

/** The one kind every listed value has, so `enum: [1, 2]` reads as a number, or undefined. */
function listedType(values: unknown[]): string | undefined {
  const kinds = values.filter((value) => value !== null).map((value) => typeof value);
  if (kinds.length === 0 || kinds.some((kind) => kind !== kinds[0])) return undefined;
  return kinds[0] === "number" || kinds[0] === "boolean" ? kinds[0] : undefined;
}

/** The rules a field's text is read by: a nullable field's are its other branch's. */
function fieldType(node: unknown, resolve: Resolve): string | undefined {
  const resolved = resolveNode(node, resolve);
  if (!resolved) return undefined;
  if (typeof resolved.type === "string") return resolved.type;
  if (Array.isArray(resolved.enum)) return listedType(resolved.enum);
  if ("const" in resolved) return listedType([resolved.const]);
  if (Array.isArray(resolved.oneOf)) {
    const branch = nonNullBranch(resolved, resolve);
    if (branch && typeof branch.type === "string") return branch.type;
  }
  return undefined;
}

/** Text from a form, read by the type it fills. A file stays as it is. */
function readText(raw: FormDataEntryValue, type: string | undefined): unknown {
  if (typeof raw !== "string") return raw;
  if (type === "integer" || type === "number") {
    const trimmed = raw.trim();
    if (!(type === "integer" ? INTEGER : NUMBER).test(trimmed)) return raw;
    const number = Number(trimmed);
    // One a number cannot hold stays the text it was, which its rules refuse, rather than another number.
    const held =
      type === "integer" && Number.isInteger(number)
        ? Number.isSafeInteger(number)
        : Number.isFinite(number);
    return held ? number : raw;
  }
  if (type === "boolean") {
    if (raw === "on" || raw === "true") return true;
    if (raw === "false") return false;
  }
  return raw;
}

/** A step's key in the object or array it names. */
function keyOf(step: PathStep): string | number {
  return step.kind === "index" ? step.index : step.kind === "key" ? step.key : "*";
}

/**
 * Sets a value at a path, making the objects and arrays on the way. With `keep`,
 * an existing value stays. A path that would leave more gaps in the lists on
 * its way than `room` has left sets nothing, so a few names never fill
 * millions of rows.
 */
function setAt(
  root: Record<string, unknown>,
  steps: PathStep[],
  value: unknown,
  room: { gaps: number },
  keep?: boolean,
): void {
  // The gaps the path leaves in the lists it passes and those it makes, before anything is set.
  let gaps = 0;
  let at: unknown = root;
  for (const step of steps) {
    const length = Array.isArray(at) ? at.length : 0;
    if (step.kind === "index" && step.index > length) gaps += step.index - length;
    at =
      step.kind !== "items" && at && typeof at === "object" ? ownValue(at, keyOf(step)) : undefined;
  }
  if (gaps > room.gaps) return;
  room.gaps -= gaps;

  let container: Container = root;
  for (let index = 0; index < steps.length; index++) {
    const step = steps[index];
    const last = index === steps.length - 1;
    const next = steps[index + 1];
    const makeChild = (): Container =>
      next && (next.kind === "index" || next.kind === "items") ? [] : {};

    if (step.kind === "items") {
      const list = container as unknown[];
      if (last) list.push(value);
      else {
        const child = makeChild();
        list.push(child);
        container = child;
      }
      continue;
    }

    const key = keyOf(step);
    const holder = container as Record<string | number, unknown>;
    if (last) {
      if (!keep || ownValue(holder, key) === undefined) setOwn(holder, key, value);
    } else {
      const existing = ownValue(holder, key);
      const child = (
        typeof existing === "object" && existing !== null ? existing : makeChild()
      ) as Container;
      setOwn(holder, key, child);
      container = child;
    }
  }
}

/** Keeps the row an empty input sits in, so the rows after it keep their indices. */
function keepRow(
  root: Record<string, unknown>,
  steps: PathStep[],
  node: unknown,
  resolve: Resolve,
  room: { gaps: number },
): void {
  for (let end = steps.length - 1; end >= 0; end--) {
    if (steps[end].kind !== "index") continue;
    const row = steps.slice(0, end + 1);
    const located = locate(resolve, node, row);
    if (located && isObjectNode(resolveNode(located.node, resolve))) {
      setAt(root, row, {}, room, true);
      return;
    }
  }
}

/**
 * Settles a value read from a form by its schema. A row of objects no input
 * named reads as `{}`, so every row keeps its index, while other lists close
 * their gaps. An unchecked box reads as `false`, and a required list with
 * nothing chosen as `[]`, since neither sends anything. That holds at every
 * depth, so an object nothing was sent for holds them too, unless it is one
 * of the objects around it, as in a schema that references itself. An optional
 * one is filled only when that is all it requires, so one that needs a text
 * field stays absent. `above`
 * names those objects: a schema by its hash, which a view's copies keep, and
 * any other object by itself.
 */
function settle(
  node: unknown,
  value: unknown,
  resolve: Resolve,
  above: unknown[] = [],
  absent?: boolean,
): unknown {
  const resolved = resolveNode(node, resolve, value);
  const rules = resolved && nonNullBranch(resolved, resolve, value);
  if (Array.isArray(value)) {
    const items = rules && rules.type === "array" ? rules.items : undefined;
    const rows = isObjectNode(resolveNode(items, resolve));
    const list: unknown[] = [];
    for (let index = 0; index < value.length; index++) {
      if (value[index] !== undefined || rows)
        list.push(settle(items, value[index] === undefined ? {} : value[index], resolve, above));
    }
    return list;
  }
  const self = rules && (rules.hash || rules);
  if (!isPlainObject(value) || !rules || (absent && above.indexOf(self) !== -1)) return value;
  const inside = above.concat([self]);
  const properties = isNode(rules.properties) ? rules.properties : {};
  const required = Array.isArray(rules.required) ? (rules.required as string[]) : [];
  for (const key of Object.keys(value)) {
    const child = hasOwn(properties, key) ? properties[key] : rules.additionalProperties;
    setOwn(value, key, settle(child, value[key], resolve, inside));
  }
  for (const key of Object.keys(properties)) {
    if (ownValue(value, key) !== undefined) continue;
    const type = fieldType(properties[key], resolve);
    if (type === "boolean") setOwn(value, key, false);
    else if (type === "array" && required.indexOf(key) !== -1) setOwn(value, key, []);
    else if (type === "object") {
      const filled = settle(properties[key], {}, resolve, inside, true) as Record<string, unknown>;
      // An optional object is filled only when what it fills in is all it needs, so one with a
      // required text field nobody sent stays absent rather than failing.
      const node = resolveNode(properties[key], resolve);
      const needs = node && nonNullBranch(node, resolve)?.required;
      if (
        Object.keys(filled).length > 0 &&
        (required.indexOf(key) !== -1 ||
          !Array.isArray(needs) ||
          needs.every((name) => ownValue(filled, String(name)) !== undefined))
      )
        setOwn(value, key, filled);
    }
  }
  return value;
}

/** What a form posts: `FormData`, `URLSearchParams`, a raw urlencoded body or `[name, value]` pairs in order. */
export type FormInput = FormData | URLSearchParams | string | Iterable<readonly [string, string]>;

const SHAPES =
  "fromFormData takes FormData, URLSearchParams, a urlencoded string or [name, value] pairs";

/**
 * The entries a form posted, in order. `FormData` and `URLSearchParams` keep
 * their own, files included, while a raw body and pairs are read by
 * `URLSearchParams`, so they decode exactly as a browser does.
 */
function entriesOf(data: FormInput): Array<[string, FormDataEntryValue]> {
  const form = data as unknown as {
    getAll?: unknown;
    entries?: () => Iterable<[string, FormDataEntryValue]>;
  };
  if (
    data !== null &&
    typeof data === "object" &&
    typeof form.getAll === "function" &&
    typeof form.entries === "function"
  )
    return Array.from(form.entries());
  if (
    typeof data === "string" ||
    (data !== null &&
      typeof data === "object" &&
      typeof (data as Iterable<unknown>)[Symbol.iterator] === "function")
  ) {
    let params: URLSearchParams;
    try {
      params = new URLSearchParams(data as string | string[][]);
    } catch {
      throw new TypeError(SHAPES);
    }
    return Array.from(params.entries());
  }
  throw new TypeError(SHAPES);
}

/**
 * Reads what a form posts by a schema's types: names such as
 * `address.city` or `items[0].name` nest, a name given several times fills an
 * array field, an empty string is absent, or `null` for a nullable field,
 * numbers and booleans are read from their text, and names the schema does
 * not describe are left out. So is a name with an index no smaller than the
 * number of entries, and one that would leave the lists more gaps than that
 * number, since no form sends either.
 */
export function readFormData(node: unknown, data: FormInput, resolve: Resolve): unknown {
  const result: Record<string, unknown> = {};
  const entries = entriesOf(data);
  const room = { gaps: entries.length };

  for (const [name, raw] of entries) {
    let steps = parsePath(name);
    if (
      steps.length === 0 ||
      steps.some((step) => step.kind === "index" && step.index >= entries.length)
    )
      continue;

    let field = locate(resolve, node, steps);
    if (!field) continue;

    if (raw === "") {
      // Clearing a nullable field is how a form sets it to null.
      if (takesNull(field.node, resolve) && fieldType(field.node, resolve) !== "array")
        setAt(result, steps, null, room);
      else keepRow(result, steps, node, resolve, room);
      continue;
    }

    const resolved = resolveNode(field.node, resolve);
    // A name given several times, or written `tags[]`, fills an array field.
    if (resolved && resolved.type === "array" && steps[steps.length - 1].kind !== "items") {
      steps = [...steps, { kind: "items" }];
      field = locate(resolve, node, steps);
      if (!field) continue;
    }

    setAt(result, steps, readText(raw, fieldType(field.node, resolve)), room);
  }

  return settle(node, result, resolve);
}
