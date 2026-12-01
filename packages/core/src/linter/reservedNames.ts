/**
 * JavaScript objects inherit these names, so a context lookup can find a value the
 * application never supplied. Dictionary based SDKs do not, which would make one
 * datafile evaluate differently across languages.
 */
export const INHERITED_PROPERTY_NAMES = new Set([
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
  "__proto__",
  "constructor",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "prototype",
  "toLocaleString",
  "toString",
  "valueOf",
]);

export function getInheritedPropertyNameError(name: string, kind: string): string | null {
  return INHERITED_PROPERTY_NAMES.has(name)
    ? `${kind} "${name}" is reserved because JavaScript objects inherit it. Choose another name.`
    : null;
}

/** Declared property paths with reserved names, read from the raw parsed definition. */
export function findInheritedPropertyNames(
  schema: unknown,
  path: (string | number)[] = [],
): Array<{ name: string; path: (string | number)[] }> {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return [];
  const found: Array<{ name: string; path: (string | number)[] }> = [];
  const node = schema as Record<string, unknown>;
  const properties = node.properties;
  if (properties && typeof properties === "object" && !Array.isArray(properties)) {
    for (const name of Object.keys(properties)) {
      const propertyPath = [...path, "properties", name];
      if (INHERITED_PROPERTY_NAMES.has(name)) found.push({ name, path: propertyPath });
      found.push(
        ...findInheritedPropertyNames((properties as Record<string, unknown>)[name], propertyPath),
      );
    }
  }
  for (const key of ["items", "additionalProperties"])
    found.push(...findInheritedPropertyNames(node[key], [...path, key]));
  if (Array.isArray(node.oneOf))
    node.oneOf.forEach((branch, index) =>
      found.push(...findInheritedPropertyNames(branch, [...path, "oneOf", index])),
    );
  return found;
}

/** Characters with a meaning of their own in paths: steps, list items, and an open object's values. */
const PATH_CHARACTERS = [".", "[", "]", "*"];

/**
 * Why a name in a schema file is reserved, or null when it is not: a name
 * JavaScript objects inherit, or one no path can name, being empty, holding a
 * character paths read as their own, or made of digits only, which paths read
 * as a list index and YAML as a number. Fields, keys of mutations and issues,
 * and schema keys take it. A schema key passes `dots`, since a dot separates
 * its namespaces.
 */
export function getReservedSchemaNameError(
  name: string,
  kind: string,
  { dots = false }: { dots?: boolean } = {},
): string | null {
  const inherited = getInheritedPropertyNameError(name, kind);
  if (inherited) return inherited;
  if (name === "")
    return `${kind} "" is reserved because no path can name it. Choose another name.`;
  const character = PATH_CHARACTERS.find(
    (candidate) => (!dots || candidate !== ".") && name.includes(candidate),
  );
  if (character) {
    return `${kind} "${name}" is reserved because "${character}" has a meaning of its own in paths, so no path can name it. Choose another name.`;
  }
  if (/^[0-9]+$/.test(name)) {
    return `${kind} "${name}" is reserved because a name of digits only reads as a list index in paths, and as a number in YAML. Choose another name.`;
  }
  return null;
}

function isMap(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/**
 * The reserved names a schema file holds, with where each sits and why: its
 * fields at any depth, in `annotationsSchema` and `optionSchema` vocabularies
 * too, and the keys of its mutations and issues, nested ones included. An
 * empty key is the key's own schema error.
 */
export function findReservedSchemaNames(
  schema: unknown,
  path: (string | number)[] = [],
): Array<{ path: (string | number)[]; message: string }> {
  const found: Array<{ path: (string | number)[]; message: string }> = [];
  const entries = (
    list: unknown,
    at: (string | number)[],
    kind: "Mutation key" | "Issue key",
    nested: "mutations" | "issues",
  ) => {
    if (!Array.isArray(list)) return;
    list.forEach((entry, index) => {
      if (!isMap(entry)) return;
      const message =
        typeof entry.key === "string" && entry.key !== ""
          ? getReservedSchemaNameError(entry.key, kind)
          : null;
      if (message) found.push({ path: [...at, index, "key"], message });
      entries(entry[nested], [...at, index, nested], kind, nested);
    });
  };
  const visit = (node: unknown, at: (string | number)[]) => {
    if (!isMap(node)) return;
    if (isMap(node.properties)) {
      for (const name of Object.keys(node.properties)) {
        const message = getReservedSchemaNameError(name, "Field name");
        if (message) found.push({ path: [...at, "properties", name], message });
        visit(node.properties[name], [...at, "properties", name]);
      }
    }
    for (const key of ["items", "additionalProperties", "annotationsSchema", "optionSchema"])
      visit(node[key], [...at, key]);
    if (Array.isArray(node.oneOf))
      node.oneOf.forEach((branch, index) => visit(branch, [...at, "oneOf", index]));
    // A list, or at a schema's root a list per environment.
    for (const [field, kind] of [
      ["mutations", "Mutation key"],
      ["issues", "Issue key"],
    ] as const) {
      const value = node[field];
      if (isMap(value)) {
        for (const [environment, list] of Object.entries(value))
          entries(list, [...at, field, environment], kind, field);
      } else entries(value, [...at, field], kind, field);
    }
  };
  visit(schema, path);
  return found;
}
