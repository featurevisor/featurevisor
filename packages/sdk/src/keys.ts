/** Return changed sticky keys in their original insertion order. */
export function getStickyChangeKeys(previous: object, next: object): string[] {
  const keys = Object.keys(previous);
  const seen: Record<string, 1> = Object.create(null);
  for (const key of keys) seen[key] = 1;
  for (const key of Object.keys(next)) if (!seen[key]) keys.push(key);
  return keys;
}
