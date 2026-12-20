import type { VariableMutations } from "@featurevisor/types";

import { mutationEntries, mutationEntryPath } from "../builder/mutationEntries";
import { compileVariableMutation } from "../builder/variableOverrideProgram";
import {
  forEachSchemaChild,
  isSchemaNode,
  schemaEntryLists,
  schemaPathEnd,
  writtenSchemaNodes,
} from "../schemaNodes";
import type { EngineConstructId } from "./constructs";

type Path = (string | number)[];
type Found = (construct: EngineConstructId, path: Path) => void;

/** The keywords of a schema node that came after schemas did, by the construct each is. */
const KEYWORDS: Record<string, EngineConstructId> = {
  exclusiveMinimum: "schema.exclusiveBounds",
  exclusiveMaximum: "schema.exclusiveBounds",
  multipleOf: "schema.multipleOf",
  dependentRequired: "schema.dependentRequired",
};

/** The values of `format` that came after schemas did. */
const FORMATS: Record<string, EngineConstructId> = {
  date: "schema.format.date",
  email: "schema.format.email",
  uri: "schema.format.uri",
  uuid: "schema.format.uuid",
};

/** The construct a node's keyword is with its value, when it is one. */
function keywordConstruct(keyword: string, value: unknown): EngineConstructId | undefined {
  if (keyword === "format") return typeof value === "string" ? FORMATS[value] : undefined;
  return Object.prototype.hasOwnProperty.call(KEYWORDS, keyword) ? KEYWORDS[keyword] : undefined;
}

/**
 * Every construct with a release in a schema's own rules, its mutations and its
 * issues, as a file writes them or as a datafile carries them. Their
 * conditions are read with every other entity's.
 */
export function findSchemaConstructs(root: unknown, found: Found): void {
  const visitNode = (node: unknown, path: Path): void => {
    if (!isSchemaNode(node)) return;
    for (const [keyword, value] of Object.entries(node)) {
      const construct = keywordConstruct(keyword, value);
      if (construct) found(construct, [...path, keyword]);
    }
    forEachSchemaChild(node, (child, part) => visitNode(child, [...path, ...part]));
    for (const { list, path: at } of schemaEntryLists(node.mutations))
      visitMutations(list, [...path, "mutations", ...at]);
    for (const { list, path: at } of schemaEntryLists(node.issues))
      visitIssues(list, [...path, "issues", ...at]);
  };

  const visitIssues = (entries: unknown[], path: Path): void =>
    entries.forEach((entry, index) => {
      if (!isSchemaNode(entry)) return;
      if (entry.params !== undefined) found("schema.issueParams", [...path, index, "params"]);
      if (Array.isArray(entry.issues)) visitIssues(entry.issues, [...path, index, "issues"]);
    });

  const visitMutations = (mutations: unknown[], path: Path): void =>
    mutations.forEach((mutation, index) => {
      if (!isSchemaNode(mutation)) return;
      const at = [...path, index];
      const { mutate, operations } = mutation;
      if (isSchemaNode(mutate) || Array.isArray(mutate)) {
        mutationEntries(mutate as VariableMutations).forEach(([notation, value], entry) =>
          visitOperation(compileVariableMutation(notation, value), [
            ...at,
            "mutate",
            ...mutationEntryPath(mutate as VariableMutations, entry, notation),
          ]),
        );
      }
      if (Array.isArray(operations))
        operations.forEach((operation, entry) =>
          visitOperation(operation, [...at, "operations", entry]),
        );
      if (Array.isArray(mutation.mutations))
        visitMutations(mutation.mutations, [...at, "mutations"]);
    });

  /** A change to a node's keyword, or one that writes nodes of its own. */
  const visitOperation = (operation: unknown, path: Path): void => {
    if (!isSchemaNode(operation) || !Array.isArray(operation.path)) return;
    const { path: target, value } = operation;
    const end = schemaPathEnd(target);
    for (const written of writtenSchemaNodes(end, value))
      visitNode(written.node, [...path, ...written.path]);
    if (end !== "outside") return;
    // The keyword it reaches is the first part that leads to no node.
    const at = target.findIndex((_, index) => schemaPathEnd(target.slice(0, index + 1)) === end);
    const construct = keywordConstruct(String(target[at]), value);
    if (construct) found(construct, path);
  };

  visitNode(root, []);
}
