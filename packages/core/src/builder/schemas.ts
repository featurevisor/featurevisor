import type {
  Conditions,
  DatafileSchema,
  Schema,
  SchemaAnnotations,
  SchemaIssueEntry,
  SchemaMutation,
  VariableMutationOperation,
  VariableMutations,
} from "@featurevisor/types";
import { applyVariableOperations } from "@featurevisor/sdk";
import { isDefaultRead, pastReference, READ_KEYWORDS } from "@featurevisor/schemas/internal";

import { compileConditions, getConditionReferences } from "../datasource/conditions";
import {
  featureFlagNode,
  featureVariableNode,
  segmentNode,
  variableNode,
} from "../datasource/dependencies";
import { visitConditionLocations } from "../datasource/conditionLocations";
import {
  canBeBlank,
  hasEmbed,
  isSchemaNode,
  mapSchemaChildren,
  schemaPathEnd,
  writtenSchemaNodes,
} from "../schemaNodes";
import { compileSchemaRead, getSchemaReadSources, writtenRead } from "../schemaReads";
import { getSchemaClosure, getSchemaReferences } from "../targeting";
import type { SchemaInputConfig } from "../config";
import { resolveForEnvironment, type InheritConfig } from "./environments";
import { generateHashFromString } from "./hashes";
import { mutationEntries } from "./mutationEntries";
import { compileVariableMutation } from "./variableOverrideProgram";

/**
 * Fields never delivered at any depth: for maintainers, and the choices
 * vocabulary, which can sit on any node and which lint has checked every
 * choice against.
 */
const MAINTAINER_FIELDS = ["description", "promotable", "optionSchema"];
/**
 * Fields only a schema's root has, never delivered. The annotations
 * vocabulary never reaches a datafile, since lint has checked every
 * annotation against it, and `embed` is resolved before a schema is.
 */
const ROOT_ONLY_FIELDS = ["metadata", "tags", "annotationsSchema", "embed"];

/** Every key a schema file may hold that no datafile delivers, at the root or below it. */
export const AUTHORING_ONLY_FIELDS: ReadonlyArray<string> = [
  ...MAINTAINER_FIELDS,
  ...ROOT_ONLY_FIELDS,
];

/**
 * The order a datafile writes a schema's keys in, whatever order its file has,
 * with any others after them in sorted order. Formatting a schema file then
 * never changes a datafile or a schema's `hash`, as fmt promises. It is the
 * builder's own, kept apart from fmt's house style, which may change freely.
 */
const DATAFILE_KEY_ORDER = [
  "type",
  "schema",
  "oneOf",
  "format",
  "enum",
  "const",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "pattern",
  "items",
  "minItems",
  "maxItems",
  "uniqueItems",
  "properties",
  "required",
  "dependentRequired",
  "additionalProperties",
  "excluded",
  "blank",
  "trim",
  "messages",
  "annotations",
  "mutations",
  "issues",
];

function datafileKeys(node: Record<string, unknown>): string[] {
  const keys = Object.keys(node);
  return [
    ...DATAFILE_KEY_ORDER.filter((key) => keys.includes(key)),
    ...keys.filter((key) => !DATAFILE_KEY_ORDER.includes(key)).sort(),
  ];
}

/**
 * Annotations a datafile keeps when it leaves the rest out, since a server
 * relies on them: `readOnly` locks a field, and `order` lists issues in the
 * order the form shows its fields.
 */
const KEPT_ANNOTATIONS = ["readOnly", "order"];

export interface DatafileSchemaOptions {
  /**
   * False leaves `annotations` out at every depth, for a target that only
   * serves a backend, all but `readOnly` and `order`.
   */
  annotations?: boolean;
  /** Writes mutations' conditions as JSON text, as features' are with the project's `stringify`. */
  stringify?: boolean;
  /** How fields read what people enter where they do not say, from the project's `schemaInput`. */
  input?: SchemaInputConfig;
  /** The project's schemas, for what a field's branches reference. */
  schemasByKey?: Record<string, Schema>;
}

/** A `mutate` map or list compiled into the operations the SDK applies, in order. */
export function compileMutate(mutate: VariableMutations): VariableMutationOperation[] {
  return mutationEntries(mutate).map(([key, value]) => compileVariableMutation(key, value));
}

/**
 * The root keys that list entries for every environment or, in a project with
 * environments, key a list by environment instead.
 */
export const ROOT_ENTRY_LISTS = ["mutations", "issues"] as const;

/** Whether a schema's root keys its mutations or its issues by environment, rather than listing them. */
export function hasEntriesByEnvironment(schema: unknown): boolean {
  return isSchemaNode(schema) && ROOT_ENTRY_LISTS.some((field) => isSchemaNode(schema[field]));
}

/**
 * The keys a schema that embeds keeps of its own. Everything else comes from
 * the schema it embeds, whose own values of these keys stay behind.
 */
export const EMBEDDING_ROOT_FIELDS = ["description", "tags", "metadata", "promotable"] as const;

/** Whether a schema is different in some environment: it embeds, or keys its root's mutations or issues by environment. */
export function variesByEnvironment(schema: unknown): boolean {
  return hasEmbed(schema) || hasEntriesByEnvironment(schema);
}

/**
 * The schema a schema embeds in an environment: its own entry, or else the
 * entry of the environment it inherits from, as rules are.
 */
export function getEmbeddedSchemaKey(
  schema: unknown,
  environment: string,
  config: InheritConfig,
): { key?: string; inheritedFrom?: string } {
  if (!isSchemaNode(schema) || !isSchemaNode(schema.embed)) return {};
  const { value, inheritedFrom } = resolveForEnvironment(
    schema.embed as Record<string, unknown>,
    environment,
    config,
  );
  return typeof value === "string"
    ? { key: value, ...(inheritedFrom ? { inheritedFrom } : {}) }
    : {};
}

/**
 * A schema as one environment has it: its root's mutations and issues for
 * that environment, each inherited as rules are, so an environment without a
 * list uses the one it inherits from and `[]` means none. A root that lists
 * them, or has none, is the same in every environment.
 *
 * A schema that embeds becomes the schema it embeds in that environment, as
 * that environment has it, under its own `description`, `tags`, `metadata`
 * and `promotable`, so targets select it by its own tags. `schemasByKey` holds
 * the project's schemas as written, to read it from. Embedding goes one step,
 * and lint reports a schema it cannot resolve, so this throws for one.
 */
export function resolveSchemaEnvironment(
  schema: Schema,
  environment: string | false | undefined,
  config: InheritConfig,
  schemasByKey: Record<string, Schema> = {},
): Schema {
  if (hasEmbed(schema)) {
    if (typeof environment !== "string")
      throw new Error("A schema that embeds needs a project with environments.");
    const { key } = getEmbeddedSchemaKey(schema, environment, config);
    const embedded = key !== undefined ? schemasByKey[key] : undefined;
    if (!embedded || hasEmbed(embedded))
      throw new Error(
        key === undefined
          ? `No schema to embed in "${environment}".`
          : `Schema "${key}", embedded in "${environment}", cannot be embedded.`,
      );
    const rules: Record<string, unknown> = {
      ...resolveSchemaEnvironment(embedded, environment, config),
    };
    const own: Record<string, unknown> = {};
    for (const field of EMBEDDING_ROOT_FIELDS) {
      delete rules[field];
      if (schema[field] !== undefined) own[field] = schema[field];
    }
    return { ...own, ...rules } as Schema;
  }
  if (!hasEntriesByEnvironment(schema)) return schema;
  const resolved: Record<string, unknown> = { ...schema };
  for (const field of ROOT_ENTRY_LISTS) {
    const byEnvironment = schema[field];
    if (!isSchemaNode(byEnvironment)) continue;
    delete resolved[field];
    const list =
      typeof environment === "string"
        ? resolveForEnvironment(byEnvironment as Record<string, unknown>, environment, config).value
        : undefined;
    if (Array.isArray(list) && list.length > 0) resolved[field] = list;
  }
  return resolved as Schema;
}

/**
 * A schema with what its datafile entry settles at build time already
 * settled, at every node: nested mutations and issues made flat, and the
 * leading run of mutations that always apply applied to the rules. Everything
 * else, `tags` and maintainers' fields included, stays. The builder reads
 * references from it, so a reference such a mutation replaces no longer
 * brings its schema into a datafile.
 */
export function settleSchema<T>(node: T): T {
  if (Array.isArray(node)) return node.map((item) => settleSchema(item)) as T;
  if (!isSchemaNode(node)) return node;
  return mapSchemaChildren(applyAlwaysMutations(flattenSchemaEntries(node)), (child) =>
    settleSchema(child),
  ) as T;
}

/** Conditions that must all match: an entry's and those of the entries it is nested in. */
function joinConditions(outer: Conditions | undefined, own: Conditions): Conditions {
  if (outer === undefined || outer === "*") return own;
  if (own === "*") return outer;
  const list = (conditions: Conditions) => (Array.isArray(conditions) ? conditions : [conditions]);
  return [...list(outer), ...list(own)] as Conditions;
}

/** A nested mutation made flat, with the flat entries that apply before it as its ancestors. */
export interface FlatSchemaMutation {
  mutation: SchemaMutation;
  ancestors: number[];
}

/**
 * Walks a list of entries and the lists nested in them under `nestedKey`, in
 * the order they apply, joining each one's conditions with its parent's.
 * `toFlat` makes the flat entry for one, or undefined for one that only
 * groups its children. Each flat entry's `ancestors` are the flat entries
 * before it that it is nested in.
 */
function flattenNested<Flat>(
  list: unknown,
  nestedKey: "mutations" | "issues",
  outer: Conditions | undefined,
  ancestors: number[],
  flat: Flat[],
  toFlat: (entry: any, conditions: Conditions, ancestors: number[]) => Flat | undefined,
): Flat[] {
  if (!Array.isArray(list)) return flat;
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const conditions = joinConditions(outer, entry.conditions);
    let chain = ancestors;
    const own = toFlat(entry, conditions, ancestors);
    if (own !== undefined) {
      flat.push(own);
      chain = [...ancestors, flat.length - 1];
    }
    flattenNested(entry[nestedKey], nestedKey, conditions, chain, flat, toFlat);
  }
  return flat;
}

/**
 * A node's mutations as a datafile carries them: flat, in the order they
 * apply, each nested one after its parent with its conditions joined with its
 * parent's, so it applies only when its parent does, after the parent's
 * change. A parent that only groups its children applies nothing itself.
 */
export function flattenSchemaMutations(
  list: unknown,
  outer?: Conditions,
  ancestors: number[] = [],
  flat: FlatSchemaMutation[] = [],
): FlatSchemaMutation[] {
  return flattenNested(
    list,
    "mutations",
    outer,
    ancestors,
    flat,
    (mutation: SchemaMutation, conditions, chain) =>
      mutation.mutate !== undefined
        ? {
            mutation: { key: mutation.key, conditions, mutate: mutation.mutate },
            ancestors: chain,
          }
        : undefined,
  );
}

/** A node's issues as a datafile carries them: flat, each nested entry's conditions joined with its parent's. */
function flattenSchemaIssues(
  list: unknown,
  outer?: Conditions,
  flat: SchemaIssueEntry[] = [],
): SchemaIssueEntry[] {
  return flattenNested(list, "issues", outer, [], flat, (entry: SchemaIssueEntry, conditions) =>
    entry.message !== undefined ? compileIssueEntry(entry, conditions) : undefined,
  );
}

/** An entry's params, each read among them as a datafile carries it. */
function compileParams(params: SchemaIssueEntry["params"]): SchemaIssueEntry["params"] {
  if (!isSchemaNode(params)) return params;
  return Object.fromEntries(
    Object.entries(params).map(([name, param]) => [name, compileSchemaRead(param)]),
  ) as SchemaIssueEntry["params"];
}

/** An issue with the fields a datafile carries, in their order, under the given conditions. */
function compileIssueEntry<C>(
  entry: SchemaIssueEntry,
  conditions: C,
): Omit<SchemaIssueEntry, "conditions"> & { conditions: C } {
  return {
    key: entry.key,
    conditions,
    ...(entry.path !== undefined ? { path: entry.path } : {}),
    ...(entry.params !== undefined ? { params: compileParams(entry.params) } : {}),
    message: entry.message,
  } as Omit<SchemaIssueEntry, "conditions"> & { conditions: C };
}

/** A node with its nested mutations and issues made flat, as a datafile carries them. */
export function flattenSchemaEntries<T>(node: T): T {
  const record = node as Record<string, unknown> | undefined;
  if (!isSchemaNode(record)) return node;
  const nests = (list: unknown, nested: string) =>
    Array.isArray(list) && list.some((entry) => isSchemaNode(entry) && nested in entry);
  if (!nests(record.mutations, "mutations") && !nests(record.issues, "issues")) return node;
  const flat: Record<string, unknown> = { ...record };
  if (Array.isArray(record.mutations))
    flat.mutations = flattenSchemaMutations(record.mutations).map(({ mutation }) => mutation);
  if (Array.isArray(record.issues)) flat.issues = flattenSchemaIssues(record.issues);
  return flat as T;
}

/**
 * A node with the mutations that always apply, those whose conditions are `*`
 * before any whose conditions can fail, applied to its rules, so a datafile
 * holds the changed rules and handles read them as the base. The rest stay
 * mutations, applied in order when a value is validated, and so does every one
 * from the first that goes on past a reference, since the schema it changes for
 * this use is another entry of the datafile.
 */
export function applyAlwaysMutations<T>(node: T): T {
  const record = node as Record<string, unknown> | undefined;
  const mutations =
    record && typeof record === "object" && Array.isArray(record.mutations)
      ? (record.mutations as SchemaMutation[])
      : undefined;
  if (!mutations) return node;
  let count = 0;
  const applies = (mutation: SchemaMutation | undefined) =>
    mutation?.conditions === "*" &&
    !compileMutate(mutation.mutate ?? {}).some(({ path }) => pastReference(record, path));
  while (count < mutations.length && applies(mutations[count])) count++;
  if (count === 0) return node;
  const base: Record<string, unknown> = { ...record };
  delete base.mutations;
  let rules: unknown = base;
  for (const mutation of mutations.slice(0, count))
    rules = applyVariableOperations(rules as never, compileMutate(mutation.mutate));
  const rest = mutations.slice(count);
  return (rest.length > 0 ? { ...(rules as object), mutations: rest } : rules) as T;
}

/** Every `conditions` a schema's mutations and issues hold, at any node. */
export function getSchemaConditions(schema: unknown): Conditions[] {
  const found: Conditions[] = [];
  visitConditionLocations("schema", schema, (_location, conditions) => {
    if (conditions !== undefined) found.push(conditions as Conditions);
  });
  return found;
}

/** What a schema's conditions can read that has a hash of its own: a segment, a feature or a global variable. */
export type SchemaReadKind = "segment" | "feature" | "variable";

/**
 * What a schema reads, at any node, in its conditions, its keywords and its
 * issues' params, by kind and key: segments, features for their flags and
 * variables, and global variables, as a feature's hash follows its conditions.
 */
function getSchemaReads(schema: unknown): [SchemaReadKind, string][] {
  const reads: [SchemaReadKind, string][] = [];
  for (const conditions of getSchemaConditions(schema)) {
    const references = getConditionReferences(conditions);
    references.segments.forEach((key) => reads.push(["segment", key]));
    references.features.forEach((key) => reads.push(["feature", key]));
    references.variables.forEach((key) => reads.push(["variable", key]));
  }
  for (const { feature, variable } of getSchemaReadSources(schema)) {
    if (typeof feature === "string") reads.push(["feature", feature]);
    else if (typeof variable === "string") reads.push(["variable", variable]);
  }
  return reads;
}

/**
 * The dependency roots a schema reads: segments, flags, feature variables and
 * global variables, those of its conditions first, in the order it lists them.
 */
export function getSchemaDependencyRoots(schema: unknown): string[] {
  const roots: string[] = [];
  for (const conditions of getSchemaConditions(schema)) {
    const references = getConditionReferences(conditions);
    references.segments.forEach((ref) => roots.push(segmentNode(ref)));
    references.features.forEach((ref) => roots.push(featureFlagNode(ref)));
    references.featureVariables.forEach(({ feature, variable }) =>
      roots.push(featureVariableNode(feature, variable)),
    );
    references.variables.forEach((ref) => roots.push(variableNode(ref)));
  }
  for (const { feature, variable } of getSchemaReadSources(schema)) {
    if (typeof variable !== "string") continue;
    roots.push(
      typeof feature === "string" ? featureVariableNode(feature, variable) : variableNode(variable),
    );
  }
  return roots;
}

/** The keys a datafile leaves out of a node: the root's own as well at the root. */
function removedKeys(root: boolean): string[] {
  return [...MAINTAINER_FIELDS, ...(root ? ROOT_ONLY_FIELDS : [])];
}

/** A node's annotations as a datafile without them carries them: `readOnly` and `order` alone. */
function keptAnnotations(annotations: unknown): Record<string, unknown> {
  const kept: Record<string, unknown> = {};
  if (!isSchemaNode(annotations)) return kept;
  for (const key of KEPT_ANNOTATIONS) if (key in annotations) kept[key] = annotations[key];
  return kept;
}

/**
 * Whether an operation's path goes through a key the datafile leaves out of
 * the node it reaches, so applying it would deliver what was left out: a
 * maintainer's field, a root's own key at the root itself, or with
 * annotations off, an annotation other than `readOnly` and `order`. A field,
 * a message or an annotation named like one of these is no such key.
 */
function writesRemovedKey(
  path: VariableMutationOperation["path"],
  options: DatafileSchemaOptions,
  root: boolean,
): boolean {
  return path.some((part, index) => {
    if (typeof part !== "string" || schemaPathEnd(path.slice(0, index)) !== "node") return false;
    if (removedKeys(root && index === 0).includes(part)) return true;
    // Writing a node's annotations whole stays, and writes only what a datafile keeps of them.
    const annotation = path[index + 1];
    return (
      part === "annotations" &&
      options.annotations === false &&
      annotation !== undefined &&
      !KEPT_ANNOTATIONS.includes(String(annotation))
    );
  });
}

/** Whether an operation writes a node's `annotations` whole, which a datafile without them trims. */
function writesAnnotations(path: VariableMutationOperation["path"]): boolean {
  return path[path.length - 1] === "annotations" && schemaPathEnd(path.slice(0, -1)) === "node";
}

/**
 * A value a mutation writes, with the schema nodes it holds as a datafile
 * carries them, a read it writes at a keyword or a `default` too, and
 * everything else as written, such as a message map, whose keys may be named
 * like maintainer fields.
 */
function compileWrittenValue(
  path: VariableMutationOperation["path"],
  value: unknown,
  options: DatafileSchemaOptions,
): unknown {
  const written = writtenSchemaNodes(schemaPathEnd(path), value);
  if (written.length === 0) {
    const found = writtenRead(path, value);
    if (!found) return value;
    const read = compileSchemaRead(found.read);
    return found.within.length === 0 ? read : { ...(value as object), [found.within[0]]: read };
  }
  // The value is a node itself, or a branch appended, unless it holds fields or branches.
  if (written[0].path.length === 0) return stripNode(written[0].node, options);
  const nodes = written.map(({ node, path: [part] }) => [part, stripNode(node, options)] as const);
  return Array.isArray(value) ? nodes.map(([, node]) => node) : Object.fromEntries(nodes);
}

/**
 * Mutations compiled, as variable overrides are, so applications apply
 * operations and parse no notation. Operations that write a key the datafile
 * leaves out of a node, such as a `description`, or an annotation when they
 * are off, are left out, and a mutation left with none is left out with them.
 */
function compileSchemaMutations(
  mutations: SchemaMutation[],
  options: DatafileSchemaOptions,
  root: boolean,
) {
  return mutations.flatMap((mutation) => {
    const compiled = compileMutate(mutation.mutate);
    const operations = compiled
      .filter((operation) => !writesRemovedKey(operation.path, options, root))
      .map((operation) =>
        !("value" in operation)
          ? operation
          : options.annotations === false && writesAnnotations(operation.path)
            ? { ...operation, value: keptAnnotations(operation.value) }
            : {
                ...operation,
                value: compileWrittenValue(operation.path, operation.value, options),
              },
      );
    if (operations.length === 0 && compiled.length > 0) return [];
    return [
      {
        key: mutation.key,
        conditions: compileConditions(mutation.conditions, options.stringify),
        operations,
      },
    ];
  });
}

/** Issues with conditions written as features' are, and no maintainer's description. */
/**
 * A node's issues as a datafile carries them: an entry whose `path` is a list
 * becomes one entry per path, sharing its key, conditions, params and
 * message, so every runtime reports it at each field, released ones too.
 */
function compileSchemaIssues(entries: SchemaIssueEntry[], options: DatafileSchemaOptions) {
  return entries.flatMap((entry) => {
    const conditions = compileConditions(entry.conditions, options.stringify);
    if (!Array.isArray(entry.path)) return [compileIssueEntry(entry, conditions)];
    return entry.path.map((path) => compileIssueEntry({ ...entry, path }, conditions));
  });
}

/**
 * A node as a datafile carries it, without the keys `removedKeys` names, and
 * with annotations off, with only the annotations `keptAnnotations` keeps, at
 * any depth. A node that had annotations keeps the object, empty or not.
 */
function stripNode(node: unknown, options: DatafileSchemaOptions, root = false): unknown {
  if (Array.isArray(node)) return node.map((item) => stripNode(item, options));
  if (!isSchemaNode(node)) return node;
  const record = mapSchemaChildren(applyAlwaysMutations(flattenSchemaEntries(node)), (child) =>
    stripNode(child, options),
  );
  const removed = removedKeys(root);
  const result: Record<string, unknown> = {};
  for (const key of datafileKeys(record)) {
    const value = record[key];
    if (removed.includes(key)) continue;
    if (key === "annotations" && options.annotations === false) {
      // Kept even when empty, since an operation that writes a lock there must reach it: one
      // whose path reaches nothing fails every value closed.
      result[key] = keptAnnotations(value);
    } else if (key === "mutations" && Array.isArray(value)) {
      const mutations = compileSchemaMutations(value as SchemaMutation[], options, root);
      // Mutations that wrote only annotations leave nothing to apply.
      if (mutations.length > 0 || value.length === 0) result[key] = mutations;
    } else if (key === "issues" && Array.isArray(value))
      result[key] = compileSchemaIssues(value as SchemaIssueEntry[], options);
    else if (READ_KEYWORDS.includes(key)) result[key] = compileSchemaRead(value);
    else if (key === "annotations" && isDefaultRead(record))
      result[key] = {
        ...(value as object),
        default: compileSchemaRead((value as SchemaAnnotations).default),
      };
    else result[key] = value;
  }
  return result;
}

/**
 * A stripped node with how its fields read what people enter written on each:
 * `blank: absent` and `trim: true`, its own or the project's, and neither when
 * a value is read as given, which is what a runtime does without them. A
 * runtime then knows no setting, and a node reads the same wherever it is
 * referenced from.
 */
function withReading(node: unknown, options: DatafileSchemaOptions, field: boolean): unknown {
  if (!isSchemaNode(node)) return node;
  const { blank: blankByDefault, trim: trimByDefault } = options.input || {};
  const copy: Record<string, unknown> = { ...node };
  const isText = node.type === "string";
  if (node.trim === undefined ? trimByDefault === true && isText : node.trim) copy.trim = true;
  else delete copy.trim;
  // Only a field can be absent, so a list's items and a `oneOf`'s branches are left alone.
  const blank =
    node.blank ??
    (field && canBeBlank(node, options.schemasByKey || {}) ? blankByDefault : undefined);
  if (blank === "absent") copy.blank = "absent";
  else delete copy.blank;

  /** A node a mutation writes, which is a field when its path ends at one. */
  const written = (child: unknown, path: ReadonlyArray<unknown>) => {
    const [before, last] = path.slice(-2);
    return withReading(child, options, before === "properties" || last === "additionalProperties");
  };
  if (isSchemaNode(node.properties))
    copy.properties = Object.fromEntries(
      Object.entries(node.properties).map(([key, child]) => [
        key,
        withReading(child, options, true),
      ]),
    );
  if (isSchemaNode(node.additionalProperties))
    copy.additionalProperties = withReading(node.additionalProperties, options, true);
  if (isSchemaNode(node.items)) copy.items = withReading(node.items, options, false);
  if (Array.isArray(node.oneOf))
    copy.oneOf = node.oneOf.map((branch) => withReading(branch, options, false));
  if (Array.isArray(node.mutations))
    copy.mutations = (node.mutations as { operations: VariableMutationOperation[] }[]).map(
      (mutation) => ({
        ...mutation,
        operations: mutation.operations.map((operation) => {
          if (!("value" in operation)) return operation;
          const { path, value } = operation;
          const nodesIn = writtenSchemaNodes(schemaPathEnd(path), value);
          if (nodesIn.length === 0) return operation;
          if (nodesIn[0].path.length === 0)
            return { ...operation, value: written(nodesIn[0].node, path) };
          const nodes = nodesIn.map(
            ({ node: each, path: [part] }) => [part, written(each, [...path, part])] as const,
          );
          return {
            ...operation,
            value: Array.isArray(value) ? nodes.map(([, each]) => each) : Object.fromEntries(nodes),
          };
        }),
      }),
    );
  return Object.fromEntries(datafileKeys(copy).map((key) => [key, copy[key]]));
}

/**
 * A schema as a datafile carries it: rules, `schema` references, `messages`
 * and `annotations` as authored, without `description`, `promotable`,
 * `metadata`, `tags` and the vocabularies, and with how each field reads
 * what people enter.
 */
export function toDatafileSchema(
  schema: Schema,
  options: DatafileSchemaOptions = {},
): DatafileSchema {
  return withReading(stripNode(schema, options, true), options, true) as DatafileSchema;
}

/**
 * The `schemas` section of a datafile, for keys a target delivers along with
 * every schema they reference. Each entry's `hash` covers the entry and every
 * schema it references at any depth, annotations included, so a change to
 * `address` changes the hash of `signUp` when `signUp` references it, and a
 * change of wording makes `datafile_set` name the schema. It covers what
 * their conditions read too, with `hashOf`, as a feature's hash covers its
 * segments, so a flag rolled out or a segment changed names the schema. A
 * schema whose conditions read none of these keeps the hash of its schemas
 * alone.
 */
export function buildSchemasSection(
  schemaKeys: string[],
  schemasByKey: Record<string, Schema>,
  options: DatafileSchemaOptions = {},
  /** The hash of a segment, feature or global variable the datafile carries, covering what it reads. */
  hashOf: (kind: SchemaReadKind, key: string) => string = () => "",
): Record<string, DatafileSchema> {
  const entries: Record<string, DatafileSchema> = {};
  for (const key of schemaKeys)
    entries[key] = toDatafileSchema(schemasByKey[key], { schemasByKey, ...options });
  return hashSchemasSection(entries, hashOf);
}

/**
 * A schemas section with each entry's `hash`, as `buildSchemasSection` gives
 * it, from entries as a datafile carries them. An entry's own `hash`, when it
 * has one, is replaced, so a datafile whose conditions changed after it was
 * built can be hashed again.
 */
export function hashSchemasSection(
  section: Record<string, DatafileSchema>,
  hashOf: (kind: SchemaReadKind, key: string) => string = () => "",
): Record<string, DatafileSchema> {
  const entries: Record<string, DatafileSchema> = {};
  for (const [key, schema] of Object.entries(section)) {
    const entry = { ...schema };
    delete entry.hash;
    entries[key] = entry;
  }

  const referencesOf = new Map<string, string[]>();
  const getReferences = (key: string) => {
    let references = referencesOf.get(key);
    if (!references) {
      references = [...getSchemaReferences(entries[key])];
      referencesOf.set(key, references);
    }
    return references;
  };
  const closure = (key: string): string[] =>
    [...getSchemaClosure([key], (name) => entries[name], getReferences)].sort();
  const readsOf = new Map<string, [SchemaReadKind, string][]>();
  const getReads = (key: string) => {
    let reads = readsOf.get(key);
    if (!reads) {
      reads = getSchemaReads(entries[key]);
      readsOf.set(key, reads);
    }
    return reads;
  };

  const hashed: Record<string, DatafileSchema> = {};
  for (const key of Object.keys(entries)) {
    const names = closure(key);
    const covered = names.map((name) => [name, entries[name]]);
    // What the conditions of every schema it covers read, once each and in one order.
    const reads = [
      ...new Set(names.flatMap((name) => getReads(name).map((read) => JSON.stringify(read)))),
    ]
      .sort()
      .map((text) => {
        const [kind, read] = JSON.parse(text) as [SchemaReadKind, string];
        return [kind, read, hashOf(kind, read)];
      });
    hashed[key] = {
      hash: generateHashFromString(
        JSON.stringify(
          reads.length > 0 ? { key, schemas: covered, reads } : { key, schemas: covered },
        ),
      ),
      ...entries[key],
    };
  }
  return hashed;
}
