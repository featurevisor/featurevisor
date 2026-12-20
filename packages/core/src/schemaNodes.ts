/**
 * Reading schema nodes as schema files and datafiles hold them, without
 * knowing their shape: lint, the builder, code generation and diff share these.
 */

export type SchemaNode = Record<string, unknown>;

/** Whether a value is an object that is not an array, as a schema node is. */
export function isSchemaNode(value: unknown): value is SchemaNode {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function hasOwn(object: object, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

/**
 * The node a `schema` reference leads to, through any chain of them, or
 * undefined when a reference names no schema or comes back to one it passed.
 */
export function resolveSchemaNode(
  node: unknown,
  schemasByKey: Record<string, unknown>,
  seen = new Set<string>(),
): SchemaNode | undefined {
  if (!isSchemaNode(node)) return undefined;
  if (typeof node.schema !== "string") return node;
  if (seen.has(node.schema)) return undefined;
  seen.add(node.schema);
  return resolveSchemaNode(schemasByKey[node.schema], schemasByKey, seen);
}

/** Whether a node is a `oneOf` whose every branch is a `const`, a list of choices like an `enum`. */
export function isChoiceList(node: unknown, schemasByKey: Record<string, unknown>): boolean {
  return (
    isSchemaNode(node) &&
    Array.isArray(node.oneOf) &&
    node.oneOf.length > 0 &&
    node.oneOf.every((branch) => {
      const resolved = resolveSchemaNode(branch, schemasByKey);
      return Boolean(resolved && "const" in resolved);
    })
  );
}

/**
 * Calls `visit` with each schema directly inside a node and the path parts
 * that lead to it, in this order: every property, `items`, then
 * `additionalProperties` when they are schemas, and every `oneOf` branch.
 */
export function forEachSchemaChild(
  node: SchemaNode,
  visit: (child: unknown, path: (string | number)[]) => void,
): void {
  if (isSchemaNode(node.properties)) {
    for (const [key, child] of Object.entries(node.properties)) visit(child, ["properties", key]);
  }
  if (isSchemaNode(node.items)) visit(node.items, ["items"]);
  if (isSchemaNode(node.additionalProperties)) {
    visit(node.additionalProperties, ["additionalProperties"]);
  }
  if (Array.isArray(node.oneOf))
    node.oneOf.forEach((branch, index) => visit(branch, ["oneOf", index]));
}

/**
 * A copy of a node with each schema directly inside it, as `forEachSchemaChild`
 * visits them, replaced by what `map` returns. Every key keeps its place.
 */
export function mapSchemaChildren(node: SchemaNode, map: (child: unknown) => unknown): SchemaNode {
  const copy: SchemaNode = { ...node };
  if (isSchemaNode(node.properties)) {
    copy.properties = Object.fromEntries(
      Object.entries(node.properties).map(([key, child]) => [key, map(child)]),
    );
  }
  if (isSchemaNode(node.items)) copy.items = map(node.items);
  if (isSchemaNode(node.additionalProperties)) {
    copy.additionalProperties = map(node.additionalProperties);
  }
  if (Array.isArray(node.oneOf)) copy.oneOf = node.oneOf.map((branch) => map(branch));
  return copy;
}

/**
 * Where a mutation's operation path ends, read as a schema is shaped: at a
 * node, at a node's fields under `properties`, at its `oneOf` branches, at a
 * node's `schema` reference, at a node's `mutations` or `issues`, or outside
 * the schema's nodes, such as at `required`, a message or an annotation. A
 * field named `issues` or `schema` under `properties` is a field.
 */
export type SchemaPathEnd = "node" | "fields" | "branches" | "reference" | "rules" | "outside";

export function schemaPathEnd(path: ReadonlyArray<unknown>): SchemaPathEnd {
  let position: "node" | "fields" | "branches" | "reference" = "node";
  for (const part of path) {
    // A path that goes on past a reference reaches into the key it names, which is no node.
    if (position === "reference") return "outside";
    if (position !== "node") {
      position = "node";
      continue;
    }
    if (part === "mutations" || part === "issues") return "rules";
    if (part === "properties") position = "fields";
    else if (part === "oneOf") position = "branches";
    else if (part === "schema") position = "reference";
    else if (part !== "items" && part !== "additionalProperties") return "outside";
  }
  return position;
}

/**
 * The schema nodes a value written at an end holds, with the path parts that
 * lead to each from the value: the value itself at a node, each field's at a
 * node's fields, and each branch, or the one appended, at its branches. A
 * value written at a reference is a schema's key, which holds no node.
 */
export function writtenSchemaNodes(
  end: SchemaPathEnd,
  value: unknown,
): { node: unknown; path: (string | number)[] }[] {
  if (end === "node") return [{ node: value, path: [] }];
  if (end === "fields") {
    return isSchemaNode(value)
      ? Object.entries(value).map(([key, node]) => ({ node, path: [key] }))
      : [];
  }
  if (end === "branches") {
    return Array.isArray(value)
      ? value.map((node, index) => ({ node, path: [index] }))
      : [{ node: value, path: [] }];
  }
  return [];
}

/**
 * Calls `visit` with each mutation of a node's `mutations`, a list or, at a
 * schema's root, a list per environment, and each one nested under them.
 */
export function forEachSchemaMutation(
  mutations: unknown,
  visit: (mutation: SchemaNode) => void,
): void {
  const lists = Array.isArray(mutations)
    ? [mutations]
    : isSchemaNode(mutations)
      ? Object.values(mutations).filter(Array.isArray)
      : [];
  for (const list of lists) {
    for (const mutation of list) {
      if (!isSchemaNode(mutation)) continue;
      visit(mutation);
      forEachSchemaMutation(mutation.mutations, visit);
    }
  }
}

/**
 * A node's `mutations` or `issues`: its list, or at a schema's root a list for
 * each environment, with the path parts that lead to each.
 */
export function schemaEntryLists(
  entries: unknown,
): { list: unknown[]; path: string[]; environment?: string }[] {
  if (Array.isArray(entries)) return [{ list: entries, path: [] }];
  if (!isSchemaNode(entries)) return [];
  return Object.entries(entries)
    .filter((entry): entry is [string, unknown[]] => Array.isArray(entry[1]))
    .map(([environment, list]) => ({ list, path: [environment], environment }));
}

/** Whether a value says nothing was entered, as applications read it where a field says `blank: absent`. */
function isBlankValue(value: unknown): boolean {
  return value === null || (typeof value === "string" && value.trim() === "");
}

const ONE_VALUE = ["string", "integer", "number", "boolean"];

/**
 * Whether a field holds one value, which can be blank: not an object or a
 * list, nor a `oneOf` with a branch that is one, nor one whose `enum`, `const`
 * or branches list a blank value, such as a nullable field, whose `null` is an
 * answer. A reference is not, since the schema it names says it for itself.
 */
export function canBeBlank(
  node: unknown,
  schemasByKey: Record<string, unknown>,
  seen: unknown[] = [],
): boolean {
  if (!isSchemaNode(node) || seen.includes(node)) return false;
  if ("const" in node) return typeof node.const !== "object" && !isBlankValue(node.const);
  if (Array.isArray(node.enum) && node.enum.some((v) => typeof v === "object" || isBlankValue(v)))
    return false;
  if (Array.isArray(node.oneOf))
    return node.oneOf.every((branch) =>
      canBeBlank(resolveSchemaNode(branch, schemasByKey), schemasByKey, [...seen, node]),
    );
  if (node.schema !== undefined) return false;
  return node.type === undefined
    ? node.enum !== undefined
    : ONE_VALUE.includes(node.type as string);
}

/** Whether a schema's root embeds another schema for each environment. */
export function hasEmbed(schema: unknown): schema is SchemaNode & { embed: unknown } {
  return isSchemaNode(schema) && schema.embed !== undefined;
}

/** The schemas a schema embeds in any environment, once each, in the order it names them. */
export function getEmbeddedSchemas(schema: unknown): string[] {
  if (!isSchemaNode(schema) || !isSchemaNode(schema.embed)) return [];
  return [
    ...new Set(Object.values(schema.embed).filter((key): key is string => typeof key === "string")),
  ];
}
