import { compiledMutations, isSchemaNode, type SchemaNode } from "../schemaNodes";

type Node = SchemaNode;

/** The keywords generated types are written from. Limits, patterns, formats and wording are not. */
const TYPED_KEYWORDS = [
  "type",
  "const",
  "enum",
  "oneOf",
  "items",
  "properties",
  "required",
  "additionalProperties",
  "schema",
  "excluded",
];

/** The keyword an operation's path writes, or undefined for one that writes whole nodes. */
function keywordOf(path: ReadonlyArray<unknown>): string | undefined {
  let inside = false;
  for (const part of path) {
    if (inside) {
      inside = false;
      continue;
    }
    if (part === "properties" || part === "oneOf") inside = true;
    else if (part !== "items" && part !== "additionalProperties") return String(part);
  }
  return undefined;
}

/**
 * What of a node its generated type is written from: its typed keywords, at
 * every depth, and its mutations' operations on them, whatever their
 * conditions, since a type widens with every mutation that could match.
 */
function typeShape(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(typeShape);
  if (!isSchemaNode(node)) return node;
  const shape: Node = {};
  for (const key of Object.keys(node).sort()) {
    const value = node[key];
    if (key === "mutations") {
      const operations = (compiledMutations(value) as unknown[])
        .flatMap((mutation) =>
          isSchemaNode(mutation) && Array.isArray(mutation.operations) ? mutation.operations : [],
        )
        .filter((operation): operation is Node => {
          if (!isSchemaNode(operation) || !Array.isArray(operation.path)) return false;
          const keyword = keywordOf(operation.path);
          return keyword === undefined || TYPED_KEYWORDS.includes(keyword);
        })
        .map(({ op, path, value: written }) => ({ op, path, value: typeShape(written) }));
      if (operations.length > 0) shape.mutations = operations;
    } else if (key === "properties" && isSchemaNode(value))
      shape.properties = Object.fromEntries(
        Object.entries(value).map(([name, child]) => [name, typeShape(child)]),
      );
    else if (key === "required" && Array.isArray(value)) shape.required = [...value].sort();
    else if (TYPED_KEYWORDS.includes(key)) shape[key] = typeShape(value);
  }
  return shape;
}

/**
 * Whether a change to a delivered schema can change the types generated from
 * it: a choice, a required field, a variant or a shape, rather than a limit, a
 * pattern, a format or an issue, which no type holds.
 */
export function changesTypes(before: unknown, after: unknown): boolean {
  return JSON.stringify(typeShape(before)) !== JSON.stringify(typeShape(after));
}
