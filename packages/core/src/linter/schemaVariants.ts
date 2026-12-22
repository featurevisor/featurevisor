import type { Schema } from "@featurevisor/types";
import { z } from "zod";

import {
  hasOwn,
  isSchemaNode,
  resolveSchemaNode,
  variantsOf,
  type SchemaNode,
} from "../schemaNodes";

/** What a node can say beside its `oneOf` for every variant. */
const SHARED = ["properties", "required", "dependentRequired", "additionalProperties"];

/**
 * A `oneOf` whose branches are objects told apart by one field, such as a
 * payment's `method`, and the fields beside it that every branch shares: one
 * field tells them apart, each branch keeps to its own fields, and a field
 * beside any other `oneOf`, which nothing would read, is refused.
 */
export function refineVariants(
  node: SchemaNode,
  ctx: z.RefinementCtx,
  schemasByKey: Record<string, Schema>,
): void {
  // A single branch is refused as it is, and tells no variants apart.
  if (!Array.isArray(node.oneOf) || node.oneOf.length < 2) return;
  const add = (message: string, path: (string | number)[]) =>
    ctx.addIssue({ code: z.ZodIssueCode.custom, message, path });
  const variants = variantsOf(node, schemasByKey);
  if (!variants) {
    const shared = SHARED.find((keyword) => node[keyword] !== undefined);
    if (!shared) return;
    const nullable = node.oneOf.some((branch) => isSchemaNode(branch) && branch.const === null);
    add(
      `\`${shared}\` beside a \`oneOf\` goes with every branch only when each is an object that gives one field, such as \`method\`, a \`const\` of its own. Write it in each branch, or tell the branches apart.` +
        (nullable
          ? " For a value that can be null, nest them: `oneOf: [{ properties, oneOf }, { const: null }]`."
          : ""),
      [shared],
    );
    return;
  }

  const { key, branches } = variants;
  const fields = (branch: unknown) =>
    isSchemaNode(branch) ? (branch.properties as SchemaNode) : {};
  const shared = isSchemaNode(node.properties) ? node.properties : {};
  branches.forEach(({ node: branch }, index) => {
    for (const field of Object.keys(fields(branch)))
      if (field !== key && hasOwn(shared, field))
        add(
          `\`${field}\` is beside the \`oneOf\` already, where it goes with every branch. Keep it in one place.`,
          ["oneOf", index, "properties", field],
        );
  });

  // Another field with a constant in every branch, each its own, would tell them apart too.
  const constantsAt = (field: string) =>
    branches.map(
      ({ node: branch }) => resolveSchemaNode(fields(branch)[field], schemasByKey)?.const,
    );
  for (const field of Object.keys(fields(branches[0].node))) {
    const constants = constantsAt(field);
    if (field === key || constants.some((value) => value === undefined || value === null)) continue;
    if (new Set(constants).size < constants.length) continue;
    add(
      `\`${key}\` and \`${field}\` both tell these branches apart, so a value could name two of them. Keep a \`const\` of its own in each branch for one of the two.`,
      ["oneOf"],
    );
  }

  const choice = resolveSchemaNode(shared[key], schemasByKey);
  const listed = choice && Array.isArray(choice.enum) ? choice.enum : undefined;
  if (!listed) return;
  const missing = branches.map(({ value }) => value).filter((value) => !listed.includes(value));
  const extra = listed.filter((value) => !branches.some((branch) => branch.value === value));
  if (missing.length > 0 || extra.length > 0)
    add(
      `\`${key}\` lists other values than the branches have: ${[...missing, ...extra].map((value) => JSON.stringify(value)).join(", ")}. Leave its \`enum\` out, since the branches give it.`,
      ["properties", key, "enum"],
    );
}
