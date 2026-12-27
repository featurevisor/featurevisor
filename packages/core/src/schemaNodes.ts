/**
 * Reading schema nodes as schema files and datafiles hold them, without
 * knowing their shape: lint, the builder, code generation and diff share these.
 */

import { applyVariableOperations } from "@featurevisor/sdk";
import {
  pastReference,
  variantObjects,
  variantsOf as findVariants,
  type Variants,
} from "@featurevisor/schemas/internal";
import type { VariableMutations } from "@featurevisor/types";

import { mutationEntries } from "./builder/mutationEntries";
import { compileVariableMutation } from "./builder/variableOverrideProgram";

export type SchemaNode = Record<string, unknown>;

/** Whether a value is an object that is not an array, as a schema node is. */
export function isSchemaNode(value: unknown): value is SchemaNode {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function hasOwn(object: object, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

/**
 * The node a `schema` reference leads to, through any chain of them, or
 * undefined when a reference names no schema or comes back to one it passed.
 */
export function resolveSchemaNode(
  node: unknown,
  schemasByKey: Record<string, unknown>,
  seen = new Set<string>(),
): SchemaNode | undefined {
  if (!isSchemaNode(node)) return undefined;
  if (typeof node.schema !== "string") return node;
  if (seen.has(node.schema)) return undefined;
  seen.add(node.schema);
  return resolveSchemaNode(schemasByKey[node.schema], schemasByKey, seen);
}

/** What says something of a schema's file or its annotations, and of no value. */
export const ABOUT_KEYS: readonly string[] = [
  "description",
  "promotable",
  "metadata",
  "tags",
  "embed",
  "annotationsSchema",
  "optionSchema",
];

/** What a schema's root holds for its own file, which no use of the schema repeats. */
const FILE_KEYS = [...ABOUT_KEYS, "mutations", "issues"];

/** A schema as one use of it has it: its rules, under what the use says beside the reference. */
function schemaInUse(schema: SchemaNode, use: SchemaNode, keep: readonly string[]): SchemaNode {
  const copy: SchemaNode = { ...schema };
  for (const key of FILE_KEYS) if (!keep.includes(key)) delete copy[key];
  // Of the schema's annotations, only those its rules judge, since the rest are checked in its own file.
  const { default: value, examples } = (schema.annotations || {}) as SchemaNode;
  const judged = { default: value, examples };
  for (const [key, own] of [
    ["annotations", judged],
    ["messages", schema.messages],
  ] as const) {
    const entries = Object.entries({ ...(own as object), ...(use[key] as object) });
    const given = entries.filter(([, each]) => each !== undefined);
    if (given.length > 0) copy[key] = Object.fromEntries(given);
    else delete copy[key];
  }
  if (use.excluded !== undefined) copy.excluded = use.excluded;
  return copy;
}

/** More references than any chain of them has, which a loop of references reaches. */
const MOST_REFERENCES = 128;

/**
 * A copy of a node with each reference that a path goes on past replaced by
 * the schema it leads to, so what a mutation does to one use of a schema can be
 * checked, or typed, as if the schema were written there. `keep` names what of
 * the schema's own file stays: its mutations for types, and nothing for lint,
 * which checks each schema in its own file. Where `written` is given, it gains
 * each place a reference was written out, relative to the node, and the schema
 * it came from.
 */
export function inlineReferences<T>(
  node: T,
  path: ReadonlyArray<unknown>,
  schemasByKey: Record<string, unknown>,
  keep: readonly string[] = [],
  written?: { at: ReadonlyArray<unknown>; schema: string }[],
): T {
  let copy: unknown = node;
  for (let count = 0; count < MOST_REFERENCES; count++) {
    const reference = pastReference(copy, path);
    if (!reference) break;
    const use = reference.reduce<any>((current, part) => current[part as string], copy);
    const schema = schemasByKey[use.schema];
    if (!isSchemaNode(schema)) break;
    if (written) written.push({ at: reference, schema: use.schema });
    const inUse = schemaInUse(schema, use, keep);
    copy =
      reference.length === 0
        ? inUse
        : applyVariableOperations(copy as never, [
            { op: "set", path: reference as never, value: inUse as never },
          ]);
  }
  return copy as T;
}

/**
 * A node's list of mutations as the schemas package reads them, each `mutate`
 * compiled into the operations a datafile carries, since the package applies
 * operations and parses no notation. A mutation that does not compile has
 * none, since lint reports it in its own place. Anything else, such as a
 * schema's mutations by environment, stays as it is.
 */
export function compiledMutations(list: unknown): unknown {
  if (!Array.isArray(list)) return list;
  return list.map((mutation) => {
    if (!isSchemaNode(mutation) || mutation.mutate === undefined) return mutation;
    const { mutate, ...rest } = mutation;
    let operations: unknown[] = [];
    try {
      operations = mutationEntries(mutate as VariableMutations).map(([notation, value]) =>
        compileVariableMutation(notation, value),
      );
    } catch {
      // Lint reports a mutation that does not compile.
    }
    const compiled: SchemaNode = { ...rest, operations };
    if (rest.mutations !== undefined) compiled.mutations = compiledMutations(rest.mutations);
    return compiled;
  });
}

const forPackage = new WeakMap<object, SchemaNode>();

/**
 * A node as the schemas package reads its variants: its own mutations, and
 * those of each branch written in place, compiled. The same copy each time,
 * since the package keeps what it settles for a node.
 */
function forVariants(node: SchemaNode): SchemaNode {
  const mutates = (each: unknown): each is SchemaNode =>
    isSchemaNode(each) && Array.isArray(each.mutations);
  const branches = Array.isArray(node.oneOf) ? node.oneOf : [];
  if (!mutates(node) && !branches.some(mutates)) return node;
  let copy = forPackage.get(node);
  if (!copy) {
    copy = { ...node };
    if (mutates(node)) copy.mutations = compiledMutations(node.mutations);
    if (branches.some(mutates))
      copy.oneOf = branches.map((branch) =>
        mutates(branch) ? { ...branch, mutations: compiledMutations(branch.mutations) } : branch,
      );
    forPackage.set(node, copy);
  }
  return copy;
}

/** What the schemas package reads references with, over a project's schemas. */
const readers = new WeakMap<object, never>();
function readerOf(schemasByKey: Record<string, unknown>): never {
  let reader = readers.get(schemasByKey);
  if (!reader) {
    let asked = 0;
    reader = {
      // Another each time, since the project's schemas can still be read in while some are checked.
      edition: () => asked++,
      node: (key: string) => {
        const node = schemasByKey[key];
        return isSchemaNode(node) ? forVariants(node) : node;
      },
    } as never;
    readers.set(schemasByKey, reader);
  }
  return reader;
}

/**
 * The variants of a node: a `oneOf` whose branches are objects that each give
 * one field another constant, and that field's name. Undefined for any other.
 */
export function variantsOf(
  node: unknown,
  schemasByKey: Record<string, unknown>,
): Variants | undefined {
  return isSchemaNode(node) ? findVariants(node, readerOf(schemasByKey)) : undefined;
}

/**
 * The branches of a `oneOf`, each variant as one object with the fields the
 * node shares with it, so a value is checked, and typed, by one branch alone.
 */
export function branchesOf(node: SchemaNode, schemasByKey: Record<string, unknown>): unknown[] {
  return variantObjects(forVariants(node), readerOf(schemasByKey)) ?? (node.oneOf as unknown[]);
}

/**
 * What a schema inside a node reads its fields from, `whole` being what the
 * node reads its own from: a variant as one object with the fields beside its
 * `oneOf`, as its value holds them, and any other schema itself.
 */
export function wholeChild(
  whole: SchemaNode,
  child: unknown,
  [keyword, index]: (string | number)[],
  schemasByKey: Record<string, unknown>,
): SchemaNode {
  return (
    keyword === "oneOf" ? branchesOf(whole, schemasByKey)[index as number] : child
  ) as SchemaNode;
}

/**
 * The node a reference leads to, with every field it can have: for one with
 * variants, those of each, and for an object that can be null, those of its
 * other branch. For checks of a field's name, whatever the value will be.
 */
export function withEveryField(
  node: unknown,
  schemasByKey: Record<string, unknown>,
): SchemaNode | undefined {
  const resolved = resolveSchemaNode(node, schemasByKey);
  if (!resolved || !Array.isArray(resolved.oneOf)) return resolved;
  const branches = branchesOf(resolved, schemasByKey)
    .filter((branch) => !(isSchemaNode(branch) && branch.const === null))
    .map((branch) => withEveryField(branch, schemasByKey));
  const objects = branches.filter((branch) => isSchemaNode(branch?.properties));
  if (objects.length === 0 || objects.length < branches.length) return resolved;
  const variants = variantsOf(resolved, schemasByKey);
  if (branches.length > 1 && !variants) return resolved;
  const properties = Object.assign({}, ...objects.map((branch) => branch!.properties));
  if (variants) properties[variants.key] = variantChoice(resolved, variants, schemasByKey);
  return { ...objects[0], ...resolved, type: "object", properties };
}

/**
 * The field that tells variants apart, holding any variant's value rather
 * than one branch's constant: what the node says of it beside its `oneOf`
 * when that lists the values, or else the first variant's field, under what
 * the node says of it, with every variant's value.
 */
function variantChoice(
  node: SchemaNode,
  { key, branches }: Variants,
  schemasByKey: Record<string, unknown>,
): SchemaNode {
  const shared = isSchemaNode(node.properties) ? node.properties[key] : undefined;
  if (isSchemaNode(shared) && (shared.schema !== undefined || shared.enum !== undefined))
    return shared;
  const fields = branches[0].node.properties as SchemaNode;
  const choice: SchemaNode = {
    ...resolveSchemaNode(fields[key], schemasByKey),
    ...(isSchemaNode(shared) ? shared : {}),
    enum: branches.map(({ value }) => value),
  };
  delete choice.const;
  return choice;
}

/** Whether a node is a `oneOf` whose every branch is a `const`, a list of choices like an `enum`. */
export function isChoiceList(node: unknown, schemasByKey: Record<string, unknown>): boolean {
  return (
    isSchemaNode(node) &&
    Array.isArray(node.oneOf) &&
    node.oneOf.length > 0 &&
    node.oneOf.every((branch) => {
      const resolved = resolveSchemaNode(branch, schemasByKey);
      return Boolean(resolved && "const" in resolved);
    })
  );
}

/**
 * Calls `visit` with each schema directly inside a node and the path parts
 * that lead to it, in this order: every property, `items`, then
 * `additionalProperties` when they are schemas, and every `oneOf` branch.
 */
export function forEachSchemaChild(
  node: SchemaNode,
  visit: (child: unknown, path: (string | number)[]) => void,
): void {
  if (isSchemaNode(node.properties)) {
    for (const [key, child] of Object.entries(node.properties)) visit(child, ["properties", key]);
  }
  if (isSchemaNode(node.items)) visit(node.items, ["items"]);
  if (isSchemaNode(node.additionalProperties)) {
    visit(node.additionalProperties, ["additionalProperties"]);
  }
  if (Array.isArray(node.oneOf))
    node.oneOf.forEach((branch, index) => visit(branch, ["oneOf", index]));
}

/**
 * A copy of a node with each schema directly inside it, as `forEachSchemaChild`
 * visits them, replaced by what `map` returns. Every key keeps its place.
 */
export function mapSchemaChildren(
  node: SchemaNode,
  map: (child: unknown, path: (string | number)[]) => unknown,
): SchemaNode {
  const copy: SchemaNode = { ...node };
  if (isSchemaNode(node.properties)) {
    copy.properties = Object.fromEntries(
      Object.entries(node.properties).map(([key, child]) => [key, map(child, ["properties", key])]),
    );
  }
  if (isSchemaNode(node.items)) copy.items = map(node.items, ["items"]);
  if (isSchemaNode(node.additionalProperties)) {
    copy.additionalProperties = map(node.additionalProperties, ["additionalProperties"]);
  }
  if (Array.isArray(node.oneOf))
    copy.oneOf = node.oneOf.map((branch, index) => map(branch, ["oneOf", index]));
  return copy;
}

/**
 * Where a mutation's operation path ends, read as a schema is shaped: at a
 * node, at a node's fields under `properties`, at its `oneOf` branches, at a
 * node's `schema` reference, at a node's `mutations` or `issues`, or outside
 * the schema's nodes, such as at `required`, a message or an annotation. A
 * field named `issues` or `schema` under `properties` is a field.
 */
export type SchemaPathEnd = "node" | "fields" | "branches" | "reference" | "rules" | "outside";

export function schemaPathEnd(path: ReadonlyArray<unknown>): SchemaPathEnd {
  let position: "node" | "fields" | "branches" | "reference" = "node";
  for (const part of path) {
    // A path that goes on past a reference reaches into the key it names, which is no node.
    if (position === "reference") return "outside";
    if (position !== "node") {
      position = "node";
      continue;
    }
    if (part === "mutations" || part === "issues") return "rules";
    if (part === "properties") position = "fields";
    else if (part === "oneOf") position = "branches";
    else if (part === "schema") position = "reference";
    else if (part !== "items" && part !== "additionalProperties") return "outside";
  }
  return position;
}

/**
 * The schema nodes a value written at an end holds, with the path parts that
 * lead to each from the value: the value itself at a node, each field's at a
 * node's fields, and each branch, or the one appended, at its branches. A
 * value written at a reference is a schema's key, which holds no node.
 */
export function writtenSchemaNodes(
  end: SchemaPathEnd,
  value: unknown,
): { node: unknown; path: (string | number)[] }[] {
  if (end === "node") return [{ node: value, path: [] }];
  if (end === "fields") {
    return isSchemaNode(value)
      ? Object.entries(value).map(([key, node]) => ({ node, path: [key] }))
      : [];
  }
  if (end === "branches") {
    return Array.isArray(value)
      ? value.map((node, index) => ({ node, path: [index] }))
      : [{ node: value, path: [] }];
  }
  return [];
}

/**
 * Calls `visit` with each mutation of a node's `mutations`, a list or, at a
 * schema's root, a list per environment, and each one nested under them.
 */
export function forEachSchemaMutation(
  mutations: unknown,
  visit: (mutation: SchemaNode) => void,
): void {
  const lists = Array.isArray(mutations)
    ? [mutations]
    : isSchemaNode(mutations)
      ? Object.values(mutations).filter(Array.isArray)
      : [];
  for (const list of lists) {
    for (const mutation of list) {
      if (!isSchemaNode(mutation)) continue;
      visit(mutation);
      forEachSchemaMutation(mutation.mutations, visit);
    }
  }
}

/**
 * A node's `mutations` or `issues`: its list, or at a schema's root a list for
 * each environment, with the path parts that lead to each.
 */
export function schemaEntryLists(
  entries: unknown,
): { list: unknown[]; path: string[]; environment?: string }[] {
  if (Array.isArray(entries)) return [{ list: entries, path: [] }];
  if (!isSchemaNode(entries)) return [];
  return Object.entries(entries)
    .filter((entry): entry is [string, unknown[]] => Array.isArray(entry[1]))
    .map(([environment, list]) => ({ list, path: [environment], environment }));
}

/** Whether a value says nothing was entered, as applications read it where a field says `blank: absent`. */
function isBlankValue(value: unknown): boolean {
  return value === null || (typeof value === "string" && value.trim() === "");
}

const ONE_VALUE = ["string", "integer", "number", "boolean"];

/**
 * Whether a field holds one value, which can be blank: not an object or a
 * list, nor a `oneOf` with a branch that is one, nor one whose `enum`, `const`
 * or branches list a blank value, such as a nullable field, whose `null` is an
 * answer. A reference is not, since the schema it names says it for itself.
 */
export function canBeBlank(
  node: unknown,
  schemasByKey: Record<string, unknown>,
  seen: unknown[] = [],
): boolean {
  if (!isSchemaNode(node) || seen.includes(node)) return false;
  if ("const" in node) return typeof node.const !== "object" && !isBlankValue(node.const);
  if (Array.isArray(node.enum) && node.enum.some((v) => typeof v === "object" || isBlankValue(v)))
    return false;
  if (Array.isArray(node.oneOf))
    return node.oneOf.every((branch) =>
      canBeBlank(resolveSchemaNode(branch, schemasByKey), schemasByKey, [...seen, node]),
    );
  if (node.schema !== undefined) return false;
  return node.type === undefined
    ? node.enum !== undefined
    : ONE_VALUE.includes(node.type as string);
}

/** Whether a schema's root embeds another schema for each environment. */
export function hasEmbed(schema: unknown): schema is SchemaNode & { embed: unknown } {
  return isSchemaNode(schema) && schema.embed !== undefined;
}

/** The schemas a schema embeds in any environment, once each, in the order it names them. */
export function getEmbeddedSchemas(schema: unknown): string[] {
  if (!isSchemaNode(schema) || !isSchemaNode(schema.embed)) return [];
  return [
    ...new Set(Object.values(schema.embed).filter((key): key is string => typeof key === "string")),
  ];
}
