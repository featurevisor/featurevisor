import type { Schema, SchemaKey, SchemaMessages, Value } from "@featurevisor/types";
import { isRead } from "@featurevisor/schemas/internal";
import {
  branchesOf,
  isSchemaNode,
  resolveSchemaNode,
  schemaPathEnd,
  type SchemaNode,
} from "../schemaNodes";
import { mutationEntries } from "../builder/mutationEntries";
import { compileVariableMutation } from "../builder/variableOverrideProgram";
import { refineReadingKeywords } from "./schemaReading";
import { refineVariants } from "./schemaVariants";
import { z } from "zod";

import type { ProjectConfig } from "../config";
import { refineWithMessage } from "./zodHelpers";
import { diagnosticParseOptions, suggestKey } from "./diagnostics";
import { FIELD_BUILT_INS, OPTION_BUILT_INS } from "./schemaVocabulary";
import { paramReadZodSchema, readable, withoutReads } from "./schemaReadShapes";
import { getMessagePlaceholders } from "./messagePlaceholders";
import { schemaVaries } from "./schemaMutations";
import { getMetadataZodSchema, requiredMetadataChecks } from "./metadataSchema";
import { compileSchemaPattern, toUnicodePattern } from "./schemaPatterns";
import {
  codePointLength,
  formatValueMessage,
  refineRemovedSchemaType,
  schemaFormatZodSchema,
  schemaTypeZodSchema,
  SCHEMA_FORMATS,
  valueMatchesFormat,
} from "./schemaFormats";

export { schemaFormatZodSchema };

/** Lengths and item counts: whole numbers of zero or more. */
export const countZodSchema = z
  .number()
  .int({ error: "Must be a whole number of zero or more." })
  .min(0, { error: "Must be a whole number of zero or more." });

/** Returns true if value matches the schema type. */
function valueMatchesType(v: unknown, type: string): boolean {
  switch (type) {
    case "string":
      return typeof v === "string";
    case "boolean":
      return typeof v === "boolean";
    case "integer":
      return typeof v === "number" && Number.isInteger(v);
    case "number":
      return typeof v === "number";
    case "object":
      return typeof v === "object" && v !== null && !Array.isArray(v);
    case "array":
      return Array.isArray(v);
    default:
      return true;
  }
}

type SchemaLike = {
  schema?: string;
  type?: string;
  enum?: unknown[];
  const?: unknown;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  multipleOf?: number;
  dependentRequired?: Record<string, unknown>;
  format?: string;
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
  items?: unknown;
  properties?: Record<string, unknown>;
  additionalProperties?: unknown;
  oneOf?: unknown[];
};

/**
 * Validates that when a schema has both `type` and `enum`, every enum value
 * matches the type. Each node it is called on: a schema's child nodes run it
 * themselves, so an error is reported once.
 */
export function refineEnumMatchesType(
  schema: SchemaLike,
  pathPrefix: (string | number)[],
  ctx: z.RefinementCtx,
): void {
  if (!schema || typeof schema !== "object") return;
  const type = schema.type;
  const enumArr = schema.enum;
  if (type && Array.isArray(enumArr) && enumArr.length > 0) {
    for (let i = 0; i < enumArr.length; i++) {
      const v = enumArr[i];
      if (!valueMatchesType(v, type)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Enum value at index ${i} (${JSON.stringify(v)}) does not match type "${type}". All enum values must be of the same type as \`type\`.`,
          path: [...pathPrefix, "enum", i],
        });
      }
    }
  }
}

/**
 * Validates that when a schema has type "integer" or "number", minimum <= maximum when both set,
 * and const/enum values (if present) fall within the range. Child nodes run it themselves.
 */
export function refineMinimumMaximum(
  schema: SchemaLike,
  pathPrefix: (string | number)[],
  ctx: z.RefinementCtx,
): void {
  if (!schema || typeof schema !== "object") return;
  const type = schema.type;
  const min = schema.minimum;
  const max = schema.maximum;
  const isNumeric = type === "integer" || type === "number";
  if (isNumeric && min !== undefined && max !== undefined && min > max) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `When \`type\` is "${type}", \`minimum\` (${min}) must be less than or equal to \`maximum\` (${max}).`,
      path: [...pathPrefix, "minimum"],
    });
  }
  if (isNumeric && min !== undefined && schema.const !== undefined) {
    const v = schema.const;
    if (typeof v === "number" && v < min) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `\`const\` value ${v} is less than \`minimum\` (${min}).`,
        path: [...pathPrefix, "const"],
      });
    }
  }
  if (isNumeric && max !== undefined && schema.const !== undefined) {
    const v = schema.const;
    if (typeof v === "number" && v > max) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `\`const\` value ${v} is greater than \`maximum\` (${max}).`,
        path: [...pathPrefix, "const"],
      });
    }
  }
  if (isNumeric && Array.isArray(schema.enum) && schema.enum.length > 0) {
    for (let i = 0; i < schema.enum.length; i++) {
      const v = schema.enum[i];
      if (typeof v === "number") {
        if (min !== undefined && v < min) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Enum value at index ${i} (${v}) is less than \`minimum\` (${min}).`,
            path: [...pathPrefix, "enum", i],
          });
        }
        if (max !== undefined && v > max) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Enum value at index ${i} (${v}) is greater than \`maximum\` (${max}).`,
            path: [...pathPrefix, "enum", i],
          });
        }
      }
    }
  }
}

function invalidFormatPaths(
  schema: SchemaLike,
  value: unknown,
  path: (string | number)[],
  schemasByKey: Record<string, Schema>,
  seen = new Set<SchemaLike>(),
): (string | number)[][] {
  const resolved = resolveTimestampSchema(schema, schemasByKey);
  if (!resolved || seen.has(resolved)) return [];
  schema = resolved;
  const nextSeen = new Set(seen).add(schema);
  if (schema.type === "string" && schema.format !== undefined) {
    return typeof value === "string" && valueMatchesFormat(schema.format, value) ? [] : [path];
  }
  if (schema.oneOf) {
    const branches = (schema.oneOf as SchemaLike[])
      .map((branch) => resolveTimestampSchema(branch, schemasByKey))
      .filter((branch): branch is SchemaLike => branch !== null)
      .filter((branch) => !branch.type || valueMatchesType(value, branch.type));
    const results = branches.map((branch) =>
      invalidFormatPaths(branch, value, path, schemasByKey, nextSeen),
    );
    return results.length > 0 && results.every((result) => result.length > 0) ? [path] : [];
  }
  if (schema.type === "array" && Array.isArray(value) && schema.items) {
    return value.flatMap((item, index) =>
      invalidFormatPaths(schema.items as SchemaLike, item, [...path, index], schemasByKey),
    );
  }
  if (schema.type === "object" && value && typeof value === "object" && !Array.isArray(value)) {
    return Object.entries(value).flatMap(([key, item]) => {
      const child = schema.properties?.[key] || schema.additionalProperties;
      return child
        ? invalidFormatPaths(child as SchemaLike, item, [...path, key], schemasByKey)
        : [];
    });
  }
  return [];
}

function resolveTimestampSchema(
  schema: SchemaLike,
  schemasByKey: Record<string, Schema>,
): SchemaLike | null {
  const seen = new Set<SchemaLike>();
  while (schema.schema) {
    if (seen.has(schema)) return null;
    seen.add(schema);
    const referenced = schemasByKey[schema.schema];
    if (!referenced) return null;
    schema = referenced;
  }
  return schema;
}

/** The format a literal is checked against, following references and single format oneOf branches. */
function formatAt(schema: SchemaLike, schemasByKey: Record<string, Schema>): string | undefined {
  const resolved = resolveTimestampSchema(schema, schemasByKey);
  if (!resolved) return undefined;
  if (resolved.format) return resolved.format;
  const formats = (resolved.oneOf as SchemaLike[] | undefined)
    ?.map((branch) => formatAt(branch, schemasByKey))
    .filter((format): format is string => !!format);
  return formats?.length ? formats[0] : undefined;
}

/** Validate the format declaration and its literal values at this schema node. */
export function refineSchemaFormat(
  schema: SchemaLike,
  pathPrefix: (string | number)[],
  ctx: z.RefinementCtx,
  schemasByKey: Record<string, Schema> = {},
): void {
  if (!schema || typeof schema !== "object") return;
  const type = schema.type;
  const isString = type === "string";
  if (schema.format !== undefined) {
    if (!(SCHEMA_FORMATS as readonly string[]).includes(schema.format)) return;
    if (!isString) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "format is only supported on string schemas.",
        path: [...pathPrefix, "format"],
      });
    }
  }
  const checkFormat = (value: unknown, path: (string | number)[]) => {
    for (const invalidPath of invalidFormatPaths(schema, value, path, schemasByKey)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: formatValueMessage(formatAt(schema, schemasByKey)),
        path: invalidPath,
      });
    }
  };
  if (schema.const !== undefined) checkFormat(schema.const, [...pathPrefix, "const"]);
  schema.enum?.forEach((value, index) => checkFormat(value, [...pathPrefix, "enum", index]));
}

/**
 * Validate string lengths, patterns and their literal values at one node, as
 * its child nodes run it themselves, so an error is reported once.
 * Patterns compile with the `u` flag, as `@featurevisor/schemas` reads them. A
 * pattern that compiles only without it is an error in a schema file, and a
 * warning in a variable's schema until the next major version, which lint
 * reads as its rewrite meanwhile.
 */
export function refineStringLengthPattern(
  schema: SchemaLike,
  pathPrefix: (string | number)[],
  ctx: z.RefinementCtx,
  withoutUnicode: "error" | "warning" = "error",
): void {
  if (!schema || typeof schema !== "object") return;
  const minLen = schema.minLength;
  const maxLen = schema.maxLength;
  const patternStr = schema.pattern;
  const isString = schema.type === "string";
  if (isString && minLen !== undefined && maxLen !== undefined && minLen > maxLen) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `When \`type\` is "string", \`minLength\` (${minLen}) must be less than or equal to \`maxLength\` (${maxLen}).`,
      path: [...pathPrefix, "minLength"],
    });
  }
  if (isString && patternStr !== undefined) {
    const unicode = toUnicodePattern(patternStr);
    if (unicode === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `\`pattern\` must be a valid ECMA-262 regular expression with the u flag; "${patternStr}" is invalid.`,
        path: [...pathPrefix, "pattern"],
      });
    } else if (unicode !== patternStr) {
      const warning = withoutUnicode === "warning";
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `\`pattern\` "${patternStr}" compiles only without the u flag, which schemas read patterns with. Write it as "${unicode}".${warning ? " This becomes an error in the next major version, and lint reads it as the rewrite until then." : ""}`,
        path: [...pathPrefix, "pattern"],
        ...(warning ? { params: { warning: true, code: "pattern_without_unicode" } } : {}),
      });
    }
  }
  const compiledPattern = patternStr !== undefined ? compileSchemaPattern(patternStr) : undefined;
  const testString = (s: string): { minOk: boolean; maxOk: boolean; patternOk: boolean } => {
    const minOk = minLen === undefined || codePointLength(s) >= minLen;
    const maxOk = maxLen === undefined || codePointLength(s) <= maxLen;
    // A pattern that does not compile has an error of its own, so values are not blamed for it.
    const patternOk = compiledPattern === undefined || compiledPattern.test(s);
    return { minOk, maxOk, patternOk };
  };
  if (isString && schema.const !== undefined && typeof schema.const === "string") {
    const { minOk, maxOk, patternOk } = testString(schema.const);
    if (!minOk) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `\`const\` value length (${codePointLength(schema.const)}) is less than \`minLength\` (${minLen}).`,
        path: [...pathPrefix, "const"],
      });
    }
    if (!maxOk) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `\`const\` value length (${codePointLength(schema.const)}) is greater than \`maxLength\` (${maxLen}).`,
        path: [...pathPrefix, "const"],
      });
    }
    if (!patternOk) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `\`const\` value does not match \`pattern\`.`,
        path: [...pathPrefix, "const"],
      });
    }
  }
  if (isString && Array.isArray(schema.enum) && schema.enum.length > 0) {
    for (let i = 0; i < schema.enum.length; i++) {
      const v = schema.enum[i];
      if (typeof v === "string") {
        const { minOk, maxOk, patternOk } = testString(v);
        if (!minOk) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Enum value at index ${i} length (${codePointLength(v)}) is less than \`minLength\` (${minLen}).`,
            path: [...pathPrefix, "enum", i],
          });
        }
        if (!maxOk) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Enum value at index ${i} length (${codePointLength(v)}) is greater than \`maxLength\` (${maxLen}).`,
            path: [...pathPrefix, "enum", i],
          });
        }
        if (!patternOk) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Enum value at index ${i} does not match \`pattern\`.`,
            path: [...pathPrefix, "enum", i],
          });
        }
      }
    }
  }
}

/** The fields that every branch of a node's `oneOf` has, which any value of the node can hold. */
function heldByEveryBranch(schema: SchemaLike, schemasByKey: Record<string, Schema>): string[] {
  const [first, ...rest] = (Array.isArray(schema.oneOf) ? schema.oneOf : []).map((branch) => {
    const properties = resolveSchemaNode(branch, schemasByKey)?.properties;
    return properties && typeof properties === "object" ? Object.keys(properties) : [];
  });
  return (first || []).filter((name) => rest.every((names) => names.includes(name)));
}

/**
 * In a schema file, an object that takes no keys beyond its `properties`, as
 * objects are by default, can require only those: a value could never hold
 * another. One whose `additionalProperties` allows other keys may require
 * keys it does not list, and an object without `properties` takes any keys.
 * A vocabulary also requires `builtIns`, the built in names its annotations
 * or choices carry, which it cannot declare, such as `title`.
 */
export function refineRequiredInClosedObject(
  schema: SchemaLike & { required?: unknown },
  ctx: z.RefinementCtx,
  schemasByKey: Record<string, Schema>,
  builtIns: readonly string[] = [],
  /** For a variant, the fields beside its `oneOf`, which a value read by it has too, and where it is. */
  variant?: { shared: readonly string[]; path: (string | number)[] },
): void {
  const properties = schema.properties;
  if (
    schema.schema !== undefined ||
    (schema.type !== undefined && schema.type !== "object") ||
    !properties ||
    typeof properties !== "object" ||
    !Array.isArray(schema.required) ||
    (schema.additionalProperties !== undefined && schema.additionalProperties !== false)
  )
    return;
  const fields = Array.from(
    new Set([
      ...Object.keys(properties),
      ...(variant?.shared || []),
      ...heldByEveryBranch(schema, schemasByKey),
    ]),
  );
  schema.required.forEach((name, index) => {
    if (typeof name !== "string" || fields.includes(name) || builtIns.includes(name)) return;
    const suggestion = suggestKey(name, [...fields, ...builtIns], { transpositions: true });
    const takes = variant
      ? "A variant takes no keys beyond its own `properties` and those beside the `oneOf`"
      : "This object takes no keys beyond its `properties`";
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `Unknown required field "${name}".${suggestion} ${takes}, so no value could have it. Fields: ${fields.join(", ") || "none"}.`,
      path: [...(variant?.path || []), "required", index],
    });
  });
}

/**
 * The rules of each variant written in place that name fields: `required`,
 * `dependentRequired` and `messages`. Each may name the variant's own fields
 * and those beside every `oneOf` it sits in, since a value is read by its
 * variant with the shared fields. A variant's own check leaves these to the
 * node outside every `oneOf`.
 */
export function refineVariantFields(
  schema: SchemaLike & { oneOf?: unknown[] },
  ctx: z.RefinementCtx,
  schemasByKey: Record<string, Schema>,
  outer: Record<string, unknown> = {},
  path: (string | number)[] = [],
): void {
  if (!Array.isArray(schema.oneOf)) return;
  const shared: Record<string, unknown> = { ...outer, ...schema.properties };
  schema.oneOf.forEach((value, index) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    const branch = value as SchemaLike;
    const at = [...path, "oneOf", index];
    const names = Object.keys(shared);
    refineRequiredInClosedObject(branch, ctx, schemasByKey, [], { shared: names, path: at });
    refineDependentRequired(branch, at, ctx, names);
    refineSchemaMessages(branch, ctx, schemasByKey, shared, at);
    refineVariantFields(branch, ctx, schemasByKey, shared, at);
  });
}

/** Deep equality for primitive/array/object values (used for uniqueItems check). */
function valueDeepEqualForRefine(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return a === b;
  if (typeof a === "object" && typeof b === "object") {
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a) && Array.isArray(b)) {
      if (a.length !== b.length) return false;
      return a.every((v, i) => valueDeepEqualForRefine(v, b[i]));
    }
    const keysA = Object.keys(a as object).sort();
    const keysB = Object.keys(b as object).sort();
    if (keysA.length !== keysB.length || keysA.some((k, i) => k !== keysB[i])) return false;
    return keysA.every((k) =>
      valueDeepEqualForRefine((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
    );
  }
  return false;
}

/**
 * Validates that when a schema has type "array", minItems <= maxItems when both set,
 * and const/enum array values (if present) satisfy length and uniqueItems. Child nodes run it themselves.
 */
export function refineArrayItems(
  schema: SchemaLike,
  pathPrefix: (string | number)[],
  ctx: z.RefinementCtx,
): void {
  if (!schema || typeof schema !== "object") return;
  const type = schema.type;
  const minItems = schema.minItems;
  const maxItems = schema.maxItems;
  const uniqueItems = schema.uniqueItems;
  const isArray = type === "array";
  if (isArray && minItems !== undefined && maxItems !== undefined && minItems > maxItems) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `When \`type\` is "array", \`minItems\` (${minItems}) must be less than or equal to \`maxItems\` (${maxItems}).`,
      path: [...pathPrefix, "minItems"],
    });
  }
  const checkArray = (arr: unknown[], pathSuffix: (string | number)[]) => {
    if (minItems !== undefined && arr.length < minItems) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Array length (${arr.length}) is less than \`minItems\` (${minItems}).`,
        path: pathSuffix,
      });
    }
    if (maxItems !== undefined && arr.length > maxItems) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Array length (${arr.length}) is greater than \`maxItems\` (${maxItems}).`,
        path: pathSuffix,
      });
    }
    if (uniqueItems) {
      for (let i = 0; i < arr.length; i++) {
        for (let j = i + 1; j < arr.length; j++) {
          if (valueDeepEqualForRefine(arr[i], arr[j])) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: `Array has duplicate items at indices ${i} and ${j} but \`uniqueItems\` is true.`,
              path: pathSuffix,
            });
            return;
          }
        }
      }
    }
  };
  if (isArray && Array.isArray(schema.const)) {
    checkArray(schema.const, [...pathPrefix, "const"]);
  }
  if (isArray && Array.isArray(schema.enum) && schema.enum.length > 0) {
    for (let i = 0; i < schema.enum.length; i++) {
      const v = schema.enum[i];
      if (Array.isArray(v)) checkArray(v, [...pathPrefix, "enum", i]);
    }
  }
}

/** `multipleOf` divides integers evenly, which fractions cannot do alike in every language. */
export const multipleOfZodSchema = z
  .number()
  .int(
    "`multipleOf` takes an integer, since a fraction divides differently in different languages. Count in smaller units, such as cents.",
  )
  .positive("`multipleOf` takes an integer above 0.");

export const dependentRequiredZodSchema = z.record(
  z.string(),
  z.array(z.string()).min(1, "List at least one key that this one brings, or leave it out."),
);

/** The literal values of a node, each with where it sits: its `const`, and each value of its `enum`. */
function literalsOf(schema: SchemaLike): [unknown, (string | number)[]][] {
  return [
    ...(schema.const === undefined ? [] : [[schema.const, ["const"]] as [unknown, string[]]]),
    ...(schema.enum || []).map(
      (value, index) => [value, ["enum", index]] as [unknown, (string | number)[]],
    ),
  ];
}

/**
 * Exclusive bounds and `multipleOf` at one node: the type they need, that they
 * leave some value between them, and the node's own literal values.
 */
export function refineNumberKeywords(
  schema: SchemaLike,
  path: (string | number)[],
  ctx: z.RefinementCtx,
): void {
  const { type, minimum, maximum, exclusiveMinimum, exclusiveMaximum, multipleOf } = schema;
  const add = (message: string, at: (string | number)[]) =>
    ctx.addIssue({ code: z.ZodIssueCode.custom, message, path: [...path, ...at] });
  const numeric = type === "integer" || type === "number";
  for (const keyword of ["exclusiveMinimum", "exclusiveMaximum"] as const) {
    if (schema[keyword] !== undefined && !numeric)
      add(`\`${keyword}\` goes with \`type: integer\` or \`type: number\`.`, [keyword]);
  }
  if (multipleOf !== undefined && type !== "integer")
    add("`multipleOf` goes with `type: integer`.", ["multipleOf"]);
  if (!numeric) return;

  // The tightest of each side, and whether it takes its own value.
  const low =
    exclusiveMinimum !== undefined && (minimum === undefined || exclusiveMinimum >= minimum)
      ? { keyword: "exclusiveMinimum", value: exclusiveMinimum, open: true }
      : { keyword: "minimum", value: minimum, open: false };
  const high =
    exclusiveMaximum !== undefined && (maximum === undefined || exclusiveMaximum <= maximum)
      ? { keyword: "exclusiveMaximum", value: exclusiveMaximum, open: true }
      : { keyword: "maximum", value: maximum, open: false };
  if (
    low.value !== undefined &&
    high.value !== undefined &&
    // Two plain bounds are refineMinimumMaximum's to compare.
    (low.open || high.open) &&
    low.value >= high.value
  )
    add(
      `No value is ${low.open ? "above" : "at least"} \`${low.keyword}\` (${low.value}) and ${high.open ? "below" : "at most"} \`${high.keyword}\` (${high.value}).`,
      [low.keyword],
    );

  for (const [value, at] of literalsOf(schema)) {
    if (typeof value !== "number") continue;
    if (exclusiveMinimum !== undefined && value <= exclusiveMinimum)
      add(`${value} is not above \`exclusiveMinimum\` (${exclusiveMinimum}).`, at);
    if (exclusiveMaximum !== undefined && value >= exclusiveMaximum)
      add(`${value} is not below \`exclusiveMaximum\` (${exclusiveMaximum}).`, at);
    if (multipleOf && value % multipleOf !== 0)
      add(`${value} is not a multiple of \`multipleOf\` (${multipleOf}).`, at);
  }
}

/**
 * `dependentRequired` at one node: it goes on an object, each key and each one it
 * brings is a field of an object that takes no others, and none brings itself
 * or the same key twice.
 */
export function refineDependentRequired(
  schema: SchemaLike,
  path: (string | number)[],
  ctx: z.RefinementCtx,
  /** For a variant, the fields beside its `oneOf`. */
  shared: readonly string[] = [],
): void {
  const { dependentRequired, properties } = schema;
  if (!dependentRequired || typeof dependentRequired !== "object") return;
  const add = (message: string, at: (string | number)[]) =>
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message,
      path: [...path, "dependentRequired", ...at],
    });
  if (schema.type !== undefined && schema.type !== "object") {
    add("`dependentRequired` goes with `type: object`.", []);
    return;
  }
  const closed =
    !!properties &&
    typeof properties === "object" &&
    (schema.additionalProperties === undefined || schema.additionalProperties === false);
  const own = closed ? Object.keys(properties) : [];
  const fields = closed ? [...own, ...shared.filter((name) => !own.includes(name))] : [];
  const check = (name: string, at: (string | number)[]) => {
    if (!closed || fields.includes(name)) return;
    add(
      `Unknown field "${name}".${suggestKey(name, fields, { transpositions: true })} This object takes no keys beyond its \`properties\`. Fields: ${fields.join(", ") || "none"}.`,
      at,
    );
  };
  for (const [trigger, brings] of Object.entries(dependentRequired)) {
    check(trigger, [trigger]);
    if (!Array.isArray(brings)) continue;
    brings.forEach((name, index) => {
      if (typeof name !== "string") return;
      if (name === trigger) add(`\`${name}\` cannot bring itself.`, [trigger, index]);
      else if (brings.indexOf(name) !== index)
        add(`\`${name}\` is listed twice.`, [trigger, index]);
      else check(name, [trigger, index]);
    });
  }
}

/**
 * The params each issue code fills a message's placeholders from, as
 * `@featurevisor/schemas` reports them, with `title` when the field has one. A
 * text message in a schema's `messages` is keyed by one of these codes.
 */
export const SCHEMA_ISSUE_PARAMS: Record<string, readonly string[]> = {
  type: ["type", "received", "title"],
  const: ["const", "title"],
  // `titles` when every choice has a `title`.
  enum: ["options", "titles", "title"],
  minimum: ["minimum", "value", "title"],
  maximum: ["maximum", "value", "title"],
  exclusiveMinimum: ["exclusiveMinimum", "value", "title"],
  exclusiveMaximum: ["exclusiveMaximum", "value", "title"],
  multipleOf: ["multipleOf", "value", "title"],
  minLength: ["minLength", "length", "title"],
  maxLength: ["maxLength", "length", "title"],
  pattern: ["pattern", "title"],
  format: ["format", "title"],
  minItems: ["minItems", "count", "title"],
  maxItems: ["maxItems", "count", "title"],
  uniqueItems: ["index", "title"],
  // `dependentOn` when another field brings it, through `dependentRequired`.
  required: ["key", "dependentOn", "title"],
  additionalProperties: ["key"],
  oneOf: ["matches", "title"],
  refine: ["refine", "title"],
  refineError: ["refine", "title"],
};

/** The params of an issue about a value an open object allows, which names the value's `key` too. */
export const withOpenKey = (params: readonly string[]): readonly string[] =>
  params.includes("key") ? params : [...params, "key"];

export { getMessagePlaceholders } from "./messagePlaceholders";

const schemaMessagesZodSchema: z.ZodType<SchemaMessages> = z.lazy(() =>
  z.record(
    z.string(),
    z.union([
      z.string().refine((value) => value.trim().length > 0, "A message cannot be empty."),
      schemaMessagesZodSchema,
    ]),
  ),
);

function resolveMessageNode(
  node: unknown,
  schemasByKey: Record<string, Schema>,
  seen = new Set<string>(),
): SchemaLike | undefined {
  if (!node || typeof node !== "object") return undefined;
  const schema = node as SchemaLike;
  if (typeof schema.schema === "string" && !seen.has(schema.schema)) {
    seen.add(schema.schema);
    return resolveMessageNode(schemasByKey[schema.schema], schemasByKey, seen) || schema;
  }
  return schema;
}

/** The keys mutations require of objects, by the object, which they add to its `required` or `dependentRequired`. */
type MutationRequired = Map<object, Set<string>>;

/** Every text a value holds at any depth, as a list or a map's values: the keys it names. */
function collectKeys(value: unknown, into: Set<string>): void {
  if (typeof value === "string") into.add(value);
  else if (Array.isArray(value)) value.forEach((each) => collectKeys(each, into));
  else if (value && typeof value === "object")
    Object.values(value).forEach((each) => collectKeys(each, into));
}

/**
 * The keys a node's mutations require of the objects at or below it, at any
 * depth of nesting and in any environment, through `required` or
 * `dependentRequired`, so its messages can word them missing as they word a
 * key the object requires itself. A mutation that does not compile is lint's
 * to report elsewhere.
 */
function getMutationRequired(
  node: SchemaLike & { mutations?: unknown },
  schemasByKey: Record<string, Schema>,
): MutationRequired {
  const found: MutationRequired = new Map();
  const { mutations } = node;
  const lists = Array.isArray(mutations)
    ? [mutations]
    : mutations && typeof mutations === "object"
      ? Object.values(mutations).filter(Array.isArray)
      : [];
  const visit = (list: unknown[]) => {
    for (const mutation of list) {
      if (!mutation || typeof mutation !== "object") continue;
      const { mutate, mutations: nested } = mutation as { mutate?: unknown; mutations?: unknown };
      if (Array.isArray(nested)) visit(nested);
      if (!mutate || typeof mutate !== "object") continue;
      let entries: [string, unknown][];
      try {
        entries = mutationEntries(mutate as never);
      } catch {
        continue;
      }
      for (const [notation, value] of entries) {
        let operation: ReturnType<typeof compileVariableMutation>;
        try {
          operation = compileVariableMutation(notation, value);
        } catch {
          continue;
        }
        if (!["set", "append", "prepend", "appendUnique", "before", "after"].includes(operation.op))
          continue;
        const { path } = operation;
        const at = path.findIndex(
          (part, index) =>
            (part === "required" || part === "dependentRequired") &&
            schemaPathEnd(path.slice(0, index)) === "node",
        );
        if (at === -1) continue;
        // The object it requires keys of, through the references on the way.
        let target: unknown = node;
        for (const part of path.slice(0, at)) {
          const resolved = resolveMessageNode(target, schemasByKey);
          target =
            resolved && (typeof part === "string" || typeof part === "number")
              ? (resolved as Record<string | number, unknown>)[part]
              : undefined;
        }
        const object = resolveMessageNode(target, schemasByKey);
        if (!object || !("value" in operation)) continue;
        const keys = found.get(object) || new Set<string>();
        collectKeys(operation.value, keys);
        found.set(object, keys);
      }
    }
  };
  lists.forEach(visit);
  return found;
}

/**
 * Whether an open object asks for a key its `properties` do not list, through
 * `required` or `dependentRequired`, its own or what a mutation adds to them:
 * one of the node whose messages are checked, or the object's own.
 */
function requiresOpenKey(
  node: SchemaLike,
  key: string,
  schemasByKey: Record<string, Schema>,
  mutationRequired?: MutationRequired,
): boolean {
  if (!node.additionalProperties) return false;
  if (node.properties && Object.prototype.hasOwnProperty.call(node.properties, key)) return false;
  const brought = Object.values(node.dependentRequired || {}).flatMap((keys) =>
    Array.isArray(keys) ? keys : [],
  );
  const { required } = node as { required?: unknown };
  return (
    (Array.isArray(required) && required.includes(key)) ||
    brought.includes(key) ||
    !!mutationRequired?.get(node)?.has(key) ||
    !!getMutationRequired(node, schemasByKey).get(node)?.has(key)
  );
}

/**
 * The nodes a field of `node` can be, through `schema` references and `oneOf`
 * branches, and whether it is a key an open object requires without listing
 * it, which is worded under its own key when it is missing.
 */
function messageFieldNodes(
  node: SchemaLike | undefined,
  field: string,
  schemasByKey: Record<string, Schema>,
  mutationRequired?: MutationRequired,
): { found: boolean; nodes: SchemaLike[]; openKey?: boolean } {
  const resolved = resolveMessageNode(node, schemasByKey);
  if (!resolved) return { found: false, nodes: [] };
  // A node with variants shares the fields beside its `oneOf` with every one of them.
  const branches = Array.isArray(resolved.oneOf)
    ? branchesOf(resolved as SchemaNode, schemasByKey).map((branch) =>
        resolveMessageNode(branch, schemasByKey),
      )
    : [resolved];
  let found = false;
  let openKey = false;
  const nodes: SchemaLike[] = [];
  for (const branch of branches) {
    if (!branch) continue;
    if (
      field !== "[]" &&
      field !== "*" &&
      (requiresOpenKey(branch, field, schemasByKey, mutationRequired) ||
        // A mutation that requires a key of a variant writes into the node with them.
        (branch !== resolved &&
          !!branch.additionalProperties &&
          !!mutationRequired?.get(resolved)?.has(field)))
    ) {
      found = openKey = true;
    } else if (field === "[]") {
      if (branch.type !== "array") continue;
      found = true;
      const items = resolveMessageNode(branch.items, schemasByKey);
      if (items) nodes.push(items);
    } else if (field === "*") {
      if (!branch.additionalProperties) continue;
      found = true;
      const values = resolveMessageNode(branch.additionalProperties, schemasByKey);
      if (values) nodes.push(values);
    } else if (
      branch.properties &&
      Object.prototype.hasOwnProperty.call(branch.properties, field)
    ) {
      found = true;
      const property = resolveMessageNode(branch.properties[field], schemasByKey);
      if (property) nodes.push(property);
    }
  }
  return { found, nodes, ...(openKey ? { openKey } : {}) };
}

/**
 * Checks a node's `messages`: a text value is a message for one of the node's
 * issue codes, with placeholders from that code's params, and a map is a field
 * of the node, `"[]"` for an array's items or `"*"` for the values an open
 * object allows, holding that field's messages the same way.
 */
export function refineSchemaMessages(
  node: SchemaLike & { messages?: unknown },
  ctx: z.RefinementCtx,
  schemasByKey: Record<string, Schema> = {},
  /** For a variant, the fields beside its `oneOf`, and where it is. */
  shared: Record<string, unknown> = {},
  at: (string | number)[] = [],
): void {
  const messages = node.messages;
  if (!messages || typeof messages !== "object" || Array.isArray(messages)) return;
  // What the node's mutations require, which its messages word as what it requires itself.
  const mutationRequired = getMutationRequired(node, schemasByKey);

  /**
   * `within` says what the map words besides fields: the values an open object
   * allows, under `"*"`, which are never missing, or a key it requires without
   * listing it, whose own messages word only it missing.
   */
  const visit = (
    owners: SchemaLike[],
    entries: Record<string, unknown>,
    path: (string | number)[],
    within?: { values: true } | { openKey: string },
  ) => {
    for (const [key, value] of Object.entries(entries)) {
      if (within && "openKey" in within && (typeof value !== "string" || key !== "required")) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `"${within.openKey}" is a key the object requires, so its own messages word only \`required\`. Word its value under "*".`,
          path: [...path, key],
        });
        continue;
      }
      if (within && "values" in within && key === "required" && typeof value === "string") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            'A missing key is worded under its own key, such as `nl: { required: ... }`, never under "*", which words the values the object allows.',
          path: [...path, key],
        });
        continue;
      }
      if (typeof value === "string") {
        const own = SCHEMA_ISSUE_PARAMS[key];
        if (!own) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Unknown issue code "${key}". A text message is keyed by the code of the issue it words, such as "minLength", and a field takes a map of messages. Codes: ${Object.keys(SCHEMA_ISSUE_PARAMS).join(", ")}.`,
            path: [...path, key],
          });
          continue;
        }
        const params = within && "values" in within ? withOpenKey(own) : own;
        for (const placeholder of getMessagePlaceholders(value)) {
          if (!params.includes(placeholder)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: `Placeholder "{${placeholder}}" is not a param of "${key}". Use ${params.map((param) => `{${param}}`).join(" or ")}, or write {{ and }} for literal braces.`,
              path: [...path, key],
            });
          }
        }
        continue;
      }
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;

      // Messages under `additionalProperties: true` word values no schema describes.
      if (owners.length === 0) continue;
      const children: SchemaLike[] = [];
      let found = false;
      let openKey = false;
      for (const owner of owners) {
        const field = messageFieldNodes(owner, key, schemasByKey, mutationRequired);
        if (field.found) found = true;
        if (field.openKey) openKey = true;
        children.push(...field.nodes);
      }
      if (!found) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            key === "[]"
              ? '"[]" holds the messages of an array\'s items, and this node is not an array.'
              : key === "*"
                ? '"*" holds the messages of the values `additionalProperties` allows, and this node allows none.'
                : `Unknown field "${key}" in messages. A map in \`messages\` is a field of the node, such as one of its \`properties\`, a key an open object requires, "[]" for an array's items or "*" for an open object's values.`,
          path: [...path, key],
        });
        continue;
      }
      visit(
        children,
        value as Record<string, unknown>,
        [...path, key],
        openKey && children.length === 0
          ? { openKey: key }
          : key === "*"
            ? { values: true }
            : undefined,
      );
    }
  };

  const self = resolveMessageNode(node, schemasByKey);
  const beside = { type: "object", properties: shared } as SchemaLike;
  visit(self ? [self, beside] : [], messages as Record<string, unknown>, [...at, "messages"]);
}

// Recursive schema for Value: boolean | string | number | ObjectValue | Value[]
export const valueZodSchema: z.ZodType<Value> = z.lazy(() =>
  z.union([
    z.boolean(),
    z.string(),
    z.number(),
    // | Date // @TODO: support in future
    z.record(z.string(), valueZodSchema),
    z.array(valueZodSchema),
  ]),
);

export const propertyTypeEnum = schemaTypeZodSchema();

/** A schema's `tags`, at its root only: declared in the configuration, each once. */
function getSchemaTagsZodSchema(projectConfig: ProjectConfig) {
  return z
    .array(
      refineWithMessage(
        z.string(),
        (value) => projectConfig.tags.includes(value),
        (value) => `Unknown tag "${value}"`,
      ),
    )
    .superRefine((value, ctx) => {
      const duplicates = value.filter((tag, index) => value.indexOf(tag) !== index);
      for (const tag of new Set(duplicates)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Duplicate tag "${tag}".`,
          params: { code: "duplicate_tag" },
          path: [value.lastIndexOf(tag)],
        });
      }
    });
}

/** A mutation, with mutations nested under it, at any depth. */
interface MutationShape {
  key: string;
  description?: string;
  conditions?: unknown;
  mutate?: unknown;
  mutations?: MutationShape[];
}
const mutationListZodSchema: z.ZodType<MutationShape[]> = z.lazy(() =>
  z.array(
    z
      .object({
        key: z.string().min(1),
        description: z.string().optional(),
        conditions: z.unknown(),
        // Required unless the mutation nests others, which schemaMutations.ts says.
        mutate: z.unknown().optional(),
        mutations: mutationListZodSchema.optional(),
      })
      .strict(),
  ),
);

/** An issue entry, with entries nested under it, at any depth. */
interface IssueShape {
  key: string;
  description?: string;
  conditions?: unknown;
  path?: string | string[];
  params?: Record<string, unknown>;
  message?: string;
  issues?: IssueShape[];
}

/** The params every entry's issue carries, which its own `params` cannot replace. */
const RESERVED_ENTRY_PARAMS = ["refine", "title"];

const literalParamZodSchema = z.union(
  [z.string(), z.number().refine(Number.isFinite, "A param's number must be finite."), z.boolean()],
  {
    error: "A param is text, a number, true or false, or a value it reads, such as `input: price`.",
  },
);
const inputParamZodSchema = z.object({ input: z.string().min(1) }).strict();

/** One of an entry's params: a literal, `{ input }`, a field of its node, or what a keyword can read. */
const issueParamZodSchema = z.unknown().superRefine((value, ctx) => {
  const schema = !isRead(value)
    ? literalParamZodSchema
    : "input" in value
      ? inputParamZodSchema
      : paramReadZodSchema;
  const result = schema.safeParse(value, diagnosticParseOptions);
  if (!result.success)
    for (const issue of result.error.issues) ctx.addIssue({ ...issue, continue: false } as never);
});

const issueParamsZodSchema = z
  .record(z.string(), issueParamZodSchema)
  .superRefine((params, context) => {
    for (const name of Object.keys(params)) {
      if (RESERVED_ENTRY_PARAMS.includes(name)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: [name],
          message: `\`${name}\` is a param every issue carries already, so an entry cannot set it. Give the value another name.`,
        });
      } else if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: [name],
          message: `Param "${name}" must be a name a message can write as a placeholder, such as \`price\`, with letters, digits and underscores.`,
        });
      }
    }
  });

/** An entry's `path`: one field, or a list of distinct fields it reports at each of. */
const issuePathZodSchema = z.union([
  z.string().min(1),
  z
    .array(z.string().min(1))
    .min(1, "A list of paths needs at least one.")
    .superRefine((paths, context) => {
      paths.forEach((path, index) => {
        if (paths.indexOf(path) !== index) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: [index],
            message: `\`${path}\` is listed twice. Each field is named once.`,
          });
        }
      });
    }),
]);

const issueListZodSchema: z.ZodType<IssueShape[]> = z.lazy(() =>
  z.array(
    z
      .object({
        key: z.string().min(1),
        description: z.string().optional(),
        conditions: z.unknown(),
        path: issuePathZodSchema.optional(),
        params: issueParamsZodSchema.optional(),
        // Required unless the entry nests others, which schemaMutations.ts says.
        message: z.string().min(1).optional(),
        issues: issueListZodSchema.optional(),
      })
      .strict(),
  ),
);

/**
 * A node's `mutations` or `issues`: a list, or a list per environment. One entry
 * written without its dash reads as environments, so it is told apart first,
 * rather than reported once for each of its keys.
 */
function entriesZodSchema<T>(keyword: string, noun: string, list: z.ZodType<T>) {
  const either = z.union([list, z.record(z.string(), list)], {
    // A list that fails in its entries reports them, through the union's branches.
    error: (issue) =>
      issue.input === null || typeof issue.input !== "object"
        ? `\`${keyword}\` must be a list of ${keyword}, or at a schema's root a list per environment.`
        : undefined,
  });
  return z
    .preprocess((value, ctx) => {
      const entry = isSchemaNode(value) ? (value.key ?? value.conditions) : undefined;
      if (entry === undefined || Array.isArray(entry)) return value;
      ctx.addIssue({
        code: "custom",
        message: `\`${keyword}\` is a list. Start each ${noun} with \`- key:\`.`,
      });
      return z.NEVER;
    }, either)
    .optional();
}

/**
 * A reference to a schema by key. A variable's schema stays the same
 * everywhere and for everyone, so unless `mayVary`, nothing it references may
 * vary by environment or under conditions.
 */
export function getSchemaReferenceZodSchema(
  keys: string[],
  schemasByKey: Record<string, Schema>,
  mayVary = false,
) {
  const known = refineWithMessage(
    z.string(),
    (key) => keys.includes(key),
    (key) => `Unknown schema "${key}"`,
  );
  if (mayVary) return known;
  return known.refine((key) => !schemaVaries(key, schemasByKey), {
    message:
      "This schema varies by environment or under conditions, and a variable's schema stays the same everywhere and for everyone. Give the variable a schema that does not vary.",
  });
}

/** Whether an object takes keys beyond its `properties`: `true`, or the schema of their values. */
export function additionalPropertiesZodSchema<T extends z.ZodTypeAny>(values: T) {
  return z
    .union([z.literal(true), values], {
      error: (issue) =>
        issue.input === false
          ? "Leave `additionalProperties: false` out, since an object with `properties` takes no other keys already. To allow others, give `true` or a schema."
          : undefined,
    })
    .optional();
}

export function getSchemaZodSchema(
  schemaKeys: SchemaKey[] = [],
  schemasByKey: Record<string, Schema> = {},
  /** Given when parsing a schema definition, whose root alone can have `metadata` */
  projectConfig?: ProjectConfig,
  /** For a definition other files reference as a vocabulary, the built in names its root may require. */
  vocabularyBuiltIns: readonly string[] = [],
) {
  // Only a schema file's keywords can read their value. A variable's schema is the same for everyone.
  const orRead = <T extends z.ZodTypeAny>(literal: T): T =>
    projectConfig ? (readable(literal) as unknown as T) : literal;
  // Checks of what is written pass over what is read, whose own checks need the whole project (schemaReads.ts).
  const withoutReadValues = <T>(data: T): T => (projectConfig ? withoutReads(data) : data);
  /**
   * `builtIns` are the names a vocabulary's root may require without listing
   * them, and `variant` says the node is a `oneOf` branch, whose rules that name
   * fields are checked from outside it, knowing the fields beside its `oneOf`.
   */
  const node = (
    root: boolean,
    builtIns: readonly string[] = [],
    variant = false,
  ): z.ZodType<Schema> =>
    z
      .object({
        description: z.string().optional(),
        promotable: z.boolean().optional(),
        ...(root && projectConfig
          ? {
              metadata: getMetadataZodSchema(projectConfig).optional(),
              tags: getSchemaTagsZodSchema(projectConfig).optional(),
              // The annotations vocabulary, checked with the annotations it declares (schemaAnnotations.ts).
              annotationsSchema: fieldVocabularyZodSchema.optional(),
              // The schema each environment embeds, checked by schemaEmbed.ts.
              embed: z.unknown().optional(),
            }
          : {
              embed: z
                .unknown()
                .refine((value) => value === undefined, {
                  message: "`embed` goes only at the root of a schema file.",
                })
                .optional(),
            }),
        // Schema files carry annotations at any node, and a choices vocabulary at the root or any
        // node holding choices, the nearest one winning (schemaAnnotations.ts). Variables' schemas
        // present nothing.
        ...(projectConfig
          ? {
              annotations: z.record(z.string(), z.unknown()).optional(),
              optionSchema: optionVocabularyZodSchema.optional(),
            }
          : {}),
        type: propertyTypeEnum.optional(),
        // `null` is how a nullable value's `oneOf` branch is written: `const: null`.
        enum: orRead(z.array(z.union([valueZodSchema, z.null()]))).optional(),
        const: z.union([valueZodSchema, z.null()]).optional(),
        minimum: orRead(z.number()).optional(),
        maximum: orRead(z.number()).optional(),
        exclusiveMinimum: orRead(z.number()).optional(),
        exclusiveMaximum: orRead(z.number()).optional(),
        multipleOf: multipleOfZodSchema.optional(),
        minLength: orRead(countZodSchema).optional(),
        maxLength: orRead(countZodSchema).optional(),
        pattern: z.string().optional(),
        format: schemaFormatZodSchema.optional(),
        items: schemaZodSchema.optional(),
        minItems: orRead(countZodSchema).optional(),
        maxItems: orRead(countZodSchema).optional(),
        uniqueItems: z.boolean().optional(),
        required: z
          .array(z.string(), {
            error: (issue) =>
              typeof issue.input === "boolean"
                ? "`required` goes on the object, as a list of its field names, such as `required: [a]`."
                : undefined,
          })
          .optional(),
        dependentRequired: dependentRequiredZodSchema.optional(),
        // How a schema file's fields are read. A variable's values are read as written.
        ...(projectConfig
          ? {
              excluded: z.boolean().optional(),
              blank: z
                .enum(["absent", "value"], {
                  error:
                    "`blank` is `absent`, so a field left empty counts as missing, or `value`.",
                })
                .optional(),
              trim: z.boolean().optional(),
            }
          : {}),
        properties: z.record(z.string(), schemaZodSchema).optional(),
        additionalProperties: additionalPropertiesZodSchema(schemaZodSchema),
        messages: schemaMessagesZodSchema.optional(),
        // Annotations: default?: Value; examples?: Value[];

        // Inside a variable's schema, nothing it references may vary.
        schema: getSchemaReferenceZodSchema(schemaKeys, schemasByKey, !!projectConfig).optional(),
        oneOf: z
          .array(variantZodSchema)
          .min(2, {
            error:
              "`oneOf` takes a value that matches exactly one of its branches, so it needs two or more. With one, write its rules on the node itself.",
          })
          .optional(),
        // Schema files change their rules and report issues under conditions, checked by schemaMutations.ts.
        ...(projectConfig
          ? {
              // A list, or at the root a list per environment instead, which schemaMutations.ts
              // says, rather than a type error where a field has a map.
              mutations: entriesZodSchema("mutations", "mutation", mutationListZodSchema),
              issues: entriesZodSchema("issues", "issue", issueListZodSchema),
            }
          : {}),
      })
      .strict()
      .superRefine((data, ctx) => refineRemovedSchemaType(data, ctx))
      .superRefine((data, ctx) => {
        // Without one, a node takes any value its keywords allow, which applications and lint would read apart.
        // A schema that embeds takes its rules from the schemas it embeds.
        if (
          data.embed === undefined &&
          data.type === undefined &&
          data.schema === undefined &&
          data.oneOf === undefined &&
          data.enum === undefined &&
          !("const" in data)
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message:
              "A schema needs a `type`, or describes its value with `schema`, `oneOf`, `const` or `enum`.",
            path: ["type"],
          });
        }
        if (data.type === "array" && data.items === undefined) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message:
              'When `type` is "array", `items` is required. Define the schema for array elements.',
            path: ["items"],
          });
        }
      })
      .superRefine((data, ctx) => {
        // Read once for every check of what is written, since it walks the whole node.
        const plain = withoutReadValues(data);
        refineEnumMatchesType(plain, [], ctx);
        refineMinimumMaximum(plain, [], ctx);
        refineNumberKeywords(plain, [], ctx);
        // A schema file's variants are checked from outside them, knowing the fields they share.
        const sharing = variant && !!projectConfig;
        if (!sharing) refineDependentRequired(data, [], ctx, heldByEveryBranch(data, schemasByKey));
        if (projectConfig) {
          refineReadingKeywords(data, ctx, root, schemasByKey);
          refineVariants(data, ctx, schemasByKey);
        }
        // Schema files are new, so their patterns compile with `u` from the start.
        refineStringLengthPattern(plain, [], ctx, projectConfig ? "error" : "warning");
        refineSchemaFormat(plain, [], ctx, schemasByKey);
        refineArrayItems(plain, [], ctx);
        if (!sharing) refineSchemaMessages(data, ctx, schemasByKey);
      })
      // Variables check their schemas' `required` names with their values (featureSchema.ts).
      .superRefine((data, ctx) => {
        if (!projectConfig) return;
        if (variant) return;
        refineRequiredInClosedObject(data, ctx, schemasByKey, builtIns);
        refineVariantFields(data, ctx, schemasByKey);
      })
      .check(
        ...requiredMetadataChecks(root ? projectConfig : undefined, "schemas"),
      ) as unknown as z.ZodType<Schema>;

  const schemaZodSchema: z.ZodType<Schema> = z.lazy(() => node(false));
  const variantZodSchema: z.ZodType<Schema> = z.lazy(() => node(false, [], true));
  const fieldVocabularyZodSchema: z.ZodType<Schema> = z.lazy(() => node(false, FIELD_BUILT_INS));
  const optionVocabularyZodSchema: z.ZodType<Schema> = z.lazy(() => node(false, OPTION_BUILT_INS));

  return projectConfig ? z.lazy(() => node(true, vocabularyBuiltIns)) : schemaZodSchema;
}
