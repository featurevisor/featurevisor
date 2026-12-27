import type { ParsedFeature, ParsedVariable, Schema, Target } from "@featurevisor/types";

import type { Datasource } from "./datasource";
import type { VariableMutationOperation, VariableMutations } from "@featurevisor/types";

import { mutationEntries } from "./builder/mutationEntries";
import { compileVariableMutation } from "./builder/variableOverrideProgram";
import {
  forEachSchemaChild,
  forEachSchemaMutation,
  getEmbeddedSchemas,
  hasEmbed,
  isSchemaNode,
  schemaPathEnd,
  writtenSchemaNodes,
  type SchemaNode,
} from "./schemaNodes";

export type ResolvedTarget = Target & { key: string };

export function normalizeOptionValues(value: string | string[] | undefined): string[] {
  if (typeof value === "undefined") return [];
  return Array.isArray(value) ? value : [value];
}

/** Whether a key matches a pattern, where `*` stands for any characters, without backtracking */
function matchesPattern(key: string, pattern: string): boolean {
  const [start, ...middle] = pattern.split("*");
  const end = middle.pop();
  if (end === undefined) return key === pattern;
  if (!key.startsWith(start)) return false;
  let at = start.length;
  for (const part of middle) {
    const found = key.indexOf(part, at);
    if (found === -1) return false;
    at = found + part.length;
  }
  return at + end.length <= key.length && key.endsWith(end);
}

/** Whether a key of a feature, variable, schema or any other definition matches one of the patterns */
export function matchesFeaturePatterns(
  featureKey: string,
  patterns: string | string[] | undefined,
): boolean {
  return normalizeOptionValues(patterns).some((pattern) => matchesPattern(featureKey, pattern));
}

export function matchesTargetTags(candidateTags: string[], selector: Target["tags"]): boolean {
  if (!selector) return true;
  if (Array.isArray(selector)) {
    return selector.some((tag) => candidateTags.includes(tag));
  }
  if ("or" in selector) {
    return selector.or.some((tag) => candidateTags.includes(tag));
  }
  return selector.and.every((tag) => candidateTags.includes(tag));
}

export function targetIncludesFeature(
  target: Target,
  featureKey: string,
  feature: ParsedFeature,
): boolean {
  if (feature.archived === true) return false;

  const featureTags = feature.tags || [];
  if (target.tag && !featureTags.includes(target.tag)) return false;
  if (target.tags && !matchesTargetTags(featureTags, target.tags)) return false;
  if (target.includeFeatures && !matchesFeaturePatterns(featureKey, target.includeFeatures)) {
    return false;
  }
  if (target.excludeFeatures && matchesFeaturePatterns(featureKey, target.excludeFeatures)) {
    return false;
  }

  return true;
}

export function targetIncludesVariable(
  target: Target,
  variableKey: string,
  variable: ParsedVariable,
): boolean {
  if (variable.archived === true) return false;
  const tags = variable.tags || [];
  if (target.tag && !tags.includes(target.tag)) return false;
  if (target.tags && !matchesTargetTags(tags, target.tags)) return false;
  if (target.includeVariables && !matchesFeaturePatterns(variableKey, target.includeVariables)) {
    return false;
  }
  if (target.excludeVariables && matchesFeaturePatterns(variableKey, target.excludeVariables)) {
    return false;
  }
  return true;
}

/**
 * Whether a target delivers a schema itself, before references bring others
 * along. Tag selectors take schemas with matching tags, `includeSchemas` adds
 * schemas whatever their tags, and `excludeSchemas` removes them, winning over
 * both. A target without a tag selector or `includeSchemas` delivers none.
 */
export function targetIncludesSchema(
  target: Pick<Target, "tag" | "tags" | "includeSchemas" | "excludeSchemas">,
  schemaKey: string,
  schema: Pick<Schema, "tags">,
): boolean {
  if (target.excludeSchemas && matchesFeaturePatterns(schemaKey, target.excludeSchemas)) {
    return false;
  }
  if (target.includeSchemas && matchesFeaturePatterns(schemaKey, target.includeSchemas)) {
    return true;
  }
  if (!target.tag && !target.tags) return false;

  const tags = schema.tags || [];
  if (target.tag && !tags.includes(target.tag)) return false;
  if (target.tags && !matchesTargetTags(tags, target.tags)) return false;
  return true;
}

/** A mutation's operations, authored as `mutate` or compiled as a datafile's `operations`. */
function operationsOf(mutation: SchemaNode): VariableMutationOperation[] {
  if (Array.isArray(mutation.operations)) return mutation.operations as VariableMutationOperation[];
  try {
    return mutationEntries(mutation.mutate as VariableMutations).map(([notation, value]) =>
      compileVariableMutation(notation, value),
    );
  } catch {
    // Lint reports a `mutate` that does not compile.
    return [];
  }
}

/**
 * The keys a schema references through `schema`, at any depth, not following
 * them, including those its mutations write: in the nodes they write, such as
 * a field one adds with `schema: address`, and at a reference they repoint,
 * such as `properties.address.schema: addressNext`.
 */
export function getSchemaReferences(schema: unknown, references = new Set<string>()): Set<string> {
  if (Array.isArray(schema)) {
    for (const item of schema) getSchemaReferences(item, references);
    return references;
  }
  if (!isSchemaNode(schema)) return references;
  if (typeof schema.schema === "string") references.add(schema.schema);
  forEachSchemaMutation(schema.mutations, (mutation) => {
    for (const operation of operationsOf(mutation)) {
      if (!("value" in operation)) continue;
      const end = schemaPathEnd(operation.path);
      if (end === "reference") {
        if (typeof operation.value === "string") references.add(operation.value);
        continue;
      }
      for (const { node } of writtenSchemaNodes(end, operation.value))
        getSchemaReferences(node, references);
    }
  });
  forEachSchemaChild(schema, (child) => {
    getSchemaReferences(child, references);
  });
  return references;
}

/**
 * Every key reachable from `keys` through `schema` references, in no
 * particular order, following only the keys `getNode` finds a schema for.
 */
export function getSchemaClosure(
  keys: string[],
  getNode: (key: string) => unknown,
  getReferences: (key: string) => Iterable<string> = (key) => getSchemaReferences(getNode(key)),
): Set<string> {
  const seen = new Set<string>();
  const pending = [...keys];
  while (pending.length > 0) {
    const key = pending.pop()!;
    if (seen.has(key) || !getNode(key)) continue;
    seen.add(key);
    for (const reference of getReferences(key)) pending.push(reference);
  }
  return seen;
}

/**
 * What a schema references, and for one that embeds, what the schemas it
 * embeds in any environment reference, since their rules are copied into it
 * and their own keys are not delivered through it.
 */
export function getDeliveredSchemaReferences(
  schema: unknown,
  schemasByKey: Record<string, unknown>,
): Set<string> {
  if (!hasEmbed(schema)) return getSchemaReferences(schema);
  const references = new Set<string>();
  for (const embedded of getEmbeddedSchemas(schema))
    getSchemaReferences(schemasByKey[embedded], references);
  return references;
}

/**
 * The schemas a target's datafile carries: those it selects, and every schema
 * they reference at any depth, even an excluded one, so each can be validated
 * on its own. Keys keep the order of `schemaKeys`. Given schemas as one
 * environment has them, `embed` is resolved already. Given them as written,
 * a schema that embeds brings what the schemas it embeds reference in any
 * environment, but not those schemas themselves.
 */
export function getTargetSchemaKeys(
  target: Pick<Target, "tag" | "tags" | "includeSchemas" | "excludeSchemas">,
  schemaKeys: string[],
  schemasByKey: Record<string, Pick<Schema, "tags">>,
): string[] {
  const selected = getSchemaClosure(
    schemaKeys.filter((key) => {
      const schema = schemasByKey[key];
      return schema && targetIncludesSchema(target, key, schema);
    }),
    (key) => schemasByKey[key],
    (key) => getDeliveredSchemaReferences(schemasByKey[key], schemasByKey),
  );
  return schemaKeys.filter((key) => selected.has(key));
}

/** The schemas any of the targets delivers, in the order of `schemaKeys`. */
export function getTargetsSchemaKeys(
  targets: Pick<Target, "tag" | "tags" | "includeSchemas" | "excludeSchemas">[],
  schemaKeys: string[],
  schemasByKey: Record<string, Pick<Schema, "tags">>,
): string[] {
  const delivered = new Set(
    targets.flatMap((target) => getTargetSchemaKeys(target, schemaKeys, schemasByKey)),
  );
  return schemaKeys.filter((key) => delivered.has(key));
}

export async function resolveTargets(
  datasource: Datasource,
  requestedTargets?: string | string[],
  options: { defaultToAll?: boolean; requireTargets?: boolean } = {},
): Promise<ResolvedTarget[]> {
  const targetKeys = await datasource.listTargets();
  const requestedTargetKeys = normalizeOptionValues(requestedTargets);
  const selectedKeys =
    requestedTargetKeys.length > 0
      ? requestedTargetKeys
      : options.defaultToAll === false
        ? []
        : targetKeys;

  if (options.requireTargets !== false && targetKeys.length === 0) {
    throw new Error(
      'No targets found. Add at least one target definition, for example "targets/all.yml".',
    );
  }

  const uniqueKeys = Array.from(new Set(selectedKeys));
  for (const targetKey of uniqueKeys) {
    if (!targetKeys.includes(targetKey)) {
      throw new Error(
        `Unknown target "${targetKey}". Available targets: ${targetKeys.join(", ") || "none"}.`,
      );
    }
  }

  return Promise.all(
    uniqueKeys.map(async (targetKey) => ({
      ...(await datasource.readTarget(targetKey)),
      key: targetKey,
    })),
  );
}

export async function getTargetFeatureKeys(
  datasource: Datasource,
  targets: ResolvedTarget[],
): Promise<Set<string>> {
  const result = new Set<string>();
  const featureKeys = await datasource.listFeatures();

  for (const featureKey of featureKeys) {
    const feature = await datasource.readFeature(featureKey);
    if (targets.some((target) => targetIncludesFeature(target, featureKey, feature))) {
      result.add(featureKey);
    }
  }

  return result;
}

export async function getTargetVariableKeys(
  datasource: Datasource,
  targets: ResolvedTarget[],
): Promise<Set<string>> {
  const result = new Set<string>();
  const variableKeys = await datasource.listVariables();

  for (const variableKey of variableKeys) {
    const variable = await datasource.readVariable(variableKey);
    if (targets.some((target) => targetIncludesVariable(target, variableKey, variable))) {
      result.add(variableKey);
    }
  }

  return result;
}
