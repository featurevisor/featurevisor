import type { Schema } from "@featurevisor/types";

import {
  forEachSchemaChild,
  hasOwn,
  isSchemaNode,
  resolveSchemaNode,
  type SchemaNode,
} from "../schemaNodes";
import { valueMatchesSchema } from "./featureSchema";

// The names annotations and choices can have: those built in, and those a
// schema file's `annotationsSchema` and `optionSchema` declare.

type Node = SchemaNode;
type Path = (string | number)[];

export interface AnnotationFinding {
  path: Path;
  message: string;
  /** A `default` its field's own rules reject, which mutation lint words its own way. */
  failingDefault?: true;
  /** The choice an `options` entry names that the `enum` beside it does not list. */
  unlistedChoice?: string;
}

/** What checking a file's annotations reads, and where it reports to. */
export interface AnnotationCheck {
  schemas: Record<string, Schema>;
  errors: AnnotationFinding[];
}

/**
 * JSON Schema's own words for a field that is shown and not changed, and one on
 * its way out, each true or false. Projects named them in vocabularies before
 * they were built in, so one that declares them as booleans still may.
 */
export const FIELD_FLAGS: readonly string[] = ["readOnly", "deprecated"];
/** Annotations Featurevisor uses itself, which no vocabulary can declare, apart from the flags. */
export const FIELD_BUILT_INS: readonly string[] = [
  "title",
  "default",
  "examples",
  ...FIELD_FLAGS,
  "order",
  "options",
];
/** What every choice can carry, `title`, and the name `options` gives the choice's own value. */
export const OPTION_BUILT_INS: readonly string[] = ["title", "value"];

/**
 * The built in names each schema that files reference as a vocabulary may
 * require without listing them, by key: those of annotations for an
 * `annotationsSchema`, those of a choice for an `optionSchema`, through any
 * chain of references. A vocabulary written inline is read where it sits.
 */
export function getVocabularyBuiltIns(
  schemasByKey: Record<string, Schema>,
): Record<string, readonly string[]> {
  const found: Record<string, Set<string>> = {};
  const add = (vocabulary: unknown, names: readonly string[]) => {
    const seen = new Set<string>();
    let current = vocabulary;
    while (isSchemaNode(current) && typeof current.schema === "string") {
      const key = current.schema;
      if (seen.has(key)) break;
      seen.add(key);
      found[key] = found[key] || new Set();
      names.forEach((name) => found[key].add(name));
      current = hasOwn(schemasByKey, key) ? schemasByKey[key] : undefined;
    }
  };
  const visit = (node: unknown) => {
    if (!isSchemaNode(node)) return;
    add(node.optionSchema, OPTION_BUILT_INS);
    forEachSchemaChild(node, visit);
  };
  for (const schema of Object.values(schemasByKey)) {
    if (!isSchemaNode(schema)) continue;
    add(schema.annotationsSchema, FIELD_BUILT_INS);
    visit(schema);
  }
  return Object.fromEntries(Object.entries(found).map(([key, names]) => [key, [...names]]));
}

/**
 * A place in a schema where a reference was written out, so what sits strictly
 * inside it came from the schema `schema` and is judged by its vocabulary, the
 * innermost one when references nest.
 */
export interface WrittenReference {
  path: ReadonlyArray<unknown>;
  schema: string;
}

/** The vocabulary and requirements that judge a node: the file's, or those of the schema a written out reference came from. */
export interface Scope {
  owner?: string;
  vocabulary: Node | undefined;
  required: string[];
}

/** The names a vocabulary lists in `required`, which every node or choice it covers must carry. */
export const requiredOf = (vocab: Node | undefined): string[] =>
  vocab && Array.isArray(vocab.required)
    ? vocab.required.filter((name): name is string => typeof name === "string")
    : [];

/**
 * The vocabulary and requirements at each path of a file: its own, and inside
 * what a reference was written out as, those of the schema it came from.
 */
export function createScopes(
  fieldVocabulary: Node | undefined,
  written: ReadonlyArray<WrittenReference>,
  schemas: Record<string, Schema>,
): (path: Path) => Scope {
  const rootScope: Scope = { vocabulary: fieldVocabulary, required: requiredOf(fieldVocabulary) };
  const scopes: Record<string, Scope> = {};
  return (path) => {
    let nearest: WrittenReference | undefined;
    for (const place of written) {
      if (path.length <= place.path.length || !place.path.every((part, at) => part === path[at]))
        continue;
      if (!nearest || place.path.length > nearest.path.length) nearest = place;
    }
    if (!nearest) return rootScope;
    const key = nearest.schema;
    if (!hasOwn(scopes, key)) {
      // Its own file reports a vocabulary that is not an object schema.
      const owner = schemas[key] as unknown;
      const resolved =
        isSchemaNode(owner) && owner.annotationsSchema !== undefined
          ? resolveSchemaNode(owner.annotationsSchema, schemas)
          : undefined;
      const vocabulary = resolved && resolved.type === "object" ? resolved : undefined;
      scopes[key] = { owner: key, vocabulary, required: requiredOf(vocabulary) };
    }
    return scopes[key];
  };
}

export function readVocabulary(
  owner: Node,
  at: Path,
  field: "annotationsSchema" | "optionSchema",
  reserved: readonly string[],
  { schemas, errors }: AnnotationCheck,
): Node | undefined {
  const given = owner[field];
  if (given === undefined) return undefined;
  const resolved = resolveSchemaNode(given, schemas);
  if (!resolved || resolved.type !== "object") {
    errors.push({
      path: [...at, field],
      message: `\`${field}\` must be an object schema, whose properties are the names ${field === "annotationsSchema" ? "annotations" : "a choice"} can have.`,
    });
    return undefined;
  }
  const properties = isSchemaNode(resolved.properties) ? resolved.properties : {};
  for (const name of reserved) {
    if (!hasOwn(properties, name)) continue;
    const flag = field === "annotationsSchema" && FIELD_FLAGS.includes(name);
    if (flag && resolveSchemaNode(properties[name], schemas)?.type === "boolean") continue;
    errors.push({
      // A vocabulary written inline is reported where the name is, and a referenced one at the reference.
      path:
        isSchemaNode(given) && given.schema === undefined
          ? [...at, field, "properties", name]
          : [...at, field],
      message:
        name === "value"
          ? "`value` holds each choice's own value, so `optionSchema` cannot declare it."
          : flag
            ? `\`${name}\` is built in as true or false, so \`${field}\` can declare it as a boolean only. Give anything else another name.`
            : `\`${name}\` is built in, so \`${field}\` cannot declare it.`,
    });
  }
  return resolved;
}

/** One name a vocabulary declares, checked against its rules. */
export function checkNamed(
  vocab: Node | undefined,
  field: "annotationsSchema" | "optionSchema",
  name: string,
  value: unknown,
  path: Path,
  { schemas, errors }: AnnotationCheck,
  owner?: string,
) {
  const what = field === "annotationsSchema" ? "annotation" : "choice field";
  if (!vocab) {
    const whose =
      field === "optionSchema"
        ? "its list"
        : owner === undefined
          ? "this schema"
          : `schema \`${owner}\``;
    errors.push({
      path,
      message: `\`${name}\` is not a built in ${what}, and ${whose} has no \`${field}\` to declare it.`,
    });
    return;
  }
  const properties = isSchemaNode(vocab.properties) ? vocab.properties : {};
  const rule = hasOwn(properties, name) ? properties[name] : vocab.additionalProperties;
  if (rule === undefined) {
    const known = Object.keys(properties);
    errors.push({
      path,
      message: `Unknown ${what} \`${name}\`. \`${field}\` declares ${known.length > 0 ? known.map((key) => `\`${key}\``).join(", ") : "none"}.`,
    });
    return;
  }
  if (rule !== true && !valueMatchesSchema(rule as Node, value, schemas)) {
    errors.push({
      path,
      message: `\`${name}\` does not match what \`${field}\` declares for it.`,
    });
  }
}
