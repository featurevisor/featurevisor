import { isDeepStrictEqual } from "node:util";

import {
  containsExpression,
  expandConditions,
  print,
  type ExpressionOptions,
} from "@featurevisor/expressions";
import type { Conditions } from "@featurevisor/types";

import { visitConditionLocations, type ConditionPath } from "../datasource/conditionLocations";
import { simplestConditions } from "../rewrite/conditions";

/**
 * How diff reads and shows conditions. A condition expression and the tree it builds are the
 * same condition, and so are the forms `fmt --simplify` moves between, such as a list of one
 * condition and that condition. A definition that only changes between them is not changed,
 * and a project that writes expressions sees its conditions as expressions.
 */
export interface ConditionsView {
  /** How the project reads expressions */
  options: ExpressionOptions;
  /** Shows trees as expressions too, in a project that allows them */
  expressions: boolean;
}

/** The entity types whose conditions Core finds by their location, as the builder reads them */
export const LOCATED_KINDS = ["feature", "segment", "variable", "schema"];

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** A variable path as the list of keys and indexes a dotted path builds */
function withPathLists(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withPathLists);
  if (!isObject(value)) return value;
  const result: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    result[key] =
      key === "path" && typeof child === "string" && typeof value.variable === "string"
        ? child.split(".").map((part) => (/^(0|[1-9]\d*)$/.test(part) ? Number(part) : part))
        : withPathLists(child);
  }
  return result;
}

/**
 * The operator that means the same with the two sides of a comparison swapped. Negative
 * operators are left out: with only the other side missing they match, and with the left side
 * missing they do not, so swapping the sides changes the answer.
 */
const FLIPPED: Record<string, string> = {
  equals: "equals",
  greaterThan: "lessThan",
  greaterThanOrEquals: "lessThanOrEquals",
  lessThan: "greaterThan",
  lessThanOrEquals: "greaterThanOrEquals",
  before: "after",
  after: "before",
  semverEquals: "semverEquals",
  semverGreaterThan: "semverLessThan",
  semverGreaterThanOrEquals: "semverLessThanOrEquals",
  semverLessThan: "semverGreaterThan",
  semverLessThanOrEquals: "semverGreaterThanOrEquals",
};

/**
 * Comparisons of two reads with their sides in one order, so `seatsUsed < variable('maxSeats')`
 * and `variable('maxSeats') > seatsUsed`, which evaluate the same, compare equal.
 */
function withOrderedSides(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withOrderedSides);
  if (!isObject(value)) return value;
  if (!isObject(value.valueFrom) || typeof value.operator !== "string")
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, withOrderedSides(child)]),
    );
  const { operator, valueFrom, ...left } = value;
  const flipped = FLIPPED[operator];
  if (!flipped || "value" in left || "regexFlags" in left) return value;
  // Ordered by their keys sorted, so the order a read's keys are written in changes nothing.
  const canonical = (read: Record<string, unknown>) =>
    JSON.stringify(read, Object.keys(read).sort());
  if (canonical(valueFrom) >= canonical(left)) return value;
  return { ...valueFrom, operator: flipped, valueFrom: left };
}

/** The tree a `conditions` value builds, with its expressions expanded, in its simplest form */
export function built(value: unknown, view: ConditionsView): unknown {
  if (value === undefined) return value;
  return simplestConditions(
    withOrderedSides(withPathLists(expandConditions(value as Conditions, view.options).conditions)),
  );
}

/** Whether two `conditions` values build the same tree */
export function sameConditions(before: unknown, after: unknown, view: ConditionsView): boolean {
  return isDeepStrictEqual(built(before, view), built(after, view));
}

/** A definition with every `conditions` value as the tree it builds, for comparing meaning */
export function withBuiltConditions(entity: string, value: unknown, view: ConditionsView) {
  if (!LOCATED_KINDS.includes(entity) || !isObject(value)) return value;
  const paths: ConditionPath[] = [];
  visitConditionLocations(entity as "feature", value, (_location, conditions, path) => {
    if (conditions !== undefined) paths.push(path);
  });
  if (paths.length === 0) return value;
  const copy = structuredClone(value) as Record<string | number, unknown>;
  for (const path of paths) {
    let parent: Record<string | number, unknown> = copy;
    for (const part of path.slice(0, -1)) parent = parent[part] as Record<string | number, unknown>;
    const last = path[path.length - 1];
    parent[last] = built(parent[last], view);
  }
  return copy;
}

/** A `conditions` value as one line of words, in a project that writes trees */
function words(value: unknown, nested = false): string {
  if (value === "*") return "everyone";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    if (value.length === 1) return words(value[0], nested);
    return group("and", value, nested);
  }
  if (!isObject(value)) return JSON.stringify(value);
  for (const operator of ["and", "or", "not"] as const) {
    if (operator in value) {
      const items = Array.isArray(value[operator]) ? (value[operator] as unknown[]) : [];
      if (operator !== "not") return group(operator, items, nested);
      // an empty group matches nobody, negated or not, as the SDK answers it
      if (!items.length) return "no match (empty group)";
      // not: [a, b] negates every item together, so it reads as not (a and b)
      return `not ${items.length === 1 ? words(items[0], true) : group("and", items, true)}`;
    }
  }
  return leaf(value);
}

function group(operator: "and" | "or", items: unknown[], nested: boolean): string {
  if (!items.length) return "no match (empty group)";
  const text = items.map((item) => words(item, true)).join(` ${operator} `);
  return nested && items.length > 1 ? `(${text})` : text;
}

const operand = (value: unknown): string =>
  Array.isArray(value) ? `[${value.map(operand).join(", ")}]` : JSON.stringify(value);

const OPERATOR_WORDS: Record<string, string> = {
  includesAny: "includes any of",
  notIncludesAny: "includes none of",
};

/** What a comparison reads on its left, or on its right through `valueFrom` */
function read(value: Record<string, unknown>): string {
  if (typeof value.input === "string") return `field ${value.input}`;
  if (typeof value.attribute === "string") return value.attribute;
  if (typeof value.variable === "string") {
    const path = Array.isArray(value.path)
      ? value.path.map((part) => (typeof part === "number" ? `[${part}]` : `.${part}`)).join("")
      : typeof value.path === "string" && value.path
        ? `.${value.path}`
        : "";
    // a variable reads as one, so it is never taken for an attribute of the same name
    const name = typeof value.feature === "string" ? `${value.feature} › ` : "";
    return `variable ${name}${value.variable}${path}`;
  }
  return JSON.stringify(value);
}

/** One condition in words, as Catalog's outline writes it (catalog/src/components) */
function leaf(value: Record<string, unknown>): string {
  if (typeof value.feature === "string" && !("variable" in value)) {
    const variation = typeof value.variation === "string" ? operand(value.variation) : undefined;
    if (variation !== undefined) {
      return value.enabled === false
        ? `${value.feature} is disabled with variation ${variation}`
        : `${value.feature} has variation ${variation}`;
    }
    return `${value.feature} ${value.enabled === false ? "is disabled" : "is enabled"}`;
  }
  const operator = typeof value.operator === "string" ? value.operator : undefined;
  const pattern =
    (operator === "matches" || operator === "notMatches") && typeof value.value === "string";
  const flags = typeof value.regexFlags === "string" ? value.regexFlags : "";
  const right = isObject(value.valueFrom)
    ? (typeof value.valueFrom.attribute === "string" ? "attribute " : "") + read(value.valueFrom)
    : pattern
      ? `/${value.value}/${flags}`
      : "value" in value
        ? operand(value.value)
        : undefined;
  return [
    read(value),
    operator && (OPERATOR_WORDS[operator] ?? operator),
    right,
    flags && !pattern ? `(flags ${flags})` : undefined,
  ]
    .filter(Boolean)
    .join(" ");
}

/** An outline of words, one condition a line, nested under `any of`, `all of` and `not` */
function outline(value: unknown, depth = 0, root = true): string[] {
  const indent = "  ".repeat(depth);
  if (Array.isArray(value)) {
    if (value.length === 1) return outline(value[0], depth, root);
    if (!value.length) return [`${indent}${words(value)}`];
    return root
      ? value.flatMap((item) => outline(item, depth, false))
      : [`${indent}all of`, ...value.flatMap((item) => outline(item, depth + 1, false))];
  }
  if (isObject(value)) {
    for (const operator of ["and", "or", "not"] as const) {
      if (!(operator in value)) continue;
      const items = Array.isArray(value[operator]) ? (value[operator] as unknown[]) : [];
      if (!items.length) return [`${indent}${words(value)}`];
      if (operator === "and" && root) return items.flatMap((item) => outline(item, depth, false));
      if (operator === "not") {
        // its first line is the group it negates, or the one condition
        const inner = outline(items.length === 1 ? items[0] : { and: items }, depth, false);
        return [`${indent}not ${inner[0].trimStart()}`, ...inner.slice(1)];
      }
      return [
        `${indent}${operator === "and" ? "all of" : "any of"}`,
        ...items.flatMap((item) => outline(item, depth + 1, false)),
      ];
    }
  }
  return [`${indent}${words(value)}`];
}

/** Whether conditions read as expressions in this view */
function asExpression(value: unknown, view: ConditionsView): boolean {
  return (
    typeof value === "string" ||
    view.expressions ||
    (value !== undefined && containsExpression(value, view.options))
  );
}

/** An expression as written, without its comment lines */
function written(value: string): string[] {
  return value
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
}

/**
 * A `conditions` value on one line: an expression as written without its comment lines, and a
 * tree holding expressions, or any tree in a project that writes them, as an expression. Other
 * trees read in words, as Catalog's outline writes them.
 */
export function describeConditions(value: unknown, view: ConditionsView): string {
  if (value === "*") return "everyone";
  if (typeof value === "string") return written(value).join(" ");
  if (value !== undefined && asExpression(value, view)) {
    try {
      const tree = expandConditions(value as Conditions, view.options).conditions;
      const text = print(tree, { ...view.options, width: Infinity });
      if (text !== undefined) return text;
    } catch {
      // a tree the printer cannot read is written in words
    }
  }
  return words(value);
}

/**
 * A `conditions` value one condition a line, for showing a change to a long one as a line
 * diff: an expression broken before each top level `and` or `or`, or an outline of words.
 */
export function conditionLines(value: unknown, view: ConditionsView): string[] {
  if (value === undefined) return [];
  if (value === "*") return ["everyone"];
  if (asExpression(value, view)) {
    try {
      const tree = expandConditions(value as Conditions, view.options).conditions;
      const text = print(tree, { ...view.options, width: 60 });
      if (text !== undefined) return text.split("\n");
    } catch {
      // a tree the printer cannot read is written in words
    }
    if (typeof value === "string") return written(value);
  }
  return outline(value);
}
