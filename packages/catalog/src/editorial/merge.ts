import {
  equal,
  getOwn,
  identityOf,
  isObject,
  isOrdered,
  nameOf,
  withoutName,
  type Value,
} from "./values";

/** Whose word counts where both changed the same place */
export type Side = "mine" | "theirs";

/** A place that both changed, by the names on the way there, with nothing where either took it out */
export interface Conflict {
  path: string[];
  /** Of a file that was typed as text, the line of the file that they are from, counted from 1 */
  line?: number;
  mine: unknown;
  theirs: unknown;
}

/**
 * The value with what was changed on both sides since `base`, as Git merges a file, but by what a
 * definition is made of rather than by its lines. Where both changed the same into something else,
 * it is as `prefer` says, and `conflicts` has it.
 */
export function merge(base: unknown, mine: unknown, theirs: unknown, prefer: Side = "mine") {
  const conflicts: Conflict[] = [];

  /** `undefined` stands for what is not there, as it was not added yet or was taken out */
  function visit(
    base: unknown,
    mine: unknown,
    theirs: unknown,
    path: string[],
    name?: string,
  ): unknown {
    if (equal(mine, base, name)) return theirs;
    if (equal(theirs, base, name) || equal(mine, theirs, name)) return mine;
    if (isObject(mine) && isObject(theirs)) {
      return visitObject(isObject(base) ? base : {}, mine, theirs, path, name);
    }
    if (Array.isArray(mine) && Array.isArray(theirs)) {
      return visitList(Array.isArray(base) ? base : [], mine, theirs, path, name);
    }
    conflicts.push({ path, mine, theirs });
    return prefer === "mine" ? mine : theirs;
  }

  function visitObject(
    base: Value,
    mine: Value,
    theirs: Value,
    path: string[],
    name?: string,
  ): Value {
    const keys = order(
      Object.keys(base),
      Object.keys(mine),
      Object.keys(theirs),
      isOrdered(name) && { path, mine, theirs },
    );
    return Object.fromEntries(
      keys
        .map((key) => {
          const [was, own, other] = [base, mine, theirs].map((value) => getOwn(value, key));
          return [key, visit(was, own, other, [...path, key], key)] as const;
        })
        .filter(([, value]) => value !== undefined),
    );
  }

  function visitList(
    base: unknown[],
    mine: unknown[],
    theirs: unknown[],
    path: string[],
    name?: string,
  ) {
    // Every item gets an id that it has on each side, whatever it became there
    const ids = base.map((_, index) => `base ${index}`);
    const mineIds = nameItems(base, mine, ids, "mine", name);
    const theirIds = nameItems(base, theirs, ids, "theirs", name);
    mine.forEach((item, index) => {
      if (!mineIds[index].startsWith("mine")) return;
      // Added on both sides, which is the same one when it is called or says the same
      const other = theirs.findIndex(
        (candidate, position) =>
          theirIds[position].startsWith("theirs") &&
          !mineIds.includes(theirIds[position]) &&
          (equal(candidate, item) ||
            (isObject(item) &&
              nameOf(item, name) !== undefined &&
              nameOf(candidate, name) === nameOf(item, name))),
      );
      if (other !== -1) mineIds[index] = theirIds[other];
    });
    return order(ids, mineIds, theirIds, { path, mine, theirs })
      .map((id) => {
        const was = base[ids.indexOf(id)];
        const own = mine[mineIds.indexOf(id)];
        const other = theirs[theirIds.indexOf(id)];
        const itsName = nameOf(own ?? other, name);
        return visit(was, own, other, itsName === undefined ? path : [...path, itsName]);
      })
      .filter((item) => item !== undefined);
  }

  /** What there is on either side, in the order of whoever changed it, where that matters */
  function order(base: string[], mine: string[], theirs: string[], conflict: Conflict | false) {
    const movedMine = isMoved(base, mine);
    const [first, second] = movedMine ? [mine, theirs] : [theirs, mine];
    if (conflict && movedMine && isMoved(base, theirs) && isMoved(mine, theirs)) {
      conflicts.push(conflict);
      if (prefer === "theirs") return weave(theirs, mine);
    }
    return weave(first, second);
  }

  return { value: visit(base, mine, theirs, []), conflicts };
}

/** Whether what both have is in another order in one than in the other */
function isMoved(from: string[], to: string[]) {
  const kept = to.filter((id) => from.includes(id));
  return from.filter((id) => to.includes(id)).some((id, index) => kept[index] !== id);
}

/** The first, with what only the second has put after what it follows there */
function weave(first: string[], second: string[]) {
  const result = [...first];
  second.forEach((id, index) => {
    if (!result.includes(id)) result.splice(result.indexOf(second[index - 1]) + 1, 0, id);
  });
  return result;
}

/** The ids of a side's items: that of the one in `base` it was, or one of its own when it is new */
function nameItems(
  base: unknown[],
  items: unknown[],
  ids: string[],
  side: Side,
  list: string | undefined,
) {
  const result = items.map((_, index) => `${side} ${index}`);
  pairItems(base, items, list).forEach((position, index) => {
    if (position !== undefined) result[position] = ids[index];
  });
  return result;
}

/** Where each item of a list went in another version of it, by its name or by what it says */
export function pairItems(
  from: unknown[],
  to: unknown[],
  list?: string,
): Array<number | undefined> {
  const pairs: Array<number | undefined> = from.map(() => undefined);
  const isFree = (position: number) => !pairs.includes(position);
  const names = getNames(from, list);
  const others = getNames(to, list);
  if (names && others) {
    names.forEach((name, index) => {
      const position = others.indexOf(name);
      if (position !== -1) pairs[index] = position;
    });
  } else {
    pairSame(from, to).forEach((position, index) => (pairs[index] = position));
  }
  // What is left between two that were found again: one that says it is the same, or that has the
  // place of one that is not there any more. A plain value is only itself, whoever takes its place.
  const open = from.map((_, index) => index).filter((index) => pairs[index] === undefined);
  const rest = to.map((_, position) => position).filter(isFree);
  const claim = (isOne: (index: number, position: number) => boolean) => {
    for (const index of open) {
      if (pairs[index] !== undefined || !isObject(from[index])) continue;
      const found = rest.find(
        (position) => isFree(position) && isObject(to[position]) && isOne(index, position),
      );
      if (found !== undefined) pairs[index] = found;
    }
  };
  // Several can go by one name, such as assertions of the same words, and then it says little
  claim((index, position) => equal(from[index], to[position]));
  claim(
    (index, position) =>
      nameOf(from[index], list) !== undefined &&
      nameOf(from[index], list) === nameOf(to[position], list),
  );
  claim((index, position) => equal(withoutName(from[index]), withoutName(to[position])));
  // One without a name that was changed is the one that is most like it, wherever it is by now.
  // One that is more like another than that one is a copy of the other, which was changed as well.
  const isNameless = (item: unknown) => isObject(item) && identityOf(item, list) === undefined;
  const likenesses = rest
    .filter((position) => isFree(position) && isNameless(to[position]))
    .flatMap((position) => {
      const all = from.map((item) => (isNameless(item) ? getLikeness(item, to[position]) : 0));
      const most = Math.max(...all);
      return open
        .filter((index) => pairs[index] === undefined && isNameless(from[index]))
        .map((index) => ({ index, position, likeness: all[index], isCopy: all[index] < most }));
    });
  // Of those that are as much alike it is the one that stayed where it was
  const getDistance = ({ index, position }: { index: number; position: number }) =>
    Math.abs(index - position);
  likenesses
    .filter(({ likeness, isCopy }) => likeness >= 0.5 && !isCopy)
    .sort((one, other) => other.likeness - one.likeness || getDistance(one) - getDistance(other))
    .forEach(({ index, position }) => {
      if (pairs[index] === undefined && isFree(position)) pairs[index] = position;
    });
  const isCopy = (at: number) =>
    likenesses.some((each) => each.index === at && each.position === at && each.isCopy);
  if (from.length === to.length) claim((index, position) => index === position && !isCopy(index));
  return pairs;
}

/** How much of what either says both of them say, from nothing at 0 to all of it at 1 */
function getLikeness(one: unknown, other: unknown): number {
  const [ones, others] = [listFacts(one), listFacts(other)];
  const shared = ones.filter((fact) => others.includes(fact)).length;
  return (2 * shared) / Math.max(1, ones.length + others.length);
}

/** Each plain value of something, with where in it that is */
function listFacts(value: unknown, at = ""): string[] {
  if (typeof value !== "object" || value === null) return [`${at} ${JSON.stringify(value)}`];
  return Object.entries(value).flatMap(([key, each]) => listFacts(each, `${at}/${key}`));
}

/** Items that say the same in both, as many as there are in one order */
export function pairSame(from: unknown[], to: unknown[]) {
  const pairs: Array<number | undefined> = from.map(() => undefined);
  let start = 0;
  while (start < from.length && start < to.length && equal(from[start], to[start])) {
    pairs[start] = start;
    start++;
  }
  let end = 0;
  while (
    end < from.length - start &&
    end < to.length - start &&
    equal(from[from.length - 1 - end], to[to.length - 1 - end])
  ) {
    pairs[from.length - 1 - end] = to.length - 1 - end;
    end++;
  }
  const rows = from.slice(start, from.length - end);
  const columns = to.slice(start, to.length - end);
  // The longest they have in common, from each place on. Files can have thousands of lines, so this
  // is as small as it can be.
  const lengths = Array.from(
    { length: rows.length + 1 },
    () => new Uint32Array(columns.length + 1),
  );
  for (let row = rows.length - 1; row >= 0; row--) {
    const [own, next] = [lengths[row], lengths[row + 1]];
    for (let column = columns.length - 1; column >= 0; column--) {
      own[column] = equal(rows[row], columns[column])
        ? next[column + 1] + 1
        : Math.max(next[column], own[column + 1]);
    }
  }
  let row = 0;
  let column = 0;
  while (row < rows.length && column < columns.length) {
    if (equal(rows[row], columns[column])) pairs[start + row++] = start + column++;
    else if (lengths[row + 1][column] >= lengths[row][column + 1]) row++;
    else column++;
  }
  return pairs;
}

/** The name of each item, when every one has a name of its own */
function getNames(items: unknown[], list?: string) {
  const names = items.map((item) => identityOf(item, list));
  return names.every((name) => name !== undefined) && new Set(names).size === names.length
    ? names
    : undefined;
}
