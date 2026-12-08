/**
 * The operator that says the same with a comparison's two sides swapped, so what `valueFrom`
 * reads can be listed first. Operators with no swapped form, such as startsWith, are left out.
 */
export const SWAPPED_OPERATORS: Record<string, string> = {
  equals: "equals",
  notEquals: "notEquals",
  greaterThan: "lessThan",
  lessThan: "greaterThan",
  greaterThanOrEquals: "lessThanOrEquals",
  lessThanOrEquals: "greaterThanOrEquals",
  before: "after",
  after: "before",
  semverEquals: "semverEquals",
  semverNotEquals: "semverNotEquals",
  semverGreaterThan: "semverLessThan",
  semverLessThan: "semverGreaterThan",
  semverGreaterThanOrEquals: "semverLessThanOrEquals",
  semverLessThanOrEquals: "semverGreaterThanOrEquals",
  in: "includes",
  includes: "in",
  notIn: "notIncludes",
  notIncludes: "notIn",
  includesAny: "includesAny",
  notIncludesAny: "notIncludesAny",
};

/** What the left side of a comparison reads, in `valueFrom`'s shape. */
export function leftRead(leaf: Record<string, unknown>): Record<string, unknown> {
  const read: Record<string, unknown> = {};
  for (const key of ["attribute", "feature", "variable", "path", "input"])
    if (leaf[key] !== undefined) read[key] = leaf[key];
  return read;
}

/**
 * A comparison written from its other side, for showing it beside what `valueFrom` reads:
 * that read on the left, the left side in `valueFrom`, and the swapped operator. Undefined when
 * the operator has no swapped form. Only for reading: the safe rule for a missing side makes a
 * swapped negative operator answer differently when one side is missing.
 */
export function swapSides(leaf: Record<string, unknown>): Record<string, unknown> | undefined {
  const from = leaf.valueFrom;
  const operator = typeof leaf.operator === "string" ? SWAPPED_OPERATORS[leaf.operator] : undefined;
  if (!from || typeof from !== "object" || !operator) return undefined;
  return { ...(from as Record<string, unknown>), operator, valueFrom: leftRead(leaf) };
}
