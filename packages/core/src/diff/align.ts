import { align } from "../rewrite/lines";

/**
 * The most cells of the longest common subsequence table one gap may take, about 16 MB. A
 * larger gap is aligned on its lines that occur once on each side instead, as patience diff
 * does, so a long value changed at both ends costs time and memory in proportion to its length.
 */
const MOST_CELLS = 4_000_000;

/**
 * For each line of `a`, its line in `b`, or -1: the longest common subsequence while it is
 * cheap to find, as `align` gives it, and anchored on unique lines when it is not. Lines in a
 * gap too large to align and with nothing unique to anchor on read as removed and added.
 */
export function alignLines(a: string[], b: string[]): number[] {
  // what fits is aligned exactly as `align` aligns it, ties included
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  if ((endA - start) * (endB - start) <= MOST_CELLS) return align(a, b);
  const matched = new Array<number>(a.length).fill(-1);
  fill(a, b, 0, a.length, 0, b.length, matched);
  return matched;
}

function fill(
  a: string[],
  b: string[],
  startA: number,
  endA: number,
  startB: number,
  endB: number,
  matched: number[],
) {
  while (startA < endA && startB < endB && a[startA] === b[startB]) {
    matched[startA] = startB;
    startA++;
    startB++;
  }
  while (endA > startA && endB > startB && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
    matched[endA] = endB;
  }
  const rows = endA - startA;
  const columns = endB - startB;
  if (!rows || !columns) return;
  if (rows * columns <= MOST_CELLS) {
    align(a.slice(startA, endA), b.slice(startB, endB)).forEach((to, from) => {
      if (to !== -1) matched[startA + from] = startB + to;
    });
    return;
  }
  let fromA = startA;
  let fromB = startB;
  for (const [x, y] of anchors(a, b, startA, endA, startB, endB)) {
    fill(a, b, fromA, x, fromB, y, matched);
    matched[x] = y;
    fromA = x + 1;
    fromB = y + 1;
  }
  if (fromA !== startA) fill(a, b, fromA, endA, fromB, endB, matched);
}

/** Lines found once on each side, the longest run of them in the same order on both */
function anchors(
  a: string[],
  b: string[],
  startA: number,
  endA: number,
  startB: number,
  endB: number,
): Array<[number, number]> {
  const counts = new Map<string, { a: number; b: number; at: number }>();
  for (let x = startA; x < endA; x++) {
    const count = counts.get(a[x]) ?? { a: 0, b: 0, at: -1 };
    count.a++;
    counts.set(a[x], count);
  }
  for (let y = startB; y < endB; y++) {
    const count = counts.get(b[y]);
    if (count) {
      count.b++;
      count.at = y;
    }
  }
  const candidates: Array<[number, number]> = [];
  for (let x = startA; x < endA; x++) {
    const count = counts.get(a[x])!;
    if (count.a === 1 && count.b === 1) candidates.push([x, count.at]);
  }
  // the longest increasing run of positions in `b`, by patience sorting
  const tails: number[] = [];
  const previous = new Array<number>(candidates.length).fill(-1);
  candidates.forEach(([, y], index) => {
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (candidates[tails[middle]][1] < y) low = middle + 1;
      else high = middle;
    }
    if (low > 0) previous[index] = tails[low - 1];
    tails[low] = index;
  });
  const run: Array<[number, number]> = [];
  for (let index = tails[tails.length - 1] ?? -1; index !== -1; index = previous[index]) {
    run.push(candidates[index]);
  }
  return run.reverse();
}
