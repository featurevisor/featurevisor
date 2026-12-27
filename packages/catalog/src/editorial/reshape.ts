import { joinPath, readSelector, splitPath } from "../components/mutationPath";
import { readJson } from "../components/valueShape";
import { getRoot, mapSets } from "./references";
import {
  completeValue,
  getFirstValue,
  getValueKind,
  resolveSchema,
  type Read,
  type Schema,
} from "./schemas";
import { changeAt, equal, getAt, has, isObject, omit, type Path, type Value } from "./values";

/** A value, or what a mutation puts somewhere in one */
interface Part {
  /** On the way there, as a mutation has it, such as `cta`, `[0]` and `:append`. Empty for all of it. */
  at: string[];
  value: unknown;
}

/**
 * What becomes of a value as its schema changes, so that nothing has to be said again for a
 * property that is only called something else. Nothing, where there is no place for it any more.
 */
export type Reshape = (part: Part) => Part | undefined;

/** What becomes of it when it is all there is */
export const reshapeWhole = (reshape: Reshape, value: unknown) => reshape({ at: [], value })?.value;

/** Does the same to something within, whichever way a mutation gets there */
function within(reshape: Reshape, { at: [first, ...rest], value }: Part): Part | undefined {
  const inner = reshape({ at: rest, value });
  return inner && { ...inner, at: [first, ...inner.at] };
}

/** `[id=card]`, by what it is chosen, as something that has nothing else */
function reshapeSelector(selector: string, reshape: Reshape): string | undefined {
  const read = readSelector(selector);
  if (!read) return selector;
  const [name, chosen] = read;
  const next = reshapeWhole(reshape, { [name]: chosen });
  if (equal(next, { [name]: chosen })) return selector;
  const entries = isObject(next) ? Object.entries(next) : [];
  return entries.length === 1 ? `[${entries[0].join("=")}]` : undefined;
}

export const inItems =
  (reshape: Reshape): Reshape =>
  (part) => {
    if (part.at.length > 0) {
      const selector = reshapeSelector(part.at[0], reshape);
      const next = selector && within(reshape, part);
      return next ? { ...next, at: [selector, ...next.at.slice(1)] } : undefined;
    }
    const { value } = part;
    return Array.isArray(value)
      ? { at: [], value: value.map((item) => reshapeWhole(reshape, item)) }
      : part;
  };

const inProperties =
  (isOne: (name: string) => boolean, reshape: Reshape): Reshape =>
  (part) => {
    const { at, value } = part;
    if (at.length > 0) return isOne(at[0]) ? within(reshape, part) : part;
    if (!isObject(value)) return part;
    const entries = Object.entries(value).map(([key, item]) => [
      key,
      isOne(key) ? reshapeWhole(reshape, item) : item,
    ]);
    return { at, value: Object.fromEntries(entries) };
  };

export const inProperty = (name: string, reshape: Reshape) =>
  inProperties((each) => each === name, reshape);

/** Every property but the ones that have a schema of their own */
export const inOthers = (names: string[], reshape: Reshape) =>
  inProperties((each) => !names.includes(each) && !each.startsWith(":"), reshape);

/** A property by another name in its old place, or none at all */
export const renameProperty =
  (from: string, to: string | undefined): Reshape =>
  (part) => {
    const { at, value } = part;
    if (at.length > 0) {
      if (at[0] !== from) return part;
      return to === undefined ? undefined : { at: [to, ...at.slice(1)], value };
    }
    if (!isObject(value)) return part;
    const isRenamed = to !== undefined && from in value;
    const entries = Object.entries(value).flatMap(([key, item]) => {
      if (key === from) return isRenamed ? [[to, item]] : [];
      // What had that name without a schema makes way for what has one
      return isRenamed && key === to ? [] : [[key, item]];
    });
    return { at, value: Object.fromEntries(entries) };
  };

/** The first of a list, which is all that is left of it */
export const toItemOf =
  (items: Schema, read: Read): Reshape =>
  ({ at, value }) => {
    if (at.length > 0) return at[0] === "[0]" ? { at: at.slice(1), value } : undefined;
    const isList = Array.isArray(value);
    return { at, value: isList ? (value[0] ?? getFirstValue(items, read)) : value };
  };

/** The same said as another type where it can be, such as `5` as text, or else its first value */
export const toType =
  (schema: Schema, read: Read): Reshape =>
  (part) => {
    const { at, value } = part;
    const kind = getValueKind(resolveSchema(schema, read));
    if (kind === undefined || kind === "any") return part;
    if (at.length > 0) {
      const wasList = /^[:[]/.test(at[0]);
      // A list of what it was, unless it was one already
      if (kind === "array") return wasList ? part : { at: ["[0]", ...at], value };
      // Whatever was changed within it went by what it was
      return kind === "object" && !wasList ? part : undefined;
    }
    const list = isUnsaid(value) ? [] : [value];
    const next = convert(value, kind) ?? (kind === "array" ? list : getFirstValue(schema, read));
    return { at, value: next };
  };

/** What a text or an object is until something is said in it, which is nothing to have a list of */
const isUnsaid = (value: unknown) => value === "" || equal(value, {});

const typeOf = (value: unknown) => (Array.isArray(value) ? "array" : typeof value);

function convert(value: unknown, kind: string): unknown {
  const type = typeOf(value);
  if (type === kind) return value;
  const said = readJson(value);
  if (kind === "json") return said ? value : JSON.stringify(value);
  if (said && typeOf(said) === kind) return said;
  if (type === "object" || type === "array") return undefined;
  if (kind === "boolean") return { true: true, false: false }[String(value)];
  if (kind === "number") {
    return value !== "" && Number.isFinite(Number(value)) ? Number(value) : undefined;
  }
  return ["string", "date", "semver"].includes(kind) ? String(value) : undefined;
}

/** What a schema would say of values that have none */
function describeValues(values: unknown[]): Schema {
  const types = [...new Set(values.filter((value) => value !== null).map(typeOf))];
  if (types.length > 1) {
    return { oneOf: types.map((type) => describeValues(values.filter((v) => typeOf(v) === type))) };
  }
  if (types[0] === "array") return { type: "array", items: describeValues(values.flat()) };
  if (types[0] === "object") {
    const objects = values.filter(isObject);
    const names = [...new Set(objects.flatMap(Object.keys))];
    const properties = names.map((name) => [
      name,
      describeValues(objects.filter((each) => has(each, name)).map((each) => each[name])),
    ]);
    return { type: "object", properties: Object.fromEntries(properties) };
  }
  if (types[0] === "number") return { type: values.every(Number.isInteger) ? "integer" : "number" };
  return { type: types[0] ?? "string" };
}

/** What a schema says of the variable it is of, which are values of it */
const OWN_VALUES = ["defaultValue", "disabledValue"];

/** A schema with its own values as they come to be */
function reshapeOwn(schema: Schema, reshape: Reshape): Schema {
  const next = { ...schema };
  for (const key of OWN_VALUES) if (key in next) next[key] = reshapeWhole(reshape, next[key]);
  return next;
}

/** What is said of a value that is a variable's own, and not of one it takes from others */
const OF_ITS_OWN = ["defaultValue", "useDefaultWhenDisabled"];

/** What only says something of the type that is left */
const OF_A_TYPE = [
  "compose",
  "type",
  "schema",
  "enum",
  "const",
  "oneOf",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "pattern",
  "format",
  "items",
  "minItems",
  "maxItems",
  "uniqueItems",
  "properties",
  "required",
  "additionalProperties",
];

/**
 * The same schema for another type, with values of its own that are of that type. What its file
 * says of it, where it was of that type, is still so.
 */
export function withType(schema: Schema, chosen: string, read: Read, was?: Schema): Schema {
  if (chosen === "composed" || chosen === "alias") {
    const compose = chosen === "alias" ? "" : {};
    return { compose, ...omit(schema, ...OF_A_TYPE, ...OF_ITS_OWN) };
  }
  const typed =
    was?.type === chosen && schema.type !== chosen ? ofType(was) : getTyped(schema, chosen, read);
  const next: Schema = { ...typed, ...omit(schema, ...OF_A_TYPE) };
  if (schema.compose !== undefined) next.defaultValue = getFirstValue(next, read);
  return reshapeOwn(next, toType(next, read));
}

const ofType = (schema: Schema): Schema =>
  Object.fromEntries(Object.entries(schema).filter(([key]) => OF_A_TYPE.includes(key)));

function getTyped(schema: Schema, chosen: string, read: Read): Schema {
  if (chosen.startsWith("schema:")) return { schema: chosen.slice("schema:".length) };
  if (chosen === "oneOf") {
    return { oneOf: [{ type: schema.type ?? "string" }, { type: "integer" }] };
  }
  // What a schema elsewhere said of it is its own from here on
  const known = schema.compose === undefined ? resolveSchema(schema, read) : undefined;
  if (known?.type === chosen) return ofType(known);
  // What was JSON says itself what it is made of
  const said = readJson(schema.defaultValue);
  if (said && typeOf(said) === chosen) return describeValues([said]);
  if (chosen === "object") return { type: chosen, properties: {} };
  if (chosen !== "array") return { type: chosen };
  // A list of what it is so far, which may well be all that is meant to change
  const items = omit(ofType(schema), "compose");
  return { type: chosen, items: items.type || items.schema ? items : { type: "string" } };
}

/** What a list has, instead of a list of it */
export const toItem = (schema: Schema): Schema => ({
  ...(schema.items as Schema),
  ...omit(schema, ...OF_A_TYPE),
});

/** What changes a value, in one object or in a list of them. Of several, only of the `root`. */
export function reshapeChanges(changes: unknown, reshape: Reshape, root: string[] = []): unknown {
  if (Array.isArray(changes)) {
    const left = changes
      .map((each) => reshapeChanges(each, reshape, root))
      .filter((each) => !isObject(each) || Object.keys(each).length > 0);
    // Better a change that goes nowhere, and says so, than an override that does nothing
    return left.length > 0 ? left : changes;
  }
  if (!isObject(changes)) return changes;
  const entries = Object.entries(changes).flatMap(([path, value]) => {
    const parts = splitPath(path);
    if (root.length > 0 && parts[0] !== root[0]) return [[path, value]];
    const part = reshape({ at: parts.slice(root.length), value });
    return part ? [[joinPath([...root, ...part.at]), part.value]] : [];
  });
  return Object.fromEntries(entries);
}

function reshapeOverrides(overrides: unknown, reshape: Reshape): unknown {
  if (!Array.isArray(overrides)) return overrides;
  return overrides.map((override) => {
    if (!isObject(override)) return override;
    const next = { ...override };
    if ("value" in next) next.value = reshapeWhole(reshape, next.value);
    if (isObject(next.mutate)) {
      const mutate = reshapeChanges(next.mutate, reshape) as Value;
      if (Object.keys(mutate).length > 0) next.mutate = mutate;
    } else if (next.mutate) next.mutate = reshapeChanges(next.mutate, reshape);
    if (next.overrides) next.overrides = reshapeOverrides(next.overrides, reshape);
    return next;
  });
}

/**
 * A file with every value there is of a variable besides its own as `reshape` has it: those of its
 * overrides, and what a feature's variations, rules and force entries set it to
 */
export function reshapeSet(file: Value, at: Path, reshape: Reshape): Value {
  if (at.length === 0) {
    const { overrides } = file;
    if (!overrides) return file;
    const byEnvironment = (lists: Value) =>
      Object.fromEntries(
        Object.entries(lists).map(([key, list]) => [key, reshapeOverrides(list, reshape)]),
      );
    return {
      ...file,
      overrides: isObject(overrides)
        ? byEnvironment(overrides)
        : reshapeOverrides(overrides, reshape),
    };
  }
  const name = String(at[at.length - 1]);
  return mapSets(file, (field, sets) =>
    field === "variables"
      ? (reshapeChanges(sets, reshape, [name]) as Value)
      : Object.fromEntries(
          Object.entries(sets).map(([key, list]) => [
            key,
            getRoot(key) === name ? reshapeOverrides(list, reshape) : list,
          ]),
        ),
  );
}

/** The same with all that a schema asks for, which a value may not have had before it did */
export const withRequired =
  (reshape: Reshape, schema: Schema, read: Read): Reshape =>
  (part) => {
    const next = reshape(part);
    if (!next || next.at.length > 0) return next;
    return { at: [], value: completeValue(next.value, schema, read) };
  };

/**
 * A file with another schema at a place, and with every value of it there is as that comes to be,
 * its own among them
 */
export function changeSchema(
  file: Value,
  at: Path,
  schema: Schema,
  reshape: Reshape,
  read: Read,
): Value {
  const now = getAt(file, at) as Schema | undefined;
  const complete = withRequired(reshape, schema, read);
  // Those it had, whatever became of them on the way here
  const own = { ...schema };
  for (const key of OWN_VALUES) if (key in own && now && key in now) own[key] = now[key];
  const next = changeAt(file, at, () => reshapeOwn(own, complete)) as Value;
  return reshapeSet(next, at, complete);
}
