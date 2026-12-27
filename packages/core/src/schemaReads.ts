import type { SchemaRead, VariableMutationOperation, VariableMutations } from "@featurevisor/types";
import { READ_KEYWORDS, isDefaultRead, isRead } from "@featurevisor/schemas/internal";

import { mutationEntries, mutationEntryPath } from "./builder/mutationEntries";
import { compileVariableMutation } from "./builder/variableOverrideProgram";
import { compileConditionPath } from "./datasource/conditions";
import {
  forEachSchemaChild,
  isSchemaNode,
  schemaEntryLists,
  schemaPathEnd,
  writtenSchemaNodes,
  type SchemaNode,
} from "./schemaNodes";

type Path = (string | number)[];

/** A read in a schema, and what holds it. */
export interface FoundRead {
  /** The keyword whose value it is, `default` for the annotation, or `params` for an issue's. */
  holder: string;
  read: SchemaRead;
  /** The node the keyword sits on, or a mutation writes it to when it writes the keyword alone. */
  node?: SchemaNode;
  path: Path;
}

/** The sources a read takes its value from: itself, and for a lookup its table and its key. */
export function sourcesOf(read: unknown): SchemaNode[] {
  if (!isSchemaNode(read)) return [];
  if (!isSchemaNode(read.lookup)) return [read];
  return [...(isSchemaNode(read.lookup.table) ? [] : [read.lookup]), ...sourcesOf(read.key)];
}

/**
 * A read as a datafile carries it: each path into a variable in parts, as the
 * ones conditions read through, and a table written in place as it is.
 */
export function compileSchemaRead<T>(read: T): T {
  if (!isRead(read)) return read;
  const compiled: SchemaNode = { ...read };
  if (read.path !== undefined)
    compiled.path = compileConditionPath(read.path as Parameters<typeof compileConditionPath>[0]);
  if (isSchemaNode(read.lookup) && !isSchemaNode(read.lookup.table))
    compiled.lookup = compileSchemaRead(read.lookup);
  if (isSchemaNode(read.key)) compiled.key = compileSchemaRead(read.key);
  return compiled as T;
}

/**
 * The read a mutation's operation writes: at a keyword, at a `default`, or in
 * the annotations it writes whole. `within` leads to it from the value.
 */
export function writtenRead(
  path: ReadonlyArray<unknown>,
  value: unknown,
): { holder: string; read: SchemaRead; within: string[] } | undefined {
  const last = path[path.length - 1];
  const atNode = (parts: number) =>
    path.length >= parts && schemaPathEnd(path.slice(0, path.length - parts)) === "node";
  if (typeof last !== "string") return undefined;
  if (READ_KEYWORDS.includes(last) && atNode(1) && isRead(value))
    return { holder: last, read: value as unknown as SchemaRead, within: [] };
  if (last === "annotations" && atNode(1) && isDefaultRead({ annotations: value }))
    return {
      holder: "default",
      read: (value as SchemaNode).default as SchemaRead,
      within: ["default"],
    };
  if (
    last === "default" &&
    path[path.length - 2] === "annotations" &&
    atNode(2) &&
    isDefaultRead({ annotations: { default: value } })
  )
    return { holder: "default", read: value as SchemaRead, within: [] };
  return undefined;
}

/** The operations of a mutation, as a file writes them or as a datafile carries them, with where each is. */
export function schemaOperations(
  mutation: SchemaNode,
  path: Path,
): { operation: VariableMutationOperation; path: Path }[] {
  if (Array.isArray(mutation.operations))
    return mutation.operations.map((operation, index) => ({
      operation: operation as VariableMutationOperation,
      path: [...path, "operations", index],
    }));
  const { mutate } = mutation;
  if (!isSchemaNode(mutate) && !Array.isArray(mutate)) return [];
  try {
    return mutationEntries(mutate as VariableMutations).map(([notation, value], index) => ({
      operation: compileVariableMutation(notation, value),
      path: [...path, "mutate", ...mutationEntryPath(mutate as VariableMutations, index, notation)],
    }));
  } catch {
    // Lint reports a `mutate` that does not compile.
    return [];
  }
}

/**
 * Calls `found` with every value a schema's keywords, `default`s and issues'
 * `params` read, at any node, in what its mutations write too, not following
 * the schemas it references. Conditions read through `getSchemaConditions`.
 */
export function forEachSchemaRead(root: unknown, found: (read: FoundRead) => void): void {
  const visitNode = (node: unknown, path: Path): void => {
    if (!isSchemaNode(node)) return;
    for (const keyword of READ_KEYWORDS) {
      const value = node[keyword];
      if (isRead(value))
        found({ holder: keyword, read: value as SchemaRead, node, path: [...path, keyword] });
    }
    if (isDefaultRead(node))
      found({
        holder: "default",
        read: (node.annotations as SchemaNode).default as SchemaRead,
        node,
        path: [...path, "annotations", "default"],
      });
    forEachSchemaChild(node, (child, part) => visitNode(child, [...path, ...part]));
    for (const { list, path: at } of schemaEntryLists(node.mutations))
      visitMutations(list, [...path, "mutations", ...at]);
    for (const { list, path: at } of schemaEntryLists(node.issues))
      visitIssues(list, [...path, "issues", ...at]);
  };

  const visitIssues = (entries: unknown[], path: Path): void =>
    entries.forEach((entry, index) => {
      if (!isSchemaNode(entry)) return;
      const at = [...path, index];
      for (const [name, param] of Object.entries(isSchemaNode(entry.params) ? entry.params : {}))
        if (isRead(param))
          found({ holder: "params", read: param as SchemaRead, path: [...at, "params", name] });
      if (Array.isArray(entry.issues)) visitIssues(entry.issues, [...at, "issues"]);
    });

  const visitMutations = (mutations: unknown[], path: Path): void =>
    mutations.forEach((mutation, index) => {
      if (!isSchemaNode(mutation)) return;
      const at = [...path, index];
      for (const { operation, path: here } of schemaOperations(mutation, at)) {
        if (!("value" in operation)) continue;
        const { path: target, value } = operation;
        const end = schemaPathEnd(target);
        for (const written of writtenSchemaNodes(end, value))
          visitNode(written.node, [...here, ...written.path]);
        const read = writtenRead(target, value);
        if (read) found({ holder: read.holder, read: read.read, path: [...here, ...read.within] });
      }
      if (Array.isArray(mutation.mutations))
        visitMutations(mutation.mutations, [...at, "mutations"]);
    });

  visitNode(root, []);
}

/** Every source a schema's reads take their values from, the application's and the project's alike. */
export function getSchemaReadSources(schema: unknown): SchemaNode[] {
  const sources: SchemaNode[] = [];
  forEachSchemaRead(schema, ({ read }) => sources.push(...sourcesOf(read)));
  return sources;
}
