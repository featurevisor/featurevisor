import { z } from "zod";
import { isRemovedSchemaType } from "./schemaFormats";
import { suggestKey } from "./suggestKey";

export { suggestKey };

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
