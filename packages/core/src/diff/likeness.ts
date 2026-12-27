import { isDeepStrictEqual } from "node:util";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** A number, or a yes or no, is the same in many that have nothing to do with one another */
const weigh = (value: unknown) =>
  typeof value === "number" || typeof value === "boolean" ? 0.5 : 1;

/** How much of two values is the same, from nothing to 1, whatever `key` they have */
export function getLikeness(one: unknown, other: unknown): number {
  if (isDeepStrictEqual(one, other)) return 1;
  if (Array.isArray(one) && Array.isArray(other)) {
    const left = [...other];
    const shared = one.filter((item) => {
      const at = left.findIndex((each) => isDeepStrictEqual(each, item));
      if (at !== -1) left.splice(at, 1);
      return at !== -1;
    });
    return shared.length / Math.max(one.length, other.length);
  }
  if (!isRecord(one) || !isRecord(other)) return 0;
  let [shared, all] = [0, 0];
  for (const name of new Set([...Object.keys(one), ...Object.keys(other)])) {
    if (name === "key") continue;
    const weight = weigh(one[name] ?? other[name]);
    all += weight;
    if (name in one && name in other) shared += weight * getLikeness(one[name], other[name]);
  }
  return all === 0 ? 0 : shared / all;
}

/** With no more than this in common they are two different ones */
const ALIKE = 0.5;
/** Comparing each that is gone with each that is new is only worth it for a few of them */
const MOST_COMPARED = 50;

/**
 * Which of those that are gone from a list goes on as one that is new in it, as both a rename and a
 * change were made to it. Those that have the most in common go first, and of several that have as
 * much the ones that are closest.
 */
export function pairAlike(
  before: unknown[],
  after: unknown[],
  gone: number[],
  come: number[],
): Map<number, number> {
  const pairs = new Map<number, number>();
  if (Math.max(gone.length, come.length) > MOST_COMPARED) return pairs;
  const found = gone
    .flatMap((from) =>
      come.map((to) => ({ from, to, likeness: getLikeness(before[from], after[to]) })),
    )
    .filter(({ likeness }) => likeness > ALIKE)
    .sort(
      (one, other) =>
        other.likeness - one.likeness ||
        Math.abs(one.from - one.to) - Math.abs(other.from - other.to),
    );
  const taken = new Set<number>();
  for (const { from, to } of found) {
    if (pairs.has(from) || taken.has(to)) continue;
    pairs.set(from, to);
    taken.add(to);
  }
  return pairs;
}
