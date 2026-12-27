/**
 * Plain text for authored operands, shared by requirement summaries and test checks.
 * These summaries explain authoring semantics, so nothing may be lost or made ambiguous.
 */

const plainPathPart = /^[A-Za-z_$][\w$-]*$/;

/**
 * Paths read the way the SDK resolves them. A string path splits on dots and turns whole
 * number parts into indexes. In an array path every string is a literal key, so `["a.b", 0]`
 * shows as `["a.b"][0]`, never as `a.b.0`.
 */
export function formatPath(path: unknown): string {
  if (path === undefined || path === null || path === "") return "";
  const parts: unknown[] =
    typeof path === "string"
      ? path.split(".").map((part) => (/^(0|[1-9]\d*)$/.test(part) ? Number(part) : part))
      : Array.isArray(path)
        ? path
        : [path];
  return parts
    .map((part) =>
      typeof part === "number"
        ? `[${part}]`
        : typeof part === "string" && plainPathPart.test(part)
          ? `.${part}`
          : `[${JSON.stringify(String(part))}]`,
    )
    .join("");
}

// An index is at most nine digits, as `@featurevisor/schemas` reads one, and a longer number is a key.
const FIELD_INDEX = /^(0|[1-9][0-9]{0,8})$/;

/**
 * A schema field path as forms name their inputs and `@featurevisor/schemas`
 * writes it, such as `guests.0.name`: indexes and keys by dots, and a key a
 * path would read otherwise, with a dot, a bracket or nothing in it, `*`, or
 * digits that read as an index, quoted in brackets, `labels["member.joined"]`.
 */
export function formatFieldPath(path: ReadonlyArray<unknown>): string {
  let text = "";
  for (const part of path) {
    if (typeof part === "number") {
      text = text === "" ? String(part) : `${text}.${part}`;
      continue;
    }
    const key = String(part);
    const readsAsKey = key !== "" && key !== "*" && !FIELD_INDEX.test(key) && !/[.[\]]/.test(key);
    if (!readsAsKey) text += `[${JSON.stringify(key)}]`;
    else text = text === "" ? key : `${text}.${key}`;
  }
  return text;
}

/** The names and indexes that such a path is of */
export function readFieldPath(text: string): Array<string | number> {
  const parts = text.match(/\["(?:[^"\\]|\\.)*"\]|[^.[\]]+/g) || [];
  return parts.map((part) => {
    if (part.startsWith("[")) return JSON.parse(part.slice(1, -1)) as string;
    return FIELD_INDEX.test(part) ? Number(part) : part;
  });
}

/** Strings stay quoted so "" and "3" remain distinguishable from nothing and 3. */
export function formatOperand(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(formatOperand).join(", ")}]`;
  if (value === undefined) return "undefined";
  return JSON.stringify(value);
}

/** Human readable labels for array list comparisons. Other operator labels stay unchanged. */
export function formatComparisonOperator(operator: string): string {
  if (operator === "includesAny") return "includes any of";
  if (operator === "notIncludesAny") return "includes none of";
  return operator;
}

/** Operator, operand and regex flags, as in `equals ""` or `matches "^a" (flags i)`. */
export function formatComparison(comparison: {
  operator?: unknown;
  value?: unknown;
  hasValue?: boolean;
  regexFlags?: unknown;
}): string {
  return [
    typeof comparison.operator === "string"
      ? formatComparisonOperator(comparison.operator)
      : undefined,
    comparison.hasValue ? formatOperand(comparison.value) : undefined,
    typeof comparison.regexFlags === "string" && comparison.regexFlags
      ? `(flags ${comparison.regexFlags})`
      : undefined,
  ]
    .filter(Boolean)
    .join(" ");
}

export const DECODED_JSON_DESCRIPTION =
  "The alias receives the evaluated, decoded JSON value, which may be an object, array, scalar or null.";

export function formatVariableType(type: string | undefined, isComposed?: boolean) {
  if (type === "oneOf") return "one of";
  return type === "json" && isComposed ? "json, decoded" : type;
}
