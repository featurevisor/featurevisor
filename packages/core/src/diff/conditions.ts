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

const KINDS = ["feature", "segment", "variable", "schema"];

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
function built(value: unknown, view: ConditionsView): unknown {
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
  if (!KINDS.includes(entity) || !isObject(value)) return value;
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

/**
 * A `conditions` value on one line: an expression as written without its comment lines, and a
 * tree holding expressions, or any tree in a project that writes them, as an expression. Other
 * trees, and parts with no expression form, are shown as JSON.
 */
export function describeConditions(value: unknown, view: ConditionsView): string {
  if (typeof value === "string") {
    return value
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"))
      .join(" ");
  }
  if (value !== undefined && (view.expressions || containsExpression(value, view.options))) {
    try {
      const tree = expandConditions(value as Conditions, view.options).conditions;
      const text = print(tree, { ...view.options, width: Infinity });
      if (text !== undefined) return text;
    } catch {
      // a tree the printer cannot read is shown as JSON
    }
  }
  return JSON.stringify(value);
}
