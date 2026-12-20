import type { Schema, SchemaFormat } from "@featurevisor/types";
import { z } from "zod";
import { matchesFormat } from "@featurevisor/schemas/internal";

/**
 * A string's length in code points, as JSON Schema counts `minLength` and
 * `maxLength`, so an emoji counts one. JavaScript's `length` counts UTF-16 code
 * units, which counts most emoji as two.
 */
export function codePointLength(value: string): number {
  let length = value.length;
  for (let index = 0; index < value.length - 1; index++) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        length--;
        index++;
      }
    }
  }
  return length;
}

/** Types shared by attributes, reusable schemas and variables, in authoring order. */
export const SCHEMA_TYPES = ["boolean", "string", "integer", "number", "object", "array"] as const;

/** Semantic string formats. Each one drives operator rules, so unknown formats are errors. */
export const SCHEMA_FORMATS: readonly SchemaFormat[] = [
  "date",
  "date-time",
  "email",
  "semver",
  "uri",
  "uuid",
];

/** Earlier types, accepted only to report how to migrate them. */
export const REMOVED_SCHEMA_TYPES: Record<string, string> = {
  double: "Replace `type: double` with `type: number`.",
  date: "Replace `type: date` with `type: string` and `format: date-time`.",
  semver: "Replace `type: semver` with `type: string` and `format: semver`.",
};

export function isRemovedSchemaType(type: unknown): type is keyof typeof REMOVED_SCHEMA_TYPES {
  return (
    typeof type === "string" && Object.prototype.hasOwnProperty.call(REMOVED_SCHEMA_TYPES, type)
  );
}

/** Type enum that still recognizes removed types so they can report a precise migration. */
export function schemaTypeZodSchema<T extends string = (typeof SCHEMA_TYPES)[number]>(
  extra: readonly string[] = [],
): z.ZodType<T> {
  // Removed types parse here only so refineRemovedSchemaType can explain the migration.
  return z.enum([...SCHEMA_TYPES, ...extra, ...Object.keys(REMOVED_SCHEMA_TYPES)] as [
    string,
    ...string[],
  ]) as unknown as z.ZodType<T>;
}

export const schemaFormatZodSchema = z.enum(SCHEMA_FORMATS as [SchemaFormat, ...SchemaFormat[]], {
  error: (issue) =>
    `Unsupported format "${String(issue.input)}". Featurevisor supports format: ${SCHEMA_FORMATS.slice(0, -1).join(", ")} and ${SCHEMA_FORMATS[SCHEMA_FORMATS.length - 1]}.`,
});

/** Report a removed type at this node only. Nested schemas run their own refinement. */
export function refineRemovedSchemaType(
  schema: { type?: unknown } | undefined,
  ctx: z.RefinementCtx,
): void {
  if (!schema || typeof schema !== "object" || !isRemovedSchemaType(schema.type)) return;
  ctx.addIssue({
    code: "custom",
    path: ["type"],
    message: REMOVED_SCHEMA_TYPES[schema.type],
    params: { code: "removed_schema_type" },
  });
}

/** What `before` and `after` take as a literal, in every place that writes one. */
export const DATE_OPERAND =
  "use a date YYYY-MM-DD, which is midnight UTC, or an ISO 8601 timestamp YYYY-MM-DDTHH:mm:ss with Z or ±HH:mm and optional 1 to 9 fractional digits, for example 2026-11-27T00:00:00.123456Z";

/** Whether a literal satisfies a format. Callers check the string type separately. */
export function valueMatchesFormat(format: unknown, value: unknown): boolean {
  // The package's own check, so lint and the applications that validate with it agree.
  return typeof value === "string" && matchesFormat(format, value);
}

const FORMAT_VALUE_MESSAGES: Record<SchemaFormat, string> = {
  date: "Value is not a calendar date for format: date. Use YYYY-MM-DD, such as 2026-11-27, for a day that exists.",
  "date-time":
    "Value is not a valid portable timestamp for format: date-time. Use YYYY-MM-DDTHH:mm:ss with Z or ±HH:mm.",
  email:
    "Value is not an address for format: email, such as ada@example.com, in ASCII letters, with no quotes and a domain of two parts or more.",
  semver: "Value is not a version the version operators can compare, such as 5.5.0, 5.5 or v5.5.0.",
  uri: "Value is not an http or https address for format: uri, such as https://example.com/help, with no user name before the host and anything unusual percent encoded.",
  uuid: "Value is not a UUID for format: uuid, such as 123e4567-e89b-42d3-a456-426614174000.",
};

export function formatValueMessage(format: unknown): string {
  return FORMAT_VALUE_MESSAGES[format as SchemaFormat] ?? FORMAT_VALUE_MESSAGES["date-time"];
}

/**
 * What a schema node means for condition operators: its type, refined by format.
 * A date-time string is "date-time", as is a date alone, since both compare as
 * times, and a version string is "semver".
 */
export type SchemaKind =
  | "boolean"
  | "string"
  | "integer"
  | "number"
  | "object"
  | "array"
  | "date-time"
  | "semver"
  | "json";

export function getSchemaKind(schema: {
  type?: unknown;
  format?: unknown;
}): SchemaKind | undefined {
  if (schema.type === "string" && (schema.format === "date-time" || schema.format === "date"))
    return "date-time";
  if (schema.type === "string" && schema.format === "semver") return "semver";
  return typeof schema.type === "string" ? (schema.type as SchemaKind) : undefined;
}

export type SchemaNodeLike = Partial<Schema> & { type?: unknown; format?: unknown };
