import { isRead, READ_KEYWORDS } from "@featurevisor/schemas/internal";
import { z } from "zod";

import {
  forEachSchemaChild,
  isSchemaNode,
  mapSchemaChildren,
  type SchemaNode,
} from "../schemaNodes";
import { diagnosticParseOptions } from "./diagnostics";

const pathZodSchema = z.union([z.string(), z.array(z.union([z.string(), z.number()]))]);

/** Where a value outside the schema comes from: an attribute, a global variable or a feature's. */
const SOURCE_FIELDS = {
  attribute: z.string().min(1).optional(),
  variable: z.string().min(1).optional(),
  feature: z.string().min(1).optional(),
  path: pathZodSchema.optional(),
};

const ONE_SOURCE = "Read one thing: an `attribute`, a `variable`, or a `variable` of a `feature`.";

function refineSource(value: Record<string, unknown>, ctx: z.RefinementCtx): void {
  const add = (message: string, path: string[]) =>
    ctx.addIssue({ code: z.ZodIssueCode.custom, message, path });
  if ((value.attribute === undefined) === (value.variable === undefined)) add(ONE_SOURCE, []);
  else if (value.attribute !== undefined)
    for (const key of ["feature", "path"])
      if (value[key] !== undefined)
        add(`\`${key}\` goes with a \`variable\`. An attribute's own path is written with dots.`, [
          key,
        ]);
}

const tableZodSchema = z
  .object({ ...SOURCE_FIELDS, table: z.record(z.string(), z.unknown()).optional() })
  .strict()
  .superRefine((value, ctx) => {
    if (value.table === undefined) return refineSource(value, ctx);
    if (Object.keys(value).length > 1)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "A lookup reads a `table` written in place, or one from elsewhere, not both.",
      });
  });

const keyZodSchema = z
  .object({ ...SOURCE_FIELDS, input: z.string().min(1).optional() })
  .strict()
  .superRefine((value, ctx) => {
    if (value.input === undefined) return refineSource(value, ctx);
    if (Object.keys(value).length > 1)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "A lookup's `key` reads one thing: an `input`, an `attribute` or a `variable`.",
      });
  });

/** A value read when validating: a source or a lookup, and for a keyword, what a missing one does. */
const readZodSchema = (ifMissing: boolean) =>
  z
    .object({
      ...SOURCE_FIELDS,
      lookup: tableZodSchema.optional(),
      key: keyZodSchema.optional(),
      ...(ifMissing
        ? {
            ifMissing: z
              .union([z.enum(["fail", "skip"]), z.object({ value: z.unknown() }).strict()], {
                error:
                  "`ifMissing` is `fail`, `skip`, or `{ value: … }`, what the keyword uses instead.",
              })
              .optional(),
          }
        : {}),
    })
    .strict()
    .superRefine((value, ctx) => {
      const add = (message: string, path: string[] = []) =>
        ctx.addIssue({ code: z.ZodIssueCode.custom, message, path });
      if (value.lookup === undefined) {
        if (value.key !== undefined) add("`key` goes with a `lookup`.", ["key"]);
        return refineSource(value, ctx);
      }
      if (value.key === undefined)
        add("A `lookup` needs the `key` whose entry it reads, such as `input: country`.", ["key"]);
      for (const key of Object.keys(SOURCE_FIELDS))
        if (value[key as "attribute"] !== undefined)
          add(`\`${key}\` goes inside \`lookup\` or its \`key\`.`, [key]);
    });

const keywordReadZodSchema = readZodSchema(true);

/** What an issue entry's param reads, apart from its own `{ input }`. */
export const paramReadZodSchema = readZodSchema(false);

/**
 * A keyword that holds a value or, in a schema file, reads one. Each kind says
 * what is wrong with it in its own words, rather than that neither fits.
 */
export function readable<T extends z.ZodTypeAny>(literal: T): z.ZodTypeAny {
  return z.unknown().superRefine((value, ctx) => {
    const result = (isRead(value) ? keywordReadZodSchema : literal).safeParse(
      value,
      diagnosticParseOptions,
    );
    if (!result.success)
      for (const issue of result.error.issues) ctx.addIssue({ ...issue, continue: false } as never);
  });
}

/** Whether a keyword anywhere in a node reads its value. */
function hasReads(node: unknown): boolean {
  if (!isSchemaNode(node)) return false;
  let found = READ_KEYWORDS.some((keyword) => isRead(node[keyword]));
  if (!found)
    forEachSchemaChild(node, (child) => {
      found = found || hasReads(child);
    });
  return found;
}

/**
 * A schema without the keywords that read their value, for checks that compare
 * what is written: lint cannot know what an application's context will hold.
 * A node that reads nothing comes back as it is, not as a copy.
 */
export function withoutReads<T>(node: T): T {
  if (!isSchemaNode(node) || !hasReads(node)) return node;
  let copy = mapSchemaChildren(node, (child) => withoutReads(child)) as SchemaNode;
  for (const keyword of READ_KEYWORDS) {
    if (!isRead(copy[keyword])) continue;
    copy = { ...copy };
    delete copy[keyword];
  }
  return copy as T;
}
