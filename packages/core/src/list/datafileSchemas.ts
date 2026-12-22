import type { SchemasSize } from "../datasource/schemaSizes";

/** How many of the largest schemas a command names. */
const LARGEST = 5;

/**
 * The largest schemas across datafiles, compressed, each named once with the
 * most it takes in any of them, since an environment can deliver its own rules.
 */
export function getLargestSchemas(
  datafiles: SchemasSize[],
  count = LARGEST,
): { key: string; gzipSize: number }[] {
  const sizes = new Map<string, number>();
  for (const { byKey } of datafiles) {
    for (const { key, gzipSize } of byKey) sizes.set(key, Math.max(gzipSize, sizes.get(key) || 0));
  }
  return Array.from(sizes, ([key, gzipSize]) => ({ key, gzipSize }))
    .sort((a, b) => b.gzipSize - a.gzipSize || a.key.localeCompare(b.key))
    .slice(0, count);
}
