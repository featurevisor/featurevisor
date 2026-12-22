import type { z } from "zod";

type Path = (string | number)[];

/** YAML's merge key, which YAML 1.2 does not have, so a parser reads it as a key of that name. */
export const MERGE_KEY = "<<";

export const MERGE_KEY_MESSAGE =
  "`<<` is a YAML merge key, and Featurevisor reads YAML 1.2, where it is a key named `<<` that merges nothing. Write out each key the value needs.";

/**
 * Where a definition or a spec holds a key `<<`, at any depth, in the order a
 * reader meets them. Each path ends at the key itself.
 */
export function findMergeKeys(value: unknown, path: Path = []): Path[] {
  if (Array.isArray(value))
    return value.flatMap((item, index) => findMergeKeys(item, [...path, index]));
  if (!value || typeof value !== "object") return [];
  const found: Path[] = [];
  for (const [key, child] of Object.entries(value)) {
    if (key === MERGE_KEY) found.push([...path, key]);
    found.push(...findMergeKeys(child, [...path, key]));
  }
  return found;
}

/** Whether a Zod issue says only that an object takes no key `<<`, which `findMergeKeys` reports in its own words. */
export function isMergeKeyIssue(issue: z.core.$ZodIssue): boolean {
  return (
    issue.code === "unrecognized_keys" &&
    issue.keys.length > 0 &&
    issue.keys.every((key) => key === MERGE_KEY)
  );
}
