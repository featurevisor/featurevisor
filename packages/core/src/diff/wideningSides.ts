import { isSchemaNode } from "../schemaNodes";
import { describeSchemaWidening, show, type Sides } from "./schemaWidening";

type Schemas = Record<string, unknown>;

/** The schemas a delivered node refers to, in what its mutations write too. */
function referencesIn(node: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(node)) for (const each of node) referencesIn(each, found);
  else if (isSchemaNode(node)) {
    const { path, value } = node;
    // An operation can write the reference itself.
    if (Array.isArray(path) && path[path.length - 1] === "schema" && typeof value === "string")
      found.add(value);
    for (const [key, each] of Object.entries(node)) {
      if (key === "schema" && typeof each === "string") found.add(each);
      else referencesIn(each, found);
    }
  }
  return found;
}

/**
 * A comparison of a project's delivered schemas in one environment, which
 * knows what one schema's change does to another that refers to it.
 * `readsChanged` says whether a variable a node itself reads gives someone
 * another value than before.
 */
export function sidesOf(
  before: Schemas,
  after: Schemas,
  readsChanged: (node: unknown) => boolean = () => false,
): Sides {
  const oneWay = (was: Schemas, now: Schemas, reversed: () => Sides): Sides => {
    /** Whether a schema's own rules, apart from what it refers to, may take less now. */
    const own = new Map<string, boolean>();
    const takesLessItself = (key: string): boolean => {
      const known = own.get(key);
      if (known !== undefined) return known;
      if (show(was[key]) === show(now[key]) && !readsChanged(now[key])) {
        own.set(key, false);
        return false;
      }
      // One that comes back to itself while it is compared cannot be told, so it might.
      own.set(key, true);
      const less =
        readsChanged(now[key]) ||
        describeSchemaWidening(now[key], was[key], [], reversed()).length > 0;
      own.set(key, less);
      return less;
    };
    const reaches = new Map<string, boolean>();
    const takesLessSomewhere = (key: string): boolean => {
      let less = reaches.get(key);
      if (less === undefined) {
        // Each schema once, however many ways lead to it, and whether or not they come back.
        const seen = new Set([key]);
        less = false;
        for (const each of seen) {
          if ((less = takesLessItself(each))) break;
          for (const side of [was, now]) referencesIn(side[each]).forEach((next) => seen.add(next));
        }
        reaches.set(key, less);
      }
      return less;
    };
    return {
      before: was,
      after: now,
      takesLess: (node) =>
        readsChanged(node) || [...referencesIn(node)].some((key) => takesLessSomewhere(key)),
      get reversed() {
        return reversed();
      },
    };
  };
  const forward: Sides = oneWay(before, after, () => backward);
  const backward: Sides = oneWay(after, before, () => forward);
  return forward;
}
