import { flattenIssues, type FlattenedIssues } from "./flatten.js";
import type { SchemaIssue, SchemaResult, SchemaSuccess } from "./types.js";

/** Marks a `SchemaError` from any copy of this package, such as its CommonJS and ES module builds side by side. */
const BRAND = Symbol.for("@featurevisor/schemas/SchemaError");

/**
 * Thrown by `parse` when a value fails, with the issues found. Like the
 * `SchemaError` of `@standard-schema/utils`, it carries `issues`. `instanceof`
 * recognises one thrown by any copy of the package an application loads.
 */
export class SchemaError extends Error {
  static [Symbol.hasInstance](value: unknown): boolean {
    // A subclass keeps the usual meaning, its own instances only.
    if (this !== SchemaError) return Function.prototype[Symbol.hasInstance].call(this, value);
    return (
      typeof value === "object" &&
      value !== null &&
      (value as Record<symbol, unknown>)[BRAND] === true
    );
  }

  /** The key of the schema validated, such as `signUp`. */
  readonly schema: string;
  readonly issues: ReadonlyArray<SchemaIssue>;

  constructor(schema: string, issues: ReadonlyArray<SchemaIssue>) {
    const count = issues.length === 1 ? "1 issue" : `${issues.length} issues`;
    super(`${schema}: ${count}. ${issues[0] ? issues[0].message : ""}`.trim());
    this.name = "SchemaError";
    this.schema = schema;
    this.issues = issues;
    Object.defineProperty(this, BRAND, { value: true });
  }

  /** The issues by field, as `flattenIssues` groups them, for an error response. */
  get flattened(): FlattenedIssues {
    return flattenIssues(this.issues);
  }
}

/** A result's value, or a thrown `SchemaError`. */
export function valueOf<T>(schema: string, result: SchemaResult<T>): T {
  if (result.issues) throw new SchemaError(schema, result.issues);
  return (result as SchemaSuccess<T>).value;
}
