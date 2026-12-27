import { pairSame, type Conflict, type Side } from "./merge";

/**
 * A text with what was changed on both sides since `base`, as Git merges a file. Where both changed
 * the same lines into something else, it is as `prefer` says, and `conflicts` has them.
 */
export function mergeLines(base: string, mine: string, theirs: string, prefer: Side = "mine") {
  const [was, own, other] = [base, mine, theirs].map((text) => text.split("\n"));
  const ownAt = pairSame(was, own);
  const otherAt = pairSame(was, other);
  const lines: string[] = [];
  const conflicts: Conflict[] = [];
  const from = { was: 0, own: 0, other: 0 };

  // Between two lines that all three have, one side at most has changed what the other has not.
  // There is one more at the end, which is where all of them end.
  for (let index = 0; index <= was.length; index++) {
    const isEnd = index === was.length;
    const [mineTo, theirsTo] = isEnd ? [own.length, other.length] : [ownAt[index], otherAt[index]];
    if (mineTo === undefined || theirsTo === undefined) continue;
    const before = was.slice(from.was, index);
    const left = own.slice(from.own, mineTo);
    const right = other.slice(from.other, theirsTo);
    if (isSame(left, before)) lines.push(...right);
    else if (isSame(right, before) || isSame(left, right)) lines.push(...left);
    else {
      const start = countSame(left, right);
      const end = countSame(left.slice(start).reverse(), right.slice(start).reverse());
      const differing = (side: string[]) => side.slice(start, side.length - end).join("\n");
      conflicts.push({
        path: [],
        line: from.other + start + 1,
        mine: differing(left),
        theirs: differing(right),
      });
      lines.push(...(prefer === "mine" ? left : right));
    }
    if (!isEnd) lines.push(was[index]);
    Object.assign(from, { was: index + 1, own: mineTo + 1, other: theirsTo + 1 });
  }
  return { text: lines.join("\n"), conflicts };
}

const isSame = (one: string[], other: string[]) =>
  one.length === other.length && one.every((line, index) => line === other[index]);

/** How many lines both begin with */
function countSame(one: string[], other: string[]) {
  const at = one.findIndex((line, index) => line !== other[index]);
  return at === -1 ? one.length : at;
}
