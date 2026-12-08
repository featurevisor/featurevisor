import { getComparisonReads } from "@featurevisor/expressions";
import type { ConditionLeaf, Conditions } from "@featurevisor/types";
import { walkConditionLeaves } from "../datasource/conditions";

/** Preserve structural references even in branches that would short circuit. */
export function conditionLeaves(value: unknown): ConditionLeaf[] {
  const leaves: ConditionLeaf[] = [];
  walkConditionLeaves(value as Conditions | undefined, (leaf) => leaves.push(leaf));
  return leaves;
}

/** Visit selector locations, never arbitrary variable values or mutation operands. */
export function definitionConditionLeaves(value: unknown): ConditionLeaf[] {
  if (Array.isArray(value)) return value.flatMap(definitionConditionLeaves);
  if (!value || typeof value !== "object") return [];
  const record = value as Record<string, unknown>;
  const result = conditionLeaves(record.conditions);
  for (const field of ["rules", "force", "variations", "variableOverrides", "overrides"]) {
    const nested = record[field];
    if (Array.isArray(nested)) result.push(...definitionConditionLeaves(nested));
    else if (nested && typeof nested === "object")
      for (const entries of Object.values(nested))
        result.push(...definitionConditionLeaves(entries));
  }
  return result;
}

/**
 * Whether conditions read a feature or a variable, on either side of a comparison, directly or
 * through the segments they name. Such conditions answer only inside an environment.
 */
export function readsFeatureOrVariable(
  conditions: unknown,
  segmentConditions: (key: string) => unknown,
  seen = new Set<string>(),
): boolean {
  return conditionLeaves(conditions).some((leaf) => {
    if (typeof leaf !== "string")
      return getComparisonReads(leaf).some(
        (read) => read.kind === "feature" || read.kind === "variable",
      );
    if (seen.has(leaf)) return false;
    seen.add(leaf);
    return readsFeatureOrVariable(segmentConditions(leaf), segmentConditions, seen);
  });
}
