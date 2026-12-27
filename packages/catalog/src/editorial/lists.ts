import { pairItems } from "./merge";
import { getAt, identityOf, isRenamed, nameOf, type Path } from "./values";

/** An item that a list no longer has */
export interface Gone {
  /** Its place in the file */
  from: number;
  /** The place it had among those that are left, which is the length of the list for the last */
  before: number;
  name?: string;
}

type Changes = ReturnType<typeof compare>;

/** Every row of a list asks the same, so it is worked out once for as long as the list is that */
const compared = new WeakMap<unknown[], { file: unknown[]; list?: string; changes: Changes }>();

/**
 * What became of a list since its file, beside what is new in it: which items are gone, and which
 * stand elsewhere, by where they are now and where the file has them.
 */
export function compareLists(file: unknown[], now: unknown[], list?: string): Changes {
  const last = compared.get(now);
  if (last?.file === file && last.list === list) return last.changes;
  const changes = compare(file, now, list);
  compared.set(now, { file, list, changes });
  return changes;
}

function compare(file: unknown[], now: unknown[], list?: string) {
  const pairs = pairSelves(file, now, list);

  const kept = pairs.flatMap((position, from) =>
    position === undefined ? [] : [{ position, from }],
  );
  const isSteady = findSteady(kept.map(({ position }) => position));
  const moved = new Map(
    kept.filter((_, index) => !isSteady[index]).map(({ position, from }) => [position, from]),
  );
  // It stood before the next one that is still where it was, or else after the last such one. With
  // none that are, it goes after whichever was before it.
  const steady = kept.filter((_, index) => isSteady[index]);
  const gone = pairs.flatMap((position, from): Gone[] => {
    if (position !== undefined) return [];
    const next = steady.find((each) => each.from > from);
    const last = steady[steady.length - 1] ?? kept.filter((each) => each.from < from).pop();
    const before = next?.position ?? (last ? last.position + 1 : now.length);
    return [{ from, before, name: nameOf(file[from], list) }];
  });
  return { gone, moved };
}

/** The file's items in the order that the list has them in now, with those that are gone last */
export function orderLike(file: unknown[], now: unknown[], list?: string): unknown[] {
  const pairs = pairSelves(file, now, list);
  const placeOf = (index: number) => pairs[index] ?? now.length + index;
  return file
    .map((item, index) => ({ item, place: placeOf(index) }))
    .sort((left, right) => left.place - right.place)
    .map(({ item }) => item);
}

const paired = new WeakMap<unknown[], { file: unknown[]; pairs: Array<number | undefined> }>();

/**
 * Where each item is now. One in the place of another is not that one, unless it says the same. An
 * assertion goes by its place even so, as what it says it is can be written anew like all of it.
 */
function pairSelves(file: unknown[], now: unknown[], list?: string) {
  const last = paired.get(now);
  if (last?.file === file) return last.pairs;
  const pairs = pairItems(file, now, list).map((position, index) => {
    if (position === undefined) return undefined;
    const [was, is] = [file[index], now[position]];
    const isOther = identityOf(was, list) !== identityOf(is, list);
    const isInPlace = position === index && file.length === now.length;
    return isOther && !isRenamed(was, is, list, isInPlace) ? undefined : position;
  });
  paired.set(now, { file, pairs });
  return pairs;
}

/**
 * The value that stands in `other` where a path leads in `value`. In a list it is what the item
 * there was, wherever that is, as items may have been added, removed or moved.
 */
export function getCounterpart(value: unknown, other: unknown, path: Path): unknown {
  let current = value;
  let counterpart = other;
  for (const [index, part] of path.entries()) {
    if (Array.isArray(current) && Array.isArray(counterpart)) {
      const position = Number(part);
      const { length } = current;
      const pairs = pairSelves(counterpart, current, String(path[index - 1]));
      const from = pairs.indexOf(position);
      current = current[position];
      // A number that is not there any more is the one that has its place now
      const isInPlace =
        (typeof current === "number" || Array.isArray(current)) &&
        pairs.length === length &&
        pairs[position] === undefined;
      counterpart = counterpart[from === -1 && isInPlace ? position : from];
    } else {
      current = getAt(current, [part]);
      counterpart = getAt(counterpart, [part]);
    }
  }
  return counterpart;
}

/**
 * Which numbers stay where they are, whichever way the others are put back in order. Of two that
 * swapped places neither does, as nothing says which of them it was that moved.
 */
function findSteady(numbers: number[]): boolean[] {
  /** The most numbers in order that end with each, or with the list reversed, that begin with it */
  const count = (list: number[], isBefore: (left: number, right: number) => boolean) => {
    const counts: number[] = [];
    list.forEach((number, index) => {
      const before = counts.filter((_, other) => isBefore(list[other], number));
      counts[index] = 1 + Math.max(0, ...before);
    });
    return counts;
  };
  const ending = count(numbers, (left, right) => left < right);
  const beginning = count([...numbers].reverse(), (left, right) => left > right).reverse();
  const most = Math.max(0, ...ending);
  const canStay = numbers.map((_, index) => ending[index] + beginning[index] - 1 === most);
  return numbers.map(
    (_, index) =>
      canStay[index] &&
      !numbers.some(
        (_, other) => other !== index && canStay[other] && ending[other] === ending[index],
      ),
  );
}
