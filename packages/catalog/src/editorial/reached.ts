import type { Read } from "./schemas";
import { equal, expandTree, isObject, type ExpressionSettings } from "./values";

/*
 * Whether an entry is ever reached. The first one that matches decides, so one that is for nobody
 * but users of another above it never does. That is only said where it is so for certain, going by
 * what conditions say of the same things, and never where it only may be.
 */

/** One way to match: what something has to be among, and all else that holds, as it is written */
interface Way {
  among: Map<string, unknown[]>;
  holds: Set<string>;
}

/** More ways than this are not looked into */
const MOST_WAYS = 64;

const idOf = (node: object) => JSON.stringify(Object.entries(node).sort());

/** What a comparison is about, without how it is compared and with what */
const subjectOf = (node: Record<string, unknown>) =>
  idOf({ ...node, operator: undefined, value: undefined });

const listOf = (node: unknown) => (Array.isArray(node) ? node : [node]);

/** Conditions with what each segment stands for in place of its name, as far as those are read */
function resolve(node: unknown, read: Read, settings: ExpressionSettings, depth = 0): unknown {
  const tree = depth === 0 || typeof node === "string" ? expandTree(node, settings) : node;
  const within = (each: unknown) => resolve(each, read, settings, depth + 1);
  if (typeof tree === "string") {
    if (tree === "*") return tree;
    const conditions = depth < 20 ? read("segment", tree)?.conditions : undefined;
    return conditions === undefined ? { segment: tree } : within(conditions);
  }
  if (Array.isArray(tree)) return { and: tree.map(within) };
  if (!isObject(tree)) return tree;
  for (const operator of ["and", "or", "not"]) {
    if (operator in tree) return { [operator]: listOf(tree[operator]).map(within) };
  }
  return tree;
}

/** Every way there is to match, or undefined where there are too many of them */
function listWays(node: unknown): Way[] | undefined {
  if (node === "*") return [{ among: new Map(), holds: new Set() }];
  if (!isObject(node)) return undefined;
  if (Array.isArray(node.and)) {
    return node.and.reduce<Way[] | undefined>(
      (ways, each) => {
        const others = listWays(each);
        if (!ways || !others || ways.length * others.length > MOST_WAYS) return undefined;
        return ways.flatMap((way) => others.flatMap((other) => join(way, other) ?? []));
      },
      [{ among: new Map(), holds: new Set() }],
    );
  }
  if (Array.isArray(node.or)) {
    const all = node.or.map(listWays);
    const ways = all.flatMap((each) => each ?? []);
    return all.includes(undefined) || ways.length > MOST_WAYS ? undefined : ways;
  }
  const { operator, value } = node;
  const holds = new Set([idOf(node)]);
  const among = (values: unknown[]) => ({ among: new Map([[subjectOf(node), values]]), holds });
  if (operator === "equals") return [among([value])];
  if (operator !== "in" || !Array.isArray(value)) return [{ among: new Map(), holds }];
  // Each of them by itself, as one may be taken here and another there
  return value.length > MOST_WAYS ? [among(value)] : value.map((each) => among([each]));
}

/** Both at once, or undefined where they rule each other out */
function join(one: Way, other: Way): Way | undefined {
  const among = new Map(one.among);
  for (const [subject, values] of other.among) {
    const had = among.get(subject);
    const left = had ? values.filter((value) => had.some((each) => equal(each, value))) : values;
    if (left.length === 0) return undefined;
    among.set(subject, left);
  }
  return { among, holds: new Set([...one.holds, ...other.holds]) };
}

const COMPARE: Record<string, (value: unknown, operand: unknown) => boolean> = {
  equals: (value, operand) => equal(value, operand),
  notEquals: (value, operand) => !equal(value, operand),
  in: (value, operand) => listOf(operand).some((each) => equal(value, each)),
  notIn: (value, operand) => !listOf(operand).some((each) => equal(value, each)),
};

/** Whether conditions hold for whoever matches in this way, or undefined where it depends */
function holdsFor(node: unknown, way: Way): boolean | undefined {
  if (node === "*") return true;
  if (!isObject(node)) return undefined;
  if (way.holds.has(idOf(node))) return true;
  const all = (nodes: unknown[]) => {
    const each = nodes.map((child) => holdsFor(child, way));
    return each.includes(false) ? false : each.includes(undefined) ? undefined : true;
  };
  if (Array.isArray(node.and)) return all(node.and);
  if (Array.isArray(node.or)) {
    const each = node.or.map((child) => holdsFor(child, way));
    return each.includes(true) ? true : each.includes(undefined) ? undefined : false;
  }
  if (Array.isArray(node.not)) {
    const held = all(node.not);
    return held === undefined ? undefined : !held;
  }
  const values = way.among.get(subjectOf(node));
  const compare = COMPARE[String(node.operator)];
  if (!values || !compare) return undefined;
  const each = values.map((value) => compare(value, node.value));
  return each.every(Boolean) ? true : each.some(Boolean) ? undefined : false;
}

/** Says of each entry which is the first one above it that is for all of its users, if any */
function createFindTaker(items: unknown[], read: Read, settings: ExpressionSettings) {
  const resolved = items.map((item) =>
    isObject(item) && item.conditions !== undefined && item.conditions !== ""
      ? resolve(item.conditions, read, settings)
      : undefined,
  );
  return (index: number): number | undefined => {
    const own = resolved[index];
    const ways = own === undefined ? undefined : listWays(own);
    if (!ways || ways.length === 0) return undefined;
    const taker = resolved.slice(0, index).findIndex(
      (conditions, at) =>
        conditions !== undefined &&
        // One that goes on after it decided leaves the rest to those below it
        (items[at] as { continue?: unknown }).continue !== true &&
        ways.every((way) => holdsFor(conditions, way) === true),
    );
    return taker === -1 ? undefined : taker;
  };
}

/** The places of entries that are never reached, by the place of the one that takes their users */
export type Unreached = Map<number, number[]>;

/** Each row of a list asks for the same, which is only worked out once for as long as it holds */
const found = new WeakMap<
  unknown[],
  { before: unknown; segments: Map<string, unknown>; unreached: Unreached }
>();

/** What is never reached in a list, other than what was so already in the file */
export function findUnreached(
  items: unknown[],
  before: unknown,
  read: Read,
  settings: ExpressionSettings,
): Unreached {
  const known = found.get(items);
  // Asked for again by whoever this is for, so that it hears of what becomes of them
  const isSame = ([key, value]: [string, unknown]) => read("segment", key) === value;
  if (known && known.before === before && [...known.segments].every(isSame)) return known.unreached;

  const segments = new Map<string, unknown>();
  const reading = ((kind: "segment", key: string) => {
    const value = read(kind, key);
    segments.set(key, value);
    return value;
  }) as Read;
  const unreached: Unreached = new Map();
  const findTaker = createFindTaker(items, reading, settings);
  const were = new Map<string, number>();
  if (Array.isArray(before)) before.forEach((item, at) => were.set(JSON.stringify(item), at));
  let findTakerBefore: ReturnType<typeof createFindTaker> | undefined;
  items.forEach((item, index) => {
    const taker = findTaker(index);
    if (taker === undefined) return;
    const was = were.get(JSON.stringify(item));
    if (was !== undefined) {
      findTakerBefore ??= createFindTaker(before as unknown[], reading, settings);
      if (findTakerBefore(was) !== undefined) return;
    }
    unreached.set(taker, [...(unreached.get(taker) ?? []), index]);
  });
  found.set(items, { before, segments, unreached });
  return unreached;
}
