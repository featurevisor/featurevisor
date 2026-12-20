import type { SchemaMutationOperation } from "@featurevisor/types";

import { compileVariableMutation } from "./variableOverrideProgram";

export type { SchemaMutationOperation };

const TIGHTEN = /:tighten$/;

/**
 * Compiles one entry of a schema mutation's `mutate`: the notation global
 * variable overrides use, and `:tighten`, which only a schema's limits take.
 * It keeps the stricter of a keyword's value and the one given, which the
 * schemas package settles when it validates.
 */
export function compileSchemaMutation(notation: string, value: unknown): SchemaMutationOperation {
  const trimmed = notation.trim();
  if (!TIGHTEN.test(trimmed)) return compileVariableMutation(notation, value);
  const operation = compileVariableMutation(trimmed.replace(TIGHTEN, ""), value);
  if (operation.op !== "set") throw new Error(`Invalid mutation notation: ${notation}`);
  return { ...operation, op: "tighten" };
}

/**
 * Where a mutation words the keyword at a path, `messages.total.maximum` for
 * `properties.total.maximum`. Beside a `:tighten` of that keyword, the message
 * shows only when its value wins.
 */
export function tightenMessagePath(
  path: SchemaMutationOperation["path"],
): SchemaMutationOperation["path"] {
  const fields: SchemaMutationOperation["path"] = [];
  for (let index = 0; index < path.length - 1; index++) {
    if (path[index] === "properties") fields.push(path[++index]);
    else if (path[index] === "items") fields.push("[]");
    else if (path[index] === "additionalProperties") fields.push("*");
  }
  return ["messages", ...fields, path[path.length - 1]];
}
