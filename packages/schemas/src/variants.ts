import {
  annotationsOf,
  childOf,
  followNode,
  isNode,
  isPlainObject,
  resolveNode,
  sameJson,
  type Resolve,
} from "./engine.js";
import { isObjectNode, nonNullBranch } from "./derived.js";
import { assignOwn, compareNames, hasOwn, setOwn } from "./paths.js";

type Node = Record<string, unknown>;

/** A `oneOf` whose branches are objects told apart by one field, which holds another constant in each. */
export interface Variants {
  /** The field that tells the branches apart, such as `method`. */
  readonly key: string;
  readonly branches: ReadonlyArray<{ readonly node: Node; readonly value: unknown }>;
}

interface Known {
  /** The references that what is found rests on: the branches that are one, and their fields that are. */
  readonly references: ReadonlyArray<unknown>;
  /** The schemas those led through, since a later datafile can change any of them. */
  readonly led: ReadonlyArray<unknown>;
  /** Whose schemas they were last compared with, and in which edition, since asking that is cheaper. */
  by: Resolve;
  edition: number;
  readonly found?: Variants;
  readonly settled: Map<number, Node>;
}

const known = new WeakMap<object, Known>();

const fieldsOf = (node: Node): Node => (isNode(node.properties) ? node.properties : {});

/** The constant a branch's field holds, or undefined for a field that holds no one text, number or boolean. */
function constantAt(branch: Node, key: string, resolve: Resolve): unknown {
  const fields = fieldsOf(branch);
  const value = hasOwn(fields, key) ? followNode(fields[key], resolve)?.const : undefined;
  return value === null || typeof value === "object" ? undefined : value;
}

function find(nodes: ReadonlyArray<unknown>, resolve: Resolve): Variants | undefined {
  const branches = nodes.filter(
    (node): node is Node =>
      isNode(node) &&
      isNode(node.properties) &&
      (node.type === undefined || node.type === "object"),
  );
  if (branches.length < 2 || branches.length !== nodes.length) return undefined;
  // In name order, so every SDK finds the same one. Lint refuses a second.
  for (const key of Object.keys(fieldsOf(branches[0])).sort(compareNames)) {
    const values = branches.map((branch) => constantAt(branch, key, resolve));
    const distinct = values.every(
      (value, index) => value !== undefined && values.indexOf(value) === index,
    );
    if (distinct)
      return { key, branches: branches.map((node, index) => ({ node, value: values[index] })) };
  }
  return undefined;
}

const isReference = (node: unknown): boolean => typeof childOf(node, "schema") === "string";

/** Every schema that references lead through, each once. */
function ledThrough(references: ReadonlyArray<unknown>, resolve: Resolve): unknown[] {
  const led: unknown[] = [];
  for (const reference of references)
    for (let at = reference; isReference(at); ) {
      at = resolve.node((at as Node).schema as string);
      if (led.indexOf(at) !== -1) break;
      led.push(at);
    }
  return led;
}

function knownOf(node: Node, resolve: Resolve): Known | undefined {
  if (!Array.isArray(node.oneOf)) return undefined;
  const entry = known.get(node);
  // Asked on every validation of the node, so branches that reference nothing are followed once.
  if (entry) {
    if (entry.references.length === 0) return entry;
    const edition = resolve.edition();
    if (entry.by === resolve && entry.edition === edition) return entry;
    const led = ledThrough(entry.references, resolve);
    if (led.length === entry.led.length && led.every((each, index) => each === entry.led[index])) {
      entry.by = resolve;
      entry.edition = edition;
      return entry;
    }
  }
  const nodes = node.oneOf.map((branch) => followNode(branch, resolve));
  // A branch that is the node itself would be a variant of itself without end, which lint refuses.
  if (nodes.indexOf(node) !== -1) return undefined;
  // A field's reference can give a branch the value that tells it apart.
  const fields = nodes.map((each) => {
    const held = each ? fieldsOf(each) : {};
    return Object.keys(held).map((key) => held[key]);
  });
  const references = node.oneOf.concat(...fields).filter(isReference);
  const made = {
    references,
    led: ledThrough(references, resolve),
    by: resolve,
    edition: resolve.edition(),
    found: find(nodes, resolve),
    settled: new Map(),
  };
  known.set(node, made);
  return made;
}

/** Whether a field holds an object: its own, a schema's it references, a nullable one or one with variants. */
export function holdsObject(field: unknown, resolve: Resolve): boolean {
  const node = resolveNode(field, resolve);
  return Boolean(node && (isObjectNode(node) || isObjectNode(nonNullBranch(node, resolve))));
}

/** The variants a node has, or undefined for one that has none. */
export function variantsOf(node: Node, resolve: Resolve): Variants | undefined {
  return knownOf(node, resolve)?.found;
}

/** The branch a value says it is, or -1 while its field is missing or holds no branch's constant. */
function chosen({ key, branches }: Variants, value: unknown): number {
  const given = childOf(value, key);
  return branches.findIndex((branch) => sameJson(branch.value, given));
}

/**
 * The field that tells the variants apart, as a form offers it: a choice of
 * every variant, with what each branch's annotations say about it, under what
 * the node itself says of the field beside its `oneOf`.
 */
function choiceOf(node: Node, { key, branches }: Variants, resolve: Resolve): unknown {
  const shared = childOf(node.properties, key);
  if (isPlainObject(shared) && (shared.schema !== undefined || shared.enum !== undefined))
    return shared;
  const options: Node = {};
  branches.forEach(({ value }, index) => {
    const said: Node = assignOwn({}, annotationsOf((node.oneOf as unknown[])[index], resolve));
    delete said.order;
    if (Object.keys(said).length > 0)
      setOwn(options, typeof value === "string" ? value : JSON.stringify(value), said);
  });
  const own = isPlainObject(shared) ? shared : {};
  // Followed, since a reference left in would lead to the first branch's constant for every branch.
  const first = fieldsOf(branches[0].node)[key];
  const rules = followNode(first, resolve);
  const messages = assignOwn({}, childOf(rules, "messages"), childOf(first, "messages"));
  const choice: Node = assignOwn({}, rules, { messages }, own, {
    enum: branches.map(({ value }) => value),
    annotations: assignOwn({ options }, own.annotations),
  });
  delete choice.const;
  return choice;
}

/** A node with one of its branches, or none, as one object: the shared fields, then the branch's own. */
function settle(node: Node, variants: Variants, index: number, resolve: Resolve): Node {
  const branch: Node = index === -1 ? {} : variants.branches[index].node;
  const listed = (first: unknown, second: unknown): unknown[] =>
    (Array.isArray(first) ? first : []).concat(Array.isArray(second) ? second : []);
  const maps = (keyword: string) => assignOwn({}, node[keyword], branch[keyword]);
  const order = listed(childOf(node.annotations, "order"), childOf(branch.annotations, "order"));
  const required = listed([variants.key], listed(node.required, branch.required));
  const settled: Node = {
    type: "object",
    properties: assignOwn({}, maps("properties"), {
      [variants.key]: choiceOf(node, variants, resolve),
    }),
    required: required.filter((key, at) => required.indexOf(key) === at),
    annotations: assignOwn({}, node.annotations, order.length > 0 ? { order } : undefined),
    // Nobody can say which keys are extra before a variant is chosen.
    additionalProperties:
      index === -1 ? true : (branch.additionalProperties ?? node.additionalProperties),
  };
  if (node.dependentRequired || branch.dependentRequired)
    settled.dependentRequired = maps("dependentRequired");
  // The node's own messages, mutations and issues apply around its variants, and a branch's inside it.
  for (const keyword of ["oneOf", "messages", "issues"])
    if (branch[keyword] !== undefined) settled[keyword] = branch[keyword];
  if (Array.isArray(branch.mutations)) {
    const shared = listed([variants.key], node.required);
    settled.mutations = branch.mutations.map((mutation: Node) => ({
      ...mutation,
      operations: (mutation.operations as Node[]).map((each) => beside(each, node, shared)),
    }));
  }
  return settled;
}

/**
 * A branch's operation on the variant it is part of. One that sets or removes
 * a whole list or map of the branch's, such as its `required`, leaves what the
 * node shares in place, and says which keys are its own.
 */
function beside(operation: Node, node: Node, required: unknown[]): Node {
  const { op, path, value } = operation;
  if (!Array.isArray(path) || path.length !== 1 || (op !== "set" && op !== "remove"))
    return operation;
  const [keyword] = path;
  if (keyword === "required")
    return {
      op: "set",
      path,
      value: required.concat(Array.isArray(value) ? value : []),
      own: Array.isArray(value) ? value : [],
    };
  if (keyword === "properties" || keyword === "dependentRequired")
    return {
      op: "set",
      path,
      value: assignOwn({}, node[keyword], value),
      own: Object.keys(value || {}),
    };
  return operation;
}

/**
 * A node with variants as one object for a value: its shared fields with those
 * of the variant the value says it is, and with none of any variant before it
 * says. Undefined for a node without variants. The same object each time, so
 * what is compiled from it is kept.
 */
export function variantFor(node: Node, value: unknown, resolve: Resolve): Node | undefined {
  const entry = knownOf(node, resolve);
  if (!entry || !entry.found) return undefined;
  return settledAt(node, entry, chosen(entry.found, value), resolve);
}

/** The first variant that has a field the variants do not share, for a path no value has chosen one for. */
export function variantWith(node: Node, key: string, resolve: Resolve): Node | undefined {
  const entry = knownOf(node, resolve);
  if (!entry || !entry.found) return undefined;
  const index = entry.found.branches.findIndex(({ node: branch }) => hasOwn(fieldsOf(branch), key));
  return settledAt(node, entry, index, resolve);
}

/** The nodes of variants no value has chosen yet, which take any key only until one is chosen. */
const unchosen = new WeakSet<object>();

function settledAt(node: Node, entry: Known, index: number, resolve: Resolve): Node {
  let settled = entry.settled.get(index);
  if (!settled) {
    entry.settled.set(index, (settled = settle(node, entry.found!, index, resolve)));
    if (index === -1) unchosen.add(settled);
  }
  return settled;
}

/**
 * Whether a node is a variant no value has chosen, whose `additionalProperties`
 * says only that nobody can tell an extra key yet, not that any key is a field.
 */
export function isUnchosen(node: object): boolean {
  return unchosen.has(node);
}

/** Each variant as one object, with its own constant, for what describes every one, such as types. */
export function variantObjects(node: Node, resolve: Resolve): Node[] | undefined {
  const entry = knownOf(node, resolve);
  if (!entry || !entry.found) return undefined;
  const { key, branches } = entry.found;
  return branches.map((branch, index) => {
    const settled = settledAt(node, entry, index, resolve);
    const properties = { [key]: fieldsOf(branch.node)[key] };
    return assignOwn({}, settled, { properties: assignOwn({}, settled.properties, properties) });
  });
}

/** Whether a field belongs to one of a node's variants, rather than to them all. */
export function ofVariant(node: Node, key: string, resolve: Resolve): boolean {
  const variants = variantsOf(node, resolve);
  return !!variants && variants.branches.some((branch) => hasOwn(fieldsOf(branch.node), key));
}

/** The fields a value holds that belong only to variants it is not, such as a card's on a bank transfer. */
export function strayFields(node: Node, value: unknown, resolve: Resolve): string[] {
  const variants = variantsOf(node, resolve);
  if (!variants || !isPlainObject(value)) return [];
  const own = fieldsOf(variantFor(node, value, resolve)!);
  return Object.keys(value).filter((key) => !hasOwn(own, key) && ofVariant(node, key, resolve));
}
