import {
  childOf,
  followNode,
  inputsOf,
  isNode,
  isPlainObject,
  referenceOf,
  type Resolve,
} from "./engine.js";
import { nonNullBranch, takesNull } from "./derived.js";
import { inputsOfSource, readKeywords } from "./keywords.js";
import { assignOwn, formatSteps, joinKey, parsePath, type PathStep } from "./paths.js";
import { variantsOf } from "./variants.js";
import {
  childPath,
  forEachChild,
  joinDots,
  ownerOf,
  placed,
  someNode,
  writesOf,
  type Written,
} from "./view.js";

type Node = Record<string, unknown>;

/** A node with the shapes of its `oneOf` as an operation that writes some leaves them. */
function reshapedBy({ op, value }: Node, { before, rest }: Written, resolve: Resolve): Node {
  const node = followNode(before, resolve);
  const shapes = childOf(node, "oneOf");
  // The whole list, one shape in the place of another, or one beside the others.
  const others = (Array.isArray(shapes) ? shapes : []).filter(
    (_shape, at) => op !== "set" || (rest.length > 1 && at !== rest[1]),
  );
  return assignOwn({}, node, { oneOf: others.concat(value) });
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

/** Whether a field's rules can take an object, so it can be there with nothing in it. */
function canHoldObject(field: unknown, resolve: Resolve): boolean {
  const node =
    isNode(field) && typeof field.schema === "string" ? referenceOf(field, resolve) : field;
  return (
    isNode(node) && (node.type === "object" || isNode(node.properties) || Array.isArray(node.oneOf))
  );
}

/** Calls `then` with a node past its references, and with those followed at this place so far. */
function pastReferences(
  node: unknown,
  resolve: Resolve,
  seen: ReadonlyArray<string>,
  then: (node: Node, seen: ReadonlyArray<string>) => void,
): void {
  if (!isNode(node)) return;
  const key = node.schema;
  if (typeof key !== "string") then(node, seen);
  else if (seen.indexOf(key) === -1)
    pastReferences(referenceOf(node, resolve), resolve, [...seen, key], then);
}

/**
 * Collects the names of an object's own fields, its variants' too, and of those
 * it requires, since an open object can require a key it does not list.
 */
function ownFields(
  from: unknown,
  resolve: Resolve,
  listed: Set<string>,
  required: Set<string>,
  seen: ReadonlyArray<string> = [],
): void {
  pastReferences(from, resolve, seen, (node, followed) => {
    if (isNode(node.properties)) Object.keys(node.properties).forEach((name) => listed.add(name));
    if (Array.isArray(node.required)) node.required.forEach((name) => required.add(String(name)));
    if (Array.isArray(node.oneOf))
      node.oneOf.forEach((branch) => ownFields(branch, resolve, listed, required, followed));
  });
}

/** Collects the path of everything inside a node at a place, at every depth. */
function pathsInside(
  from: unknown,
  at: string,
  resolve: Resolve,
  found: Set<string>,
  seen: ReadonlyArray<string> = [],
): void {
  pastReferences(from, resolve, seen, (node, followed) =>
    forEachChild(node, (child, name, many) => {
      const path = childPath(at, name, many);
      if (name || many) found.add(path);
      pathsInside(child, path, resolve, found, followed);
    }),
  );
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
  // The places that hold an object, which is there once it is asked for, even with no value in it,
  // and the fields it then requires.
  const objects = new Map<string, string[]>();
  // The places whose `required` a mutation writes, and those it writes whole, which can change
  // what an object always requires.
  const rewritten: string[] = [];
  // The fields mutations require in an object, by the object's place.
  const brought = new Map<string, string[]>();
  // What mutations write, by its place, and the fields they write whole, which the schema need not list.
  const parts: { at: string; part: unknown }[] = [];
  const wholes: { at: string; owner: string; inBranch: boolean }[] = [];
  // The field that tells an object's variants apart, by the object's place.
  const telling = new Map<string, string>();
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
  // Choosing another variant takes away the fields of the one before.
  const takesAway = (by: string, field: string) => {
    add(by, field, true);
    decides.push({ by, field, excludes: true });
  };
  const choose = (current: Node, at: string): void => {
    const variants = variantsOf(current, resolve);
    // Items that repeat, and a value that fits no shape or several, are told at the list and the choice.
    if (current.uniqueItems === true || (!variants && !nonNullBranch(current, resolve)))
      addSelf(at);
    if (!variants) return;
    const by = joinKey(at, variants.key);
    telling.set(at, by);
    for (const branch of variants.branches)
      for (const name of Object.keys(branch.node.properties as Node))
        takesAway(by, joinKey(at, name));
  };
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
      const { part, inBranch } = written;
      const place = placed(at, written.at);
      const whole = !written.rest.length;
      const fields = changedFields(operation, written, listed, resolve);
      // A field written whole, or in another variant, is excluded, or not, as what is written says.
      const excludes =
        whole ||
        written.rest[0] === "oneOf" ||
        (isNode(part) && someNode(part, resolve, (each) => each.excluded !== undefined));
      if (whole || written.rest[0] === "required") rewritten.push(place);
      parts.push({ at: place, part });
      if (whole && written.owner !== undefined)
        wholes.push({ at: place, owner: placed(at, written.owner), inBranch });
      const names = brought.get(place) || [];
      brought.set(place, names);
      namesIn(childOf(part, "required"), names);
      inputsOf(mutation.conditions, (path) =>
        fields.forEach((field) => {
          add(join(path), placed(at, field), !listsFields(written));
          if (excludes || written.rest[0] === "required")
            decides.push({ by: join(path), field: placed(at, field), excludes });
        }),
      );
      // What it writes reads once the mutation matches, as what the node holds does.
      visit(part, place, seen, ownerOf(at, written, owner));
      if (written.rest[0] === "oneOf" && operation.op !== "remove")
        choose(reshapedBy(operation, written, resolve), place);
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
    choose(current, at);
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
  for (const { at, owner, inBranch } of wholes) {
    const by = inBranch && telling.get(owner);
    if (by) takesAway(by, at);
  }
  const added = new Set(wholes.map(({ at }) => at));
  for (const { at, part } of parts) pathsInside(part, at, resolve, added);
  // An optional object left with no values once read is not there, so each field inside one
  // decides whether its own fields are asked for, at every depth, the fields mutations add too.
  // One its parent always requires is there whatever its fields hold, so they decide nothing.
  const optional = (
    child: unknown,
    path: string,
    always: boolean,
    seen: ReadonlyArray<string>,
  ): void => {
    if (!canHoldObject(child, resolve)) return;
    const listed = new Set<string>();
    const required = new Set<string>(brought.get(path) || []);
    ownFields(child, resolve, listed, required, seen);
    const paths = (names: Set<string>) => Array.from(names, (name) => joinKey(path, name));
    // Two variants can each hold a group of one name.
    objects.set(path, (objects.get(path) || []).concat(paths(required)));
    if (always) return;
    required.forEach((name) => listed.add(name));
    const fields = paths(listed);
    const found = new Set<string>();
    pathsInside(child, path, resolve, found, seen);
    added.forEach((field) => isInside(field, path) && found.add(field));
    found.forEach((read) => fields.forEach((field) => add(read, field)));
  };
  const optionals = (from: unknown, at: string, seen: ReadonlyArray<string>): void =>
    pastReferences(from, resolve, seen, (current, followed) =>
      forEachChild(current, (child, name, many) => {
        const path = childPath(at, name, many);
        // Items, open values and branches are never left out for being empty, and a mutation can
        // change what the parent requires.
        const always =
          !name ||
          (Array.isArray(current.required) &&
            current.required.indexOf(name) !== -1 &&
            rewritten.indexOf(at) === -1 &&
            !takesNull(child, resolve));
        optional(child, path, always, followed);
        optionals(child, path, followed);
      }),
    );
  optionals(node, "", []);
  for (const { at, part } of parts) {
    if (added.has(at)) optional(part, at, false, []);
    optionals(part, at, []);
  }
  for (const { by, field, excludes } of decides)
    if (!excludes) (objects.get(field) || []).forEach((required) => add(by, required));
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
  // Rules read an excluded field as absent, which changes what holds it too, and an empty object
  // as there only once it is asked for. So what decides either decides what they answer too,
  // through as many fields as decide about one another in turn.
  const leads = new Map<string, Set<string>>();
  const known = new Set([...Array.from(index.keys()), ...decides.map(({ by }) => by)]);
  for (const { by, field, excludes } of decides)
    known.forEach((read) => {
      if (
        read === field
          ? excludes || objects.has(field)
          : excludes && (isInside(read, field) || isInside(field, read))
      )
        put(leads, by, read);
    });
  // What each field names before any of this is added, since a walk reaches every step itself.
  const own = new Map(Array.from(index, ([read, targets]) => [read, Array.from(targets)]));
  leads.forEach((_reads, by) => {
    // A set walks what is added to it on the way too.
    const found = new Set([by]);
    found.forEach((read) => (leads.get(read) || []).forEach((next) => found.add(next)));
    found.forEach((read) =>
      (own.get(read) || []).forEach((target) => add(by, target, reaches(read, target))),
    );
  });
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
