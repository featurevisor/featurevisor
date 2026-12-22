import { getRenderAs, isObjectNode, nonNullBranch, nullableOf, takesNull } from "./derived.js";
import {
  isNode,
  isPlainObject,
  MAX_REFERENCE_DEPTH,
  referenceOf,
  resolveNode,
  type Resolve,
} from "./engine.js";
import { describeKeywords, readKeywords, type Reader } from "./keywords.js";
import { hasOwn, MAX_PATH_STEPS, ownValue, parsePath, setOwn, type PathStep } from "./paths.js";
import { locate, type Walk } from "./store.js";
import { variantFor } from "./variants.js";
import type { Adjust } from "./view.js";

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

/** The kind several branches' texts are read as: the single values they all hold, or undefined where they differ. */
function agreedKind(kinds: ReadonlyArray<string | undefined>): string | undefined {
  const [first] = kinds;
  if (kinds.every((kind) => kind === first))
    return first === "object" || first === "array" ? undefined : first;
  return kinds.every((kind) => kind === "integer" || kind === "number") ? "number" : undefined;
}

/**
 * The kind of value a field's text fills. A nullable field's is its other
 * branch's, and that of a `oneOf` of several, such as choices written as
 * constants, is the kind they all have.
 */
function fieldType(
  node: unknown,
  resolve: Resolve,
  /** The nodes on the way, so a schema that comes back to itself stops. */
  seen: unknown[] = [],
): string | undefined {
  const resolved = resolveNode(node, resolve);
  if (!resolved || seen.indexOf(resolved) !== -1) return undefined;
  if (typeof resolved.type === "string") return resolved.type;
  if (Array.isArray(resolved.enum)) return listedType(resolved.enum);
  if ("const" in resolved) return listedType([resolved.const]);
  if (!Array.isArray(resolved.oneOf)) return undefined;
  const inside = seen.concat([resolved]);
  const kinds = resolved.oneOf
    .map((branch) => resolveNode(branch, resolve))
    .filter((branch) => branch && branch.const !== null)
    .map((branch) => fieldType(branch, resolve, inside));
  return kinds.length === 1 ? kinds[0] : agreedKind(kinds);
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

/**
 * Whether a form entry is what a browser posts for a file input nobody used: a
 * file with no name and nothing in it, which reads as an empty text does.
 */
function isEmptyFile(raw: FormDataEntryValue): boolean {
  if (typeof raw !== "object" || raw === null) return false;
  const file = raw as { name?: unknown; size?: unknown };
  return file.name === "" && file.size === 0;
}

/** Keys that lead to an object's prototype, which no name a form posts may reach. */
const UNSAFE_KEYS = ["__proto__", "prototype", "constructor"];

/**
 * A list as it is read: its rows by index, then those `[]` or a repeated name
 * add, in the order they were posted. Its rows are numbered from 0 in that
 * order once everything is read, so a form that removed a row reads the rest.
 */
class Rows {
  // Index keys of an object come in ascending order, and nothing else is ever a key here.
  readonly byIndex: Record<number, unknown> = Object.create(null);
  readonly added: unknown[] = [];
}

type Holder = Record<string, unknown> | Rows;

function isHolder(value: unknown): value is Holder {
  return value instanceof Rows || isPlainObject(value);
}

/**
 * Sets a value at a path, making the objects and lists on the way. With `keep`,
 * an existing value stays. A path whose steps do not fit what is there, such
 * as an index into an object, sets nothing.
 */
function setAt(
  root: Record<string, unknown>,
  steps: PathStep[],
  value: unknown,
  keep?: boolean,
): void {
  let holder: Holder = root;
  for (let index = 0; index < steps.length; index++) {
    const step = steps[index];
    const last = index === steps.length - 1;
    const next = steps[index + 1];
    const child = (existing: unknown): Holder =>
      isHolder(existing)
        ? existing
        : next && (next.kind === "index" || next.kind === "items")
          ? new Rows()
          : {};

    if (holder instanceof Rows) {
      if (step.kind === "items") {
        const made = last ? value : child(undefined);
        holder.added.push(made);
        if (last) return;
        holder = made as Holder;
        continue;
      }
      if (step.kind !== "index") return;
      const existing: unknown = holder.byIndex[step.index];
      if (last) {
        if (!keep || existing === undefined) holder.byIndex[step.index] = value;
        return;
      }
      holder = holder.byIndex[step.index] = child(existing);
      continue;
    }

    if (step.kind !== "key") return;
    const existing: unknown = ownValue(holder, step.key);
    if (last) {
      if (!keep || existing === undefined) setOwn(holder, step.key, value);
      return;
    }
    const made = child(existing);
    setOwn(holder, step.key, made);
    holder = made;
  }
}

/** A value as it was read, with each list's rows numbered from 0 in index order, then those added. */
function finish(value: unknown): unknown {
  if (value instanceof Rows) {
    const rows: unknown[] = [];
    for (const index of Object.keys(value.byIndex)) rows.push(finish(value.byIndex[Number(index)]));
    for (const row of value.added) rows.push(finish(row));
    return rows;
  }
  if (isPlainObject(value))
    for (const key of Object.keys(value)) setOwn(value, key, finish(value[key]));
  return value;
}

/** Keeps the row of objects an empty input sits in, so a row whose inputs were all empty is still posted. */
function keepRow(
  root: Record<string, unknown>,
  steps: PathStep[],
  find: (steps: PathStep[]) => { node: unknown } | undefined,
  resolve: Resolve,
): void {
  for (let end = steps.length - 1; end >= 0; end--) {
    if (steps[end].kind !== "index") continue;
    const row = steps.slice(0, end + 1);
    const located = find(row);
    const rules = located && resolveNode(located.node, resolve);
    // A row that can be null is the object of its other branch.
    if (rules && isObjectNode(nonNullBranch(rules, resolve))) {
      setAt(root, row, {}, true);
      return;
    }
  }
}

/**
 * The rules a node has for a value: with the mutations that match it applied,
 * through references, the variant the value chooses and a nullable one's other
 * branch, as validating walks them.
 */
function rulesFor(
  node: unknown,
  value: unknown,
  resolve: Resolve,
  adjust: Adjust,
): Record<string, unknown> | undefined {
  let current = adjust(node, value);
  for (let depth = 0; depth <= MAX_REFERENCE_DEPTH; depth++) {
    if (!isNode(current)) return undefined;
    const next =
      typeof current.schema === "string"
        ? referenceOf(current, resolve)
        : variantFor(current, value, resolve) || nullableOf(current, resolve, value);
    if (!next) return current;
    current = adjust(next, value);
  }
  return undefined;
}

/**
 * Settles a value read from a form by its schema. An unchecked box reads as
 * `false`, and a required list with nothing chosen as `[]`, since neither
 * sends anything. That holds at every depth, so a required object nothing was
 * sent for holds them too, unless it is one of the objects around it, as in a
 * schema that references itself. An optional object nothing was sent for
 * stays absent, whatever it requires, as a form that never touched it leaves
 * it. `above` names those objects: a schema by its hash, which a view's copies
 * keep, and any other object by itself.
 */
function settle(
  node: unknown,
  value: unknown,
  resolve: Resolve,
  adjust: Adjust,
  above: unknown[] = [],
  absent?: boolean,
): unknown {
  const rules = rulesFor(node, value, resolve, adjust);
  if (Array.isArray(value)) {
    const items = rules && rules.type === "array" ? rules.items : undefined;
    return value.map((row) => settle(items, row, resolve, adjust, above));
  }
  const self = rules && (rules.hash || rules);
  if (!isPlainObject(value) || !rules || (absent && above.indexOf(self) !== -1)) return value;
  const inside = above.concat([self]);
  const properties = isNode(rules.properties) ? rules.properties : {};
  const required = Array.isArray(rules.required) ? (rules.required as string[]) : [];
  for (const key of Object.keys(value)) {
    const child = hasOwn(properties, key) ? properties[key] : rules.additionalProperties;
    setOwn(value, key, settle(child, value[key], resolve, adjust, inside));
  }
  for (const key of Object.keys(properties)) {
    if (ownValue(value, key) !== undefined) continue;
    const type = fieldType(properties[key], resolve);
    // Only a box reads unticked as false. A yes or no question nobody answered is missing.
    if (getRenderAs(properties[key], resolve) === "boolean") setOwn(value, key, false);
    else if (type === "array" && required.indexOf(key) !== -1) setOwn(value, key, []);
    else if (type === "object" && required.indexOf(key) !== -1) {
      const filled = settle(properties[key], {}, resolve, adjust, inside, true) as Record<
        string,
        unknown
      >;
      if (Object.keys(filled).length > 0) setOwn(value, key, filled);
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
export function entriesOf(data: FormInput): Array<[string, FormDataEntryValue]> {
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
 * Where each row a reading kept sits once its list is numbered from 0, by the
 * index it was posted under, so the next reading finds each row's value.
 */
export interface RowPlaces {
  readonly keys?: Record<string, RowPlaces>;
  readonly rows?: {
    /** The place of each row, by the index it was posted under. */
    readonly place: Record<number, number>;
    readonly at: Record<number, RowPlaces>;
  };
}

/** The places of a reading's rows, before its lists are numbered from 0. */
function placesOf(value: unknown): RowPlaces | undefined {
  if (value instanceof Rows) {
    const place: Record<number, number> = Object.create(null);
    let count = 0;
    const at: Record<number, RowPlaces> = Object.create(null);
    for (const key of Object.keys(value.byIndex)) {
      const index = Number(key);
      place[index] = count++;
      const inner = placesOf(value.byIndex[index]);
      if (inner) at[index] = inner;
    }
    return { rows: { place, at } };
  }
  if (!isPlainObject(value)) return undefined;
  let keys: Record<string, RowPlaces> | undefined;
  for (const key of Object.keys(value)) {
    const inner = placesOf(value[key]);
    if (inner) setOwn((keys ||= Object.create(null) as Record<string, RowPlaces>), key, inner);
  }
  return keys && { keys };
}

/**
 * A name's steps with each index as the place its row has in the last reading,
 * whose rows are numbered from 0, so the row's value is found. A row the last
 * reading did not keep has no value, and reads as any row does.
 */
function placedSteps(steps: PathStep[], places: RowPlaces | undefined): PathStep[] {
  let at = places;
  return steps.map((step): PathStep => {
    if (step.kind === "key") {
      at = at && at.keys ? (ownValue(at.keys, step.key) as RowPlaces | undefined) : undefined;
      return step;
    }
    if (step.kind !== "index") {
      at = undefined;
      return step;
    }
    const rows = at && at.rows;
    const position = rows && rows.place[step.index];
    at = rows ? rows.at[step.index] : undefined;
    if (position === undefined) return { kind: "items" };
    return position === step.index ? step : { kind: "index", index: position };
  });
}

/** How a reading finds each name's field: by the last reading's value, the mutations it matches and what keywords read. */
export interface FormWalk {
  /** The last reading, as the rules read it, or undefined for the first. */
  readonly value: unknown;
  readonly adjust: Adjust;
  /** Where the last reading's rows sit. */
  readonly rows?: RowPlaces;
  readonly read?: Reader;
}

/** What a reading gives: the value, and where its rows sit, for reading again. */
export interface FormReading {
  readonly value: unknown;
  readonly rows?: RowPlaces;
}

/** A node as a form reads its text: with what its keywords read answered, such as a list of choices. */
function described(node: unknown, read: Reader | undefined, around: unknown): unknown {
  return read && isNode(node) && readKeywords(node).length > 0
    ? describeKeywords(node, read, around)
    : node;
}

/**
 * Reads what a form posts by a schema's types: names such as
 * `address.city` or `items[0].name` nest, a name given several times fills an
 * array field, an empty string is absent, or `null` for a nullable field,
 * numbers and booleans are read from their text, and names the schema does
 * not describe are left out, as is any that would reach an object's
 * prototype. A list's rows come in index order, numbered from 0, so a form
 * that removed a row reads the rest in order, and every row posted stays: a
 * row whose inputs were all empty is an empty object, and an empty text
 * named by its index in a list of values is an empty string.
 */
export function readEntries(
  node: unknown,
  entries: ReadonlyArray<readonly [string, FormDataEntryValue]>,
  resolve: Resolve,
  { value: last, adjust, rows, read }: FormWalk,
): FormReading {
  const result: Record<string, unknown> = {};
  // Each name is found as validating walks to it: every row and open value under the mutations
  // its own value brings, and a variant's field by the variant the value chooses.
  const walk: Walk = { value: last, from: 0, adjust };
  const find = (steps: PathStep[]) => {
    const found = locate(resolve, node, placedSteps(steps, rows), undefined, walk);
    return found && { ...found, node: described(found.node, read, found.around) };
  };

  for (const [name, entry] of entries) {
    const raw = isEmptyFile(entry) ? "" : entry;
    let steps = parsePath(name);
    if (
      steps.length === 0 ||
      steps.length > MAX_PATH_STEPS ||
      steps.some((step) => step.kind === "key" && UNSAFE_KEYS.indexOf(step.key) !== -1)
    )
      continue;

    let field = find(steps);
    if (!field) continue;

    if (raw === "") {
      const last = steps[steps.length - 1];
      // Clearing a nullable field is how a form sets it to null.
      if (takesNull(field.node, resolve) && fieldType(field.node, resolve) !== "array")
        setAt(result, steps, null);
      // A list's item is a value, so an empty one keeps its place.
      else if (last.kind === "index" && !isObjectNode(resolveNode(field.node, resolve)))
        setAt(result, steps, "");
      else keepRow(result, steps, find, resolve);
      continue;
    }

    let type = fieldType(field.node, resolve);
    // A name given several times, or written `tags[]`, fills an array field.
    if (type === "array" && steps[steps.length - 1].kind !== "items") {
      steps = [...steps, { kind: "items" }];
      field = find(steps);
      if (!field) continue;
      type = fieldType(field.node, resolve);
    }

    setAt(result, steps, readText(raw, type));
  }

  const places = placesOf(result);
  return { value: settle(node, finish(result), resolve, adjust), rows: places };
}
