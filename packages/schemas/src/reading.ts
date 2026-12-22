import {
  childOf,
  isNode,
  isPlainObject,
  MAX_REFERENCE_DEPTH,
  referenceOf,
  requiredKeys,
  resolveNode,
  soleBranch,
  type Reading,
  type Resolve,
} from "./engine.js";
import { assignOwn, hasOwn, setOwn } from "./paths.js";
import { holdsObject, ofVariant, strayFields, variantFor, variantsOf } from "./variants.js";
import { someNode, writesOf, type Adjust } from "./view.js";

type Node = Record<string, unknown>;

/** Whether a value says nothing was entered: `null`, `NaN`, or text that is empty or all white space. */
function isBlank(value: unknown): boolean {
  return (
    value === null ||
    (typeof value === "string" ? value.trim() === "" : typeof value === "number" && isNaN(value))
  );
}

/** Whether a node is left out of its object, whatever its value is. */
function isExcluded(node: unknown): boolean {
  return isNode(node) && node.excluded === true;
}

/** Whether a node's own keywords change how a value is read. */
function readsDifferently(node: Node): boolean {
  return node.excluded !== undefined || node.blank === "absent" || node.trim === true;
}

/** Whether a node has a field that holds an object, which is absent when it is left with no values. */
function hasObjectField(node: Node, resolve: Resolve): boolean {
  const { properties } = node;
  return (
    isNode(properties) &&
    Object.keys(properties).some((key) => holdsObject(properties[key], resolve))
  );
}

/**
 * Of an object's keys whose own object holds nothing, as a form's untouched
 * group does, those that nothing asks for, which are not there. One that is
 * asked for is there, and so can bring others in turn.
 */
function notAskedFor(node: Node, value: Node, empty: string[]): string[] {
  const held = assignOwn({}, value) as Node;
  for (const key of empty) delete held[key];
  let left = empty;
  let before: number;
  do {
    before = left.length;
    const required = requiredKeys(node, held);
    left = left.filter((key) => {
      if (!required.has(key)) return true;
      setOwn(held, key, value[key]);
      return false;
    });
  } while (left.length > 0 && left.length < before);
  return left;
}

/** Whether a value is an object with no values, as an optional object nobody filled in is once read. */
function isEmptyObject(value: unknown): boolean {
  return isPlainObject(value) && Object.keys(value).every((key) => value[key] === undefined);
}

/**
 * Whether a value is read otherwise than as given anywhere under a node, or can
 * be once a mutation matches, so a schema that never does costs nothing more.
 */
export function readsInput(node: unknown, resolve: Resolve): boolean {
  const holds = (value: unknown): boolean =>
    Array.isArray(value)
      ? value.some(holds)
      : isPlainObject(value) &&
        (readsDifferently(value) || Object.keys(value).some((key) => holds(value[key])));
  return someNode(
    node,
    resolve,
    (each) =>
      readsDifferently(each) ||
      hasObjectField(each, resolve) ||
      variantsOf(each, resolve) !== undefined ||
      writesOf(each, resolve).some(({ written }) => holds(written.part)),
  );
}

/**
 * Reads a value as a schema's rules see it, which is also what a form sends:
 *
 * - a field that is `excluded` is not there,
 * - a field whose node says `blank: absent` is not there when it holds `null`,
 *   `NaN`, or text that is empty or all white space,
 * - text whose node says `trim: true` has no white space around it,
 * - a field of a variant that the value does not say it is is not there.
 *
 * Only a field can be absent, so the value itself and a list's items never
 * are. What nothing changes is shared with the value given, which is never
 * changed. Under a `oneOf`, a value is read as the one branch that takes its
 * kind says, and is left as given where several take it, until judging it says
 * which one did, for `settled`.
 *
 * A node's mutations match the value as it is read, and can change how it is
 * read, so the two are settled together: each round reads the value given
 * under the mutations that matched the round before, until the same ones
 * match. Lint refuses a field whose exclusion depends on itself, which is all
 * that could keep them from settling, and one round per mutation is then enough.
 */
export function readingOf(
  adjust: Adjust,
  resolve: Resolve,
  /**
   * Whether excluded fields, and those of variants the value is not, stay, so
   * what is left out is only what holds no value, as a saved record is judged.
   */
  keepExcluded = false,
): Reading {
  // A value that nests through references is read once for each schema it meets,
  // however many rounds the nodes around it take.
  let known: Map<unknown, Map<unknown, unknown>> | undefined;
  // By the `oneOf` and the value, the branch that took it and how that branch read it.
  let taken: Map<unknown, Map<unknown, { branch: unknown; read: unknown }>> | undefined;
  let differs = false;
  let settling = false;

  const follow = (reference: Node, value: unknown, depth: number): unknown => {
    const target = referenceOf(reference, resolve);
    // Validating fails closed at the same depth, so nothing past it needs reading.
    if (!target || depth >= MAX_REFERENCE_DEPTH) return value;
    if (typeof value !== "object" || value === null) return read(target, value, depth + 1);
    if (!known) known = new Map();
    let byNode = known.get(value);
    if (!byNode) known.set(value, (byNode = new Map()));
    if (!byNode.has(target)) byNode.set(target, read(target, value, depth + 1));
    return byNode.get(target);
  };

  const fieldsOf = (node: Node, value: Node, depth: number): Node => {
    const { additionalProperties } = node;
    const properties = isNode(node.properties) ? node.properties : undefined;
    let copy: Node | undefined;
    let empty: string[] | undefined;
    const keys = Object.keys(value);
    for (let index = 0; index < keys.length; index++) {
      const key = keys[index];
      const given = value[key];
      const own = properties && hasOwn(properties, key);
      const field = own ? properties![key] : additionalProperties;
      if (given === undefined || !isNode(field)) continue;
      const absent =
        (!keepExcluded && isExcluded(field)) ||
        (isBlank(given) && childOf(resolveNode(field, resolve), "blank") === "absent");
      const found = absent ? undefined : read(field, given, depth);
      if (!absent && own && isEmptyObject(found) && holdsObject(field, resolve)) {
        if (!empty) empty = [];
        empty.push(key);
      }
      if (!absent && Object.is(found, given)) continue;
      if (!copy) copy = assignOwn({}, value) as Node;
      if (absent) delete copy[key];
      else setOwn(copy, key, found);
    }
    const untouched = empty && notAskedFor(node, copy || value, empty);
    if (untouched && untouched.length > 0) {
      if (!copy) copy = assignOwn({}, value) as Node;
      for (const key of untouched) delete copy[key];
    }
    return copy || value;
  };

  const under = (node: unknown, value: unknown, depth: number): unknown => {
    if (!isNode(node)) return value;
    if (typeof node.schema === "string") return follow(node, value, depth);
    const variant = variantFor(node, value, resolve);
    if (variant) {
      // Fields of a variant the value is not are left over from another choice, as an excluded one is.
      const stray = keepExcluded ? [] : strayFields(node, value, resolve);
      let own = value;
      if (stray.length > 0) {
        own = assignOwn({}, value);
        stray.forEach((key) => delete (own as Node)[key]);
      }
      return read(variant, own, depth);
    }
    if (Array.isArray(node.oneOf)) {
      const branch = soleBranch(node, value, resolve);
      if (branch !== undefined) return read(branch, value, depth);
      const took = settling ? taken?.get(node)?.get(value) : undefined;
      return took ? read(took.branch, took.read, depth) : value;
    }
    if (typeof value === "string") return node.trim === true ? value.trim() : value;
    if (Array.isArray(value)) {
      if (!isNode(node.items)) return value;
      const items = value.map((item) => read(node.items, item, depth));
      return items.every((item, index) => Object.is(item, value[index])) ? value : items;
    }
    return isPlainObject(value) ? fieldsOf(node, value, depth) : value;
  };

  const read = (node: unknown, value: unknown, depth = 0): unknown => {
    if (value === undefined || value === null) return value;
    // Text, a number or a boolean under a node that neither leads elsewhere nor changes
    // reads as given, or trimmed: the common case of a form's field.
    if (
      typeof value !== "object" &&
      isNode(node) &&
      node.schema === undefined &&
      node.oneOf === undefined &&
      !(Array.isArray(node.mutations) && node.mutations.length > 0)
    )
      return typeof value === "string" && node.trim === true ? value.trim() : value;
    // It was read before it was judged, so the mutations that match it now are those that did.
    if (settling) return under(adjust(node, value), value, depth);
    const rounds = isNode(node) && Array.isArray(node.mutations) ? node.mutations.length : 0;
    let rules = adjust(node, value);
    for (let round = 0; round < rounds; round++) {
      const found = under(rules, value, depth);
      if (found === value) return found;
      const next = adjust(node, found);
      if (next === rules) return found;
      rules = next;
    }
    return under(rules, value, depth);
  };

  return {
    read: (node, value) => read(node, value),
    excludes(node, path, value) {
      let current = node;
      let at = value;
      for (const part of path) {
        let rules = adjust(current, at);
        for (
          let depth = 0;
          isNode(rules) && typeof rules.schema === "string" && depth < MAX_REFERENCE_DEPTH;
          depth++
        )
          rules = adjust(referenceOf(rules, resolve), at);
        const properties = childOf(resolveNode(rules, resolve, at), "properties");
        current = childOf(properties, part);
        // Neither an excluded field applies, nor one of a variant the value does not say it is.
        if (isExcluded(current)) return true;
        if (current === undefined && isNode(rules) && ofVariant(rules, part, resolve)) return true;
        at = childOf(at, part);
      }
      return false;
    },
    took(node, value, branch, read) {
      if (!taken) taken = new Map();
      let byValue = taken.get(node);
      if (!byValue) taken.set(node, (byValue = new Map()));
      byValue.set(value, { branch, read });
      differs = differs || !Object.is(read, value);
    },
    settled(node, value) {
      if (!differs) return value;
      known = undefined;
      settling = true;
      const found = read(node, value);
      settling = false;
      known = undefined;
      return found;
    },
  };
}
