import { isOrdered as areOrdered } from "../components/changes";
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
  /** Both stay, as each was added to the same place, and it is to be said which of them goes first */
  isOrder?: boolean;
}

/** Lists of which the first that matches counts, or whose items are done one after another */
const IN_TURN = ["rules", "force", "overrides", "variableOverrides", "mutations"];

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
    /** The property of the object that this is in, as rules can be by environment */
    holder?: string,
  ): unknown {
    if (equal(mine, base, name)) return theirs;
    if (equal(theirs, base, name) || equal(mine, theirs, name)) return mine;
    if (isObject(mine) && isObject(theirs)) {
      return visitObject(isObject(base) ? base : {}, mine, theirs, path, name);
    }
    if (Array.isArray(mine) && Array.isArray(theirs)) {
      return visitList(Array.isArray(base) ? base : [], mine, theirs, path, name, holder);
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
    const all = Object.keys({ ...base, ...mine, ...theirs });
    const keys = order(
      Object.keys(base),
      Object.keys(mine),
      Object.keys(theirs),
      isOrdered(name, all) && { path, mine, theirs },
      (own, others) =>
        name !== "properties" &&
        isOrdered(name, [...own, ...others]) && {
          mine: pick(mine, own),
          theirs: pick(theirs, others),
        },
    );
    return Object.fromEntries(
      keys
        .map((key) => {
          const [was, own, other] = [base, mine, theirs].map((value) => getOwn(value, key));
          return [key, visit(was, own, other, [...path, key], key, name)] as const;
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
    holder?: string,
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
    const isInTurn = [name, holder].some((each) => each !== undefined && IN_TURN.includes(each));
    return order(ids, mineIds, theirIds, { path, mine, theirs }, (own, others) => {
      const added = [
        mine.filter((_, index) => own.includes(mineIds[index])),
        theirs.filter((_, index) => others.includes(theirIds[index])),
      ];
      const isTold = () =>
        name === "mutate" &&
        areOrdered(added.flat().flatMap((each) => (isObject(each) ? Object.keys(each) : [])));
      if (!isInTurn && !isTold()) return false;
      const [one, other] = added.map((items) => (items.length === 1 ? items[0] : items));
      return { mine: one, theirs: other };
    })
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
  function order(
    base: string[],
    mine: string[],
    theirs: string[],
    conflict: Conflict | false,
    /** What both added to one place, where it makes a difference which of it goes first */
    findAdded: (mine: string[], theirs: string[]) => Pick<Conflict, "mine" | "theirs"> | false,
  ) {
    const movedMine = isMoved(base, mine);
    let [first, second] = movedMine ? [mine, theirs] : [theirs, mine];
    if (conflict && movedMine && isMoved(base, theirs) && isMoved(mine, theirs)) {
      conflicts.push(conflict);
      if (prefer === "theirs") [first, second] = [theirs, mine];
    }
    const others = listAdded(base, theirs, mine);
    for (const [place, own] of listAdded(base, mine, theirs)) {
      const added = conflict && others.has(place) && findAdded(own, others.get(place)!);
      if (added) conflicts.push({ path: conflict.path, ...added, isOrder: true });
    }
    return weave(first, second, first === (prefer === "mine" ? mine : theirs));
  }

  return { value: visit(base, mine, theirs, []), conflicts };
}

/** Whether what both have is in another order in one than in the other */
function isMoved(from: string[], to: string[]) {
  const kept = to.filter((id) => from.includes(id));
  return from.filter((id) => to.includes(id)).some((id, index) => kept[index] !== id);
}

/** What only one side has and is new, by the last one before it that both have */
function listAdded(base: string[], ids: string[], others: string[]) {
  const added = new Map<string | undefined, string[]>();
  let place: string | undefined;
  for (const id of ids) {
    if (others.includes(id)) place = id;
    else if (!base.includes(id)) added.set(place, [...(added.get(place) ?? []), id]);
  }
  return added;
}

const pick = (value: Value, keys: string[]) =>
  Object.fromEntries(keys.map((key) => [key, value[key]]));

/**
 * The first, with what only the second has put after what it follows there. Where only the first has
 * something in the same place it goes before that, or after it.
 */
function weave(first: string[], second: string[], isAfter: boolean) {
  const result = [...first];
  second.forEach((id, index) => {
    if (result.includes(id)) return;
    let at = result.indexOf(second[index - 1]) + 1;
    while (isAfter && at < result.length && !second.includes(result[at])) at++;
    result.splice(at, 0, id);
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
  const names = namesOf(from, list);
  const others = namesOf(to, list);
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
function namesOf(items: unknown[], list?: string) {
  const names = items.map((item) => identityOf(item, list));
  return names.every((name) => name !== undefined) && new Set(names).size === names.length
    ? names
    : undefined;
}
