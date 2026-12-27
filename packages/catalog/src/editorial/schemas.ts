import type { ComposeReference, Operator } from "@featurevisor/types";

import type { Definition } from "./client";
import { equal, getOwn, has, isObject, omit, type Value } from "./values";

/** A schema as definitions have them: an attribute, a variable or a part of either */
export type Schema = Value;

/** Another definition as it is now, or undefined until it is here */
export type Read = (kind: Definition["kind"], key: string) => Value | undefined;

/** What a value is, as far as choosing what to compare or type it with goes */
type ValueKind =
  | "string"
  | "semver"
  | "date"
  | "number"
  | "boolean"
  | "array"
  | "object"
  /** Text that is JSON, as variables of that type have it */
  | "json"
  /** A value of any kind, typed as JSON */
  | "any";

export const getProperties = (schema: Schema | undefined) =>
  (isObject(schema?.properties) ? schema.properties : {}) as Record<string, Schema>;

/** What nothing describes any further, with what there is to begin with */
export const anything = (first: unknown): Schema => ({ type: "any", first });

/** The schema of a value, where what it may say goes by what it says already: see `testShapes` */
export const shapeOf = (schema: Schema | undefined, value: unknown): Schema | undefined =>
  typeof schema?.of === "function" ? { ...schema, ...schema.of(value), of: undefined } : schema;

/** Schemas may refer to one another, though never in a circle that lint lets through */
const MOST_REFERENCES = 10;

/** What the project has of a variable, or of one that a feature has of its own */
export function getVariableSchema(read: Read, variable: string, feature?: string) {
  const own =
    feature === undefined
      ? read("variable", variable)
      : (read("feature", feature)?.variablesSchema as Value | undefined)?.[variable];
  return isObject(own) ? (own as Schema) : undefined;
}

/** What a source of a composed variable is, which has text that is JSON read already */
function getSourceSchema(source: unknown, read: Read): Schema | undefined {
  const { feature, variable, variation } = (isObject(source) ? source : {}) as ComposeReference;
  let schema: unknown = { type: "boolean" };
  if (feature === undefined) schema = variable && read("variable", variable);
  else if (variable !== undefined || variation) {
    const { variablesSchema, variations } = read("feature", feature) || {};
    schema = variation
      ? { enum: Array.isArray(variations) ? variations.map((each) => String(each.value)) : [] }
      : isObject(variablesSchema) && variablesSchema[variable!];
  }
  return isObject(schema) && schema.type !== "json" ? schema : undefined;
}

function getComposedSchema(compose: unknown, read: Read): Schema | undefined {
  if (!isObject(compose)) return getSourceSchema({ variable: compose }, read);
  const names = Object.keys(compose);
  return {
    type: "object",
    properties: Object.fromEntries(
      names.map((name) => [name, getSourceSchema(compose[name], read) || {}]),
    ),
    required: names,
  };
}

/** The schema itself, where one only refers to a reusable one, or to what it is made of */
export function resolveSchema(schema: Schema | undefined, read: Read): Schema | undefined {
  let current = schema;
  for (let count = 0; count < MOST_REFERENCES && current; count++) {
    if (current.compose !== undefined) {
      current = getComposedSchema(current.compose, read);
      continue;
    }
    if (typeof current.schema !== "string") return current;
    const { schema: key, ...own } = current;
    const referred = read("schema", key);
    if (!referred) return undefined;
    current = { ...referred, ...own };
  }
  return current;
}

/**
 * Asks for every schema that one leads to, however deep. A value is read before it is changed, and
 * by then all that decides how it is changed is to be here.
 */
export function askForSchemas(schema: unknown, read: Read, asked: Set<string> = new Set()): void {
  if (!isObject(schema)) return;
  if (typeof schema.schema === "string") {
    if (asked.has(schema.schema)) return;
    asked.add(schema.schema);
  }
  const resolved = resolveSchema(schema, read) ?? {};
  const { items, additionalProperties, oneOf } = resolved;
  for (const each of [
    ...Object.values(getProperties(resolved)),
    ...(Array.isArray(oneOf) ? oneOf : []),
    items,
    additionalProperties,
  ]) {
    askForSchemas(each, read, asked);
  }
}

export function getValueKind(schema: Schema | undefined): ValueKind | undefined {
  if (!schema) return undefined;
  if (schema.format === "semver" || schema.type === "semver") return "semver";
  if (schema.format === "date" || schema.format === "date-time" || schema.type === "date")
    return "date";
  switch (schema.type) {
    case "string":
    case "boolean":
    case "number":
    case "array":
    case "object":
    case "json":
    case "any":
      return schema.type;
    case "integer":
    case "double":
      return "number";
  }
  const [choice] = getChoices(schema) || [];
  const type = typeof choice;
  return type === "string" || type === "number" || type === "boolean" ? type : undefined;
}

/** The only values a schema takes, where it names them */
export function getChoices(schema: Schema | undefined): unknown[] | undefined {
  if (!schema) return undefined;
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return schema.enum;
  if (schema.const !== undefined) return [schema.const];
  const { oneOf } = schema;
  return Array.isArray(oneOf) && oneOf.every((each) => isObject(each) && each.const !== undefined)
    ? oneOf.map((each) => each.const)
    : undefined;
}

const isObjectSchema = (schema: Schema | undefined) =>
  schema?.type === "object" || isObject(schema?.properties);

/** What a value may be instead of one kind of thing, in full, for a schema that says several */
export function getBranches(schema: Schema | undefined, read: Read): Schema[] | undefined {
  const { oneOf, ...own } = schema || {};
  if (!Array.isArray(oneOf) || oneOf.length === 0 || getChoices(schema)) return undefined;
  const branches = oneOf.map((branch) => resolveSchema(branch as Schema, read) || {});
  // What tells them apart is one choice, which leads from any of them to the others
  const told: Record<string, unknown[]> = {};
  for (const branch of branches) {
    for (const [name, { const: value }] of Object.entries(getProperties(branch))) {
      if (value !== undefined) told[name] = [...(told[name] || []), value];
    }
  }
  return branches.map((branch) => {
    if (!isObjectSchema(branch)) return { ...own, ...branch };
    const properties = { ...getProperties(own), ...getProperties(branch) };
    for (const [name, values] of Object.entries(told)) {
      if (has(properties, name)) {
        properties[name] = { ...omit(properties[name], "const"), enum: [...new Set(values)] };
      }
    }
    const required = [own.required, branch.required].flat().filter(Boolean);
    return { ...own, ...branch, properties, required };
  });
}

/** Which of several things a value is, going by its type and by what tells them apart */
export function findBranch(schema: Schema, value: unknown, read: Read): number {
  const branches = ((schema.oneOf as Schema[]) || []).map((each) => resolveSchema(each, read));
  const type = Array.isArray(value) ? "array" : value === null ? "null" : typeof value;
  const rate = (branch: Schema | undefined) => {
    const kind = getValueKind(branch);
    const isText = kind === "semver" || kind === "date" || kind === "json";
    if ((isObjectSchema(branch) ? "object" : isText ? "string" : kind) !== type) return -1;
    if (!isObject(value) || !isObject(branch?.properties)) return 0;
    const properties = branch.properties as Record<string, Schema>;
    const told = Object.keys(properties).filter((name) => properties[name].const !== undefined);
    if (told.some((name) => has(value, name) && !equal(value[name], properties[name].const)))
      return 0;
    return 1 + Object.keys(value).filter((name) => has(properties, name)).length;
  };
  const rates = branches.map(rate);
  return Math.max(0, rates.indexOf(Math.max(...rates)));
}

/**
 * An object that was just changed into another of several kinds, without what only the one it was
 * has a place for, and with what the one it is asks for
 */
export function settleBranch(schema: Schema, before: unknown, after: unknown, read: Read): unknown {
  const branches = getBranches(schema, read);
  const [from, to] = [before, after].map((value) => findBranch(schema, value, read));
  if (!branches || from === to || !isObject(before) || !isObject(after)) return after;
  const [left, next] = [from, to].map((index) => (branches[index].properties || {}) as Value);
  const others = Object.keys(left).filter((name) => !has(next, name));
  return completeValue(omit(after, ...others), branches[to], read);
}

/** The schema of a property, by its path such as `["address", "country"]` */
export function getPropertySchema(
  schema: Schema | undefined,
  path: string[],
  read: Read,
): Schema | undefined {
  let current = resolveSchema(schema, read);
  for (const key of path) {
    const next = getOwn(getProperties(current), key);
    const other = isObject(current?.additionalProperties)
      ? current.additionalProperties
      : undefined;
    current = resolveSchema(isObject(next) ? next : other, read);
  }
  return current;
}

/** Every property a value of this schema may have, those of its objects as `address.country` */
export function listProperties(schema: Schema | undefined, read: Read, depth = 3): string[] {
  const properties = resolveSchema(schema, read)?.properties;
  if (!isObject(properties) || depth === 0) return [];
  return Object.keys(properties).flatMap((key) => {
    const nested = listProperties(properties[key] as Schema, read, depth - 1);
    return nested.length > 0 ? nested.map((rest) => `${key}.${rest}`) : [key];
  });
}

/** and what it may have in any of its forms, which an issue may be about */
export function listFields(schema: Schema | undefined, read: Read, depth = 3): string[] {
  const resolved = resolveSchema(schema, read);
  const forms = getBranches(resolved, read) ?? [resolved];
  const fields = forms.flatMap((form) => {
    if (!isObject(form?.properties) || depth === 0) return [];
    return Object.entries(form.properties).flatMap(([key, each]) => {
      const nested = listFields(each as Schema, read, depth - 1);
      return nested.length > 0 ? nested.map((rest) => `${key}.${rest}`) : [key];
    });
  });
  return [...new Set(fields)];
}

/** A value to start from, with no more in it than the schema asks for */
export function getFirstValue(schema: Schema | undefined, read: Read, depth = 4): unknown {
  const resolved = resolveSchema(shapeOf(schema, undefined), read);
  if (resolved && "first" in resolved) return resolved.first;
  const choices = getChoices(resolved);
  if (choices) return choices[0];
  const branches = getBranches(resolved, read);
  if (branches) return getFirstValue(branches[0], read, depth - 1);
  switch (getValueKind(resolved)) {
    case "boolean":
      return false;
    case "number":
      return typeof resolved?.minimum === "number" ? resolved.minimum : 0;
    case "array":
      return [];
    case "json":
      return "{}";
    case "object": {
      const required = Array.isArray(resolved?.required) ? resolved.required.map(String) : [];
      const properties = getProperties(resolved);
      return Object.fromEntries(
        (depth > 0 ? required : []).map((key) => [
          key,
          getFirstValue(getOwn(properties, key), read, depth - 1),
        ]),
      );
    }
    default:
      return "";
  }
}

/** The first thing said of a new item, which has what all of the others have as well */
export function getFirstItem(schema: Schema | undefined, items: unknown[], read: Read): unknown {
  const resolved = resolveSchema(schema, read);
  const first = getFirstValue(
    schema ?? (isObject(items[0]) ? { type: "object" } : undefined),
    read,
  );
  if (!isObject(first)) return first;
  const properties = getProperties(resolved);
  const isOpen = !isObject(resolved?.properties) || resolved.additionalProperties !== undefined;
  const [example, ...others] = items.filter(isObject);
  const shared = Object.keys(example || {}).filter(
    (key) => (isOpen || has(properties, key)) && others.every((item) => has(item, key)),
  );
  const next: Value = {};
  // In the order the others have them, or else in the order its schema does
  for (const key of [...shared, ...Object.keys(first)]) {
    if (has(next, key)) continue;
    next[key] =
      first[key] ??
      (has(properties, key) ? getFirstValue(properties[key], read) : getBlank(example?.[key]));
  }
  const [any] = Object.keys(properties);
  return Object.keys(next).length > 0 || any === undefined
    ? next
    : { [any]: getFirstValue(properties[any], read) };
}

/** Nothing yet, of the kind that another value is */
function getBlank(value: unknown) {
  if (Array.isArray(value)) return [];
  if (isObject(value)) return {};
  return { number: 0, boolean: false }[typeof value as string] ?? "";
}

/** A value with whatever its schema asks for and it does not have yet, and nothing else changed */
export function completeValue(value: unknown, schema: Schema | undefined, read: Read): unknown {
  const resolved = resolveSchema(schema, read);
  // Nothing was said yet, so it is the first of what can be
  const choices = value === "" ? getChoices(resolved) : undefined;
  if (choices?.length && !choices.includes("")) return choices[0];
  const { items, additionalProperties: others } = resolved || {};
  if (Array.isArray(value) && isObject(items)) {
    return value.map((item) => completeValue(item, items as Schema, read));
  }
  if (!isObject(value) || !resolved) return value;
  const properties = getProperties(resolved);
  const required = Array.isArray(resolved.required) ? resolved.required.map(String) : [];
  const next: Value = {};
  for (const key of Object.keys(value))
    next[key] = completeValue(
      value[key],
      getOwn(properties, key) ?? (isObject(others) ? (others as Schema) : undefined),
      read,
    );
  for (const key of required) {
    if (!has(next, key) && has(properties, key)) next[key] = getFirstValue(properties[key], read);
  }
  return next;
}

const PRESENCE: Operator[] = ["exists", "notExists", "isNull", "notNull"];
const EMPTINESS: Operator[] = ["empty", "notEmpty"];
const MEMBERSHIP: Operator[] = ["in", "notIn"];
const SEMVER: Operator[] = [
  "semverEquals",
  "semverNotEquals",
  "semverGreaterThan",
  "semverGreaterThanOrEquals",
  "semverLessThan",
  "semverLessThanOrEquals",
];
const NUMERIC: Operator[] = ["greaterThan", "greaterThanOrEquals", "lessThan", "lessThanOrEquals"];
const TEXT: Operator[] = [
  "contains",
  "notContains",
  "startsWith",
  "endsWith",
  "matches",
  "notMatches",
];

/** The operators lint lets a value be compared with, the likeliest first */
const OPERATORS: Record<ValueKind, Operator[]> = {
  string: ["equals", "notEquals", ...MEMBERSHIP, ...TEXT, ...PRESENCE, ...EMPTINESS],
  semver: [...SEMVER, ...PRESENCE, ...EMPTINESS],
  date: ["before", "after", ...PRESENCE, ...EMPTINESS],
  number: ["equals", "notEquals", ...NUMERIC, ...MEMBERSHIP, ...PRESENCE],
  boolean: ["equals", "notEquals", ...PRESENCE],
  array: ["includes", "notIncludes", "includesAny", "notIncludesAny", ...EMPTINESS, ...PRESENCE],
  object: [...PRESENCE, ...EMPTINESS],
  json: [...PRESENCE, ...EMPTINESS],
  any: [...PRESENCE, ...EMPTINESS],
};

/** What each says, for whoever does not know it by its name */
export const OPERATOR_HINTS: Record<Operator, string> = {
  equals: "is the same",
  notEquals: "is another",
  exists: "is there",
  notExists: "is not there",
  isNull: "is null",
  notNull: "is not null",
  empty: "has nothing in it",
  notEmpty: "has something in it",
  greaterThan: "more than",
  greaterThanOrEquals: "at least",
  lessThan: "less than",
  lessThanOrEquals: "at most",
  contains: "has the text",
  notContains: "lacks the text",
  startsWith: "starts with",
  endsWith: "ends with",
  semverEquals: "is the version",
  semverNotEquals: "is another version",
  semverGreaterThan: "a later version",
  semverGreaterThanOrEquals: "that version or later",
  semverLessThan: "an earlier version",
  semverLessThanOrEquals: "that version or earlier",
  before: "earlier than a date",
  after: "later than a date",
  includes: "has the item",
  notIncludes: "lacks the item",
  includesAny: "has any of a list",
  notIncludesAny: "has none of a list",
  matches: "fits a pattern",
  notMatches: "does not fit a pattern",
  in: "one of a list",
  notIn: "none of a list",
};

export function getOperators(kind: ValueKind | undefined, disallowed: string[] = []): Operator[] {
  const operators = kind ? OPERATORS[kind] : (Object.keys(OPERATOR_HINTS) as Operator[]);
  return operators.filter((operator) => !disallowed.includes(operator));
}

export const takesNothing = (operator: string) =>
  [...PRESENCE, ...EMPTINESS].includes(operator as Operator);
export const takesList = (operator: string) =>
  [...MEMBERSHIP, "includesAny", "notIncludesAny"].includes(operator);
export const takesPattern = (operator: string) => ["matches", "notMatches"].includes(operator);

/** What the value beside an operator has to be, for a subject of this schema */
export function getOperandSchema(
  schema: Schema | undefined,
  operator: string,
  read: Read,
): Schema | undefined {
  if (takesPattern(operator)) return { type: "string" };
  const kind = getValueKind(schema);
  const isPart = ["contains", "notContains", "startsWith", "endsWith"].includes(operator);
  if (isPart) return { type: "string" };
  if (kind !== "array") return schema;
  return resolveSchema(isObject(schema?.items) ? schema.items : { type: "string" }, read);
}

/** What is left of a value once it is compared with another operator, or with another subject */
export function adaptOperand(value: unknown, from: string, to: string): unknown {
  if (takesNothing(to) || value === undefined) return undefined;
  if (takesPattern(from) !== takesPattern(to)) return undefined;
  if (takesList(to)) return Array.isArray(value) ? value : [value];
  return Array.isArray(value) ? value[0] : value;
}

/** Whether a value is of the kind a schema takes, and one of its choices where it has those */
export function takesValue(schema: Schema | undefined, value: unknown, read: Read): boolean {
  if (value === undefined) return false;
  const resolved = resolveSchema(schema, read);
  const choices = getChoices(resolved);
  if (choices && !resolved?.isOpen) return isChoice(choices, value);
  switch (getValueKind(resolved)) {
    case "array":
      return (
        Array.isArray(value) &&
        value.every((item) => takesValue(resolved?.items as Schema | undefined, item, read))
      );
    case "object":
      return isObject(value);
    case "number":
      return typeof value === "number";
    case "boolean":
      return typeof value === "boolean";
    case "string":
    case "semver":
    case "date":
      return typeof value === "string";
  }
  return true;
}

export function isChoice(choices: unknown[] | undefined, value: unknown) {
  return Boolean(choices?.some((choice) => equal(choice, value)));
}
