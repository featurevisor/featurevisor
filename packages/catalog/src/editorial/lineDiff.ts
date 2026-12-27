import { pairSame } from "./merge";

/** Lines that are not as the file has them: some new, some gone, or some in place of others */
export interface LineChange {
  /** The first line it is about, or that what is gone was before, from 0 */
  at: number;
  lines: string[];
  /** The same in the file */
  wasAt: number;
  was: string[];
}

export function diffLines(file: string, now: string): LineChange[] {
  if (file === now) return [];
  const before = file.split("\n");
  const after = now.split("\n");
  const pairs = pairSame(before, after);
  const changes: LineChange[] = [];
  let at = 0;
  let wasAt = 0;
  // One more, which ends with both
  for (let index = 0; index <= before.length; index++) {
    const position = index === before.length ? after.length : pairs[index];
    if (position === undefined) continue;
    if (position > at || index > wasAt) {
      changes.push(
        settle(
          { at, lines: after.slice(at, position), wasAt, was: before.slice(wasAt, index) },
          after,
          before,
        ),
      );
    }
    at = position + 1;
    wasAt = index + 1;
  }
  return changes;
}

const depthOf = (line: string) => (line.trim() ? /^ */.exec(line)![0].length : Infinity);

/**
 * Where lines that are alike follow each other, any of them can be the new ones. They are told
 * from the one that is furthest out, where a rule or a variable of its own begins.
 */
function settle(change: LineChange, after: string[], before: string[]): LineChange {
  const { lines, was } = change;
  if (lines.length > 0 && was.length > 0) return change;
  const isAdded = lines.length > 0;
  const all = isAdded ? after : before;
  const start = isAdded ? change.at : change.wasAt;
  const { length } = isAdded ? lines : was;
  let best = start;
  for (let first = start - 1; first >= 0 && all[first] === all[first + length]; first--) {
    if (depthOf(all[first]) < depthOf(all[best])) best = first;
  }
  const by = start - best;
  const moved = all.slice(best, best + length);
  return {
    at: change.at - by,
    wasAt: change.wasAt - by,
    lines: isAdded ? moved : [],
    was: isAdded ? [] : moved,
  };
}

/** The text with what the file has in place of one change, and where that is */
export function putLinesBack(now: string, { at, lines, was }: LineChange) {
  const all = now.split("\n");
  const lengthOf = (some: string[]) => some.reduce((sum, line) => sum + line.length + 1, 0);
  let from = lengthOf(all.slice(0, at));
  let to = from + lengthOf(lines);
  let text = was.map((line) => `${line}\n`).join("");
  if (at + lines.length >= all.length) {
    // The last line has no break after it, so the one before it goes along
    from = Math.max(0, from - 1);
    to = now.length;
    text = (at > 0 && was.length > 0 ? "\n" : "") + was.join("\n");
  }
  return { from, to, text };
}
