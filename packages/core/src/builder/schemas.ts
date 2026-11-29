import type {
  Conditions,
  DatafileSchema,
  Schema,
  SchemaIssueEntry,
  SchemaMutation,
  VariableMutationOperation,
  VariableMutations,
} from "@featurevisor/types";
import { applyVariableOperations } from "@featurevisor/sdk";

import { compileConditions, getConditionReferences } from "../datasource/conditions";
import {
  featureFlagNode,
  featureVariableNode,
  segmentNode,
  variableNode,
} from "../datasource/dependencies";
import { visitConditionLocations } from "../datasource/conditionLocations";
import { isSchemaNode, mapSchemaChildren } from "../schemaNodes";
import { getSchemaClosure, getSchemaReferences } from "../targeting";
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
 * annotation against it.
 */
const ROOT_ONLY_FIELDS = ["metadata", "tags", "annotationsSchema"];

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
  "minLength",
  "maxLength",
  "pattern",
  "items",
  "minItems",
  "maxItems",
  "uniqueItems",
  "properties",
  "required",
  "additionalProperties",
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

export interface DatafileSchemaOptions {
  /** False leaves `annotations` out at every depth, for a target that only serves a backend. */
  annotations?: boolean;
  /** Writes mutations' conditions as JSON text, as features' are with the project's `stringify`. */
  stringify?: boolean;
}

/** A `mutate` map or list compiled into the operations the SDK applies, in order. */
export function compileMutate(mutate: VariableMutations): VariableMutationOperation[] {
  return mutationEntries(mutate).map(([key, value]) => compileVariableMutation(key, value));
}

/** Whether a schema's root keys its mutations by environment, rather than listing them. */
export function hasMutationsByEnvironment(schema: unknown): boolean {
  return isSchemaNode(schema) && isSchemaNode(schema.mutations);
}

/**
 * A schema as one environment has it: its root's mutations for that
 * environment, inherited as rules are, so an environment without a list uses
 * the one it inherits from and `[]` means none. A schema whose root lists its
 * mutations, or has none, is the same in every environment.
 */
export function resolveSchemaEnvironment(
  schema: Schema,
  environment: string | false | undefined,
  config: InheritConfig,
): Schema {
  if (!hasMutationsByEnvironment(schema)) return schema;
  const byEnvironment = schema.mutations as unknown as Record<string, SchemaMutation[]>;
  const base: Schema = { ...schema };
  delete base.mutations;
  const list =
    typeof environment === "string"
      ? resolveForEnvironment(byEnvironment, environment, config).value
      : undefined;
  return Array.isArray(list) && list.length > 0 ? { ...base, mutations: list } : base;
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

/** An issue with the fields a datafile carries, in their order, under the given conditions. */
function compileIssueEntry<C>(
  entry: SchemaIssueEntry,
  conditions: C,
): Omit<SchemaIssueEntry, "conditions"> & { conditions: C } {
  return {
    key: entry.key,
    conditions,
    ...(entry.path !== undefined ? { path: entry.path } : {}),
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
 * mutations, applied in order when a value is validated.
 */
export function applyAlwaysMutations<T>(node: T): T {
  const record = node as Record<string, unknown> | undefined;
  const mutations =
    record && typeof record === "object" && Array.isArray(record.mutations)
      ? (record.mutations as SchemaMutation[])
      : undefined;
  if (!mutations) return node;
  let count = 0;
  while (count < mutations.length && mutations[count]?.conditions === "*") count++;
  if (count === 0) return node;
  const base: Record<string, unknown> = { ...record };
  delete base.mutations;
  let rules: unknown = base;
  for (const mutation of mutations.slice(0, count))
    rules = applyVariableOperations(rules as never, compileMutate(mutation.mutate));
  const rest = mutations.slice(count);
  return (rest.length > 0 ? { ...(rules as object), mutations: rest } : rules) as T;
}

/** Every `conditions` a schema's mutations hold, at any node. */
function getSchemaConditions(schema: unknown): Conditions[] {
  const found: Conditions[] = [];
  visitConditionLocations("schema", schema, (_location, conditions) => {
    if (conditions !== undefined) found.push(conditions as Conditions);
  });
  return found;
}

/**
 * The dependency roots a schema's conditions read: segments, flags, feature
 * variables and global variables, in the order its conditions list them.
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
  return roots;
}

/** Mutations compiled, as variable overrides are, so applications apply operations and parse no notation. */
function compileSchemaMutations(mutations: SchemaMutation[], options: DatafileSchemaOptions) {
  return mutations.map((mutation) => ({
    key: mutation.key,
    conditions: compileConditions(mutation.conditions, options.stringify),
    operations: compileMutate(mutation.mutate).map((operation) =>
      "value" in operation
        ? { ...operation, value: stripNode(operation.value, options) }
        : operation,
    ),
  }));
}

/** Issues with conditions written as features' are, and no maintainer's description. */
function compileSchemaIssues(entries: SchemaIssueEntry[], options: DatafileSchemaOptions) {
  return entries.map((entry) =>
    compileIssueEntry(entry, compileConditions(entry.conditions, options.stringify)),
  );
}

function stripNode(node: unknown, options: DatafileSchemaOptions): unknown {
  if (Array.isArray(node)) return node.map((item) => stripNode(item, options));
  if (!isSchemaNode(node)) return node;
  const record = mapSchemaChildren(applyAlwaysMutations(flattenSchemaEntries(node)), (child) =>
    stripNode(child, options),
  );
  const result: Record<string, unknown> = {};
  for (const key of datafileKeys(record)) {
    const value = record[key];
    if (MAINTAINER_FIELDS.includes(key)) continue;
    if (key === "annotations" && options.annotations === false) continue;
    if (key === "mutations" && Array.isArray(value))
      result[key] = compileSchemaMutations(value as SchemaMutation[], options);
    else if (key === "issues" && Array.isArray(value))
      result[key] = compileSchemaIssues(value as SchemaIssueEntry[], options);
    else result[key] = value;
  }
  return result;
}

/**
 * A schema as a datafile carries it: rules, `schema` references, `messages`
 * and `annotations` as authored, without `description`, `promotable`,
 * `metadata`, `tags` and the vocabularies.
 */
export function toDatafileSchema(
  schema: Schema,
  options: DatafileSchemaOptions = {},
): DatafileSchema {
  const stripped = stripNode(schema, options) as Record<string, unknown>;
  for (const field of ROOT_ONLY_FIELDS) delete stripped[field];
  return stripped as DatafileSchema;
}

/**
 * The `schemas` section of a datafile, for keys a target delivers along with
 * every schema they reference. Each entry's `hash` covers the entry and every
 * schema it references at any depth, annotations included, so a change to
 * `address` changes the hash of `signUp` when `signUp` references it, and a
 * change of wording makes `datafile_set` name the schema.
 */
export function buildSchemasSection(
  schemaKeys: string[],
  schemasByKey: Record<string, Schema>,
  options: DatafileSchemaOptions = {},
): Record<string, DatafileSchema> {
  const entries: Record<string, DatafileSchema> = {};
  for (const key of schemaKeys) entries[key] = toDatafileSchema(schemasByKey[key], options);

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

  const section: Record<string, DatafileSchema> = {};
  for (const key of schemaKeys) {
    const covered = closure(key).map((name) => [name, entries[name]]);
    section[key] = {
      hash: generateHashFromString(JSON.stringify({ key, schemas: covered })),
      ...entries[key],
    };
  }
  return section;
}
