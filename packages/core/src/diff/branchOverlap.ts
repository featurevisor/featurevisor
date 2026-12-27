import { hasOwn, isSchemaNode, resolveSchemaNode, type SchemaNode } from "../schemaNodes";

// What a schema node takes, as far as diff needs it to tell the branches of a `oneOf` apart.

type Node = SchemaNode;
export const ANY = "any";
export const REJECTED = "rejected";
export const PRIMITIVE = "primitive";
export type Rule = Node | typeof ANY | typeof REJECTED | typeof PRIMITIVE;

/** What an object schema does with the value of a key it does not list. */
export function otherKeysRule(node: Node): Rule {
  if (node.additionalProperties === true) return ANY;
  if (isSchemaNode(node.additionalProperties)) return node.additionalProperties;
  // Without `properties` or `additionalProperties`, an object is flat.
  return isSchemaNode(node.properties) ? REJECTED : PRIMITIVE;
}

/** What an object schema does with a key's value. */
export function ruleFor(node: Node, key: string): Rule {
  const properties = node.properties;
  if (isSchemaNode(properties) && hasOwn(properties, key)) {
    return isSchemaNode(properties[key]) ? properties[key] : ANY;
  }
  return otherKeysRule(node);
}

/** The values a schema lists, as its `const` or `enum`, or undefined for one that lists none. */
function listedValues(node: Node): unknown[] | undefined {
  if ("const" in node) return [node.const];
  return Array.isArray(node.enum) ? node.enum : undefined;
}

/** Whether a value is of a schema's type, so it could match. */
function isOfType(value: unknown, type: unknown): boolean {
  if (type === "integer") return Number.isInteger(value);
  if (type === "array") return Array.isArray(value);
  if (type === "object") return isSchemaNode(value);
  return typeof value === type;
}

/** Whether a schema could take a value that counts as empty: `null`, or a text of white space. */
function takesEmpty(node: unknown, schemas: Record<string, unknown>): boolean {
  const rules = resolveSchemaNode(node, schemas);
  if (!rules || Array.isArray(rules.oneOf)) return true;
  const isEmpty = (value: unknown) =>
    value === null || (typeof value === "string" && value.trim() === "");
  const listed = listedValues(rules);
  return listed ? listed.some(isEmpty) : rules.type === undefined || rules.type === "string";
}

/**
 * Whether a schema is one object, nullable or not, which reads as missing where
 * it holds no value, as a group of a form nobody filled in does.
 */
export function isGroup(node: unknown, schemas: Record<string, unknown>, depth = 0): boolean {
  const rules = resolveSchemaNode(node, schemas);
  if (!rules || depth > DEEPEST) return false;
  if (!Array.isArray(rules.oneOf)) return rules.type === "object";
  const others = rules.oneOf.filter((branch) => resolveSchemaNode(branch, schemas)?.const !== null);
  return others.length === 1 && isGroup(others[0], schemas, depth + 1);
}

/** Limits that come in pairs, of which one value fits both or neither. */
const RANGES = [
  ["minimum", "maximum"],
  ["minLength", "maxLength"],
  ["minItems", "maxItems"],
];

/** More schemas inside one another than any two branches need to be told apart. */
const DEEPEST = 8;

/**
 * Whether no value can match both of two branches, by their types, the values
 * they list, their limits and the keys they require. Anything else, such as
 * two patterns, could meet, so it counts as an overlap.
 */
export function neverMeet(
  first: unknown,
  second: unknown,
  schemas: Record<string, unknown>,
  depth = 0,
): boolean {
  if (depth > DEEPEST) return false;
  const [one, other] = [first, second].map((each) => resolveSchemaNode(each, schemas));
  // One that leads nowhere known could meet anything but the `null` written beside it to make it
  // nullable.
  if (!one || !other)
    return Boolean(listedValues(one ?? other ?? {})?.every((value) => value === null));
  for (const [each, beside] of [
    [one, other],
    [other, one],
  ])
    if (Array.isArray(each.oneOf))
      return each.oneOf.every((branch) => neverMeet(branch, beside, schemas, depth + 1));
  const types = [one.type, other.type];
  const isNumber = (type: unknown) => type === "integer" || type === "number";
  if (
    types.every((type) => typeof type === "string") &&
    types[0] !== types[1] &&
    !types.every(isNumber)
  )
    return true;
  // No mutation changes a type, and any other rule can be another under its conditions.
  if ([one, other].some((each) => Array.isArray(each.mutations) && each.mutations.length > 0))
    return false;
  const [values, others] = [listedValues(one), listedValues(other)];
  if (values && others) {
    const known = new Set(values.map((value) => JSON.stringify(value)));
    return !others.some((value) => known.has(JSON.stringify(value)));
  }
  const listed = values || others;
  const beside = values ? other : one;
  if (listed && typeof beside.type === "string")
    return !listed.some((value) => isOfType(value, beside.type));
  for (const [each, next] of [
    [one, other],
    [other, one],
  ]) {
    for (const [lower, upper] of RANGES)
      if (Number(each[upper] ?? NaN) < Number(next[lower] ?? NaN)) return true;
    if (each.type !== "object" || !Array.isArray(each.required)) continue;
    for (const key of each.required as string[]) {
      const own = ruleFor(each, key);
      // A field that does not apply is never required.
      if (isSchemaNode(own) && own.excluded === true) continue;
      const rule = ruleFor(next, key);
      if (rule === REJECTED) return true;
      if (!isSchemaNode(own) || !isSchemaNode(rule)) continue;
      // An empty value is one for the branch that takes it, and none where it counts as missing.
      const mayBeLeftOut = !(next.required as string[] | undefined)?.includes(key);
      if (mayBeLeftOut && rule.blank === "absent" && takesEmpty(own, schemas)) continue;
      if (neverMeet(own, rule, schemas, depth + 1)) return true;
    }
  }
  return false;
}
