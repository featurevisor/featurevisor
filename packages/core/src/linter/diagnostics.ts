import { z } from "zod";
import { isRemovedSchemaType } from "./schemaFormats";

/**
 * ` Did you mean "..."?` for the one candidate closest to a value, or nothing.
 * With `transpositions`, two neighbouring characters swapped count as one
 * edit, as in `titel` for `title`.
 */
export function suggestKey(
  value: string,
  candidates: string[],
  { transpositions = false }: { transpositions?: boolean } = {},
): string {
  // Suggestions are optional diagnostics, so bound work even for generated projects.
  if (value.length > 128 || candidates.length > 1000) return "";
  const limit = Math.min(2, Math.floor(value.length / 3));
  const distance = (candidate: string) => {
    if (candidate.length > 128 || Math.abs(candidate.length - value.length) > limit)
      return limit + 1;
    let before: number[] = [];
    let row = Array.from({ length: candidate.length + 1 }, (_, i) => i);
    for (let i = 0; i < value.length; i++) {
      const next = [i + 1];
      for (let j = 0; j < candidate.length; j++) {
        let cell = Math.min(
          next[j] + 1,
          row[j + 1] + 1,
          row[j] + (value[i] !== candidate[j] ? 1 : 0),
        );
        if (
          transpositions &&
          i > 0 &&
          j > 0 &&
          value[i] === candidate[j - 1] &&
          value[i - 1] === candidate[j]
        )
          cell = Math.min(cell, before[j - 1] + 1);
        next.push(cell);
      }
      before = row;
      row = next;
      if (Math.min(...row) > limit) return limit + 1;
    }
    return row[candidate.length];
  };
  const ranked = [...new Set(candidates.filter((key) => key.length <= 128))]
    .map((key) => ({ key, distance: distance(key) }))
    .sort((a, b) => a.distance - b.distance || a.key.localeCompare(b.key));
  const best = ranked[0];
  if (
    !best ||
    best.distance === 0 ||
    best.distance > limit ||
    ranked[1]?.distance === best.distance
  )
    return "";
  return ` Did you mean "${best.key}"?`;
}

const NULL_HINT = " To let a value be null, write `oneOf` with a branch `const: null`.";

/** A `type` written to let a value be null, as other schema languages do. */
const meansNull = (type: unknown) =>
  type === "null" || (Array.isArray(type) && type.includes("null"));

export const diagnosticParseOptions = {
  reportInput: true,
  error: ((issue) => {
    const field = issue.path?.[issue.path.length - 1];
    if (issue.code === "unrecognized_keys") {
      const shape = (issue.inst as z.ZodObject).shape;
      // A merge key has its own error, so it is named here only when it is the only key.
      const keys = issue.keys.filter((key) => key !== "<<");
      return (keys.length > 0 ? keys : issue.keys)
        .map(
          (key) =>
            `Unknown key "${key}".${suggestKey(key, Object.keys(shape || {}))}${key === "nullable" || key === "anyOf" ? NULL_HINT : ""}`,
        )
        .join(" ");
    }
    // `required`, `issues` and `mutations` indented one level too far read as fields.
    if (
      issue.code === "invalid_type" &&
      issue.expected === "object" &&
      Array.isArray(issue.input) &&
      issue.path?.[issue.path.length - 2] === "properties" &&
      ["required", "issues", "mutations"].includes(String(field))
    ) {
      return `\`${String(field)}\` is read as a field here, since it sits under \`properties\`. Move it out one level.`;
    }
    if (
      (issue.code === "invalid_type" || issue.code === "invalid_union") &&
      issue.input === undefined &&
      field !== undefined
    ) {
      const shapes: Record<string, string> = {
        bucketBy: "an attribute key, an array of attribute keys, or { or: [attribute keys] }",
        segments: '"*", a segment key, an array of segments, or an and/or/not group',
        rules: "a list of rules",
      };
      const expected =
        shapes[String(field)] ||
        (issue.code === "invalid_type" ? issue.expected : "one of the supported shapes");
      return field === "conditions"
        ? 'Missing required `conditions`. Add them, or `"*"` to apply to everyone.'
        : `Missing required \`${String(field)}\`. Expected ${expected}.`;
    }
    if (issue.code === "invalid_value" && (field === "operator" || field === "type")) {
      // Removed types parse only to explain their migration, so never suggest them.
      const allowed = issue.values.map(String).filter((value) => !isRemovedSchemaType(value));
      const suggestion = typeof issue.input === "string" ? suggestKey(issue.input, allowed) : "";
      if (field === "operator" && suggestion) {
        return `Unknown operator ${JSON.stringify(issue.input)}.${suggestion} See https://featurevisor.com/docs/operators/.`;
      }
      const hint = field === "type" && meansNull(issue.input) ? NULL_HINT : "";
      return `Unknown ${String(field)} ${JSON.stringify(issue.input)}. Allowed: ${allowed.join(", ")}.${suggestion}${hint}`;
    }
    if (issue.code === "invalid_union" && field === "type") {
      const errors: z.core.$ZodIssue[][] = issue.errors;
      if (
        errors.length > 0 &&
        errors.every((branch) => branch.every((item) => item.code === "invalid_value"))
      ) {
        const allowed = errors
          .flatMap((branch) =>
            branch.flatMap((item) =>
              item.code === "invalid_value" ? item.values.map(String) : [],
            ),
          )
          .filter((value) => !isRemovedSchemaType(value));
        return `Unknown type ${JSON.stringify(issue.input)}. Allowed: ${allowed.join(", ")}.${typeof issue.input === "string" ? suggestKey(issue.input, allowed) : ""}${meansNull(issue.input) ? NULL_HINT : ""}`;
      }
    }
    return undefined;
  }) satisfies z.core.$ZodErrorMap,
};
