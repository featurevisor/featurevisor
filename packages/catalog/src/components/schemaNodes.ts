import type { Path } from "../editable";

export type Node = Record<string, unknown>;

export function isNode(value: unknown): value is Node {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** A `mutate` value's entries, written as a map or as a list of single entry maps. */
export function mutateEntries(mutate: unknown): [string, unknown][] {
  if (Array.isArray(mutate)) return mutate.flatMap(mutateEntries);
  return isNode(mutate) ? Object.entries(mutate) : [];
}

/**
 * Where a mutation's path leads: the field its last node is, in parts relative
 * to the mutation's own node, and what follows that node. So
 * `properties.taxId.pattern` is `pattern` of `taxId`, and `properties.taxId`
 * the field itself, with nothing after it.
 */
export function mutationPath(notation: string): { field: string[]; rest: string[] } {
  const parts = notation
    .trim()
    .replace(/:[A-Za-z]+$/, "")
    .split(".");
  const field: string[] = [];
  let index = 0;
  for (;;) {
    if (parts[index] === "properties" && index + 1 < parts.length) {
      field.push(parts[index + 1]);
      index += 2;
    } else if (parts[index] === "items" || /^oneOf\[/.test(parts[index] ?? "")) {
      // A branch's fields sit where the node's do.
      index += 1;
    } else if (parts[index] === "additionalProperties") {
      field.push("*");
      index += 1;
    } else break;
  }
  return { field, rest: parts.slice(index) };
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
 * both take it from here. `at` is where the file writes it. `maxDepth` stops
 * the walk below that depth.
 */
export function walkSchemaNodes(
  schema: unknown,
  visit: (node: Node, fieldPath: string, cardPath: string, at: Path) => void,
  maxDepth = Infinity,
): void {
  const walk = (node: unknown, fieldPath: string, cardPath: string, at: Path, depth: number) => {
    if (!isNode(node) || depth > maxDepth) return;
    visit(node, fieldPath, cardPath, at);
    const step = (child: unknown, field: string, card: string, ...to: Path) =>
      walk(child, field, card, [...at, ...to], depth + 1);
    if (isNode(node.properties))
      for (const [key, child] of Object.entries(node.properties))
        step(child, joinPath(fieldPath, key), joinPath(cardPath, key), "properties", key);
    if (isNode(node.items)) step(node.items, fieldPath, `${cardPath}[]`, "items");
    if (isNode(node.additionalProperties))
      step(
        node.additionalProperties,
        joinPath(fieldPath, "*"),
        joinPath(cardPath, "*"),
        "additionalProperties",
      );
    if (Array.isArray(node.oneOf))
      node.oneOf.forEach((branch, index) =>
        step(branch, fieldPath, `${cardPath} oneOf ${index + 1}`.trim(), "oneOf", index),
      );
  };
  walk(schema, "", "", [], 0);
}

/** The keywords whose value a schema can read when it validates, as `@featurevisor/schemas` does. */
export const READ_KEYWORDS = [
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "enum",
] as const;

/** What a read takes its value from: itself, and for a lookup its table and its key. */
export function readSources(read: unknown): Node[] {
  if (!isNode(read)) return [];
  if (!isNode(read.lookup)) return [read];
  return [...(isNode(read.lookup.table) ? [] : [read.lookup]), ...readSources(read.key)];
}

/** What a node's own keywords read, and its `default`, each with the name of what holds it. */
export function nodeReads(node: Node): { holder: string; read: unknown }[] {
  const reads: { holder: string; read: unknown }[] = READ_KEYWORDS.filter((keyword) =>
    isNode(node[keyword]),
  ).map((keyword) => ({ holder: keyword, read: node[keyword] }));
  // An object's `default` is a value, whose keys can have any name.
  if (node.type !== "object" && isNode(node.annotations) && isNode(node.annotations.default))
    reads.push({ holder: "default", read: node.annotations.default });
  return reads;
}

/**
 * What a mutation's entry reads: the value it writes at a keyword or a
 * `default`, and the reads of every node it writes, at any depth.
 */
export function writtenReads(notation: string, value: unknown): unknown[] {
  const { rest } = mutationPath(notation);
  const [last, inside] = rest;
  if (rest.length === 2)
    return last === "annotations" && inside === "default" && isNode(value) ? [value] : [];
  if (rest.length > 2) return [];
  let nodes: unknown[] = [value];
  if (last === "properties") nodes = isNode(value) ? Object.values(value) : [];
  else if (last === "oneOf") nodes = Array.isArray(value) ? value : [value];
  // A keyword's own value, or the annotations around a `default`, as a node would hold it.
  else if (last !== undefined) return nodeReads({ [last]: value }).map(({ read }) => read);
  const reads: unknown[] = [];
  for (const node of nodes)
    walkSchemaNodes(node, (each) => reads.push(...nodeReads(each).map(({ read }) => read)));
  return reads;
}

/** A read in words, with the names in it apart from the words around them. */
export function readParts(read: unknown): Array<string | { name: string }> | undefined {
  if (!isNode(read)) return undefined;
  if (isNode(read.lookup)) {
    const table = isNode(read.lookup.table) ? ["a table"] : readParts(read.lookup) || [];
    return [...table, " by ", ...(readParts(read.key) ?? ["no key"])];
  }
  if (typeof read.attribute === "string") return ["attribute ", { name: read.attribute }];
  if (typeof read.input === "string") return ["field ", { name: read.input }];
  if (typeof read.variable !== "string") return undefined;
  const path = Array.isArray(read.path) ? read.path.join(".") : read.path;
  const owner = typeof read.feature === "string" ? `${read.feature} › ` : "";
  return ["variable ", { name: `${owner}${read.variable}${path ? `.${path}` : ""}` }];
}

/** A read in words: `variable minimumOrderTotal`, or `documentKinds by country` for a lookup. */
export function describeRead(read: unknown): string | undefined {
  return readParts(read)
    ?.map((part) => (typeof part === "string" ? part : part.name))
    .join("");
}
