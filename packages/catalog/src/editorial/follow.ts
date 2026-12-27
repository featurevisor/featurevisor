import { findItem, readSelector } from "../components/mutationPath";
import { isPlain } from "../components/valueShape";
import { reshapeSet } from "./reshape";
import { equal, getAt, has, isObject, type Path, type Value } from "./values";

/**
 * Overrides find a part of a value by its name, such as `nl.price`, or by what an item says of
 * itself, such as `[key=invoice].fee`. When the value calls it something else, they have to as
 * well, or they do nothing from then on and nobody is told.
 *
 * `[0]` is left as it is, whatever is first by then, since that is what it says.
 */

/** The way to a part of a value, by the names that it has now */
type Follow = (way: string[]) => string[];

/** Where a feature sets its variables */
const SETS = ["variations", "rules", "force", "overrides"];

/** A file as it was just changed, with what changes a value going where it went before */
export function followNames(before: Value, after: Value): Value {
  // Whatever changed them as well has seen to it itself
  if (SETS.some((name) => before[name] !== after[name])) return after;
  let next = after;
  for (const at of listVariables(after)) {
    const follow = getFollow(...pairOf(before, after, [...at, "defaultValue"]));
    if (!follow) continue;
    next = reshapeSet(next, at, ({ at: way, value }) => ({
      at: way.length > 0 ? follow(way) : way,
      value,
    }));
  }
  return next;
}

const pairOf = (before: Value, after: Value, at: Path) =>
  [getAt(before, at), getAt(after, at)] as const;

/** Where the variables of a file are, which is a variable itself or a feature with several */
const listVariables = ({ variablesSchema }: Value): Path[] =>
  isObject(variablesSchema)
    ? Object.keys(variablesSchema).map((name) => ["variablesSchema", name])
    : [[]];

/** What is called something else in a value, where that is all there is to how it changed */
function getFollow(before: unknown, after: unknown): Follow | undefined {
  if (before === after) return undefined;
  if (isObject(before) && isObject(after)) return followProperty(before, after);
  if (Array.isArray(before) && Array.isArray(after) && before.length === after.length) {
    return followItem(before, after);
  }
  return undefined;
}

function followProperty(before: Value, after: Value): Follow | undefined {
  const gone = Object.keys(before).filter((key) => !has(after, key));
  const added = Object.keys(after).filter((key) => !has(before, key));
  if (gone.length === 1 && added.length === 1 && equal(before[gone[0]], after[added[0]])) {
    return ([first, ...rest]) => [first === gone[0] ? added[0] : first, ...rest];
  }
  const changed = Object.keys(after).filter((key) => !equal(before[key], after[key]));
  if (gone.length > 0 || changed.length !== 1) return undefined;
  const inner = getFollow(before[changed[0]], after[changed[0]]);
  return (
    inner &&
    (([first, ...rest]) => [first, ...(first === changed[0] && rest[0] ? inner(rest) : rest)])
  );
}

function followItem(before: unknown[], after: unknown[]): Follow | undefined {
  // With more than one that changed, they may as well have changed places
  const changed = after.flatMap((item, index) => (equal(item, before[index]) ? [] : [index]));
  const [index] = changed;
  const item = after[index];
  if (changed.length !== 1 || !isObject(item)) return undefined;
  const inner = getFollow(before[index], item);

  return ([first, ...rest]) => {
    const selector = readSelector(first);
    const isIt = selector ? findItem(before, selector) === index : first === `[${index}]`;
    if (!isIt) return [first, ...rest];
    const name = selector && [selector[0], String(item[selector[0]])];
    const isFound = name && isPlain(item[name[0]]) && findItem(after, [name[0], name[1]]) === index;
    return [
      // A bracket has no way to be written in one
      isFound && !name[1].includes("]") ? `[${name.join("=")}]` : first,
      ...(inner && rest[0] ? inner(rest) : rest),
    ];
  };
}
