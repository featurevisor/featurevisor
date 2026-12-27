import { applyChanges, isOrdered, type Change } from "../components/changes";
import { getIdentity, isEntries, isPlain, isSame, type Entries } from "../components/valueShape";
import { has } from "./values";

/*
 * A value can be told whole, or as what it changes of another. These go from one to the other
 * without a loss, so that whoever has the one is a press away from having the other.
 */

/** What can be written in a path, which has no way to escape its own punctuation */
const canName = (key: string) =>
  key !== "" &&
  key.trim() === key &&
  !/[.:[\]]/.test(key) &&
  !/^(__proto__|prototype|constructor)$/.test(key);
const canSelect = (value: unknown) =>
  !/[\]]|^\s|\s$|^["']/.test(String(value)) && String(value) !== "";

/** Whether another value of the kind is told by what differs. A few words are said again instead. */
export const isTold = (base: unknown) =>
  isEntries(base) || (Array.isArray(base) && base.length > 0 && !base.every(isPlain));

const join = (path: string, key: string) => (path ? `${path}.${key}` : key);

/**
 * What there is to do to a value for it to be another one, as few and as small as they come. With
 * `isByPlace` no two go to the same place, as in `variables`, where a key is only there once.
 */
export function listChanges(value: unknown, base: unknown, isByPlace = false, path = ""): Change[] {
  if (isSame(value, base)) return [];
  const whole: Change[] = [[path, value]];
  if (isEntries(value) && isEntries(base)) return ofEntries(value, base, isByPlace, path) ?? whole;
  if (Array.isArray(value) && Array.isArray(base))
    return ofList(value, base, isByPlace, path) ?? whole;
  return whole;
}

function ofEntries(
  value: Entries,
  base: Entries,
  isByPlace: boolean,
  path: string,
): Change[] | undefined {
  const [names, others] = [Object.keys(value), Object.keys(base)];
  // With nothing in common it is another value, and not that one with changes
  if (!names.some((name) => has(base, name))) return undefined;
  const changes: Change[] = [];
  for (const name of names) {
    if (has(base, name) && isSame(value[name], base[name])) continue;
    if (!canName(name)) return undefined;
    const at = join(path, name);
    changes.push(
      ...(has(base, name)
        ? listChanges(value[name], base[name], isByPlace, at)
        : [[at, value[name]] as Change]),
    );
  }
  for (const name of others.filter((each) => !has(value, each))) {
    if (!canName(name)) return undefined;
    changes.push([`${join(path, name)}:remove`, true]);
  }
  return changes;
}

function ofList(
  value: unknown[],
  base: unknown[],
  isByPlace: boolean,
  path: string,
): Change[] | undefined {
  if (value.length === 0 || base.length === 0) return undefined;
  const changes =
    base.every(isPlain) && value.every(isPlain)
      ? ofWords(value, base)
      : ofItems(value, base, isByPlace);
  // An order of its own, or the same item twice, is only told by all of it
  if (!changes || (isByPlace && isRepeated(changes))) return undefined;
  if (!isSame(applyChanges(base, changes), value)) return undefined;
  return changes.map(([where, item]) => [path + where, item]);
}

function ofWords(value: unknown[], base: unknown[]): Change[] {
  return [
    ...base.filter((item) => !value.includes(item)).map((item): Change => [":removeValue", item]),
    ...value.filter((item) => !base.includes(item)).map((item): Change => [":append", item]),
  ];
}

function ofItems(value: unknown[], base: unknown[], isByPlace: boolean): Change[] | undefined {
  const identity = getIdentity(base);
  if (!identity || getIdentity(value) !== identity) return undefined;
  const nameOf = (item: unknown) => (item as Entries)[identity];
  const find = (items: unknown[], name: unknown) => items.find((item) => nameOf(item) === name);
  if (!base.every((item) => canSelect(nameOf(item)))) return undefined;
  const select = (item: unknown) => `[${identity}=${String(nameOf(item))}]`;

  const changes: Change[] = [];
  let isTold = true;
  for (const item of base) {
    const own = find(value, nameOf(item));
    if (own === undefined) changes.push([`${select(item)}:remove`, true]);
    else changes.push(...listChanges(own, item, isByPlace, select(item)));
  }
  value.forEach((item, index) => {
    if (find(base, nameOf(item)) !== undefined) return;
    const isLast = value.slice(index).every((each) => find(base, nameOf(each)) === undefined);
    if (isLast) changes.push([":append", item]);
    else if (index === 0) changes.push([":prepend", item]);
    else {
      isTold &&= canSelect(nameOf(value[index - 1]));
      changes.push([`${select(value[index - 1])}:after`, item]);
    }
  });
  return isTold ? changes : undefined;
}

/** The changes that make one value of another, where there is a way to tell it as those */
export function asChanges(value: unknown, base: unknown, isByPlace = false): Change[] | undefined {
  if (base === undefined || value === undefined) return undefined;
  const changes = listChanges(value, base, isByPlace);
  return changes.length > 0 && changes.every(([path]) => path !== "") ? changes : undefined;
}

/** Whether a path leads to a place, or to something in it, or does something to it */
const isWithin = (path: string, place: string) =>
  place === "" || (path.startsWith(place) && /^([.:[]|$)/.test(path.slice(place.length)));

/** The one place that holds all that two values differ by, by the names that lead there */
function findDifference(value: unknown, other: unknown): string[] {
  const way: string[] = [];
  let [mine, theirs] = [value, other];
  while (isEntries(mine) && isEntries(theirs)) {
    const [left, right]: Entries[] = [mine, theirs];
    const names = Object.keys({ ...left, ...right }).filter(
      (name) => !(has(left, name) && has(right, name) && isSame(left[name], right[name])),
    );
    if (names.length !== 1) break;
    way.push(names[0]);
    [mine, theirs] = [left[names[0]], right[names[0]]];
  }
  return way;
}

const getIn = (value: unknown, way: string[]) =>
  way.reduce<unknown>((part, name) => (isEntries(part) ? part[name] : undefined), value);

/**
 * The changes that there are once what they come to is another value. Only those of the place that
 * is different now are told anew, and all others stay as they were written.
 */
export function amendChanges(
  changes: Change[],
  base: unknown,
  value: unknown,
  isByPlace = false,
): Change[] | undefined {
  const way = findDifference(value, applyChanges(base, changes));
  // One that is made around the place has what is in it say another thing
  const depth = way.findIndex((_, index) => {
    const around = way.slice(0, index + 1).join(".");
    return changes.some(([path]) => path === around);
  });
  const names = depth === -1 ? way : way.slice(0, depth + 1);
  const place = names.join(".");
  const [now, before] = [getIn(value, names), getIn(base, names)];
  const isTold = ([path]: Change) => isWithin(path, place);
  const told = changes.filter(isTold).map(([path]) => path);
  const rank = ([path]: Change) => (told.includes(path) ? told.indexOf(path) : told.length);
  let anew: Change[] =
    now === undefined
      ? before === undefined
        ? []
        : [[`${place}:remove`, true]]
      : before === undefined
        ? [[place, now]]
        : listChanges(now, before, isByPlace, place);
  // What a removal is given means nothing, and is left as its file has it
  anew = anew.map((change) =>
    change[0].endsWith(":remove")
      ? (changes.find(([path]) => path === change[0]) ?? change)
      : change,
  );
  if (!isOrdered(anew.map(([path]) => path))) {
    anew = [...anew].sort((left, right) => rank(left) - rank(right));
  }
  const first = changes.findIndex(isTold);
  const others = changes.filter((change) => !isTold(change));
  const at = first === -1 ? others.length : first;
  const amended = [...others.slice(0, at), ...anew, ...others.slice(at)];
  const isRight =
    names.every(canName) &&
    amended.length > 0 &&
    amended.every(([path]) => path !== "") &&
    !(isByPlace && isRepeated(amended)) &&
    isSame(applyChanges(base, amended), value);
  return isRight ? amended : asChanges(value, base, isByPlace);
}

const isRepeated = (changes: Change[]) =>
  new Set(changes.map(([path]) => path)).size !== changes.length;

/** As a file has them: by where they go, or one after another where two go to the same place */
export function writeChanges(changes: Change[], isList = false): unknown {
  return isList || isRepeated(changes)
    ? changes.map(([path, value]) => ({ [path]: value }))
    : Object.fromEntries(changes);
}
