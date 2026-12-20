import {
  forEachSchemaChild,
  isSchemaNode,
  schemaEntryLists,
  schemaPathEnd,
  writtenSchemaNodes,
} from "../schemaNodes";
import { forEachSchemaRead, schemaOperations, sourcesOf } from "../schemaReads";
import { pastReference } from "@featurevisor/schemas/internal";
import type { EngineConstructId } from "./constructs";

type Path = (string | number)[];
type Found = (construct: EngineConstructId, path: Path) => void;

/** The keywords of a schema node that came after schemas did, by the construct each is. */
const KEYWORDS: Record<string, EngineConstructId> = {
  exclusiveMinimum: "schema.exclusiveBounds",
  exclusiveMaximum: "schema.exclusiveBounds",
  multipleOf: "schema.multipleOf",
  dependentRequired: "schema.dependentRequired",
  // `blank` is none: a project's own setting writes it on every field, and an SDK
  // from before reads an empty value like any other, as it always has.
  excluded: "schema.excluded",
  trim: "schema.trim",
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
  // Text is read as given without it, as before.
  if (keyword === "trim" && value !== true) return undefined;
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
    // An SDK from before reads a `oneOf` alone, and takes the fields beside it for ones no branch has.
    if (Array.isArray(node.oneOf) && node.properties !== undefined)
      found("schema.variants", [...path, "properties"]);
    forEachSchemaChild(node, (child, part) => visitNode(child, [...path, ...part]));
    for (const { list, path: at } of schemaEntryLists(node.mutations))
      visitMutations(list, [...path, "mutations", ...at], node);
    for (const { list, path: at } of schemaEntryLists(node.issues))
      visitIssues(list, [...path, "issues", ...at]);
  };

  const visitIssues = (entries: unknown[], path: Path): void =>
    entries.forEach((entry, index) => {
      if (!isSchemaNode(entry)) return;
      if (entry.params !== undefined) found("schema.issueParams", [...path, index, "params"]);
      if (Array.isArray(entry.issues)) visitIssues(entry.issues, [...path, index, "issues"]);
    });

  const visitMutations = (mutations: unknown[], path: Path, node: unknown): void =>
    mutations.forEach((mutation, index) => {
      if (!isSchemaNode(mutation)) return;
      const at = [...path, index];
      for (const { operation, path: here } of schemaOperations(mutation, at)) {
        if (pastReference(node, operation.path)) found("schema.referenceOverride", here);
        visitOperation(operation, here);
      }
      if (Array.isArray(mutation.mutations))
        visitMutations(mutation.mutations, [...at, "mutations"], node);
    });

  /** A change to a node's keyword, or one that writes nodes of its own. */
  const visitOperation = (operation: unknown, path: Path): void => {
    if (!isSchemaNode(operation) || !Array.isArray(operation.path)) return;
    if (operation.op === "tighten") found("schema.tighten", path);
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
  forEachSchemaRead(root, ({ holder, read, path }) => {
    // A param came with every kind of read it can make.
    if (holder === "params") return;
    if ("lookup" in read) found("schema.lookup", path);
    for (const source of sourcesOf(read))
      if (source.attribute !== undefined) found("schema.readAttribute", path);
      else if (source.variable !== undefined) found("schema.readVariable", path);
  });
}
