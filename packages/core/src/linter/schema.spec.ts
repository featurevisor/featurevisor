/**
 * Unit tests for standalone schema validation (schemas/*.yml).
 * Covers getSchemaZodSchema and the refinement helpers: refineEnumMatchesType,
 * refineMinimumMaximum, refineStringLengthPattern, refineArrayItems.
 */
import { z } from "zod";

import {
  refineEnumMatchesType,
  refineMinimumMaximum,
  refineStringLengthPattern,
  refineArrayItems,
  getSchemaZodSchema,
  valueZodSchema,
  propertyTypeEnum,
} from "./schema";

describe("portable timestamp format", () => {
  const timestampSchema = { type: "string", format: "date-time" };

  it.each(["enum", "const"])("validates unused referenced timestamps in schema %s", (keyword) => {
    const schemas = {
      timestamp: { type: "string" as const, format: "date-time" as const },
      alias: { schema: "timestamp" },
    };
    const valid = { when: "1970-01-01T00:00:00Z" };
    const invalid = { when: "soon" };
    const result = getSchemaZodSchema(Object.keys(schemas), schemas).safeParse({
      type: "object",
      properties: { when: { schema: "alias" } },
      [keyword]: keyword === "enum" ? [valid, invalid] : invalid,
    });
    expect(result.success).toBe(false);
    if (!result.success)
      expect(result.error.issues.map((issue) => issue.path)).toEqual([
        [keyword, ...(keyword === "enum" ? [1] : []), "when"],
      ]);
  });

  it.each([
    [{ type: "array", items: { schema: "alias" }, const: ["soon"] }, ["const", 0]],
    [
      { type: "object", additionalProperties: { schema: "alias" }, enum: [{ when: "soon" }] },
      ["enum", 0, "when"],
    ],
    [
      {
        oneOf: [{ schema: "alias" }, { schema: "integer" }],
        enum: ["1970-01-01T00:00:00Z", "soon", 1],
      },
      ["enum", 1],
    ],
    [
      { type: "object", properties: { when: { schema: "alias", const: "soon" } } },
      ["properties", "when", "const"],
    ],
  ])("validates recursive reference literals in %j", (schema, path) => {
    const schemas = {
      timestamp: { type: "string" as const, format: "date-time" as const },
      alias: { schema: "timestamp" },
      integer: { type: "integer" as const },
    };
    const result = getSchemaZodSchema(Object.keys(schemas), schemas).safeParse(schema);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues.map((issue) => issue.path)).toEqual([path]);
  });

  it("does not recurse forever on cyclic references while checking format literals", () => {
    const schemas = { first: { schema: "second" }, second: { schema: "first" } };
    expect(() =>
      getSchemaZodSchema(Object.keys(schemas), schemas).safeParse({
        type: "object",
        properties: { when: { schema: "first" } },
        const: { when: "soon" },
      }),
    ).not.toThrow();
  });

  it("bounds recursive oneOf references while retaining sibling timestamp diagnostics", () => {
    const schemas = {
      recursive: { oneOf: [{ schema: "recursive" }, { type: "integer" as const }] },
      timestamp: { type: "string" as const, format: "date-time" as const },
    };
    const result = getSchemaZodSchema(Object.keys(schemas), schemas).safeParse({
      type: "object",
      properties: { recursive: { schema: "recursive" }, when: { schema: "timestamp" } },
      const: { recursive: "anything", when: "soon" },
    });
    expect(result.success).toBe(false);
    if (!result.success)
      expect(result.error.issues.map((issue) => issue.path)).toEqual([["const", "when"]]);
  });

  it.each(["boolean", "integer", "number", "object", "array", undefined])(
    "rejects format on %s schemas",
    (type) => {
      const result = getSchemaZodSchema().safeParse({
        type,
        format: "date-time",
        ...(type === "array" ? { items: { type: "string" } } : {}),
      });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues).toEqual([
          // A node with no type at all is reported for that too.
          ...(type === undefined ? [expect.objectContaining({ path: ["type"] })] : []),
          expect.objectContaining({
            path: ["format"],
            message: "format is only supported on string schemas.",
          }),
        ]);
      }
    },
  );

  it.each(["phone", "", 42, null, true, {}])("rejects format %j", (format) => {
    expect(getSchemaZodSchema().safeParse({ type: "string", format }).success).toBe(false);
  });

  it.each([
    "1970-01-01T00:00:00Z",
    "0001-01-01T00:00:00Z",
    "9999-12-31T23:59:59.999999999Z",
    "2024-02-29T12:34:56.1+14:00",
    "2026-01-01T00:00:00.123456789-05:30",
  ])("accepts portable const and enum %s", (value) => {
    expect(
      getSchemaZodSchema().safeParse({ ...timestampSchema, const: value, enum: [value] }).success,
    ).toBe(true);
  });

  it.each([
    "soon",
    "2026-01-01",
    "2026-01-01T00:00:00",
    "2026-02-29T00:00:00Z",
    "2026-01-01T24:00:00Z",
    "2026-01-01T00:00:60Z",
    "2026-01-01T00:00:00+14:01",
    "2026-01-01T00:00:00.1234567890Z",
    "0000-01-01T00:00:00Z",
    "0001-01-01T00:00:00+00:01",
  ])("rejects nonportable const and enum %s", (value) => {
    const result = getSchemaZodSchema().safeParse({
      ...timestampSchema,
      const: value,
      enum: ["1970-01-01T00:00:00Z", value],
    });
    expect(result.success).toBe(false);
    if (!result.success)
      expect(result.error.issues.map((issue) => issue.path)).toEqual([["const"], ["enum", 1]]);
  });

  it.each([
    [
      { type: "object", properties: { when: { ...timestampSchema, const: "soon" } } },
      ["properties", "when", "const"],
    ],
    [{ type: "array", items: { ...timestampSchema, const: "soon" } }, ["items", "const"]],
    [
      { type: "object", additionalProperties: { ...timestampSchema, const: "soon" } },
      ["additionalProperties", "const"],
    ],
    [
      { oneOf: [{ ...timestampSchema, const: "soon" }, { type: "integer" }] },
      ["oneOf", 0, "const"],
    ],
  ])("reports one precise nested issue for %j", (schema, path) => {
    const result = getSchemaZodSchema().safeParse(schema);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues.map((issue) => issue.path)).toEqual([path]);
  });

  it.each(["const", "enum"])("checks timestamp leaves inside structured %s values", (keyword) => {
    const value = { dates: ["soon"], extra: "2026-01-01" };
    const result = getSchemaZodSchema().safeParse({
      type: "object",
      properties: { dates: { type: "array", items: timestampSchema } },
      additionalProperties: timestampSchema,
      [keyword]: keyword === "enum" ? [value] : value,
    });
    expect(result.success).toBe(false);
    if (!result.success)
      expect(result.error.issues.map((issue) => issue.path)).toEqual([
        [keyword, ...(keyword === "enum" ? [0] : []), "dates", 0],
        [keyword, ...(keyword === "enum" ? [0] : []), "extra"],
      ]);
  });
});

/** Build a refinement context that collects issues for assertion. */
function createRefinementCtx(): { issues: z.ZodIssue[]; ctx: z.RefinementCtx } {
  const issues: z.ZodIssue[] = [];
  const ctx = {
    addIssue(issue: Parameters<z.RefinementCtx["addIssue"]>[0]) {
      if (typeof issue !== "string") {
        issues.push(issue as z.ZodIssue);
      }
    },
  } as z.RefinementCtx;
  return { issues, ctx };
}

/** Return human-readable message from a Zod issue (custom or default). */
function issueMessage(issue: z.ZodIssue): string {
  if (issue.code === z.ZodIssueCode.custom && typeof issue.message === "string") {
    return issue.message;
  }
  return issue.message ?? "";
}

describe("schema.ts :: valueZodSchema and propertyTypeEnum", () => {
  describe("valueZodSchema", () => {
    it("accepts boolean, string, number", () => {
      expect(valueZodSchema.safeParse(true).success).toBe(true);
      expect(valueZodSchema.safeParse("x").success).toBe(true);
      expect(valueZodSchema.safeParse(1).success).toBe(true);
    });

    it("accepts plain objects and arrays of values", () => {
      expect(valueZodSchema.safeParse({ a: 1 }).success).toBe(true);
      expect(valueZodSchema.safeParse([1, "b"]).success).toBe(true);
    });

    it("rejects null at top level", () => {
      const r = valueZodSchema.safeParse(null);
      expect(r.success).toBe(false);
    });
  });

  describe("propertyTypeEnum", () => {
    it("accepts allowed types", () => {
      expect(propertyTypeEnum.safeParse("string").success).toBe(true);
      expect(propertyTypeEnum.safeParse("array").success).toBe(true);
      expect(propertyTypeEnum.safeParse("object").success).toBe(true);
    });

    it("rejects invalid type", () => {
      expect(propertyTypeEnum.safeParse("strng").success).toBe(false);
    });

    it.each([
      ["double", "Replace `type: double` with `type: number`."],
      ["date", "Replace `type: date` with `type: string` and `format: date-time`."],
      ["semver", "Replace `type: semver` with `type: string` and `format: semver`."],
    ])("explains how to migrate removed type %s", (type, message) => {
      const result = getSchemaZodSchema().safeParse({ type });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues).toEqual([
          expect.objectContaining({
            path: ["type"],
            message,
            params: { code: "removed_schema_type" },
          }),
        ]);
      }
    });

    it.each([
      ["phone", "Featurevisor supports format: date, date-time, email, semver, uri and uuid."],
    ])("rejects unsupported format %s", (format, message) => {
      const result = getSchemaZodSchema().safeParse({ type: "string", format });
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error.issues[0].message).toContain(message);
    });

    it("checks semver literals against the version grammar", () => {
      const ok = getSchemaZodSchema().safeParse({
        type: "string",
        format: "semver",
        enum: ["5.5.0", "5.5", "v5.5.0"],
      });
      expect(ok.success).toBe(true);
      const bad = getSchemaZodSchema().safeParse({
        type: "string",
        format: "semver",
        const: "5.5,0",
      });
      expect(bad.success).toBe(false);
      if (!bad.success) expect(bad.error.issues[0].path).toEqual(["const"]);
    });

    it.each(["minLength", "maxLength", "minItems", "maxItems"])(
      "requires %s to be a whole number of zero or more",
      (field) => {
        for (const value of [-1, 1.5]) {
          const result = getSchemaZodSchema().safeParse({
            type: field.endsWith("Items") ? "array" : "string",
            ...(field.endsWith("Items") ? { items: { type: "string" } } : {}),
            [field]: value,
          });
          expect(result.success).toBe(false);
        }
      },
    );
  });
});

describe("schema.ts :: refineEnumMatchesType", () => {
  it("adds no issue when enum values match type string", () => {
    const { issues, ctx } = createRefinementCtx();
    refineEnumMatchesType({ type: "string", enum: ["a", "b"] }, [], ctx);
    expect(issues).toHaveLength(0);
  });

  it("adds no issue when enum values match type integer", () => {
    const { issues, ctx } = createRefinementCtx();
    refineEnumMatchesType({ type: "integer", enum: [1, 2, 3] }, [], ctx);
    expect(issues).toHaveLength(0);
  });

  it("adds issue when an enum value does not match type", () => {
    const { issues, ctx } = createRefinementCtx();
    refineEnumMatchesType({ type: "string", enum: ["a", 2, "c"] }, [], ctx);
    expect(issues).toHaveLength(1);
    expect(issueMessage(issues[0])).toContain("index 1");
    expect(issueMessage(issues[0])).toContain('does not match type "string"');
    expect(issues[0].path).toEqual(["enum", 1]);
  });

  it("adds issue for each enum value that does not match type", () => {
    const { issues, ctx } = createRefinementCtx();
    refineEnumMatchesType({ type: "boolean", enum: [true, "yes", false] }, [], ctx);
    expect(issues.length).toBeGreaterThanOrEqual(1);
    expect(issues.some((i) => issueMessage(i).includes("index 1"))).toBe(true);
  });

  it("recurses into items and adds issue for enum mismatch in items", () => {
    const { issues, ctx } = createRefinementCtx();
    refineEnumMatchesType(
      {
        type: "array",
        items: { type: "integer", enum: [1, "two", 3] },
      },
      [],
      ctx,
    );
    expect(issues).toHaveLength(1);
    expect(issues[0].path).toEqual(["items", "enum", 1]);
  });

  it("recurses into properties and adds issue for enum mismatch in property", () => {
    const { issues, ctx } = createRefinementCtx();
    refineEnumMatchesType(
      {
        type: "object",
        properties: {
          level: { type: "integer", enum: [1, 2, 3.5] },
        },
      },
      [],
      ctx,
    );
    expect(issues).toHaveLength(1);
    expect(issues[0].path).toEqual(["properties", "level", "enum", 2]);
  });

  it("recurses into oneOf branches", () => {
    const { issues, ctx } = createRefinementCtx();
    refineEnumMatchesType(
      {
        oneOf: [
          { type: "string", enum: ["a", "b"] },
          { type: "integer", enum: [1, "two"] },
        ],
      },
      [],
      ctx,
    );
    expect(issues).toHaveLength(1);
    expect(issues[0].path).toEqual(["oneOf", 1, "enum", 1]);
  });

  it("recurses into additionalProperties", () => {
    const { issues, ctx } = createRefinementCtx();
    refineEnumMatchesType(
      {
        type: "object",
        additionalProperties: { type: "string", enum: ["a", 1] },
      },
      [],
      ctx,
    );
    expect(issues).toHaveLength(1);
    expect(issues[0].path).toEqual(["additionalProperties", "enum", 1]);
  });

  it("does nothing when schema is null or not an object", () => {
    const { issues: i1, ctx: c1 } = createRefinementCtx();
    refineEnumMatchesType(null as any, [], c1);
    expect(i1).toHaveLength(0);
    const { issues: i2, ctx: c2 } = createRefinementCtx();
    refineEnumMatchesType({ type: "string" }, [], c2);
    expect(i2).toHaveLength(0);
  });
});

describe("schema.ts :: refineMinimumMaximum", () => {
  it("adds no issue when minimum <= maximum", () => {
    const { issues, ctx } = createRefinementCtx();
    refineMinimumMaximum({ type: "integer", minimum: 0, maximum: 10 }, [], ctx);
    expect(issues).toHaveLength(0);
  });

  it("adds issue when minimum > maximum for integer", () => {
    const { issues, ctx } = createRefinementCtx();
    refineMinimumMaximum({ type: "integer", minimum: 10, maximum: 5 }, [], ctx);
    expect(issues).toHaveLength(1);
    expect(issueMessage(issues[0])).toContain("minimum");
    expect(issueMessage(issues[0])).toContain("maximum");
    expect(issues[0].path).toEqual(["minimum"]);
  });

  it("adds issue when minimum > maximum for double", () => {
    const { issues, ctx } = createRefinementCtx();
    refineMinimumMaximum({ type: "number", minimum: 1.5, maximum: 1.0 }, [], ctx);
    expect(issues).toHaveLength(1);
  });

  it("adds issue when const is less than minimum", () => {
    const { issues, ctx } = createRefinementCtx();
    refineMinimumMaximum({ type: "integer", minimum: 10, const: 5 }, [], ctx);
    expect(issues).toHaveLength(1);
    expect(issueMessage(issues[0])).toContain("const");
    expect(issueMessage(issues[0])).toContain("minimum");
  });

  it("adds issue when const is greater than maximum", () => {
    const { issues, ctx } = createRefinementCtx();
    refineMinimumMaximum({ type: "integer", maximum: 10, const: 15 }, [], ctx);
    expect(issues).toHaveLength(1);
  });

  it("adds issue when an enum value is out of range", () => {
    const { issues, ctx } = createRefinementCtx();
    refineMinimumMaximum({ type: "integer", minimum: 1, maximum: 5, enum: [1, 3, 10] }, [], ctx);
    expect(issues).toHaveLength(1);
    expect(issueMessage(issues[0])).toContain("index 2");
    expect(issueMessage(issues[0])).toContain("maximum");
  });

  it("does nothing for non-numeric types", () => {
    const { issues, ctx } = createRefinementCtx();
    refineMinimumMaximum({ type: "string", minimum: 0, maximum: 10 }, [], ctx);
    expect(issues).toHaveLength(0);
  });

  it("recurses into items", () => {
    const { issues, ctx } = createRefinementCtx();
    refineMinimumMaximum(
      {
        type: "array",
        items: { type: "integer", minimum: 20, maximum: 10 },
      },
      [],
      ctx,
    );
    expect(issues).toHaveLength(1);
    expect(issues[0].path).toEqual(["items", "minimum"]);
  });

  it("recurses into additionalProperties", () => {
    const { issues, ctx } = createRefinementCtx();
    refineMinimumMaximum(
      {
        type: "object",
        additionalProperties: { type: "integer", minimum: 10, maximum: 5 },
      },
      [],
      ctx,
    );
    expect(issues).toHaveLength(1);
    expect(issues[0].path).toEqual(["additionalProperties", "minimum"]);
  });
});

describe("schema.ts :: refineStringLengthPattern", () => {
  it("adds no issue when minLength <= maxLength", () => {
    const { issues, ctx } = createRefinementCtx();
    refineStringLengthPattern({ type: "string", minLength: 1, maxLength: 10 }, [], ctx);
    expect(issues).toHaveLength(0);
  });

  it("adds issue when minLength > maxLength", () => {
    const { issues, ctx } = createRefinementCtx();
    refineStringLengthPattern({ type: "string", minLength: 10, maxLength: 5 }, [], ctx);
    expect(issues).toHaveLength(1);
    expect(issueMessage(issues[0])).toContain("minLength");
    expect(issues[0].path).toEqual(["minLength"]);
  });

  it("adds issue when pattern is invalid regex", () => {
    const { issues, ctx } = createRefinementCtx();
    refineStringLengthPattern({ type: "string", pattern: "[" }, [], ctx);
    expect(issues).toHaveLength(1);
    expect(issueMessage(issues[0])).toContain("pattern");
    expect(issueMessage(issues[0])).toContain("invalid");
  });

  it("adds no issue when pattern is valid", () => {
    const { issues, ctx } = createRefinementCtx();
    refineStringLengthPattern({ type: "string", pattern: "^[a-z]+$" }, [], ctx);
    expect(issues).toHaveLength(0);
  });

  it("adds issue when const string is shorter than minLength", () => {
    const { issues, ctx } = createRefinementCtx();
    refineStringLengthPattern({ type: "string", minLength: 5, const: "ab" }, [], ctx);
    expect(issues).toHaveLength(1);
    expect(issueMessage(issues[0])).toContain("const");
  });

  it("adds issue when const string is longer than maxLength", () => {
    const { issues, ctx } = createRefinementCtx();
    refineStringLengthPattern({ type: "string", maxLength: 2, const: "hello" }, [], ctx);
    expect(issues).toHaveLength(1);
  });

  it("adds issue when const string does not match pattern", () => {
    const { issues, ctx } = createRefinementCtx();
    refineStringLengthPattern({ type: "string", pattern: "^[0-9]+$", const: "abc" }, [], ctx);
    expect(issues).toHaveLength(1);
    expect(issueMessage(issues[0])).toContain("pattern");
  });

  it("adds issue when an enum string value violates length or pattern", () => {
    const { issues, ctx } = createRefinementCtx();
    refineStringLengthPattern({ type: "string", maxLength: 2, enum: ["a", "abc", "b"] }, [], ctx);
    expect(issues).toHaveLength(1);
    expect(issueMessage(issues[0])).toContain("index 1");
  });

  it("recurses into items and properties", () => {
    const { issues, ctx } = createRefinementCtx();
    refineStringLengthPattern(
      {
        type: "object",
        properties: {
          code: { type: "string", minLength: 10, maxLength: 5 },
        },
      },
      [],
      ctx,
    );
    expect(issues).toHaveLength(1);
    expect(issues[0].path).toEqual(["properties", "code", "minLength"]);
  });

  it("recurses into additionalProperties", () => {
    const { issues, ctx } = createRefinementCtx();
    refineStringLengthPattern(
      {
        type: "object",
        additionalProperties: { type: "string", minLength: 10, maxLength: 5 },
      },
      [],
      ctx,
    );
    expect(issues).toHaveLength(1);
    expect(issues[0].path).toEqual(["additionalProperties", "minLength"]);
  });
});

describe("schema.ts :: refineArrayItems", () => {
  it("adds no issue when minItems <= maxItems", () => {
    const { issues, ctx } = createRefinementCtx();
    refineArrayItems({ type: "array", minItems: 0, maxItems: 10 }, [], ctx);
    expect(issues).toHaveLength(0);
  });

  it("adds issue when minItems > maxItems", () => {
    const { issues, ctx } = createRefinementCtx();
    refineArrayItems({ type: "array", minItems: 10, maxItems: 5 }, [], ctx);
    expect(issues).toHaveLength(1);
    expect(issueMessage(issues[0])).toContain("minItems");
    expect(issues[0].path).toEqual(["minItems"]);
  });

  it("adds issue when const array length is less than minItems", () => {
    const { issues, ctx } = createRefinementCtx();
    refineArrayItems({ type: "array", minItems: 3, const: [1, 2] }, [], ctx);
    expect(issues).toHaveLength(1);
    expect(issueMessage(issues[0])).toContain("minItems");
  });

  it("adds issue when const array length is greater than maxItems", () => {
    const { issues, ctx } = createRefinementCtx();
    refineArrayItems({ type: "array", maxItems: 2, const: [1, 2, 3] }, [], ctx);
    expect(issues).toHaveLength(1);
  });

  it("adds issue when uniqueItems is true and const array has duplicates", () => {
    const { issues, ctx } = createRefinementCtx();
    refineArrayItems({ type: "array", uniqueItems: true, const: [1, 2, 1] }, [], ctx);
    expect(issues).toHaveLength(1);
    expect(issueMessage(issues[0])).toContain("duplicate");
  });

  it("adds issue when uniqueItems is true and enum array value has duplicates", () => {
    const { issues, ctx } = createRefinementCtx();
    refineArrayItems(
      {
        type: "array",
        uniqueItems: true,
        enum: [
          [1, 2],
          [3, 3],
          [4, 5],
        ],
      },
      [],
      ctx,
    );
    expect(issues).toHaveLength(1);
    expect(issues[0].path).toEqual(["enum", 1]);
  });

  it("recurses into items", () => {
    const { issues, ctx } = createRefinementCtx();
    refineArrayItems(
      {
        type: "array",
        items: { type: "array", minItems: 5, maxItems: 2 },
      },
      [],
      ctx,
    );
    expect(issues).toHaveLength(1);
    expect(issues[0].path).toEqual(["items", "minItems"]);
  });

  it("recurses into additionalProperties", () => {
    const { issues, ctx } = createRefinementCtx();
    refineArrayItems(
      {
        type: "object",
        additionalProperties: {
          type: "array",
          minItems: 5,
          maxItems: 2,
          items: { type: "string" },
        },
      },
      [],
      ctx,
    );
    expect(issues).toHaveLength(1);
    expect(issues[0].path).toEqual(["additionalProperties", "minItems"]);
  });
});

describe("schema.ts :: getSchemaZodSchema", () => {
  it("accepts a minimal valid schema with type and items for array", () => {
    const Schema = getSchemaZodSchema([]);
    const result = Schema.safeParse({
      type: "array",
      items: { type: "string" },
    });
    expect(result.success).toBe(true);
  });

  it("rejects a schema that neither has a type nor describes its value another way", () => {
    const Schema = getSchemaZodSchema(["link"]);
    for (const schema of [
      { description: "A schema" },
      { properties: { name: { type: "string" } } },
      { type: "object", properties: { name: { minLength: 1 } } },
    ]) {
      const result = Schema.safeParse(schema);
      expect(result.success).toBe(false);
      if (!result.success)
        expect(result.error.issues.map((issue) => issue.message)).toContain(
          "A schema needs a `type`, or describes its value with `schema`, `oneOf`, `const` or `enum`.",
        );
    }
    for (const schema of [
      { schema: "link" },
      { oneOf: [{ type: "string" }, { const: null }] },
      { const: null },
      { enum: [1, "one"] },
    ]) {
      expect(Schema.safeParse(schema).success).toBe(true);
    }
  });

  it("rejects unknown schema reference when key not in schemaKeys", () => {
    const Schema = getSchemaZodSchema(["link", "color"]);
    const result = Schema.safeParse({ schema: "nonexistent" });
    expect(result.success).toBe(false);
    const err = !result.success ? (result as z.ZodSafeParseError<unknown>).error : null;
    expect(err?.issues.some((i) => i.message === 'Unknown schema "nonexistent"')).toBe(true);
  });

  it("accepts schema reference when key is in schemaKeys", () => {
    const Schema = getSchemaZodSchema(["link"]);
    const result = Schema.safeParse({ schema: "link" });
    expect(result.success).toBe(true);
  });

  it("rejects oneOf with only one branch (requires min 2)", () => {
    const Schema = getSchemaZodSchema([]);
    const result = Schema.safeParse({
      oneOf: [{ type: "string" }],
    });
    expect(result.success).toBe(false);
    const err = !result.success ? (result as z.ZodSafeParseError<unknown>).error : null;
    const msg =
      err?.issues.map((i) => (typeof i.message === "string" ? i.message : "")).join(" ") ?? "";
    expect(msg).toMatch(/array|length|minimum|oneOf|element/i);
  });

  it("accepts oneOf with at least two branches", () => {
    const Schema = getSchemaZodSchema(["link"]);
    const result = Schema.safeParse({
      oneOf: [{ type: "string" }, { schema: "link" }],
    });
    expect(result.success).toBe(true);
  });

  it("rejects type array without items", () => {
    const Schema = getSchemaZodSchema([]);
    const result = Schema.safeParse({ type: "array" });
    expect(result.success).toBe(false);
    const err = !result.success ? (result as z.ZodSafeParseError<unknown>).error : null;
    expect(
      err?.issues.some(
        (i) =>
          typeof i.message === "string" &&
          i.message.includes("array") &&
          i.message.includes("items"),
      ),
    ).toBe(true);
  });

  it("rejects extra keys (strict)", () => {
    const Schema = getSchemaZodSchema([]);
    const result = Schema.safeParse({
      type: "string",
      unknownKey: true,
    });
    expect(result.success).toBe(false);
  });

  it("rejects enum value that does not match type (via refinement)", () => {
    const Schema = getSchemaZodSchema([]);
    const result = Schema.safeParse({
      type: "string",
      enum: ["a", 42, "c"],
    });
    expect(result.success).toBe(false);
    const err = !result.success ? (result as z.ZodSafeParseError<unknown>).error : null;
    expect(
      err?.issues.some(
        (i) => typeof i.message === "string" && i.message.includes("does not match type"),
      ),
    ).toBe(true);
  });

  it("rejects minimum > maximum (via refinement)", () => {
    const Schema = getSchemaZodSchema([]);
    const result = Schema.safeParse({
      type: "integer",
      minimum: 10,
      maximum: 5,
    });
    expect(result.success).toBe(false);
  });

  it("rejects invalid pattern (via refinement)", () => {
    const Schema = getSchemaZodSchema([]);
    const result = Schema.safeParse({
      type: "string",
      pattern: "[unclosed",
    });
    expect(result.success).toBe(false);
  });

  it("rejects minItems > maxItems (via refinement)", () => {
    const Schema = getSchemaZodSchema([]);
    const result = Schema.safeParse({
      type: "array",
      items: { type: "string" },
      minItems: 10,
      maxItems: 2,
    });
    expect(result.success).toBe(false);
  });

  it("accepts object schema with properties and required", () => {
    const Schema = getSchemaZodSchema([]);
    const result = Schema.safeParse({
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string" },
        name: { type: "string" },
      },
    });
    expect(result.success).toBe(true);
  });

  it("accepts object schema with additionalProperties", () => {
    const Schema = getSchemaZodSchema([]);
    const result = Schema.safeParse({
      type: "object",
      additionalProperties: {
        type: "string",
      },
    });
    expect(result.success).toBe(true);
  });

  it("accepts array schema with items that reference another schema", () => {
    const Schema = getSchemaZodSchema(["link"]);
    const result = Schema.safeParse({
      type: "array",
      items: { schema: "link" },
    });
    expect(result.success).toBe(true);
  });

  it("accepts const schema with valid value", () => {
    const Schema = getSchemaZodSchema([]);
    const result = Schema.safeParse({
      type: "string",
      const: "draft",
    });
    expect(result.success).toBe(true);
  });

  it("accepts boolean type", () => {
    const Schema = getSchemaZodSchema([]);
    const result = Schema.safeParse({ type: "boolean" });
    expect(result.success).toBe(true);
  });

  it("accepts double type with minimum and maximum", () => {
    const Schema = getSchemaZodSchema([]);
    const result = Schema.safeParse({
      type: "number",
      minimum: 0,
      maximum: 1,
    });
    expect(result.success).toBe(true);
  });

  it("accepts object schema with property that references another schema (e.g. productSummary)", () => {
    const Schema = getSchemaZodSchema(["money", "image"]);
    const result = Schema.safeParse({
      type: "object",
      description: "Product summary",
      properties: {
        id: { type: "string" },
        name: { type: "string" },
        price: { schema: "money" },
        image: { schema: "image" },
      },
      required: ["id", "name", "price"],
    });
    expect(result.success).toBe(true);
  });

  describe("errors surface properly: intentional mistakes produce correct path and message", () => {
    function expectSchemaErrorSurfaces(
      schemaKeys: string[],
      invalidSchema: unknown,
      opts: { pathContains: string[]; messageContains: string },
    ): void {
      const Schema = getSchemaZodSchema(schemaKeys);
      const result = Schema.safeParse(invalidSchema);
      expect(result.success).toBe(false);
      const err = !result.success ? (result as z.ZodSafeParseError<unknown>).error : null;
      expect(err).not.toBeNull();
      const messages = (err?.issues ?? [])
        .map((i) => (typeof i.message === "string" ? i.message : ""))
        .join(" ");
      expect(messages).toContain(opts.messageContains);
      const pathStrings = (err?.issues ?? []).map((i) => i.path.join("."));
      const hasMatchingPath = pathStrings.some((p) =>
        opts.pathContains.every((seg) => p.includes(seg)),
      );
      expect(hasMatchingPath).toBe(true);
    }

    it("unknown schema ref: error path includes schema, message says Unknown schema", () => {
      expectSchemaErrorSurfaces(
        ["link"],
        { schema: "nonexistent" },
        { pathContains: ["schema"], messageContains: "Unknown schema" },
      );
    });

    it("array without items: error path points to items, message mentions array and items", () => {
      expectSchemaErrorSurfaces(
        [],
        { type: "array" },
        { pathContains: ["items"], messageContains: "array" },
      );
    });

    it("minimum > maximum: error path points to minimum, message mentions minimum and maximum", () => {
      expectSchemaErrorSurfaces(
        [],
        { type: "integer", minimum: 20, maximum: 10 },
        { pathContains: ["minimum"], messageContains: "minimum" },
      );
    });

    it("invalid pattern: error path points to pattern, message mentions pattern", () => {
      expectSchemaErrorSurfaces(
        [],
        { type: "string", pattern: "[" },
        { pathContains: ["pattern"], messageContains: "pattern" },
      );
    });

    it("enum value does not match type: error path points to enum index, message says match type", () => {
      expectSchemaErrorSurfaces(
        [],
        { type: "string", enum: ["a", 42, "c"] },
        { pathContains: ["enum"], messageContains: "match type" },
      );
    });

    it("extra key: parse fails and message mentions unrecognized key", () => {
      const Schema = getSchemaZodSchema([]);
      const result = Schema.safeParse({ type: "string", invalidKey: true });
      expect(result.success).toBe(false);
      const err = !result.success ? (result as z.ZodSafeParseError<unknown>).error : null;
      const messages = (err?.issues ?? [])
        .map((i) => (typeof i.message === "string" ? i.message : ""))
        .join(" ");
      expect(messages).toMatch(/unrecognized|invalidKey/i);
    });
  });
});

describe("numbers and keys that belong together", () => {
  const problems = (schema: object) => {
    const result = getSchemaZodSchema().safeParse(schema);
    return result.success
      ? []
      : result.error.issues.map(({ path, message }) => [path.join("."), message]);
  };

  it("takes exclusive bounds, multiples and dependentRequired", () => {
    expect(
      problems({
        type: "object",
        properties: {
          deposit: { type: "integer", exclusiveMinimum: 0, multipleOf: 5, enum: [5, 10] },
          rating: { type: "number", minimum: 0, exclusiveMaximum: 5 },
        },
        dependentRequired: { deposit: ["rating"], rating: ["deposit"] },
      }),
    ).toEqual([]);
  });

  it.each([
    [{ type: "string", exclusiveMinimum: 1 }, "exclusiveMinimum", "goes with `type: integer`"],
    [{ type: "number", multipleOf: 5 }, "multipleOf", "goes with `type: integer`"],
    [{ type: "integer", multipleOf: 0.5 }, "multipleOf", "takes an integer, since a fraction"],
    [{ type: "integer", multipleOf: 0 }, "multipleOf", "above 0"],
    [{ type: "integer", exclusiveMinimum: 5, maximum: 5 }, "exclusiveMinimum", "No value is above"],
    [{ type: "number", minimum: 5, exclusiveMaximum: 5 }, "minimum", "No value is at least"],
    [{ type: "integer", exclusiveMinimum: 5, const: 5 }, "const", "5 is not above"],
    [{ type: "integer", exclusiveMaximum: 5, enum: [4, 5] }, "enum.1", "5 is not below"],
    [{ type: "integer", multipleOf: 5, enum: [5, 6] }, "enum.1", "6 is not a multiple of"],
  ])("refuses %j", (schema, path, message) => {
    expect(problems(schema)).toEqual([[path, expect.stringContaining(message)]]);
  });

  it("refuses keys an object cannot have, and a key that brings itself or one twice", () => {
    const object = (dependentRequired: object, rest: object = {}) => ({
      type: "object",
      properties: { street: { type: "string" }, city: { type: "string" } },
      dependentRequired,
      ...rest,
    });
    expect(
      problems(object({ stret: ["city"], street: ["street", "city", "city", "cty"] })),
    ).toEqual([
      [
        "dependentRequired.stret",
        expect.stringContaining('Unknown field "stret". Did you mean "street"?'),
      ],
      ["dependentRequired.street.0", "`street` cannot bring itself."],
      ["dependentRequired.street.2", "`city` is listed twice."],
      ["dependentRequired.street.3", expect.stringContaining('Unknown field "cty"')],
    ]);
    // An object open to other keys can name ones it does not describe.
    expect(problems(object({ other: ["more"] }, { additionalProperties: true }))).toEqual([]);
    expect(problems(object({ street: [] }))).toEqual([
      ["dependentRequired.street", expect.stringContaining("List at least one key")],
    ]);
    expect(problems({ type: "string", dependentRequired: { a: ["b"] } })).toEqual([
      ["dependentRequired", "`dependentRequired` goes with `type: object`."],
    ]);
  });

  it.each([
    ["date", "2026-02-28", "2026-02-30"],
    ["email", "ada@example.com", "ada@example"],
    ["uri", "https://example.com/help", "example.com/help"],
    ["uuid", "123e4567-e89b-42d3-a456-426614174000", "123e4567"],
  ])("checks literals of format: %s", (format, good, bad) => {
    expect(problems({ type: "string", format, const: good })).toEqual([]);
    expect(problems({ type: "string", format, enum: [good, bad] })).toEqual([
      ["enum.1", expect.stringContaining(`format: ${format}`)],
    ]);
  });
});
