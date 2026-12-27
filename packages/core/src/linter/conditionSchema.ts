import type {
  Attribute,
  AttributeProperty,
  Conditions,
  ParsedFeature,
  ParsedVariable,
  Schema,
} from "@featurevisor/types";
import { getComparisonReads } from "@featurevisor/expressions";
import { z } from "zod";
import { getPortableTimestamp, isValidVersion } from "@featurevisor/sdk";
import { getBacktrackingError, getPortableRegexError } from "./regexSafety";
import { DATE_OPERAND, getSchemaKind, valueMatchesFormat } from "./schemaFormats";

import { ProjectConfig } from "../config";
import { refineWithMessage, UNKNOWN_REFERENCE } from "./zodHelpers";
import { diagnosticParseOptions, suggestKey } from "./diagnostics";
import { findDisallowedOperators } from "./comparisonOperators";
import { compileConditionPath } from "../datasource/conditions";
import { getMixedListMessage } from "./listTypes";
import { getFeatureConditionZodSchema } from "./requiredFeaturesSchema";
import {
  getVariableConditionZodSchema,
  resolveVariableRead,
  variableReadOf,
} from "./requiredVariablesSchema";
import type { ReadOther } from "./requiredVariablesSchema";
import {
  getReadComparisonIssues,
  getSelfComparisonWarning,
  getValueFromShapeIssues,
  getValueFromSource,
} from "./readTypes";
import type { Read } from "./readTypes";

const commonOperators: [string, ...string[]] = ["equals", "notEquals"];
const numericOperators = ["greaterThan", "greaterThanOrEquals", "lessThan", "lessThanOrEquals"];
const stringOperators = [
  "contains",
  "notContains",
  "startsWith",
  "endsWith",
  "matches",
  "notMatches",
];
const semverOperators = [
  "semverEquals",
  "semverNotEquals",
  "semverGreaterThan",
  "semverGreaterThanOrEquals",
  "semverLessThan",
  "semverLessThanOrEquals",
];
const dateOperators = ["before", "after"];
const arrayMembershipOperators = ["in", "notIn"];
const arrayOperators = ["includes", "notIncludes"];
const arrayListOperators = ["includesAny", "notIncludesAny"];
const emptinessOperators = ["empty", "notEmpty"];
const operatorsWithoutValue = ["exists", "notExists", "isNull", "notNull", ...emptinessOperators];
const emptinessTypes = ["primitive", "string", "semver", "date-time", "array", "object", "json"];

type SchemaNode = Attribute | AttributeProperty | Schema;
type ResolvedLeaf =
  | { kind: "schema"; schema: SchemaNode }
  | { kind: "flat-object-property" }
  | { kind: "flat-array-item" };

function isPrimitiveAttributeValue(value: unknown): boolean {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

/** `in` and `notIn` compare with string attributes, or with integer and number attributes. */
function supportsMembership(types: string[]): boolean {
  return (
    types.length > 0 &&
    (types.every((type) => type === "string") ||
      types.every((type) => type === "integer" || type === "number"))
  );
}

/** A list of strings or of numbers, with null allowed beside either. */
function isMembershipList(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        entry === null ||
        typeof entry === "string" ||
        (typeof entry === "number" && Number.isFinite(entry)),
    )
  );
}

function valueDeepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return a === b;

  if (typeof a === "object" && typeof b === "object") {
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a) && Array.isArray(b)) {
      if (a.length !== b.length) return false;
      return a.every((value, index) => valueDeepEqual(value, b[index]));
    }

    const keysA = Object.keys(a as object).sort();
    const keysB = Object.keys(b as object).sort();
    if (keysA.length !== keysB.length || keysA.some((key, index) => key !== keysB[index])) {
      return false;
    }

    return keysA.every((key) =>
      valueDeepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
    );
  }

  return false;
}

function resolveSchemaRefs(schema: SchemaNode, schemasByKey: Record<string, Schema>): SchemaNode {
  if ("schema" in schema && schema.schema && schemasByKey[schema.schema]) {
    return resolveSchemaRefs(schemasByKey[schema.schema], schemasByKey);
  }

  return schema;
}

function getLeafType(resolvedLeaf: ResolvedLeaf): string | undefined {
  if (resolvedLeaf.kind === "flat-object-property" || resolvedLeaf.kind === "flat-array-item") {
    return "primitive";
  }

  return getSchemaKind(resolvedLeaf.schema);
}

function getLeafTypes(resolvedLeaf: ResolvedLeaf, schemasByKey: Record<string, Schema>): string[] {
  if (resolvedLeaf.kind === "flat-object-property" || resolvedLeaf.kind === "flat-array-item") {
    return ["primitive"];
  }

  const resolved = resolveSchemaRefs(resolvedLeaf.schema, schemasByKey) as SchemaNode & {
    type?: string;
    format?: string;
    oneOf?: unknown[];
  };

  if (resolved.oneOf && Array.isArray(resolved.oneOf) && resolved.oneOf.length > 0) {
    return Array.from(
      new Set(
        resolved.oneOf.flatMap((branch) =>
          getLeafTypes({ kind: "schema", schema: branch as SchemaNode }, schemasByKey),
        ),
      ),
    );
  }

  const kind = getSchemaKind(resolved);
  return kind ? [kind] : [];
}

function resolveAttributePath(
  attributePath: string,
  attributesByKey: Record<string, Attribute>,
  schemasByKey: Record<string, Schema>,
): ResolvedLeaf | null {
  const [rootKey, ...rest] = attributePath.split(".");
  const rootAttribute = Object.prototype.hasOwnProperty.call(attributesByKey, rootKey)
    ? attributesByKey[rootKey]
    : undefined;

  if (!rootAttribute) {
    return null;
  }

  let current: SchemaNode = rootAttribute;

  if (rest.length === 0) {
    return { kind: "schema", schema: resolveSchemaRefs(current, schemasByKey) };
  }

  for (let index = 0; index < rest.length; index++) {
    const segment = rest[index];
    current = resolveSchemaRefs(current, schemasByKey);
    const type = "type" in current ? current.type : undefined;

    if (type !== "object") {
      return null;
    }

    if ("oneOf" in current && Array.isArray(current.oneOf) && current.oneOf.length > 0) {
      return null;
    }

    const properties = "properties" in current ? current.properties : undefined;
    const additionalProperties =
      "additionalProperties" in current ? current.additionalProperties : undefined;

    if (
      properties &&
      typeof properties === "object" &&
      Object.prototype.hasOwnProperty.call(properties, segment)
    ) {
      current = properties[segment];
      continue;
    }

    if (additionalProperties && typeof additionalProperties === "object") {
      current = additionalProperties;
      continue;
    }

    if (!properties && !additionalProperties) {
      return index === rest.length - 1 ? { kind: "flat-object-property" } : null;
    }

    return null;
  }

  return { kind: "schema", schema: resolveSchemaRefs(current, schemasByKey) };
}

export function matchesSchemaValue(
  schema: SchemaNode,
  value: unknown,
  schemasByKey: Record<string, Schema>,
  nativeDates = false,
): boolean {
  const resolved = resolveSchemaRefs(schema, schemasByKey) as SchemaNode & {
    type?: string;
    enum?: unknown[];
    const?: unknown;
    oneOf?: unknown[];
    properties?: Record<string, unknown>;
    additionalProperties?: unknown;
    required?: string[];
    items?: unknown;
    minLength?: number;
    maxLength?: number;
    pattern?: string;
    format?: string;
    minimum?: number;
    maximum?: number;
    minItems?: number;
    maxItems?: number;
    uniqueItems?: boolean;
  };

  if (resolved.oneOf && Array.isArray(resolved.oneOf) && resolved.oneOf.length > 0) {
    const matches = resolved.oneOf.filter((branch) =>
      matchesSchemaValue(branch as SchemaNode, value, schemasByKey, nativeDates),
    ).length;
    return matches === 1;
  }

  const isDateTime = getSchemaKind(resolved) === "date-time";
  if (isDateTime && resolved.format !== "date" && nativeDates && value instanceof Date) {
    const timestamp = getPortableTimestamp(value);
    if (timestamp === null) return false;
    if (resolved.const !== undefined && getPortableTimestamp(resolved.const) !== timestamp) {
      return false;
    }
    if (
      resolved.enum?.length &&
      !resolved.enum.some((entry) => getPortableTimestamp(entry) === timestamp)
    ) {
      return false;
    }
    return true;
  }
  // Enum and const constrain a valid date or timestamp; they must not bypass its type.
  if (isDateTime && !valueMatchesFormat(resolved.format, value)) {
    return false;
  }

  if (resolved.const !== undefined && !valueDeepEqual(value, resolved.const)) {
    return false;
  }

  if (resolved.enum?.length && !resolved.enum.some((entry) => valueDeepEqual(entry, value))) {
    return false;
  }

  const type = resolved.type;
  if (!type) {
    return true;
  }

  if (type === "boolean") {
    return typeof value === "boolean";
  }

  if (type === "string") {
    if (typeof value !== "string") {
      return false;
    }
    if (!valueMatchesFormat(resolved.format, value)) return false;

    if (resolved.minLength !== undefined && value.length < resolved.minLength) return false;
    if (resolved.maxLength !== undefined && value.length > resolved.maxLength) return false;

    if (resolved.pattern !== undefined) {
      try {
        if (!new RegExp(resolved.pattern).test(value)) return false;
      } catch {
        return true;
      }
    }

    return true;
  }

  if (type === "integer" || type === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return false;
    }

    if (type === "integer" && !Number.isInteger(value)) {
      return false;
    }

    if (resolved.minimum !== undefined && value < resolved.minimum) return false;
    if (resolved.maximum !== undefined && value > resolved.maximum) return false;
    return true;
  }

  if (type === "object") {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return false;
    }

    const objectValue = value as Record<string, unknown>;
    const properties = resolved.properties;
    const additionalProperties = resolved.additionalProperties;

    if ((!properties || typeof properties !== "object") && !additionalProperties) {
      return Object.values(objectValue).every((entry) => isPrimitiveAttributeValue(entry));
    }

    if (properties && typeof properties === "object") {
      const required = new Set(resolved.required || []);
      for (const key of required) {
        if (!Object.prototype.hasOwnProperty.call(objectValue, key)) {
          return false;
        }
      }

      for (const key of Object.keys(objectValue)) {
        if (properties[key]) {
          if (
            !matchesSchemaValue(
              properties[key] as SchemaNode,
              objectValue[key],
              schemasByKey,
              nativeDates,
            )
          ) {
            return false;
          }
          continue;
        }

        if (additionalProperties && typeof additionalProperties === "object") {
          if (
            !matchesSchemaValue(
              additionalProperties as SchemaNode,
              objectValue[key],
              schemasByKey,
              nativeDates,
            )
          ) {
            return false;
          }
          continue;
        }

        return false;
      }

      return true;
    }

    if (additionalProperties && typeof additionalProperties === "object") {
      return Object.values(objectValue).every((entry) =>
        matchesSchemaValue(additionalProperties as SchemaNode, entry, schemasByKey, nativeDates),
      );
    }

    return true;
  }

  if (type === "array") {
    if (!Array.isArray(value)) {
      return false;
    }

    if (resolved.minItems !== undefined && value.length < resolved.minItems) return false;
    if (resolved.maxItems !== undefined && value.length > resolved.maxItems) return false;

    if (resolved.uniqueItems) {
      for (let i = 0; i < value.length; i++) {
        for (let j = i + 1; j < value.length; j++) {
          if (valueDeepEqual(value[i], value[j])) return false;
        }
      }
    }

    if (!resolved.items || typeof resolved.items !== "object") {
      return value.every((entry) => typeof entry === "string");
    }

    return value.every((entry) =>
      matchesSchemaValue(resolved.items as SchemaNode, entry, schemasByKey, nativeDates),
    );
  }

  return true;
}

/** Choices as a sentence lists them, cut to a few where there are many. */
function listChoices(choices: unknown[]): string {
  const shown = choices.slice(0, 5).map((choice) => JSON.stringify(choice));
  if (choices.length > shown.length) return `${shown.join(", ")} or ${choices.length - 5} more`;
  return shown.length > 1
    ? `${shown.slice(0, -1).join(", ")} or ${shown[shown.length - 1]}`
    : shown[0];
}

const TYPE_WORDS: Record<string, string> = {
  string: "text",
  integer: "a whole number",
  number: "a number",
  boolean: "true or false",
  object: "an object",
  array: "a list",
};

const LIMIT_WORDS = [
  ["minLength", "at least", " characters"],
  ["maxLength", "at most", " characters"],
  ["minimum", "at least", ""],
  ["maximum", "at most", ""],
] as const;

/**
 * What a field takes instead of a value it refused, in words that name the rule
 * the value failed, or an empty text where no one rule can be named.
 */
function describeTaken(
  schema: SchemaNode,
  value: unknown,
  schemasByKey: Record<string, Schema>,
): string {
  const rules = resolveSchemaRefs(schema, schemasByKey) as Record<string, any>;
  if (Array.isArray(rules.oneOf)) {
    const branches = rules.oneOf.map(
      (branch: SchemaNode) => resolveSchemaRefs(branch, schemasByKey) as Record<string, any>,
    );
    if (branches.every((branch) => branch.const !== undefined))
      return listChoices(branches.map((branch) => branch.const));
    // The one branch a value could have been meant for is what it failed.
    const meant = branches.filter((branch) => branch.const !== null);
    return meant.length === 1 ? describeTaken(meant[0] as SchemaNode, value, schemasByKey) : "";
  }
  const choices: unknown[] | undefined = rules.const !== undefined ? [rules.const] : rules.enum;
  if (
    choices?.length &&
    !choices.some((choice) => JSON.stringify(choice) === JSON.stringify(value))
  )
    return listChoices(choices);
  if (rules.type && !matchesSchemaValue({ type: rules.type } as SchemaNode, value, schemasByKey))
    return TYPE_WORDS[rules.type] ?? "";
  if (rules.format) return `a ${rules.format}`;
  for (const [keyword, bound, unit] of LIMIT_WORDS) {
    const limit = rules[keyword];
    const size = keyword.endsWith("Length") ? String(value).length : (value as number);
    if (typeof limit === "number" && (bound === "at least" ? size < limit : size > limit))
      return `${bound} ${limit}${unit}`;
  }
  return rules.pattern ? `text matching /${rules.pattern}/` : "";
}

function matchesLeafValue(
  leaf: ResolvedLeaf,
  value: unknown,
  schemasByKey: Record<string, Schema>,
): boolean {
  if (leaf.kind === "flat-object-property" || leaf.kind === "flat-array-item") {
    return leaf.kind === "flat-array-item"
      ? typeof value === "string"
      : isPrimitiveAttributeValue(value);
  }

  return matchesSchemaValue(leaf.schema, value, schemasByKey);
}

function getArrayItemLeaf(
  leaf: ResolvedLeaf,
  schemasByKey: Record<string, Schema>,
): ResolvedLeaf | null {
  if (leaf.kind !== "schema") {
    return leaf.kind === "flat-array-item" ? leaf : null;
  }

  const resolved = resolveSchemaRefs(leaf.schema, schemasByKey);
  if ("oneOf" in resolved && Array.isArray(resolved.oneOf) && resolved.oneOf.length > 0) {
    const itemLeaves = resolved.oneOf
      .map((branch) =>
        getArrayItemLeaf({ kind: "schema", schema: branch as SchemaNode }, schemasByKey),
      )
      .filter((item): item is ResolvedLeaf => item !== null);

    if (itemLeaves.length === 0) {
      return null;
    }

    if (itemLeaves.every((item) => item.kind === "flat-array-item")) {
      return { kind: "flat-array-item" };
    }

    return {
      kind: "schema",
      schema: {
        oneOf: itemLeaves.map((item) =>
          item.kind === "schema" ? item.schema : ({ type: "string" } as AttributeProperty),
        ),
      } as AttributeProperty,
    };
  }

  if (!("type" in resolved) || resolved.type !== "array") {
    return null;
  }

  if ("items" in resolved && resolved.items && typeof resolved.items === "object") {
    return {
      kind: "schema",
      schema: resolveSchemaRefs(resolved.items as SchemaNode, schemasByKey),
    };
  }

  return { kind: "flat-array-item" };
}

function addIssue(
  context: z.RefinementCtx,
  message: string,
  path: (string | number)[] = ["value"],
  code?: string,
): void {
  context.addIssue({
    code: z.ZodIssueCode.custom,
    message,
    path,
    ...(code ? { params: { code } } : {}),
  });
}

/** An issue lint reports as a warning, such as a check stricter than earlier versions had */
function addWarning(
  context: z.RefinementCtx,
  message: string,
  code: string,
  path: (string | number)[] = ["value"],
): void {
  context.addIssue({ code: z.ZodIssueCode.custom, message, path, params: { warning: true, code } });
}

/** Whether two variable paths read the same place, dotted or as a list of parts. */
function samePath(a: unknown, b: unknown): boolean {
  return (
    JSON.stringify(compileConditionPath(a as never)) ===
    JSON.stringify(compileConditionPath(b as never))
  );
}

/** The format a schema of dates declares, for messages. A `oneOf` goes by its first branch. */
function describeDateFormat(schema: SchemaNode, schemasByKey: Record<string, Schema>): string {
  const resolved = resolveSchemaRefs(schema, schemasByKey);
  const branch = resolved.oneOf?.[0];
  if (branch) return describeDateFormat(branch as SchemaNode, schemasByKey);
  return resolved.format === "date" ? "date" : "date-time";
}

function getDateOperatorError(
  attribute: string,
  operator: string,
  attributesByKey: Record<string, Attribute>,
  schemasByKey: Record<string, Schema>,
): string | null {
  const leaf = resolveAttributePath(attribute, attributesByKey, schemasByKey);
  const isDateSchema = (schema: SchemaNode): boolean => {
    const resolved = resolveSchemaRefs(schema, schemasByKey);
    if ("oneOf" in resolved && resolved.oneOf?.length) {
      return resolved.oneOf.every((branch) => isDateSchema(branch as SchemaNode));
    }
    return getSchemaKind(resolved) === "date-time";
  };
  if (
    !leaf ||
    leaf.kind !== "schema" ||
    !isDateSchema(leaf.schema) ||
    [...dateOperators, "exists", "notExists", "isNull", "notNull"].includes(operator)
  ) {
    return null;
  }
  const format = describeDateFormat(leaf.schema, schemasByKey);
  return emptinessOperators.includes(operator)
    ? `Operator "${operator}" cannot be used with ${format} attribute "${attribute}". Use exists or notNull to check that a date was sent.`
    : `Operator "${operator}" cannot be used with ${format} attribute "${attribute}". Compare dates with before or after. To compare it as text too, declare it as a plain string without a format.`;
}

function validateAttributeAwareCondition(
  data: {
    attribute: string;
    operator: string;
    value?: unknown;
    regexFlags?: string;
  },
  context: z.RefinementCtx,
  attributesByKey: Record<string, Attribute>,
  schemasByKey: Record<string, Schema>,
): void {
  const resolvedLeaf = resolveAttributePath(data.attribute, attributesByKey, schemasByKey);
  if (!resolvedLeaf) {
    return;
  }
  validateLeafCondition(
    { name: data.attribute, operator: data.operator, value: data.value },
    resolvedLeaf,
    context,
    schemasByKey,
    { noun: "attribute" },
  );
}

/**
 * Checks an operator and its value against the leaf it compares: an
 * attribute's, or the field of a schema an `input` leaf reads. With
 * `valueFrom`, the value is another field's, so only the operator is checked.
 */
function validateLeafCondition(
  data: { name: string; operator: string; value?: unknown },
  resolvedLeaf: ResolvedLeaf,
  context: z.RefinementCtx,
  schemasByKey: Record<string, Schema>,
  { noun, valueFrom = false }: { noun: "attribute" | "field"; valueFrom?: boolean },
): void {
  const leafType = getLeafType(resolvedLeaf);
  const leafTypes = getLeafTypes(resolvedLeaf, schemasByKey);

  if (emptinessOperators.includes(data.operator)) {
    if (leafTypes.length > 0 && !leafTypes.some((type) => emptinessTypes.includes(type))) {
      addIssue(
        context,
        `Operator "${data.operator}" can only be used with string, array or object ${noun}s.`,
      );
    }
    return;
  }

  if (operatorsWithoutValue.includes(data.operator)) {
    return;
  }

  if (resolvedLeaf.kind === "schema" && leafType === "object") {
    addIssue(
      context,
      `${noun === "attribute" ? "Attribute" : "Field"} "${data.name}" resolves to an object. Use a nested ${noun} path or \`exists\`/\`notExists\` instead.`,
    );
    return;
  }

  if (
    numericOperators.includes(data.operator) &&
    !leafTypes.some((type) => ["integer", "number"].includes(type))
  ) {
    addIssue(
      context,
      `Operator "${data.operator}" can only be used with integer or number ${noun}s.`,
    );
    return;
  }

  if (
    stringOperators.includes(data.operator) &&
    !leafTypes.some((type) => ["string", "semver", "date-time"].includes(type))
  ) {
    addIssue(context, `Operator "${data.operator}" can only be used with string-like ${noun}s.`);
    return;
  }

  if (
    semverOperators.includes(data.operator) &&
    !leafTypes.some((type) => ["string", "semver"].includes(type))
  ) {
    addIssue(
      context,
      `Operator "${data.operator}" can only be used with string ${noun}s, including format: semver.`,
    );
    return;
  }

  // A field's text that is not a date never matches before or after, so it must say it holds one.
  if (
    dateOperators.includes(data.operator) &&
    noun === "field" &&
    !leafTypes.includes("date-time")
  ) {
    addIssue(
      context,
      `Operator "${data.operator}" can only be used with fields of format date or date-time.`,
    );
    return;
  }

  if (
    dateOperators.includes(data.operator) &&
    !leafTypes.some((type) => ["string", "date-time"].includes(type))
  ) {
    addIssue(
      context,
      `Operator "${data.operator}" can only be used with string ${noun}s, including format: date and date-time.`,
    );
    return;
  }

  // A field's rules are the file's own, so they are named. An attribute's are read in its file.
  const taken = (leaf: ResolvedLeaf, value: unknown) => {
    const words =
      noun === "field" && leaf.kind === "schema"
        ? describeTaken(leaf.schema, value, schemasByKey)
        : "";
    return words && `, which takes ${words}`;
  };

  if (arrayMembershipOperators.includes(data.operator)) {
    if (!supportsMembership(leafTypes)) {
      addIssue(
        context,
        `Operator "${data.operator}" can only be used with string, integer or number ${noun}s, or nested paths declared as one of them.`,
      );
      return;
    }

    if (valueFrom || !Array.isArray(data.value)) {
      return;
    }

    let entryIssue = false;
    data.value.forEach((entry, index) => {
      if (entry !== null && !matchesLeafValue(resolvedLeaf, entry, schemasByKey)) {
        entryIssue = true;
        addIssue(
          context,
          `Value at index ${index} does not match the schema of ${noun} "${data.name}"${taken(resolvedLeaf, entry)}.`,
          ["value", index],
        );
      }
    });
    const mixed = !entryIssue && getMixedListMessage(data.operator, data.value);
    if (mixed) addWarning(context, mixed, "mixed_list");

    return;
  }

  if ([...arrayOperators, ...arrayListOperators].includes(data.operator)) {
    const itemLeaf = getArrayItemLeaf(resolvedLeaf, schemasByKey);
    if (!itemLeaf) {
      addIssue(context, `Operator "${data.operator}" can only be used with array ${noun}s.`);
      return;
    }

    const itemType = getLeafType(itemLeaf);
    if (itemType === "object" || itemType === "array") {
      addIssue(context, `Operator "${data.operator}" only supports arrays of primitive values.`);
      return;
    }

    if (valueFrom) return;
    if (arrayListOperators.includes(data.operator)) {
      let entryIssue = false;
      if (Array.isArray(data.value))
        data.value.forEach((value, index) => {
          // Malformed candidates already have an indexed operand diagnostic.
          if (
            !isPrimitiveAttributeValue(value) ||
            (typeof value === "number" && !Number.isFinite(value))
          ) {
            entryIssue = true;
            return;
          }
          if (!matchesLeafValue(itemLeaf, value, schemasByKey)) {
            entryIssue = true;
            addIssue(
              context,
              `Value at index ${index} does not match the item schema of ${noun} "${data.name}"${taken(itemLeaf, value)}.`,
              ["value", index],
            );
          }
        });
      const mixed = !entryIssue && getMixedListMessage(data.operator, data.value);
      if (mixed) addWarning(context, mixed, "mixed_list");
    } else if (!matchesLeafValue(itemLeaf, data.value, schemasByKey)) {
      addIssue(
        context,
        `Value does not match the item schema of ${noun} "${data.name}"${taken(itemLeaf, data.value)}.`,
      );
    }

    return;
  }

  if (commonOperators.includes(data.operator)) {
    if (valueFrom || data.value === null) {
      return;
    }

    if (!matchesLeafValue(resolvedLeaf, data.value, schemasByKey)) {
      addIssue(
        context,
        `Value does not match the schema of ${noun} "${data.name}"${taken(resolvedLeaf, data.value)}.`,
      );
    }
  }
}

/**
 * Issues an `input` leaf's operator and value have against the field it
 * reads, by the rules attribute conditions follow, with paths relative to the
 * leaf. With `valueFrom`, the other field's type must suit the comparison too.
 */
export function getInputLeafIssues(
  leaf: { input: string; operator: string; value?: unknown; valueFrom?: { input: string } },
  field: Schema,
  other: Schema | undefined,
  schemasByKey: Record<string, Schema>,
): { path: (string | number)[]; message: string }[] {
  const issues: { path: (string | number)[]; message: string }[] = [];
  const context = {
    addIssue: (issue: {
      message?: string;
      path?: (string | number)[];
      params?: { warning?: boolean };
    }) => {
      if (!issue.params?.warning)
        issues.push({ path: issue.path || [], message: issue.message || "" });
    },
  } as unknown as z.RefinementCtx;
  const valueFrom = leaf.valueFrom !== undefined;
  validateLeafCondition(
    { name: leaf.input, operator: leaf.operator, value: leaf.value },
    { kind: "schema", schema: field as SchemaNode },
    context,
    schemasByKey,
    { noun: "field", valueFrom },
  );
  if (issues.length > 0 || !valueFrom || !other) return issues;

  // The other field holds the value compared: an item for membership, a list for list operators.
  const types = (schema: Schema) =>
    getLeafTypes({ kind: "schema", schema: schema as SchemaNode }, schemasByKey);
  const fieldTypes = types(field);
  const itemOf = (schema: Schema) =>
    getArrayItemLeaf({ kind: "schema", schema: schema as SchemaNode }, schemasByKey);
  const otherName = leaf.valueFrom!.input;
  const mismatch = (expected: string) =>
    issues.push({
      path: ["valueFrom", "input"],
      message: `Field "${otherName}" is ${expected}, so "${leaf.operator}" cannot compare "${leaf.input}" with it.`,
    });
  const shares = (left: string[], right: string[]) => {
    const kind = (type: string) => (type === "integer" ? "number" : type);
    return left.some((type) => right.map(kind).includes(kind(type)));
  };
  if (arrayMembershipOperators.includes(leaf.operator)) {
    const item = itemOf(other);
    if (!item) mismatch("not an array");
    else if (!shares(fieldTypes, getLeafTypes(item, schemasByKey)))
      mismatch("a list of another type");
  } else if (arrayListOperators.includes(leaf.operator)) {
    const item = itemOf(other);
    const own = itemOf(field);
    if (!item) mismatch("not an array");
    else if (own && !shares(getLeafTypes(own, schemasByKey), getLeafTypes(item, schemasByKey)))
      mismatch("a list of another type");
  } else if (arrayOperators.includes(leaf.operator)) {
    const own = itemOf(field);
    if (own && !shares(getLeafTypes(own, schemasByKey), types(other)))
      mismatch("of another type than its items");
  } else if (!shares(fieldTypes, types(other))) {
    mismatch("of another type");
  }
  return issues;
}

/**
 * Checks a leaf's `value` and `regexFlags` against its operator, whatever the
 * leaf compares: the shape each operator takes, and for `matches` and
 * `notMatches` a pattern inside the portable subset that cannot backtrack
 * exponentially. `strict` holds a pattern to the stricter rules for patterns
 * applications test untrusted input against. `unknownLeaf` says whether the
 * leaf's own type is unknown, so a list's entries have to agree among themselves.
 */
function refineLeafValue(
  data: { operator: string; value?: unknown; regexFlags?: string },
  context: z.RefinementCtx,
  { strict = false, unknownLeaf }: { strict?: boolean; unknownLeaf?: () => boolean } = {},
): void {
  if (
    commonOperators.includes(data.operator) &&
    !(
      data.value === null ||
      typeof data.value === "string" ||
      typeof data.value === "number" ||
      typeof data.value === "boolean" ||
      data.value instanceof Date ||
      data.value === null
    )
  ) {
    addIssue(
      context,
      `when operator is "${data.operator}", value has to be either a string, number, boolean, date or null`,
    );
  }

  if (numericOperators.includes(data.operator) && typeof data.value !== "number") {
    addIssue(context, `when operator is "${data.operator}", value must be a number`);
  }

  if (
    [...stringOperators, ...semverOperators].includes(data.operator) &&
    typeof data.value !== "string"
  ) {
    addIssue(
      context,
      semverOperators.includes(data.operator) && typeof data.value === "number"
        ? `when operator is "${data.operator}", value must be a string. Quote versions such as '5.5' so YAML keeps them as text.`
        : `when operator is "${data.operator}", value must be a string`,
    );
  } else if (semverOperators.includes(data.operator) && !isValidVersion(data.value)) {
    // The operators treat an unparseable version as no match, so the condition can never pass.
    addIssue(
      context,
      `when operator is "${data.operator}", value must be a version the operators can compare, such as 5.5.0, 5.5 or v5.5.0`,
    );
  }

  if (dateOperators.includes(data.operator)) {
    if (typeof data.value === "undefined" || data.value === null || data.value === "") {
      addIssue(context, `when operator is "${data.operator}", value must be provided`);
    } else if (typeof data.value === "string") {
      if (getPortableTimestamp(data.value, true) === null) {
        addIssue(context, `when operator is "${data.operator}", ${DATE_OPERAND}`);
      }
    } else if (data.value instanceof Date) {
      if (getPortableTimestamp(data.value) === null) {
        addIssue(context, `when operator is "${data.operator}", value is a Date but invalid`);
      }
    } else {
      addIssue(context, `when operator is "${data.operator}", ${DATE_OPERAND}`);
    }
  }

  if (arrayMembershipOperators.includes(data.operator) && !isMembershipList(data.value)) {
    addIssue(
      context,
      `when operator is "${data.operator}", value must be a list of strings or of numbers`,
    );
  } else if (arrayMembershipOperators.includes(data.operator) && unknownLeaf?.()) {
    // Without a known attribute, the list's own types still have to agree.
    const mixed = getMixedListMessage(data.operator, data.value);
    if (mixed) addWarning(context, mixed, "mixed_list");
  }

  if (arrayListOperators.includes(data.operator)) {
    if (!Array.isArray(data.value)) {
      addIssue(
        context,
        `when operator is "${data.operator}", value must be an array of primitive values`,
        ["value"],
      );
    } else
      for (let index = 0; index < data.value.length; index++) {
        const value = data.value[index];
        if (
          !isPrimitiveAttributeValue(value) ||
          (typeof value === "number" && !Number.isFinite(value))
        )
          addIssue(
            context,
            `when operator is "${data.operator}", each candidate must be a string, number, boolean or null`,
            ["value", index],
          );
      }
  }

  if (!arrayMembershipOperators.includes(data.operator) && Array.isArray(data.value)) {
    if (!arrayListOperators.includes(data.operator)) {
      addIssue(context, `when operator is "${data.operator}", value must not be an array`);
    }
  }

  if (regexFlagsRequired(data.operator)) {
    if (typeof data.value !== "string") {
      addIssue(context, `when operator is "${data.operator}", value must be a string`);
    } else {
      const portableRegexError = getPortableRegexError(data.value);
      const backtrackingError = !portableRegexError && getBacktrackingError(data.value, { strict });
      if (portableRegexError) {
        addIssue(
          context,
          `when operator is "${data.operator}", value ${portableRegexError} in the cross-SDK regex subset`,
          ["value"],
          "unportable_regex",
        );
      } else if (backtrackingError) {
        addIssue(
          context,
          `when operator is "${data.operator}", value ${backtrackingError}.`,
          ["value"],
          "regex_backtracking",
        );
      }
    }
  } else if (data.regexFlags) {
    addIssue(
      context,
      `when operator is neither "matches" nor "notMatches", regexFlags are not needed`,
      ["regexFlags"],
    );
  }

  if (operatorsWithoutValue.includes(data.operator) && data.value !== undefined) {
    addIssue(context, `when operator is "${data.operator}", value is not needed`);
  }
}

/** Resolves what a comparison's `valueFrom` reads, wherever the comparison sits. */
export function createReadOther(
  attributesByKey: Record<string, Attribute>,
  schemasByKey: Record<string, Schema>,
  featuresByKey: Record<string, ParsedFeature>,
  variablesByKey: Record<string, ParsedVariable>,
  { input = false }: { input?: boolean } = {},
): ReadOther {
  return (valueFrom) => {
    const found = getValueFromSource(valueFrom, { input });
    if ("message" in found) return { issue: found };
    const from = valueFrom as Record<string, string>;
    if (found.source === "attribute") {
      const name = from.attribute;
      const leaf = resolveAttributePath(name, attributesByKey, schemasByKey);
      if (!leaf)
        return {
          issue: {
            message: `No attribute is called "${name}". To compare with the text '${name}', quote it in an expression, or write it as \`value\` in YAML.${suggestKey(name, Object.keys(attributesByKey))}`,
            path: ["valueFrom", "attribute"],
            params: UNKNOWN_REFERENCE,
          },
        };
      return {
        read: {
          label: `attribute "${name}"`,
          ...(leaf.kind === "schema" ? { schema: leaf.schema as Schema } : {}),
        },
      };
    }
    // A field compares with a field where the schema is known, in the schema's own lint.
    if (found.source === "input") return { stop: true };
    const reference = { feature: from.feature, variable: from.variable, path: from.path };
    const read = resolveVariableRead(reference, featuresByKey, variablesByKey, schemasByKey);
    if ("stop" in read) return read;
    if ("issue" in read)
      return { issue: { ...read.issue, path: ["valueFrom", ...read.issue.path] } };
    return { read: variableReadOf(reference, read.selected) };
  };
}

export function getConditionsZodSchema(
  projectConfig: ProjectConfig,
  attributesByKey: Record<string, Attribute>,
  schemasByKey: Record<string, Schema> = {},
  featuresByKey: Record<string, ParsedFeature> = {},
  variablesByKey: Record<string, ParsedVariable> = {},
  segmentKeys: string[] = [],
  /** `input` leaves over the value validated, which only a schema's mutations take. */
  { input = false }: { input?: boolean } = {},
) {
  const regexFlagsZodSchema = z.string().refine(
    (value) => {
      if (typeof value === "undefined") {
        return true;
      }

      return /^[gims]+$/.test(value) && new Set(value).size === value.length;
    },
    {
      message: `regexFlags must contain unique characters from the cross-SDK set: g, i, m, s`,
    },
  );
  /** Operators the project's configuration disallows, wherever a leaf sits. */
  const refineAllowedOperator = (data: { operator: string }, context: z.RefinementCtx) => {
    for (const issue of findDisallowedOperators(data, projectConfig.disallowOperators || [], [])) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: issue.path,
        message: `Operator "${issue.operator}" is disallowed by project configuration.`,
      });
    }
  };

  const readOther = createReadOther(attributesByKey, schemasByKey, featuresByKey, variablesByKey, {
    input,
  });

  /**
   * Warnings for a comparison of two reads: a read compared with itself, which always or never
   * matches, and a bare name that is also one of the attribute's own values, where quoting it
   * was almost certainly meant.
   */
  const refineValueFromNames = (data: Record<string, unknown>, context: z.RefinementCtx) => {
    const self = getSelfComparisonWarning(data, samePath);
    if (self)
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: self.message,
        path: self.path,
        params: self.params,
      });
    const [left, other] = getComparisonReads(data);
    if (!left || !other) return;
    if (left.kind !== "attribute" || other.kind !== "attribute") return;
    const resolved = resolveAttributePath(left.key, attributesByKey, schemasByKey);
    // A list's items take the values `includes` looks for.
    const own = resolved?.kind === "schema" ? resolveSchemaRefs(resolved.schema, schemasByKey) : {};
    const items = (own as { items?: SchemaNode }).items;
    const values = (
      ["includes", "notIncludes"].includes(String(data.operator)) && items
        ? resolveSchemaRefs(items, schemasByKey)
        : own
    ) as { enum?: unknown[] };
    if (Array.isArray(values.enum) && values.enum.includes(other.key))
      addWarning(
        context,
        `"${other.key}" is one of the values attribute "${left.key}" takes, and also an attribute. To compare with that text, quote it as '${other.key}', or write it as \`value\` in YAML.`,
        "value_from_enum",
        ["valueFrom", "attribute"],
      );
  };

  /**
   * Checks a comparison that reads its other side: the shape, the read, and that both reads
   * suit the operator and each other.
   */
  const refineValueFrom = (
    data: { operator: string; value?: unknown; valueFrom?: unknown; regexFlags?: string },
    left: Read | undefined,
    context: z.RefinementCtx,
  ): void => {
    if (data.valueFrom === undefined) return;
    const shape = getValueFromShapeIssues(data);
    for (const issue of shape) addIssue(context, issue.message, issue.path);
    if (data.regexFlags)
      addIssue(context, "regexFlags are only allowed with matches or notMatches.", ["regexFlags"]);
    if (shape.length) return;
    const other = readOther(data.valueFrom);
    if ("stop" in other || !left) return;
    if ("issue" in other) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: other.issue.message,
        path: other.issue.path,
        ...(other.issue.params ? { params: other.issue.params } : {}),
      });
      return;
    }
    for (const issue of getReadComparisonIssues(data.operator, left, other.read, schemasByKey))
      addIssue(context, issue.message, issue.path);
  };

  const plainConditionZodSchema = z
    .object({
      attribute: refineWithMessage(
        z.string(),
        (value) => resolveAttributePath(value, attributesByKey, schemasByKey) !== null,
        (value) =>
          `Unknown attribute "${value}".${suggestKey(value, Object.keys(attributesByKey))}`,
        () => UNKNOWN_REFERENCE,
      ),
      operator: z.enum([
        ...commonOperators,
        ...numericOperators,
        ...stringOperators,
        ...semverOperators,
        ...dateOperators,
        ...arrayMembershipOperators,
        ...arrayOperators,
        ...arrayListOperators,
        ...operatorsWithoutValue,
      ]),
      value: z
        .union([z.string(), z.array(z.unknown()), z.number(), z.boolean(), z.date(), z.null()])
        .optional(),
      valueFrom: z.unknown().optional(),
      regexFlags: regexFlagsZodSchema.optional(),
      compareTo: z.never().optional(),
    })
    .strict()
    .superRefine((data, context) => {
      refineAllowedOperator(data, context);
      const dateOperatorError = getDateOperatorError(
        data.attribute,
        data.operator,
        attributesByKey,
        schemasByKey,
      );
      if (dateOperatorError) {
        addIssue(context, dateOperatorError, ["operator"]);
        return;
      }
      if (data.valueFrom !== undefined) {
        const resolved = resolveAttributePath(data.attribute, attributesByKey, schemasByKey);
        // The operator must suit the attribute, as with a value, before the reads are compared.
        // A version with a numeric operator is left to the reads, which may both be versions.
        const version =
          numericOperators.includes(data.operator) &&
          !!resolved &&
          getLeafTypes(resolved, schemasByKey).includes("semver");
        let operatorIssue = false;
        if (resolved && !version && getValueFromShapeIssues(data).length === 0)
          validateLeafCondition(
            { name: data.attribute, operator: data.operator },
            resolved,
            {
              ...context,
              // A comparison reading its other side has no `value`, so the operator is at fault.
              addIssue: (issue: Parameters<z.RefinementCtx["addIssue"]>[0]) => {
                operatorIssue = true;
                context.addIssue(
                  typeof issue === "string"
                    ? { code: "custom", message: issue, path: ["operator"] }
                    : { ...issue, path: ["operator"] },
                );
              },
            } as z.RefinementCtx,
            schemasByKey,
            { noun: "attribute", valueFrom: true },
          );
        if (operatorIssue) return;
        refineValueFrom(
          data,
          resolved
            ? {
                label: `attribute "${data.attribute}"`,
                ...(resolved.kind === "schema" ? { schema: resolved.schema as Schema } : {}),
              }
            : undefined,
          context,
        );
        refineValueFromNames(data, context);
        return;
      }
      // Diagnose the unsupported attribute before checking its membership values.
      if (arrayMembershipOperators.includes(data.operator)) {
        const leaf = resolveAttributePath(data.attribute, attributesByKey, schemasByKey);
        const types = leaf ? getLeafTypes(leaf, schemasByKey) : [];
        if (leaf && !supportsMembership(types)) {
          validateAttributeAwareCondition(data, context, attributesByKey, schemasByKey);
          return;
        }
      }
      refineLeafValue(data, context, {
        unknownLeaf: () => !resolveAttributePath(data.attribute, attributesByKey, schemasByKey),
      });

      validateAttributeAwareCondition(
        data as {
          attribute: string;
          operator: string;
          value?: unknown;
          regexFlags?: string;
        },
        context,
        attributesByKey,
        schemasByKey,
      );
    });

  // An input leaf reads the value a schema validates. `value` is always a value,
  // and `valueFrom` reads the other side from another input.
  const inputConditionZodSchema = z
    .object({
      input: z.string().min(1),
      operator: z.enum([
        ...commonOperators,
        ...numericOperators,
        ...stringOperators,
        ...semverOperators,
        ...dateOperators,
        ...arrayMembershipOperators,
        ...arrayOperators,
        ...arrayListOperators,
        ...operatorsWithoutValue,
      ]),
      value: z
        .union([z.string(), z.array(z.unknown()), z.number(), z.boolean(), z.null()], {
          message:
            "A value is text, a number, a boolean, null or a list. To compare with another field, use `valueFrom: { input: ... }`.",
        })
        .optional(),
      valueFrom: z.unknown().optional(),
      regexFlags: regexFlagsZodSchema.optional(),
    })
    .strict()
    .superRefine((data, context) => {
      refineAllowedOperator(data, context);
      // A value takes the shape its operator needs, as an attribute leaf's does. Its pattern is
      // tested against what users send, so it meets the rules for patterns schemas deliver.
      if (data.valueFrom === undefined) {
        refineLeafValue(data, context, { strict: true });
        return;
      }
      if (data.regexFlags && !regexFlagsRequired(data.operator)) {
        addIssue(
          context,
          `when operator is neither "matches" nor "notMatches", regexFlags are not needed`,
          ["regexFlags"],
        );
      }
      const shape = getValueFromShapeIssues(data);
      for (const issue of shape) addIssue(context, issue.message, issue.path);
      if (shape.length) return;
      // The field's type is known where the schema is, so only the read is resolved here.
      const other = readOther(data.valueFrom);
      if ("issue" in other)
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: other.issue.message,
          path: other.issue.path,
          ...(other.issue.params ? { params: other.issue.params } : {}),
        });
      else refineValueFromNames(data, context);
    });

  const featureSchema = getFeatureConditionZodSchema(featuresByKey);
  const variableSchema = getVariableConditionZodSchema(
    featuresByKey,
    variablesByKey,
    schemasByKey,
    projectConfig,
    readOther,
  );
  const segmentSchema = refineWithMessage(
    z.string().min(1),
    (key) => key !== "*" && segmentKeys.includes(key),
    (key) =>
      key === "*"
        ? "`*` is only allowed as the entire `conditions` value."
        : Object.prototype.hasOwnProperty.call(featuresByKey, key)
          ? `Unknown segment "${key}". "${key}" is a feature: use { feature: ${key} }.`
          : `Unknown segment "${key}".${suggestKey(key, segmentKeys)}`,
    (key) => (key === "*" ? undefined : UNKNOWN_REFERENCE),
  );
  // Dispatch before parsing, keeping leaf diagnostics and their exact authored paths.
  const expression: z.ZodTypeAny = z.lazy(() =>
    z.unknown().transform((value, ctx) => {
      let selected: z.ZodTypeAny;
      if (typeof value === "string") selected = segmentSchema;
      else if (value && typeof value === "object" && !Array.isArray(value)) {
        const object = value as Record<string, unknown>;
        const owns = (key: string) => Object.prototype.hasOwnProperty.call(object, key);
        if (owns("attribute") && (owns("feature") || owns("variable"))) {
          ctx.addIssue({
            code: "custom",
            message: "An attribute condition cannot also contain feature or variable.",
            path: ["attribute"],
          });
          return z.NEVER;
        }
        const group = Object.keys(groupSchemas).find(owns);
        if (group) selected = groupSchemas[group];
        else if (owns("variable")) selected = variableSchema;
        else if (owns("input")) {
          if (!input) {
            ctx.addIssue({
              code: "custom",
              message:
                "`input` reads the value a schema validates, so it goes only in a schema's mutations and issues.",
              path: ["input"],
            });
            return z.NEVER;
          }
          selected = inputConditionZodSchema;
        } else if (owns("feature")) {
          if (owns("operator")) {
            ctx.addIssue({
              code: "custom",
              message: "To compare a variation, use variation: <value>",
              path: ["operator"],
            });
            return z.NEVER;
          }
          selected = featureSchema;
        } else selected = plainConditionZodSchema;
      } else selected = plainConditionZodSchema;
      const result = selected.safeParse(value, diagnosticParseOptions);
      if (!result.success) {
        for (const issue of result.error.issues) ctx.addIssue({ ...issue });
        return z.NEVER;
      }
      return result.data;
    }),
  );
  // Built once, since building a schema takes far longer than parsing a condition with it.
  const groupSchemas: Record<string, z.ZodTypeAny> = Object.fromEntries(
    ["and", "or", "not"].map((group) => [
      group,
      z
        .object({
          [group]: z.array(expression).min(1, `\`${group}\` must contain at least one condition`),
        })
        .strict(),
    ]),
  );
  const listSchema = z
    .array(expression)
    .min(1, "conditions must not be empty. Use '*' to match everything.");
  const schema = z.unknown().transform((value, ctx) => {
    if (value === "*") return value;
    const result = (Array.isArray(value) ? listSchema : expression).safeParse(
      value,
      diagnosticParseOptions,
    );
    if (!result.success) {
      for (const issue of result.error.issues) ctx.addIssue({ ...issue });
      return z.NEVER;
    }
    return result.data;
  });
  const editorExpression: z.ZodTypeAny = z.lazy(() =>
    z.union([
      plainConditionZodSchema,
      featureSchema,
      variableSchema,
      z
        .string()
        .min(1)
        .regex(/^(?!\*$).+/),
      z
        .object({
          and: z.array(editorExpression).min(1, "`and` must contain at least one condition"),
        })
        .strict(),
      z
        .object({
          or: z.array(editorExpression).min(1, "`or` must contain at least one condition"),
        })
        .strict(),
      z
        .object({
          not: z.array(editorExpression).min(1, "`not` must contain at least one condition"),
        })
        .strict(),
    ]),
  );
  return Object.assign(schema as z.ZodType<Conditions>, {
    editorSchema: z.union([
      z.literal("*"),
      editorExpression,
      z
        .array(editorExpression)
        .min(1, "conditions must not be empty. Use '*' to match everything."),
    ]),
    withEntities: (
      features: Record<string, ParsedFeature>,
      variables: Record<string, ParsedVariable>,
      segments: string[],
    ) =>
      getConditionsZodSchema(
        projectConfig,
        attributesByKey,
        schemasByKey,
        features,
        variables,
        segments,
      ),
  });
}

function regexFlagsRequired(operator: string): boolean {
  return operator === "matches" || operator === "notMatches";
}
