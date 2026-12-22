import {
  annotationsOf,
  childOf,
  isConstList,
  isNode,
  numbersOf,
  optionEntry,
  resolveNode,
  type Resolve,
} from "./engine.js";
import { assignOwn, compareNames, hasOwn, joinKey, setOwn } from "./paths.js";
import type { FieldConstraints, RenderAs, SchemaOption } from "./types.js";

type Node = Record<string, unknown>;

/** What a handle has when the datafile lacks its schema or its field: no constraints and no options. */
export const EMPTY: Readonly<Record<string, never>> = Object.freeze({});
export const EMPTY_LIST: ReadonlyArray<never> = Object.freeze([] as never[]);

/**
 * The branch a nullable field's rules come from: a `oneOf` whose other branches
 * only allow `null`, such as `oneOf: [{ type: string, maxLength: 40 }, { const: null }]`.
 */
export function nonNullBranch(node: Node, resolve: Resolve, value?: unknown): Node | undefined {
  if (!Array.isArray(node.oneOf)) return node;
  const branches = node.oneOf
    .map((branch) => resolveNode(branch, resolve, value))
    .filter((branch): branch is NonNullable<typeof branch> => Boolean(branch))
    .filter((branch) => !("const" in branch && branch.const === null));
  return branches.length === 1 ? (branches[0] as Node) : undefined;
}

/** The branch that holds the rules of a nullable node, or undefined for a node that is not one. */
export function nullableOf(node: Node, resolve: Resolve, value?: unknown): Node | undefined {
  return Array.isArray(node.oneOf) ? nonNullBranch(node, resolve, value) : undefined;
}

/** The node a field's rules are read from: what it references, and a nullable one's other branch. */
function rulesOf(node: unknown, resolve: Resolve): Node | undefined {
  const resolved = resolveNode(node, resolve);
  return resolved && nonNullBranch(resolved, resolve);
}

export function isObjectNode(node: Node | undefined): boolean {
  return Boolean(node && (node.type === "object" || (!node.type && isNode(node.properties))));
}

/**
 * An option for a value with what is said about it, frozen, since every caller
 * shares them. The value and the entry's values stay as given. `value` comes
 * first, as a console shows it, and again last, so an entry never replaces it.
 */
export function toOption(value: unknown, entry?: unknown): SchemaOption {
  return Object.freeze(assignOwn({ value }, entry, { value })) as SchemaOption;
}

/** Whether a node takes `null`: a `const: null`, an `enum` listing it, or a `oneOf` branch that does. */
export function takesNull(node: unknown, resolve: Resolve, seen = new Set<unknown>()): boolean {
  const resolved = resolveNode(node, resolve);
  if (!resolved || seen.has(resolved)) return false;
  seen.add(resolved);
  if ("const" in resolved) return resolved.const === null;
  if (Array.isArray(resolved.enum)) return resolved.enum.indexOf(null) !== -1;
  return (
    Array.isArray(resolved.oneOf) &&
    resolved.oneOf.some((branch) => takesNull(branch, resolve, seen))
  );
}

/**
 * Whether choices are a box to tick: booleans, null aside, with one answer,
 * such as `const: true` for accepting terms. Two answers, `true` and `false`,
 * are a yes or no question, which no unticked box can answer.
 */
function isBox(values: unknown[] | undefined): values is boolean[] {
  return Boolean(
    values &&
    values.some((value) => typeof value === "boolean") &&
    values.every((value) => typeof value === "boolean" || value === null) &&
    (values.indexOf(true) === -1 || values.indexOf(false) === -1),
  );
}

/**
 * Whether an input left empty fails a field's rules, as `required` tells a
 * browser. An unchecked box reads as `false` and a required list with nothing
 * chosen as `[]`, so each passes unless its rules say otherwise, while a
 * question nobody answered is missing. A nullable field, which reads it as
 * `null`, never reaches here.
 */
function emptyFails(rules: Node, resolve: Resolve): boolean {
  if (rules.type === "array") return Number(rules.minItems) > 0;
  const values = valuesOf(rules, resolve);
  if (!values) return rules.type !== "boolean";
  return !isBox(values) || values.indexOf(false) < 0;
}

/**
 * A number's `min`, `max` and `step`. An integer above an exclusive bound starts
 * at the next one, and a multiple at the next multiple, since a browser counts
 * steps from `min`. A decimal has no next value, so its exclusive bound stays.
 */
function rangeOf(rules: Node): Pick<FieldConstraints, "min" | "max" | "step"> {
  const { minimum, maximum, exclusiveMinimum, exclusiveMaximum, multipleOf } = numbersOf(rules);
  const integer = rules.type === "integer";
  if (exclusiveMinimum === undefined && exclusiveMaximum === undefined && !multipleOf && !integer)
    return {
      ...(minimum === undefined ? {} : { min: minimum }),
      ...(maximum === undefined ? {} : { max: maximum }),
    };
  const step = integer ? multipleOf || 1 : undefined;
  const limit = (
    bound: number | undefined,
    exclusive: number | undefined,
    round: (value: number) => number,
    towards: 1 | -1,
  ) => {
    const limits: number[] = [];
    if (bound !== undefined) limits.push(bound);
    if (exclusive !== undefined)
      limits.push(integer && Number.isInteger(exclusive) ? exclusive + towards : exclusive);
    if (limits.length === 0) return undefined;
    const tightest = towards === 1 ? Math.max(...limits) : Math.min(...limits);
    // Adding zero turns the -0 that rounding up a negative can give into 0.
    return step === undefined ? tightest : round(tightest / step) * step + 0;
  };
  const min = limit(minimum, exclusiveMinimum, Math.ceil, 1);
  const max = limit(maximum, exclusiveMaximum, Math.floor, -1);
  return {
    ...(min === undefined ? {} : { min }),
    ...(max === undefined ? {} : { max }),
    ...(step === undefined ? {} : { step }),
  };
}

function attributesOf(node: unknown, required: boolean, resolve: Resolve): FieldConstraints {
  const constraints: FieldConstraints = {};
  const resolved = resolveNode(node, resolve);
  const rules = resolved && nonNullBranch(resolved, resolve);
  if (required && !takesNull(resolved, resolve) && (!rules || emptyFails(rules, resolve)))
    constraints.required = true;
  if (!rules) return Object.freeze(constraints);
  if (rules.type === "string") {
    if (typeof rules.minLength === "number") constraints.minLength = rules.minLength;
    if (typeof rules.maxLength === "number") constraints.maxLength = rules.maxLength;
  } else if (rules.type === "integer" || rules.type === "number") {
    Object.assign(constraints, rangeOf(rules));
  } else if (rules.type === "array") {
    constraints.multiple = true;
    // So an add button can stop at the limit and a counter say "3 of 20".
    if (typeof rules.minItems === "number") constraints.minItems = rules.minItems;
    if (typeof rules.maxItems === "number") constraints.maxItems = rules.maxItems;
  }
  return Object.freeze(constraints);
}

/**
 * What `read` finds for each field of an object, by dot path, frozen. Nested
 * objects are walked too. Arrays stop here, since a row's handle has its own.
 */
function byPath<T>(
  node: Node,
  resolve: Resolve,
  read: (property: unknown, required: boolean) => T | undefined,
): Readonly<Record<string, T>> {
  const result: Record<string, T> = {};
  // The objects on the way to this one, so a schema that comes back to itself
  // stops, while one used by two fields, such as an address, is walked for each.
  const seen = new Set<unknown>();
  const visit = (current: Node, prefix: string): void => {
    if (seen.has(current)) return;
    seen.add(current);
    const properties = isNode(current.properties) ? current.properties : {};
    const required = Array.isArray(current.required) ? current.required : [];
    for (const key of Object.keys(properties)) {
      // A key a path would read otherwise is quoted, as a handle's path writes it.
      const path = joinKey(prefix, key);
      const found = read(properties[key], required.indexOf(key) !== -1);
      // An own key, so a field named `__proto__` stays a field.
      if (found !== undefined) setOwn(result, path, found);
      const child = rulesOf(properties[key], resolve);
      if (child && isObjectNode(child)) visit(child, path);
    }
    seen.delete(current);
  };
  visit(node, "");
  return Object.freeze(result);
}

/** The HTML validation attributes a node's rules imply: by field path for an object, or its own. */
export function getConstraints(
  node: unknown,
  resolve: Resolve,
  /** Whether the object a field sits in requires it, so a field's own match its entry in that object's. */
  required = false,
): Record<string, FieldConstraints> | FieldConstraints {
  const resolved = rulesOf(node, resolve);
  if (resolved && isObjectNode(resolved))
    return byPath(resolved, resolve, (property, isRequired) =>
      attributesOf(property, isRequired, resolve),
    );
  return attributesOf(node, required, resolve);
}

/**
 * A node's choices in the order its rules list them, each as its value with
 * what the schema says about it: an `enum` value's entry in the `options`
 * annotation beside it, or a `const` branch's own annotations in a `oneOf` of
 * consts. Undefined when the node lists no choices. A multiple select's
 * choices are its items'.
 */
function choicesOf(
  node: unknown,
  resolve: Resolve,
  branch = false,
  /** The nodes on the way, so a loop stops while two branches naming one schema both count. */
  seen: unknown[] = [],
): ReadonlyArray<SchemaOption> | undefined {
  const resolved = resolveNode(node, resolve);
  if (!resolved || seen.indexOf(resolved) !== -1) return undefined;
  seen = seen.concat([resolved]);
  if (Array.isArray(resolved.enum))
    return resolved.enum.map((value) => toOption(value, optionEntry(resolved, value)));
  if ("const" in resolved)
    return [toOption(resolved.const, branch ? annotationsOf(node, resolve) : undefined)];
  if (Array.isArray(resolved.oneOf)) {
    // Only a list of choices gives its branches' annotations to the choices. Any other branch's are a field's.
    const list = isConstList(resolved, resolve);
    const choices: SchemaOption[] = [];
    for (const each of resolved.oneOf) {
      const found = choicesOf(each, resolve, list, seen);
      if (!found) return undefined;
      for (const option of found)
        if (!choices.some((other) => other.value === option.value)) choices.push(option);
    }
    return choices;
  }
  if (resolved.type === "array" && resolved.items !== undefined)
    return choicesOf(resolved.items, resolve, false, seen);
  return undefined;
}

function valuesOf(node: unknown, resolve: Resolve): unknown[] | undefined {
  return choicesOf(node, resolve)?.map((option) => option.value);
}

/** A node's choices as options, frozen. */
function optionsOf(node: unknown, resolve: Resolve): ReadonlyArray<SchemaOption> | undefined {
  const choices = choicesOf(node, resolve);
  return choices && Object.freeze(choices);
}

/** An object's field names, frozen: those its `order` lists, then the rest in name order. */
export function fieldKeys(node: unknown, resolve: Resolve): ReadonlyArray<string> {
  const resolved = rulesOf(node, resolve);
  if (!resolved || !isNode(resolved.properties)) return Object.freeze([]);
  const { properties } = resolved;
  const order = annotationsOf(node, resolve)?.order ?? childOf(resolved.annotations, "order");
  const first = new Set<string>(
    Array.isArray(order) ? order.filter((key) => hasOwn(properties, key)) : [],
  );
  const rest = Object.keys(properties).filter((key) => !first.has(key));
  return Object.freeze(Array.from(first).concat(rest.sort(compareNames)));
}

/** Whether an object takes keys its `properties` do not list: any, for one without `properties`. */
export function allowsOtherKeys(node: unknown, resolve: Resolve): boolean {
  const resolved = rulesOf(node, resolve);
  if (!resolved) return false;
  return Boolean(resolved.additionalProperties) || !isNode(resolved.properties);
}

/** A node's annotations, over those of a schema it references, frozen. */
export function getAnnotations(node: unknown, resolve: Resolve): Readonly<Record<string, unknown>> {
  return Object.freeze(assignOwn({}, annotationsOf(node, resolve)));
}

/** The choices a node allows: by field path for an object, or its own list. */
export function getOptions(
  node: unknown,
  resolve: Resolve,
): Readonly<Record<string, ReadonlyArray<SchemaOption>>> | ReadonlyArray<SchemaOption> {
  const resolved = rulesOf(node, resolve);
  if (resolved && isObjectNode(resolved))
    return byPath(resolved, resolve, (property) => optionsOf(property, resolve));
  return optionsOf(node, resolve) || EMPTY_LIST;
}

/** What a node's rules say a field renders as, or undefined for a `oneOf` of shapes. */
export function getRenderAs(
  node: unknown,
  resolve: Resolve,
  /** The nodes on the way, so a schema that comes back to itself, such as a list of such lists, stops. */
  seen: unknown[] = [],
): RenderAs | undefined {
  const resolved = resolveNode(node, resolve);
  if (!resolved || seen.indexOf(resolved) !== -1) return undefined;
  seen = seen.concat([resolved]);
  if (Array.isArray(resolved.enum) || "const" in resolved || isConstList(resolved, resolve))
    return isBox(valuesOf(resolved, resolve)) ? "boolean" : "select";
  if (Array.isArray(resolved.oneOf)) {
    // A nullable field is what its other branch is.
    const rules = nonNullBranch(resolved, resolve);
    return rules ? getRenderAs(rules, resolve, seen) : undefined;
  }
  if (resolved.type === "string")
    return resolved.format === "date" || resolved.format === "date-time"
      ? resolved.format
      : resolved.format === "semver"
        ? "version"
        : "text";
  if (resolved.type === "array")
    return getRenderAs(resolved.items, resolve, seen) === "select" ? "multiselect" : "list";
  if (resolved.type === "integer") return "number";
  if (resolved.type === "number" || resolved.type === "boolean") return resolved.type;
  return isObjectNode(resolved) ? "object" : undefined;
}
