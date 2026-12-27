import { applyVariableOperations } from "@featurevisor/sdk";
import type { Schema, VariableMutationOperation, VariableMutations } from "@featurevisor/types";

import {
  applyAlwaysMutations,
  compileMutate,
  flattenSchemaEntries,
  flattenSchemaMutations,
} from "../builder/schemas";
import {
  branchesOf,
  inlineReferences,
  isSchemaNode,
  mapSchemaChildren,
  type SchemaNode,
} from "../schemaNodes";

type Node = SchemaNode;

function unique<T>(values: T[]): T[] {
  const seen = new Set<string>();
  return values.filter((value) => {
    const text = JSON.stringify(value);
    if (seen.has(text)) return false;
    seen.add(text);
    return true;
  });
}

/** The keywords that declare what a node's annotations and its choices carry, which no branch holds. */
const VOCABULARIES = ["annotationsSchema", "optionSchema"];

/** The values a node lists: its `enum`, or its `const` as a list of one. */
function listed(node: Node): unknown[] | undefined {
  if ("const" in node) return [node.const];
  return Array.isArray(node.enum) ? node.enum : undefined;
}

/** What a node is, apart from its keywords: its type, reference and number of branches. */
function shapeOf(node: Node): string {
  return JSON.stringify([node.type, node.schema, Array.isArray(node.oneOf) && node.oneOf.length]);
}

/** Whether a node requires a key of what it holds, which it never does of a field that does not apply. */
function requires(node: Node, key: string): boolean {
  const field = isSchemaNode(node.properties) ? node.properties[key] : undefined;
  return (
    Array.isArray(node.required) &&
    node.required.includes(key) &&
    !(isSchemaNode(field) && field.excluded === true)
  );
}

/**
 * One node whose type holds every value one of the variants allows: listed
 * values and fields joined, and a field required only where every variant
 * requires it. Variants of different shapes become a union of them.
 */
function merge(variants: Node[], schemasByKey: Record<string, unknown>): Node {
  const [first] = variants;
  if (unique(variants).length === 1) return first;
  if (variants.some((variant) => shapeOf(variant) !== shapeOf(first))) {
    // A mutation that adds a branch leaves the others as they were, so each is listed once.
    const branches = variants.flatMap((variant) =>
      Array.isArray(variant.oneOf) ? (branchesOf(variant, schemasByKey) as Node[]) : [variant],
    );
    // What the node's annotations and choices carry describes it whichever branch a value takes.
    const union: Node = { oneOf: unique(branches) };
    for (const key of VOCABULARIES) if (key in first) union[key] = first[key];
    return union;
  }

  const merged: Node = { ...first };
  delete merged.enum;
  delete merged.const;
  const lists = variants.map(listed);
  if (lists.every(Boolean)) {
    const values = unique(lists.flat());
    if (values.length === 1 && variants.every((variant) => "const" in variant))
      merged.const = values[0];
    else merged.enum = values;
  }
  if (variants.some((variant) => variant.format !== first.format)) delete merged.format;

  if (variants.some((variant) => isSchemaNode(variant.properties))) {
    const keys = unique(
      variants.flatMap((variant) =>
        isSchemaNode(variant.properties) ? Object.keys(variant.properties) : [],
      ),
    );
    merged.properties = Object.fromEntries(
      keys.map((key) => [
        key,
        merge(
          variants
            .map((variant) => (variant.properties as Node | undefined)?.[key])
            .filter(isSchemaNode),
          schemasByKey,
        ),
      ]),
    );
  }
  const required = (Array.isArray(first.required) ? (first.required as string[]) : []).filter(
    (key) => variants.every((variant) => requires(variant, key)),
  );
  if (required.length > 0) merged.required = required;
  else delete merged.required;

  const extra = variants
    .map((variant) => variant.additionalProperties)
    .filter((x) => x !== undefined);
  if (extra.includes(true)) merged.additionalProperties = true;
  else if (extra.length > 0)
    merged.additionalProperties = merge(extra.filter(isSchemaNode), schemasByKey);
  const items = variants.map((variant) => variant.items).filter(isSchemaNode);
  if (items.length > 0) merged.items = merge(items, schemasByKey);
  if (Array.isArray(first.oneOf)) {
    merged.oneOf = first.oneOf.map((_, index) =>
      merge(
        variants.map((variant) => (variant.oneOf as unknown[])[index]).filter(isSchemaNode),
        schemasByKey,
      ),
    );
  }
  return merged;
}

function widen(authored: unknown, schemasByKey: Record<string, unknown>): unknown {
  if (!isSchemaNode(authored)) return authored;
  // Nested mutations made flat, each knowing the ones that apply before it, as the builder flattens them.
  const flat = flattenSchemaMutations(authored.mutations);
  // Mutations that always apply are the rules a datafile holds, as the builder applies them.
  const node = applyAlwaysMutations(flattenSchemaEntries(authored)) as Node;
  let current = node;
  if (Array.isArray(node.mutations) && node.mutations.length > 0) {
    const { mutations, ...rules } = node;
    const applied = flat.length - mutations.length;
    const compiled = flat.map(({ mutation }) => {
      try {
        return compileMutate(mutation.mutate as VariableMutations);
      } catch {
        // Lint reports a mutation that does not compile.
        return undefined;
      }
    });
    // A use of a schema that a mutation changes has a type of its own, not the schema's.
    const base = compiled
      .flatMap((operations) => operations || [])
      .reduce<Node>(
        (changed, { path }) => inlineReferences(changed, path, schemasByKey, ["mutations"]),
        rules,
      );
    const apply = (indices: number[]): unknown => {
      const operations = indices.map((index) => compiled[index]);
      if (operations.some((each) => each === undefined)) return undefined;
      try {
        return applyVariableOperations(
          base as never,
          operations.flat() as VariableMutationOperation[],
        );
      } catch {
        return undefined;
      }
    };
    // Any mutation can match, alone, after the ones it is nested in, or with all the others.
    const rest = flat.map((_, index) => index).slice(applied);
    // One that always applies, past a reference, is part of every variant.
    const always = rest.filter((index) => flat[index].mutation.conditions === "*");
    const variantOf = (indices: number[]) =>
      apply([...new Set([...always, ...indices])].sort((first, second) => first - second));
    const variants = [
      variantOf([]),
      ...rest.map((index) =>
        variantOf([...flat[index].ancestors.filter((ancestor) => ancestor >= applied), index]),
      ),
    ];
    if (rest.length > 1) variants.push(apply(rest));
    current = merge(variants.filter(isSchemaNode), schemasByKey);
  }

  if (Array.isArray(current.required)) {
    const rules = current;
    const required = (current.required as string[]).filter((key) => requires(rules, key));
    current = { ...rules, required };
  }
  return mapSchemaChildren(current, (child) => widen(child, schemasByKey));
}

/**
 * A schema as generated types describe it: the base, with whatever its
 * mutations widen added at every node, since any of them can match when a
 * value is validated. A field a mutation requires stays optional, as does
 * one that can be excluded, a value a mutation adds to an `enum` joins the union, and a field a mutation adds is
 * an optional key. One that changes a single use of a schema types that use on
 * its own. No mutation changes a `type`, which lint ensures.
 */
export function widenSchemaMutations(
  schema: Schema,
  schemasByKey: Record<string, unknown> = {},
): Schema {
  return widen(schema, schemasByKey) as Schema;
}
