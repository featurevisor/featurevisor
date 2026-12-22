import {
  childOf,
  inputsOf,
  readsOutside,
  isNode,
  isPlainObject,
  matchingMutations,
  mutatedRules,
  referenceOf,
  requiredKeys,
  sameJson,
  soleBranch,
  followNode,
  MAX_REFERENCE_DEPTH,
  type Matcher,
  type Resolve,
} from "./engine.js";
import {
  describeKeywords,
  inputsOfSource,
  isDefaultRead,
  READ_KEYWORDS,
  readKeywords,
  type Reader,
} from "./keywords.js";
import {
  assignOwn,
  compareNames,
  formatSteps,
  joinKey,
  hasOwn,
  joinPaths,
  MAX_PATH_STEPS,
  parsePath,
  setOwn,
  type PathStep,
} from "./paths.js";
import { holdsObject, variantFor, variantsOf } from "./variants.js";
import { getOptions, nonNullBranch, takesNull } from "./derived.js";
import type { SchemaOption } from "./types.js";

type Node = Record<string, unknown>;

/** Applies a node's mutations whose conditions match the value at it and the context. */
export type Adjust = (node: unknown, value: unknown) => unknown;

/**
 * Applies a node's matching mutations. A node whose mutations cannot be
 * applied stays as it is, since a view describes a form and validating
 * reports the failure. In a validation, `failClosed`, a condition that fails
 * is thrown on instead, so the walk stops: the value fails closed, and nothing
 * words issues the caller never gets.
 */
export function adjuster(match: Matcher, failClosed = false, remembered?: unknown[]): Adjust {
  return (node, value) => {
    if (!isNode(node) || !Array.isArray(node.mutations) || node.mutations.length === 0) return node;
    let matched: string;
    try {
      matched = matchingMutations(node as never, value, match, remembered);
    } catch (error) {
      if (failClosed) throw error;
      return node;
    }
    try {
      return mutatedRules(node as never, matched);
    } catch {
      return node;
    }
  };
}

/** What an adjuster gave for a node and the value at it, kept where neither the values nor the context change. */
export type Adjusted = WeakMap<object, Map<unknown, unknown>>;

/**
 * An adjuster that asks once for each node and value. Every field of a form
 * walks from the schema's root, so without it each would match all of the
 * root's mutations again.
 */
export function adjustOnce(adjust: Adjust, known: Adjusted): Adjust {
  return (node, value) => {
    if (!isNode(node) || !Array.isArray(node.mutations)) return node;
    let byValue = known.get(node);
    if (!byValue) known.set(node, (byValue = new Map()));
    if (!byValue.has(value)) byValue.set(value, adjust(node, value));
    return byValue.get(value);
  };
}

/** Applies the mutations that always apply, for what describes a schema without an input. */
export const always = adjuster((conditions) => conditions === "*");

/** Whether conditions read the value at their node, through `input` or a `valueFrom` that reads it. */
export function readsInputCondition(conditions: unknown): boolean {
  let found = false;
  inputsOf(conditions, () => (found = true));
  return found;
}

/**
 * A matcher for what describes a schema without an input: conditions that
 * read the input do not match, and those that read only the context, or
 * nothing, as `*`, are answered.
 */
export function contextOnly(match: Matcher): Matcher {
  return (conditions, readers) => !readsInputCondition(conditions) && match(conditions, readers);
}

/** Whether a schema has mutations, at any depth and through references, whose conditions read the context alone. */
export function contextMutates(node: unknown, resolve: Resolve): boolean {
  return someNode(
    node,
    resolve,
    ({ mutations }) =>
      Array.isArray(mutations) &&
      mutations.some(
        (mutation) =>
          isPlainObject(mutation) &&
          mutation.conditions !== "*" &&
          !readsInputCondition(mutation.conditions),
      ),
  );
}

/**
 * Whether a schema has mutations or variants at any depth, through references,
 * so how its form data reads depends on what was read.
 */
export function readsFormAgain(node: unknown, resolve: Resolve): boolean {
  return someNode(
    node,
    resolve,
    (each) =>
      (Array.isArray(each.mutations) && each.mutations.length > 0) ||
      variantsOf(each, resolve) !== undefined,
  );
}

/** What a schema reads from outside its value: conditions to answer, and sources to read. */
export interface OutsideReads {
  readonly conditions: unknown[];
  readonly sources: Node[];
}

/** The parts of a source that read outside the value: an attribute or a variable, and a lookup's table and key. */
function outsideSources(source: unknown, into: Node[]): void {
  if (!isPlainObject(source) || typeof source.input === "string") return;
  if (isPlainObject(source.lookup)) {
    if (!isPlainObject(source.lookup.table)) outsideSources(source.lookup, into);
    outsideSources(source.key, into);
    return;
  }
  into.push(source);
}

/** The leaves of conditions that read outside the value, each alone, and the sources compared with it. */
function outsideLeaves(conditions: unknown, reads: OutsideReads): void {
  let tree = conditions;
  if (typeof tree === "string" && /^\s*[{[]/.test(tree)) {
    try {
      tree = JSON.parse(tree);
    } catch {
      return;
    }
  }
  if (Array.isArray(tree)) return tree.forEach((each) => outsideLeaves(each, reads));
  if (typeof tree === "string") {
    if (tree !== "*") reads.conditions.push(tree);
    return;
  }
  if (!isPlainObject(tree)) return;
  for (const group of ["and", "or", "not"]) if (group in tree) outsideLeaves(tree[group], reads);
  if (["and", "or", "not"].some((group) => group in tree)) return;
  const from = tree.valueFrom;
  if (typeof tree.input === "string") {
    // The value's own side is the input, so only the other side reads outside.
    outsideSources(from, reads.sources);
    return;
  }
  if (isPlainObject(from) && typeof from.input === "string") {
    // Compared with a field, so what the leaf's own side reads is what can change.
    const { attribute, variable, feature, path } = tree;
    if (typeof attribute === "string") reads.sources.push({ attribute });
    else if (typeof variable === "string")
      reads.sources.push(feature === undefined ? { variable, path } : { feature, variable, path });
    return;
  }
  reads.conditions.push(tree);
}

/**
 * What a schema reads from outside its value, at any depth, through
 * references and what its mutations write: the leaves of its mutations' and
 * issue entries' conditions, each alone, and every attribute, variable or
 * table its keywords, defaults and entries' params read. Answering them tells
 * whether the same value could validate otherwise, without the context itself.
 */
export function outsideReadsOf(node: unknown, resolve: Resolve): OutsideReads {
  const reads: OutsideReads = { conditions: [], sources: [] };
  const seen: unknown[] = [];
  const collect = (each: Node): boolean => {
    if (seen.indexOf(each) !== -1) return false;
    seen.push(each);
    for (const keyword of readKeywords(each)) outsideSources(each[keyword], reads.sources);
    if (isDefaultRead(each)) outsideSources(childOf(each.annotations, "default"), reads.sources);
    for (const list of [each.mutations, each.issues])
      if (Array.isArray(list))
        for (const entry of list) {
          if (!isPlainObject(entry)) continue;
          outsideLeaves(entry.conditions, reads);
          if (isPlainObject(entry.params))
            for (const name of Object.keys(entry.params))
              outsideSources(entry.params[name], reads.sources);
        }
    for (const { written } of writesOf(each, resolve))
      if (isNode(written.part)) someNode(written.part, resolve, collect);
    return false;
  };
  someNode(node, resolve, collect);
  return reads;
}

/** Whether a schema has `issues` entries at any depth, or a mutation that writes them, through references too. */
export function holdsEntries(node: unknown, resolve: Resolve): boolean {
  return someNode(
    node,
    resolve,
    ({ issues, mutations }) =>
      (Array.isArray(issues) && issues.length > 0) ||
      (Array.isArray(mutations) &&
        mutations.some(
          (mutation) =>
            isPlainObject(mutation) &&
            Array.isArray(mutation.operations) &&
            mutation.operations.some(
              (operation) =>
                isPlainObject(operation) &&
                Array.isArray(operation.path) &&
                operation.path.indexOf("issues") !== -1,
            ),
        )),
  );
}

/** Whether a schema has mutations that always apply, at any depth, which the build could not apply itself. */
export function alwaysChanges(node: unknown, resolve: Resolve): boolean {
  return someNode(
    node,
    resolve,
    ({ mutations }) =>
      Array.isArray(mutations) &&
      mutations.some((mutation) => isPlainObject(mutation) && mutation.conditions === "*"),
  );
}

type EachChild = (child: unknown, key?: string, many?: string) => unknown;

/**
 * Calls `each` for every child of a node: a property with its key, the items
 * and an open object's values with `[]` and `*`, and a `oneOf` branch with none.
 */
function forEachChild(node: Node, each: EachChild): void {
  const { properties, items, additionalProperties, oneOf } = node;
  if (isNode(properties)) {
    const keys = Object.keys(properties);
    for (let index = 0; index < keys.length; index++) each(properties[keys[index]], keys[index]);
  }
  if (isNode(items)) each(items, undefined, "[]");
  if (isNode(additionalProperties)) each(additionalProperties, undefined, "*");
  if (Array.isArray(oneOf)) for (const branch of oneOf) each(branch);
}

/**
 * A node with each child mapped, as `forEachChild` names them. Only what a map
 * changes is copied: a node whose children all map to themselves is the node
 * itself, so a view of a schema that nothing changes copies nothing.
 */
function mapChildren(node: Node, map: EachChild): Node {
  let copy: Node | undefined;
  const own = () => copy || (copy = assignOwn({}, node) as Node);
  const { properties, items, additionalProperties, oneOf } = node;
  if (isNode(properties)) {
    const keys = Object.keys(properties);
    let mapped: Node | undefined;
    for (let index = 0; index < keys.length; index++) {
      const key = keys[index];
      const child = properties[key];
      const found = map(child, key);
      if (mapped) setOwn(mapped, key, found);
      else if (found !== child) {
        // An own key, so a field named `__proto__` stays a field.
        mapped = {};
        for (let before = 0; before < index; before++)
          setOwn(mapped, keys[before], properties[keys[before]]);
        setOwn(mapped, key, found);
      }
    }
    if (mapped) own().properties = mapped;
  }
  if (isNode(items)) {
    const found = map(items, undefined, "[]");
    if (found !== items) own().items = found;
  }
  if (isNode(additionalProperties)) {
    const found = map(additionalProperties, undefined, "*");
    if (found !== additionalProperties) own().additionalProperties = found;
  }
  if (Array.isArray(oneOf)) {
    const found = oneOf.map((branch) => map(branch));
    if (found.some((branch, index) => branch !== oneOf[index])) own().oneOf = found;
  }
  return copy || node;
}

/** The schemas a node of a view came through, whose references `resolveTree` put it in place of. */
const inlined = new WeakMap<object, ReadonlyArray<string>>();

/**
 * The keys of the schemas a node references, one through another and through a
 * nullable one's branch, in a view or outside one.
 */
export function referencesOf(node: unknown, resolve: Resolve): ReadonlyArray<string> {
  if (!isNode(node)) return [];
  if (Array.isArray(node.oneOf)) {
    const branches = node.oneOf.filter((branch) => childOf(branch, "const") !== null);
    return branches.length === 1 ? referencesOf(branches[0], resolve) : [];
  }
  const keys: string[] = [...(inlined.get(node) || [])];
  for (
    let current: unknown = node;
    isNode(current) && typeof current.schema === "string" && keys.indexOf(current.schema) === -1;
    current = referenceOf(current, resolve)
  )
    keys.push(current.schema);
  return keys;
}

/**
 * A node's subtree for a value, with the matching mutations applied at every
 * node for the value there, and what its keywords read in their place.
 * References are inlined, so each use of a schema, such as a billing and a
 * shipping address, resolves for its own value. Items and the values of an
 * open object resolve for no value, since each is its own, and keep every
 * variant to choose from, as a node does outside a view.
 */
export function resolveTree(
  node: unknown,
  value: unknown,
  adjust: Adjust,
  resolve: Resolve,
  /** What its keywords read, or undefined for a schema that reads nothing, whose nodes hold their values. */
  read?: Reader,
  /** The object the node's value sits in, whose fields a lookup's key can read. */
  around?: unknown,
  /** Whether the node stands for no one value. */
  open = false,
  seen: string[] = [],
): unknown {
  const adjusted = adjust(node, value);
  if (!isNode(adjusted)) return adjusted;
  let current =
    read && (readKeywords(adjusted).length > 0 || isDefaultRead(adjusted))
      ? describeKeywords(adjusted, read, around)
      : adjusted;
  const key = current.schema;
  const variant = open || typeof key === "string" ? undefined : variantFor(current, value, resolve);
  if (variant) return resolveTree(variant, value, adjust, resolve, read, around, open, seen);
  if (typeof key !== "string") {
    // What the value's own keys bring is required of it as any key is.
    if (isNode(current.dependentRequired))
      current = assignOwn({}, current, {
        required: Array.from(requiredKeys(current, value).keys()),
      });
    return mapChildren(current, (child, name, many) =>
      resolveTree(
        child,
        many ? undefined : name ? childOf(value, name) : value,
        adjust,
        resolve,
        read,
        // A field's and an open value's is this object. An item's is the one around its list.
        name !== undefined || many === "*" ? value : around,
        open || many !== undefined,
        seen,
      ),
    );
  }
  const target = seen.indexOf(key) === -1 ? referenceOf(current, resolve) : undefined;
  if (!target) return current;
  const inner = resolveTree(target, value, adjust, resolve, read, around, open, [
    ...seen,
    key,
  ]) as Node;
  // The reference's own annotations win over the referenced schema's, as they do outside a view.
  const found = assignOwn({}, inner, {
    annotations: assignOwn({}, inner.annotations, current.annotations),
  });
  inlined.set(found, [key, ...(inlined.get(inner) || [])]);
  return found;
}

/** Whether a value a mutation writes holds a keyword that reads, at any depth. */
function writesReads(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(writesReads);
  if (!isPlainObject(value)) return false;
  return (
    readKeywords(value).length > 0 ||
    isDefaultRead(value) ||
    Object.keys(value).some((key) => writesReads(value[key]))
  );
}

/** Whether a mutation's operation can leave a keyword that reads: one it writes, or one in a node it writes. */
function operationReads({ path, value }: Node): boolean {
  const last = Array.isArray(path) ? path[path.length - 1] : undefined;
  return (
    writesReads(value) ||
    (isPlainObject(value) && (READ_KEYWORDS.indexOf(last) !== -1 || last === "default")) ||
    (last === "annotations" && isDefaultRead({ annotations: value }))
  );
}

/** Whether a test holds for a node or any under it, at any depth and through references. */
export function someNode(
  node: unknown,
  resolve: Resolve,
  test: (node: Node) => boolean,
  seen: string[] = [],
): boolean {
  if (!isNode(node)) return false;
  if (test(node)) return true;
  const key = node.schema;
  if (typeof key === "string" && seen.indexOf(key) === -1) {
    seen.push(key);
    if (someNode(referenceOf(node, resolve), resolve, test, seen)) return true;
  }
  let found = false;
  forEachChild(node, (child) => {
    found = found || someNode(child, resolve, test, seen);
  });
  return found;
}

/** Whether a node's own keywords or `default` are read, or can be once one of its mutations matches. */
function holdsReads(node: Node): boolean {
  return (
    readKeywords(node).length > 0 ||
    isDefaultRead(node) ||
    (Array.isArray(node.mutations) &&
      (node.mutations as { operations?: Node[] }[]).some(
        ({ operations }) => Array.isArray(operations) && operations.some(operationReads),
      ))
  );
}

/**
 * Whether any keyword of a node, at any depth and through references, or any
 * `default` beside them, is read rather than written, or can be once a mutation
 * matches, so what describes the node depends on the context.
 */
export function readsValues(node: unknown, resolve: Resolve): boolean {
  return someNode(node, resolve, holdsReads);
}

/**
 * Whether a node's answers follow the context, at any depth and through
 * references: through what its keywords read, or through a condition of its
 * mutations or issues that reads more than the value validated.
 */
export function followsContext(node: unknown, resolve: Resolve): boolean {
  return someNode(
    node,
    resolve,
    (each) =>
      holdsReads(each) ||
      [each.mutations, each.issues].some(
        (list) =>
          Array.isArray(list) &&
          list.some(
            (entry) =>
              isPlainObject(entry) &&
              (readsOutside(entry.conditions) || paramsReadOutside(entry.params)),
          ),
      ),
  );
}

/** Whether an issue entry's params read anything but the input, such as `{ attribute: "cap" }`, which words its message. */
function paramsReadOutside(params: unknown): boolean {
  if (!isNode(params)) return false;
  return Object.keys(params).some((name) => {
    const param = params[name];
    return isNode(param) && typeof param.input !== "string";
  });
}

/** How far past the end of a list a value is placed, so an index from a request cannot grow one without bound. */
const MAX_PLACE_GAP = 1024;

/** Whether `place` can put a value at a path in values: it is not too long, and no index lies far past the end of its list. */
export function canPlace(values: unknown, steps: ReadonlyArray<PathStep>): boolean {
  if (steps.length > MAX_PATH_STEPS) return false;
  let current = values;
  for (const step of steps) {
    if (step.kind === "key") current = childOf(current, step.key);
    else if (step.kind === "index") {
      const length = Array.isArray(current) ? current.length : 0;
      if (step.index > length + MAX_PLACE_GAP) return false;
      current = Array.isArray(current) ? current[step.index] : undefined;
    } else return true;
  }
  return true;
}

/**
 * Values with a value at a path, so the fields around it read as they will:
 * the values themselves where they hold it already, as they do for every field
 * of a form but the one that changes, or a copy. `[]` and `*` name no one place.
 */
export function place(values: unknown, steps: ReadonlyArray<PathStep>, value: unknown): unknown {
  if (steps.length === 0) return value;
  const [step, ...rest] = steps;
  if (step.kind === "key") {
    const held = childOf(values, step.key);
    const placed = place(held, rest, value);
    // A key it lacks and one that holds undefined are both absent.
    if (Object.is(placed, held) && isPlainObject(values)) return values;
    return assignOwn({}, values, { [step.key]: placed });
  }
  if (step.kind === "index") {
    const list: unknown[] = Array.isArray(values) ? values : [];
    const placed = place(list[step.index], rest, value);
    if (step.index < list.length && Object.is(placed, list[step.index])) return values;
    const copy = list.slice();
    copy[step.index] = placed;
    return copy;
  }
  return values;
}

/**
 * The fields, relative to a node, that its rules read beside the one they
 * judge: those the conditions of its mutations and issues name, those that
 * bring others through `dependentRequired`, and those a keyword looks up its
 * value by, at any depth and through references, as `field` takes paths:
 * `accountType`, `address.country` or `items[].room`.
 */
export function readsOf(node: unknown, resolve: Resolve): string[] {
  const reads: string[] = [];
  const visit = (current: unknown, at: string, seen: string[], owner?: string): unknown => {
    if (!isNode(current)) return;
    const add = (read: string) => {
      if (reads.indexOf(read) === -1) reads.push(read);
    };
    // A lookup's key is a field beside this one, which nothing names from the field itself.
    if (owner !== undefined)
      for (const keyword of readKeywords(current))
        inputsOfSource(current[keyword], (path) => add(joinDots(owner, path)));
    for (const list of [current.mutations, current.issues]) {
      if (!Array.isArray(list)) continue;
      for (const entry of list)
        inputsOf(isPlainObject(entry) && entry.conditions, (path) => add(joinDots(at, path)));
    }
    // What a mutation writes reads once it matches, as what the node holds does.
    for (const { written } of writesOf(current, resolve))
      visit(written.part, placed(at, written.at), seen, ownerOf(at, written, owner));
    // What tells variants apart is read, to know which fields there are.
    const variants = variantsOf(current, resolve);
    if (variants) add(joinKey(at, variants.key));
    // A key that brings others is read, to know whether they are required.
    if (isNode(current.dependentRequired)) {
      for (const trigger of Object.keys(current.dependentRequired)) add(joinKey(at, trigger));
    }
    const key = current.schema;
    if (typeof key === "string" && seen.indexOf(key) === -1)
      visit(referenceOf(current, resolve), at, [...seen, key], owner);
    forEachChild(current, (child, name, many) =>
      visit(child, childPath(at, name, many), seen, name || many === "*" ? at : owner),
    );
  };
  visit(node, "", []);
  return reads;
}

/**
 * A dot path, as conditions and entries write the fields they read, from a
 * node's path, written as `field` takes paths, a key quoted where a path
 * would read it otherwise.
 */
function joinDots(at: string, path: string): string {
  return path === "" ? at : path.split(".").reduce(joinKey, at);
}

/** The path of a node's child, as `forEachChild` names it: a key, its items or its values, or a branch at its own. */
function childPath(at: string, name: string | undefined, many: string | undefined): string {
  return name !== undefined
    ? joinKey(at, name)
    : many === "[]"
      ? `${at}[]`
      : many
        ? joinPaths(at, "*")
        : at;
}

/** A path relative to a node, which may be the node's own or start at its items, joined to the node's. */
function placed(at: string, path: string): string {
  return joinPaths(at, path);
}

/** The part of a node that a mutation's operation writes. */
interface Written {
  /** The field it writes into, relative to the mutation's node, or an empty path for that node. */
  at: string;
  /** The object that field sits in, when it is not the mutation's node itself. */
  owner?: string;
  /** What the field's node holds where nothing matches. */
  before: unknown;
  /** The path left inside the field's node: empty when the whole node is written. */
  rest: unknown[];
  /** The field's node as the operation writes it, with nothing but what it writes. */
  part: unknown;
  /** The schemas its path goes past, each with the field that references it. */
  past: { at: string; node: Node }[];
}

/** Follows an operation's path through `properties`, `items` and references to the field it writes into. */
function writtenBy(operation: Node, node: Node, resolve: Resolve): Written {
  const path = operation.path as unknown[];
  let at = "";
  let owner: string | undefined;
  let before: unknown = node;
  let index = 0;
  const past: Written["past"] = [];
  while (index < path.length) {
    const next = path[index + 1];
    const passed: unknown[] = [];
    for (let each = before; isNode(each) && typeof each.schema === "string"; ) {
      each = referenceOf(each, resolve);
      if (!isNode(each) || passed.indexOf(each) !== -1) break;
      passed.push(each);
      past.push({ at, node: each });
    }
    before = followNode(before, resolve);
    if (path[index] === "properties" && typeof next === "string") {
      owner = at;
      at = joinKey(at, next);
      before = childOf(childOf(before, "properties"), next);
      index += 2;
    } else if (path[index] === "items") {
      at = `${at}[]`;
      before = childOf(before, "items");
      index += 1;
    } else if (path[index] === "oneOf" && typeof next === "number") {
      // A branch's fields sit where the node's do.
      const branches = childOf(before, "oneOf");
      before = Array.isArray(branches) ? branches[next] : undefined;
      index += 2;
    } else break;
  }
  const rest = path.slice(index);
  let part = operation.value;
  for (let step = rest.length - 1; step >= 0; step--) {
    const key = rest[step];
    const inside = part;
    if (typeof key === "string") setOwn((part = {}) as Node, key, inside);
    else part = [inside];
  }
  return { at, owner, before, rest, part, past };
}

/** Every operation of a node's mutations, with its mutation and what it writes. */
export function writesOf(
  node: Node,
  resolve: Resolve,
): { mutation: Node; operation: Node; written: Written }[] {
  const writes: { mutation: Node; operation: Node; written: Written }[] = [];
  if (!Array.isArray(node.mutations)) return writes;
  for (const mutation of node.mutations) {
    if (!isPlainObject(mutation) || !Array.isArray(mutation.operations)) continue;
    for (const operation of mutation.operations)
      if (isPlainObject(operation) && Array.isArray(operation.path))
        writes.push({ mutation, operation, written: writtenBy(operation, node, resolve) });
  }
  return writes;
}

/** The object around the field an operation writes into, whose fields a lookup there reads. */
function ownerOf(at: string, written: Written, owner?: string): string | undefined {
  return written.owner === undefined ? owner : placed(at, written.owner);
}

/** The names a value lists, a string, strings, or the lists of a map, for a change to what is required. */
function namesIn(value: unknown, into: string[]): void {
  if (typeof value === "string") {
    if (into.indexOf(value) === -1) into.push(value);
  } else if (Array.isArray(value)) value.forEach((item) => namesIn(item, into));
  else if (isPlainObject(value)) Object.keys(value).forEach((key) => namesIn(value[key], into));
}

/** The keywords that list an object's fields, so a change to one changes those fields rather than the object. */
const LISTS_FIELDS: ReadonlyArray<unknown> = ["required", "dependentRequired"];

/** Whether an operation writes into one of those lists, so the fields it names are asked for or not, and no more. */
function listsFields({ rest }: Pick<Written, "rest">): boolean {
  return LISTS_FIELDS.indexOf(rest[0]) !== -1;
}

/**
 * The fields, relative to a node, that one of its mutation's operations
 * changes: the field it writes into, or for a change to what that object
 * requires, every field it names. One that sets or removes a whole list changes
 * every field the list can hold too, whether the node, another mutation or a
 * schema it reaches into put it there. A change to `messages` changes no rule.
 */
function changedFields(
  { op, value }: Node,
  { at, before, rest, past }: Written,
  listed: (at: string, keyword: string) => unknown[],
  resolve: Resolve,
): string[] {
  const keyword = rest[0] as string;
  if (listsFields({ rest })) {
    const names: string[] = [];
    namesIn(value, names);
    if (op === "set" || op === "remove") {
      namesIn(childOf(before, keyword), names);
      listed(at, keyword).forEach((other) => namesIn(other, names));
      // A change to one use of a schema comes after the schema's own, so it undoes those too.
      for (const { at: from, node } of past)
        for (const { operation, written } of writesOf(node, resolve))
          if (placed(from, written.at) === at && written.rest[0] === keyword)
            namesIn(operation.value, names);
    }
    return names.map((name) => joinKey(at, name));
  }
  return at ? [at] : [];
}

/** Whether a path as `readsOf` writes it leads inside what another does. */
function isInside(path: string, around: string): boolean {
  const next = path[around.length];
  return (next === "." || next === "[") && path.startsWith(around);
}

/** The fields to validate again when another changes, by what that one is read as. */
export interface Dependents {
  readonly index: Map<string, Set<string>>;
  /** Those of them whose rules change inside them too, where the others are only asked for or told of. */
  readonly reaching: Map<string, Set<string>>;
}

/**
 * Which fields, relative to a node, to validate again when another changes:
 * for each field the conditions of a mutation or an issue entry read, at any
 * depth and through references, the fields that mutation changes and the
 * field that entry reports at, whether its conditions match now or not, as
 * `readsOf` writes paths. An entry's `params` read too, since its message
 * words what they read. An entry also waits while a field it reads, or its
 * own, is malformed, so what can change the rules there changes the entry's
 * answer, and any rule reads an excluded field as absent.
 */
export function dependentsOf(node: unknown, resolve: Resolve): Dependents {
  const index = new Map<string, Set<string>>();
  const reaching = new Map<string, Set<string>>();
  const entries: { reads: string[]; target: string }[] = [];
  // The fields a field excludes or asks for, by that field.
  const decides: { by: string; field: string; excludes: boolean }[] = [];
  // The places that hold an object, which is there once it is asked for, even with no value in it.
  const objects = new Set<string>();
  // The places whose `required` a mutation writes, and those it writes whole, which can change
  // what an object always requires.
  const rewritten: string[] = [];
  // The fields mutations bring to an object, those they require among them, by the object's place.
  const brought = new Map<string, string[]>();
  const put = (into: Map<string, Set<string>>, read: string, target: string) => {
    const targets = into.get(read);
    if (targets) targets.add(target);
    else into.set(read, new Set([target]));
  };
  const add = (read: string, target: string, reaches = false) => {
    if (!target || target === read) return;
    put(index, read, target);
    if (reaches) put(reaching, read, target);
  };
  // A field told of what is inside it is a dependent of itself, so a change inside finds it.
  const addSelf = (target: string) => {
    if (target) put(index, target, target);
  };
  const reaches = (read: string, target: string) => Boolean(reaching.get(read)?.has(target));
  const visit = (current: unknown, at: string, seen: string[], owner?: string): void => {
    if (!isNode(current)) return;
    const join = (path: string) => joinDots(at, path);
    if (owner !== undefined)
      for (const keyword of readKeywords(current))
        inputsOfSource(current[keyword], (path) => add(joinDots(owner, path), at));
    const writes = writesOf(current, resolve);
    const listed = (field: string, keyword: string) =>
      writes
        .filter(({ written }) => written.at === field && written.rest[0] === keyword)
        .map(({ operation }) => operation.value);
    for (const { mutation, operation, written } of writes) {
      const fields = changedFields(operation, written, listed, resolve);
      // A field written whole is excluded, or not, as what is written says.
      const excludes = !written.rest.length || childOf(written.part, "excluded") !== undefined;
      if (!written.rest.length || written.rest[0] === "required")
        rewritten.push(placed(at, written.at));
      const names = brought.get(placed(at, written.at)) || [];
      brought.set(placed(at, written.at), names);
      namesIn(childOf(written.part, "required"), names);
      inputsOf(mutation.conditions, (path) =>
        fields.forEach((field) => {
          add(join(path), placed(at, field), !listsFields(written));
          if (excludes || written.rest[0] === "required")
            decides.push({ by: join(path), field: placed(at, field), excludes });
        }),
      );
      // What it writes reads once the mutation matches, as what the node holds does.
      visit(written.part, placed(at, written.at), seen, ownerOf(at, written, owner));
    }
    if (Array.isArray(current.issues)) {
      for (const entry of current.issues) {
        if (!isPlainObject(entry)) continue;
        const target = typeof entry.path === "string" ? join(entry.path) : at;
        const reads: string[] = [];
        inputsOf(entry.conditions, (path) => reads.push(join(path)));
        const params = entry.params;
        if (isPlainObject(params)) {
          for (const name of Object.keys(params)) {
            const param = params[name];
            inputsOfSource(param, (path) => reads.push(join(path)));
          }
        }
        entries.push({ reads, target });
      }
    }
    // Choosing another variant takes away the fields of the one before.
    const variants = variantsOf(current, resolve);
    // Items that repeat, and a value that fits no shape or several, are told at the list and the choice.
    if (current.uniqueItems === true || (!variants && !nonNullBranch(current, resolve)))
      addSelf(at);
    if (variants) {
      const by = joinKey(at, variants.key);
      for (const branch of variants.branches)
        for (const name of Object.keys(branch.node.properties as Node)) {
          add(by, joinKey(at, name), true);
          if (name !== variants.key) decides.push({ by, field: joinKey(at, name), excludes: true });
        }
    }
    if (isNode(current.dependentRequired)) {
      for (const trigger of Object.keys(current.dependentRequired)) {
        const names: string[] = [];
        namesIn(current.dependentRequired[trigger], names);
        const by = joinKey(at, trigger);
        for (const name of names) {
          add(by, joinKey(at, name));
          decides.push({ by, field: joinKey(at, name), excludes: false });
        }
      }
    }
    const key = current.schema;
    if (typeof key === "string" && seen.indexOf(key) === -1)
      visit(referenceOf(current, resolve), at, [...seen, key], owner);
    forEachChild(current, (child, name, many) =>
      visit(child, childPath(at, name, many), seen, name || many === "*" ? at : owner),
    );
  };
  visit(node, "", []);
  // An optional object left with no values once read is not there, so each field inside one
  // decides whether its own fields are asked for, at every depth.
  const canHoldObject = (field: unknown): boolean => {
    const target =
      isNode(field) && typeof field.schema === "string" ? referenceOf(field, resolve) : field;
    return (
      isNode(target) &&
      (target.type === "object" || isNode(target.properties) || Array.isArray(target.oneOf))
    );
  };
  const ownFields = (
    current: unknown,
    seen: string[],
    found: Set<string> = new Set(),
  ): Set<string> => {
    if (!isNode(current)) return found;
    const key = current.schema;
    if (typeof key === "string")
      return seen.indexOf(key) === -1
        ? ownFields(referenceOf(current, resolve), [...seen, key], found)
        : found;
    if (isNode(current.properties))
      for (const name of Object.keys(current.properties)) found.add(name);
    // An open object can require a key it does not list.
    if (Array.isArray(current.required))
      for (const name of current.required) found.add(String(name));
    if (Array.isArray(current.oneOf))
      for (const branch of current.oneOf) ownFields(branch, seen, found);
    return found;
  };
  const inside = (current: unknown, at: string, seen: string[], found: Set<string>): void => {
    if (!isNode(current)) return;
    const key = current.schema;
    if (typeof key === "string") {
      if (seen.indexOf(key) === -1)
        inside(referenceOf(current, resolve), at, [...seen, key], found);
      return;
    }
    forEachChild(current, (child, name, many) => {
      const path = childPath(at, name, many);
      if (name || many) found.add(path);
      inside(child, path, seen, found);
    });
  };
  const optionals = (current: unknown, at: string, seen: string[]): void => {
    if (!isNode(current)) return;
    const key = current.schema;
    if (typeof key === "string") {
      if (seen.indexOf(key) === -1) optionals(referenceOf(current, resolve), at, [...seen, key]);
      return;
    }
    forEachChild(current, (child, name, many) => {
      const path = childPath(at, name, many);
      // An object the parent always requires is there whatever its fields hold, so they decide
      // nothing about it, unless a mutation can change what the parent requires.
      const always =
        isNode(current) &&
        Array.isArray(current.required) &&
        current.required.indexOf(name) !== -1 &&
        rewritten.indexOf(at) === -1 &&
        !takesNull(child, resolve);
      const holds = canHoldObject(child);
      if (holds) objects.add(path);
      if (name && !always && holds) {
        const own = ownFields(child, seen);
        (brought.get(path) || []).forEach((field) => own.add(field));
        const fields = Array.from(own, (field) => joinKey(path, field));
        const found = new Set<string>();
        inside(child, path, seen, found);
        found.forEach((read) => fields.forEach((field) => add(read, field)));
      }
      optionals(child, path, seen);
    });
  };
  optionals(node, "", []);
  // Entries judge no shape themselves, so one pass over what the rest can change is enough.
  const shaped = Array.from(index.entries());
  for (const { reads, target } of entries) {
    for (const read of reads) add(read, target);
    addSelf(target);
    const waitsFor = [...reads, target];
    for (const [changed, fields] of shaped)
      if (
        Array.from(fields).some((field) =>
          waitsFor.some(
            (each) =>
              field === each ||
              isInside(field, each) ||
              (isInside(each, field) && reaches(changed, field)),
          ),
        )
      )
        add(changed, target);
  }
  // Rules read an excluded field as absent, and an empty object as there only once it is asked
  // for, so what decides either decides what they answer too, through as many fields as decide
  // about one another in turn.
  const size = () => Array.from(index.values()).reduce((sum, targets) => sum + targets.size, 0);
  for (let before = -1; decides.length > 0 && before !== size(); ) {
    before = size();
    for (const { by, field, excludes } of decides)
      for (const [read, fields] of Array.from(index.entries()))
        if (
          excludes ? read === field || isInside(read, field) : read === field && objects.has(field)
        )
          Array.from(fields).forEach((target) => add(by, target, reaches(read, target)));
  }
  return { index, reaching };
}

/** A path as `readsOf` writes it, with `[]` for every index. */
export function canonicalRead(steps: ReadonlyArray<PathStep>): string {
  return formatSteps(steps.map((step) => (step.kind === "index" ? { kind: "items" } : step)));
}

/**
 * A dependent's path for a form library, by the row and the key of the field
 * that changed where the two share a list or an open object, so a row's
 * dependents are that row's: `items[].price` for `items.2.room` is
 * `items.2.price`, and `labels.*.note` for `labels.nl.text` is `labels.nl.note`.
 * What they do not share keeps `[]` and `*`. `read` is what the change was
 * found by, as `readsOf` writes it.
 */
export function placeDependent(
  dependent: string,
  read: string,
  changed: ReadonlyArray<PathStep>,
): string {
  const readSteps = parsePath(read);
  let shared = true;
  return formatSteps(
    parsePath(dependent).map((step, at) => {
      const other = readSteps[at];
      shared =
        shared &&
        at < changed.length &&
        !!other &&
        step.kind === other.kind &&
        (step.kind !== "key" || step.key === (other as typeof step).key);
      return shared ? changed[at] : step;
    }),
  );
}

/** What a form has yet to fill: every field required now, and those of them without a value. */
export interface Progress {
  readonly required: ReadonlyArray<string>;
  readonly missing: ReadonlyArray<string>;
}

function isEmptyList(value: unknown): boolean {
  return Array.isArray(value) && value.length === 0;
}

/**
 * Whether a value is one of a field's choices now, or the field has none. A
 * list of choices is, while one of its items still is.
 */
function isChoice(field: unknown, value: unknown, resolve: Resolve): boolean {
  const options = getOptions(field, resolve);
  if (!Array.isArray(options) || options.length === 0) return true;
  const offered = (item: unknown) =>
    (options as ReadonlyArray<SchemaOption>).some((option) => sameJson(option.value, item));
  return Array.isArray(value) ? value.some(offered) : offered(value);
}

/**
 * The fields required now in a value, by dots with each row's index, with
 * each node's matching mutations applied for the value at it, inside the
 * objects, open keys and rows the value holds, and those of them without a
 * value. A field with `undefined` is absent, as validation reads it.
 */
export function progressOf(
  node: unknown,
  value: unknown,
  adjust: Adjust,
  resolve: Resolve,
  /** What keywords read, so a list of choices a lookup gives is the field's choices now. */
  read?: Reader,
): Progress {
  const required: string[] = [];
  const missing: string[] = [];
  // `seen` is the schemas followed at this place in the value, which going deeper into it starts
  // again, so a schema that holds itself counts at every depth, as far as validating follows one.
  const visit = (
    current: unknown,
    at: string,
    value: unknown,
    depth = 0,
    seen: ReadonlyArray<string> = [],
  ): void => {
    if (depth > MAX_REFERENCE_DEPTH) return;
    let resolved = adjust(current, value);
    const followed = [...seen];
    while (isNode(resolved) && typeof resolved.schema === "string") {
      const key = resolved.schema;
      if (followed.indexOf(key) !== -1) return;
      followed.push(key);
      resolved = adjust(referenceOf(resolved, resolve), value);
    }
    // The variant the value says it is, or the branch that takes it, such as a nullable object's.
    const inner = (each: unknown) =>
      isNode(each)
        ? variantFor(each, value, resolve) ||
          (Array.isArray(each.oneOf) && soleBranch(each, value, resolve))
        : undefined;
    const branch = inner(resolved);
    if (branch) return visit(branch, at, value, depth, followed);
    if (!isNode(resolved)) return;
    if (Array.isArray(value)) {
      const { items } = resolved;
      if (items !== undefined)
        value.forEach((item, index) => visit(items, joinPaths(at, String(index)), item, depth + 1));
      return;
    }
    if (!isPlainObject(value)) return;
    const properties = isNode(resolved.properties) ? resolved.properties : undefined;
    const keys = requiredKeys(resolved, value);
    keys.forEach((_trigger, name) => {
      const field = childOf(properties, name);
      // An object is no field to fill: its own required fields are, below.
      if (childOf(field, "excluded") === true || holdsObject(field, resolve)) return;
      const path = joinKey(at, name);
      const given = childOf(value, name);
      required.push(path);
      // The choices it has now, such as those a lookup by another field gives.
      const choices =
        read && isNode(field) && readKeywords(field).length > 0
          ? describeKeywords(field, read, value)
          : field;
      if (given === undefined || isEmptyList(given) || !isChoice(choices, given, resolve))
        missing.push(path);
    });
    if (properties) {
      // In name order, which every SDK can follow whatever its maps keep. A required object
      // nothing was entered for counts what it asks for.
      for (const name of Object.keys(properties).sort(compareNames)) {
        const child = childOf(value, name);
        const field = properties[name];
        if (child !== undefined) visit(field, joinKey(at, name), child, depth + 1);
        else if (
          keys.has(name) &&
          childOf(field, "excluded") !== true &&
          holdsObject(field, resolve)
        )
          visit(field, joinKey(at, name), {}, depth + 1, followed);
      }
    }
    const { additionalProperties } = resolved;
    if (isNode(additionalProperties))
      for (const name of Object.keys(value).sort(compareNames))
        if (!properties || !hasOwn(properties, name))
          visit(additionalProperties, joinKey(at, name), childOf(value, name), depth + 1);
  };
  visit(node, "", value);
  return { required, missing };
}
