export type Node = Record<string, unknown>;

export function isNode(value: unknown): value is Node {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** A `mutate` value's entries, written as a map or as a list of single entry maps. */
export function mutateEntries(mutate: unknown): [string, unknown][] {
  if (Array.isArray(mutate)) return mutate.flatMap(mutateEntries);
  return isNode(mutate) ? Object.entries(mutate) : [];
}

function joinPath(first: string, second: string) {
  return first && second ? `${first}.${second}` : first || second;
}

/**
 * Visits a schema node and every node under it: its properties, its items,
 * its additional properties and the branches of its `oneOf`.
 *
 * A node has two paths. `fieldPath` is where a field is shown, so a list's
 * items share their list's path and additional properties are `*`.
 * `cardPath` is where the Mutations and Issues tabs say the node sits, which
 * a card's anchor is made from: `[]` follows a list's items and ` oneOf N` a
 * branch. The tabs and the fields on the Overview agree on a card only because
 * both take it from here. `maxDepth` stops the walk below that depth.
 */
export function walkSchemaNodes(
  schema: unknown,
  visit: (node: Node, fieldPath: string, cardPath: string) => void,
  maxDepth = Infinity,
): void {
  const walk = (node: unknown, fieldPath: string, cardPath: string, depth: number) => {
    if (!isNode(node) || depth > maxDepth) return;
    visit(node, fieldPath, cardPath);
    if (isNode(node.properties))
      for (const [key, child] of Object.entries(node.properties))
        walk(child, joinPath(fieldPath, key), joinPath(cardPath, key), depth + 1);
    if (isNode(node.items)) walk(node.items, fieldPath, `${cardPath}[]`, depth + 1);
    if (isNode(node.additionalProperties))
      walk(node.additionalProperties, joinPath(fieldPath, "*"), joinPath(cardPath, "*"), depth + 1);
    if (Array.isArray(node.oneOf))
      node.oneOf.forEach((branch, index) =>
        walk(branch, fieldPath, `${cardPath} oneOf ${index + 1}`.trim(), depth + 1),
      );
  };
  walk(schema, "", "", 0);
}
