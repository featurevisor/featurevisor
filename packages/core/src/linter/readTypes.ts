import { getComparisonReads } from "@featurevisor/expressions";
import type { ReadKind, Schema } from "@featurevisor/types";

import { resolveSchemaAtPath } from "./mutationNotation";
import { getSchemaKind } from "./schemaFormats";

/**
 * Comparing two reads: a comparison's left side with what its `valueFrom` reads. Both sides are
 * compared as written, so lint checks both suit the operator and each other.
 */

const numericOperators = ["greaterThan", "greaterThanOrEquals", "lessThan", "lessThanOrEquals"];
const stringOperators = ["contains", "notContains", "startsWith", "endsWith"];
const semverOperators = [
  "semverEquals",
  "semverNotEquals",
  "semverGreaterThan",
  "semverGreaterThanOrEquals",
  "semverLessThan",
  "semverLessThanOrEquals",
];
const dateOperators = ["before", "after"];
const membershipOperators = ["in", "notIn"];
const arrayOperators = ["includes", "notIncludes"];
const arrayListOperators = ["includesAny", "notIncludesAny"];
const patternOperators = ["matches", "notMatches"];
const operatorsWithoutValue = ["exists", "notExists", "isNull", "notNull", "empty", "notEmpty"];

/** The version operator a numeric operator means between two versions. */
const VERSION_OPERATORS: Record<string, string> = {
  greaterThan: "semverGreaterThan",
  greaterThanOrEquals: "semverGreaterThanOrEquals",
  lessThan: "semverLessThan",
  lessThanOrEquals: "semverLessThanOrEquals",
};

/** A read lint compares: its declared schema, or none when its type is not declared. */
export interface Read {
  /** How a message names it, such as `attribute "country"`. */
  label: string;
  schema?: Schema;
}

export interface ReadIssue {
  message: string;
  /** Where the issue sits, relative to the comparison. */
  path: (string | number)[];
  /** Present when lint reports it as a warning, with its code. */
  params?: Record<string, unknown>;
}

function resolve(schema: Schema, schemasByKey: Record<string, Schema>): Schema {
  return resolveSchemaAtPath(schema, [], schemasByKey) || schema;
}

/** Every kind a schema can hold, for checks outside comparisons. */
export function getKinds(
  schema: Schema | undefined,
  schemasByKey: Record<string, Schema>,
): string[] {
  return kindsOf(schema, schemasByKey);
}

/** Every kind a schema can hold, one per branch of a `oneOf`. Integers count as numbers. */
function kindsOf(schema: Schema | undefined, schemasByKey: Record<string, Schema>): string[] {
  if (!schema) return [];
  const resolved = resolve(schema, schemasByKey);
  if ("oneOf" in resolved && Array.isArray(resolved.oneOf) && resolved.oneOf.length)
    return [
      ...new Set(resolved.oneOf.flatMap((branch) => kindsOf(branch as Schema, schemasByKey))),
    ];
  const kind = getSchemaKind(resolved as never);
  return kind ? [kind === "integer" ? "number" : kind] : [];
}

function itemOf(schema: Schema | undefined, schemasByKey: Record<string, Schema>) {
  if (!schema) return undefined;
  const resolved = resolve(schema, schemasByKey);
  if (!("type" in resolved) || resolved.type !== "array" || !("items" in resolved))
    return undefined;
  return (resolveSchemaAtPath(resolved, [{ key: "", index: 0 }], schemasByKey) || undefined) as
    | Schema
    | undefined;
}

const STRING_LIKE = ["string", "semver", "date-time"];
const textual = (kinds: string[]) => kinds.some((kind) => STRING_LIKE.includes(kind));
/** Two reads share a kind, with every string format counting as text. */
const share = (left: string[], right: string[]) => {
  const plain = (kind: string) => (STRING_LIKE.includes(kind) ? "string" : kind);
  return left.some((kind) => right.map(plain).includes(plain(kind)));
};

/**
 * Issues with the shape of a comparison that reads its other side: one of `value` and
 * `valueFrom`, an operator that takes a value, and no pattern read from elsewhere.
 */
export function getValueFromShapeIssues(leaf: {
  operator?: unknown;
  value?: unknown;
  valueFrom?: unknown;
}): ReadIssue[] {
  if (leaf.valueFrom === undefined) return [];
  if (leaf.value !== undefined)
    return [
      { message: "A condition takes `value` or `valueFrom`, not both.", path: ["valueFrom"] },
    ];
  const operator = String(leaf.operator);
  if (operatorsWithoutValue.includes(operator))
    return [
      { message: `when operator is "${operator}", valueFrom is not needed`, path: ["valueFrom"] },
    ];
  if (patternOperators.includes(operator))
    return [
      {
        message: `\`${operator}\` never takes its pattern from \`valueFrom\`, since a pattern from a user is one nobody reviewed.`,
        path: ["valueFrom"],
      },
    ];
  return [];
}

/**
 * Issues comparing two reads with an operator: each side must suit the operator, and the two
 * each other. A read whose type is not declared passes, as a literal compared with it does.
 */
export function getReadComparisonIssues(
  operator: string,
  left: Read,
  other: Read,
  schemasByKey: Record<string, Schema>,
): ReadIssue[] {
  const at = ["valueFrom"];
  const leftKinds = kindsOf(left.schema, schemasByKey);
  const otherKinds = kindsOf(other.schema, schemasByKey);
  const known = leftKinds.length > 0 && otherKinds.length > 0;
  const issue = (message: string): ReadIssue[] => [{ message, path: at }];
  const shape = (kinds: string[]) =>
    kinds.includes("array") ? "a list" : kinds.includes("object") ? "an object" : undefined;
  // The left side's own type, for a variable, which nothing else checks before this.
  const leftIs = (allowed: string[], what: string): ReadIssue[] | undefined =>
    leftKinds.length && !leftKinds.some((kind) => allowed.includes(kind))
      ? [
          {
            message: `${left.label} is not ${what}, so \`${operator}\` cannot compare it.`,
            path: ["operator"],
          },
        ]
      : undefined;
  // Dates compare as dates only, as a date-time attribute or variable does with a literal.
  if (
    leftKinds.length &&
    leftKinds.every((kind) => kind === "date-time") &&
    !dateOperators.includes(operator)
  )
    return [
      {
        message: `${left.label} is a date-time, so \`${operator}\` cannot compare it. Compare dates with before or after.`,
        path: ["operator"],
      },
    ];

  if (operator === "equals" || operator === "notEquals") {
    const structured = shape(leftKinds) || shape(otherKinds);
    if (structured)
      return issue(
        `${structured === shape(leftKinds) ? left.label : other.label} is ${structured}, and \`${operator}\` compares lists and objects by reference, so two reads are never equal. Use \`includes\`, \`in\` or \`includesAny\`.`,
      );
    if (known && !share(leftKinds, otherKinds))
      return issue(
        `${left.label} and ${other.label} have different types, so \`${operator}\` compares them as written and they are never equal.`,
      );
    return [];
  }
  if (numericOperators.includes(operator)) {
    if (leftKinds.includes("semver") && otherKinds.includes("semver"))
      return issue(
        `Both sides are versions. Use \`${VERSION_OPERATORS[operator]}\`, which is \`semver(...)\` around the read in an expression, to compare them as versions.`,
      );
    const own = leftIs(["number"], "a number");
    if (own) return own;
    if (otherKinds.length && !otherKinds.includes("number"))
      return issue(`${other.label} is not a number, so \`${operator}\` cannot compare with it.`);
    return [];
  }
  if (stringOperators.includes(operator)) {
    const own = leftIs(STRING_LIKE, "text");
    if (own) return own;
    if (otherKinds.length && !textual(otherKinds))
      return issue(`${other.label} is not text, so \`${operator}\` cannot compare with it.`);
    return [];
  }
  if (semverOperators.includes(operator)) {
    const own = leftIs(["string", "semver"], "a version");
    if (own) return own;
    if (otherKinds.length && !otherKinds.some((kind) => ["string", "semver"].includes(kind)))
      return issue(`${other.label} is not a version, so \`${operator}\` cannot compare with it.`);
    return [];
  }
  if (dateOperators.includes(operator)) {
    const own = leftIs(["string", "date-time"], "a date");
    if (own) return own;
    if (otherKinds.length && !otherKinds.some((kind) => ["string", "date-time"].includes(kind)))
      return issue(`${other.label} is not a date, so \`${operator}\` cannot compare with it.`);
    return [];
  }
  if (membershipOperators.includes(operator)) {
    if (shape(leftKinds))
      return [
        {
          message: `${left.label} is ${shape(leftKinds)}, so \`${operator}\` cannot look for it in a list. Use \`includesAny\` to compare two lists.`,
          path: ["operator"],
        },
      ];
    if (!otherKinds.length) return [];
    if (!otherKinds.includes("array"))
      return issue(`${other.label} is not a list, so \`${operator}\` cannot look in it.`);
    const items = kindsOf(itemOf(other.schema, schemasByKey), schemasByKey);
    if (leftKinds.length && items.length && !share(leftKinds, items))
      return issue(`${other.label} is a list of another type than ${left.label}.`);
    return [];
  }
  if (arrayOperators.includes(operator) || arrayListOperators.includes(operator)) {
    const own = leftIs(["array"], "a list");
    if (own) return own;
  }
  if (arrayOperators.includes(operator)) {
    const items = kindsOf(itemOf(left.schema, schemasByKey), schemasByKey);
    if (otherKinds.length && shape(otherKinds))
      return issue(
        `${other.label} is ${shape(otherKinds)}, so \`${operator}\` cannot look for it.`,
      );
    if (items.length && otherKinds.length && !share(items, otherKinds))
      return issue(`${other.label} is of another type than the items of ${left.label}.`);
    return [];
  }
  if (arrayListOperators.includes(operator)) {
    if (!otherKinds.length) return [];
    if (!otherKinds.includes("array"))
      return issue(`${other.label} is not a list, so \`${operator}\` cannot compare with it.`);
    const own = kindsOf(itemOf(left.schema, schemasByKey), schemasByKey);
    const items = kindsOf(itemOf(other.schema, schemasByKey), schemasByKey);
    if (own.length && items.length && !share(own, items))
      return issue(`${other.label} is a list of another type than ${left.label}.`);
    return [];
  }
  return [];
}

/**
 * A comparison of a read with itself, `country == country`, which always or never matches.
 * Paths compare as the SDK reads them, so `a.b` and `["a", "b"]` are the same read.
 */
export function getSelfComparisonWarning(
  leaf: Record<string, unknown>,
  samePath: (a: unknown, b: unknown) => boolean,
): ReadIssue | undefined {
  const [left, other] = getComparisonReads(leaf);
  if (
    !left ||
    !other ||
    left.kind !== other.kind ||
    left.key !== other.key ||
    left.variable !== other.variable ||
    !samePath(left.path, other.path)
  )
    return undefined;
  const name =
    left.kind === "feature"
      ? `variable "${left.variable}" of feature "${left.key}"`
      : `${left.kind === "variable" ? "global variable" : left.kind} "${left.key}"`;
  return {
    message: `This compares ${name} with itself, so it always or never matches.`,
    path: ["valueFrom"],
    params: { warning: true, code: "self_comparison" },
  };
}

/** The modifiers each source of `valueFrom` takes beside its own key, for every kind of read. */
const VALUE_FROM_MODIFIERS: Record<ReadKind, string[]> = {
  attribute: [],
  variable: ["path"],
  feature: ["variable", "path"],
  input: [],
};

/** The source a `valueFrom` names, or an issue saying what is wrong with its shape. */
export function getValueFromSource(
  valueFrom: unknown,
  { input }: { input: boolean },
): { source: string } | ReadIssue {
  const sources = input
    ? "attribute, variable, feature or input"
    : "attribute, variable or feature";
  if (!valueFrom || typeof valueFrom !== "object" || Array.isArray(valueFrom))
    return { message: `valueFrom names what to read: ${sources}.`, path: ["valueFrom"] };
  const record = valueFrom as Record<string, unknown>;
  // `{ feature, variable }` reads a feature's variable, so `feature` decides first.
  const source = (["feature", "attribute", "variable", "input"] as const).find(
    (key) => key in record,
  );
  if (!source) return { message: `valueFrom names what to read: ${sources}.`, path: ["valueFrom"] };
  if (source === "input" && !input)
    return {
      message: "`input` is read only in a schema's mutations and issues.",
      path: ["valueFrom", "input"],
    };
  if (typeof record[source] !== "string" || record[source] === "")
    return { message: `valueFrom.${source} must be a key.`, path: ["valueFrom", source] };
  for (const key of Object.keys(record))
    if (key !== source && !VALUE_FROM_MODIFIERS[source].includes(key))
      return {
        message: `valueFrom reading ${source === "feature" ? "a feature's variable" : `${/^[aeiou]/.test(source) ? "an" : "a"} ${source}`} takes ${
          VALUE_FROM_MODIFIERS[source].length
            ? VALUE_FROM_MODIFIERS[source].map((name) => `\`${name}\``).join(" and ")
            : "nothing"
        } beside it, not \`${key}\`.`,
        path: ["valueFrom", key],
      };
  if (source === "feature" && typeof record.variable !== "string")
    return {
      message:
        "valueFrom reads a feature's variable, so it names `variable` beside `feature`. Flags and variations are not read through valueFrom.",
      path: ["valueFrom", "variable"],
    };
  return { source };
}
