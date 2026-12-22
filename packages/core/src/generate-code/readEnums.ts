import type { Attribute, ParsedFeature, ParsedVariable, Schema } from "@featurevisor/types";
import { isRead } from "@featurevisor/schemas/internal";

import type { Datasource } from "../datasource";
import { resolveSchemaAtPath, type PathSegment } from "../linter/mutationNotation";
import { forEachSchemaRead, sourcesOf } from "../schemaReads";
import {
  isSchemaNode,
  mapSchemaChildren,
  resolveSchemaNode,
  wholeChild,
  type SchemaNode,
} from "../schemaNodes";

/** What a project declares that a schema's lists can be read from. */
interface Project {
  attributes: Record<string, Attribute>;
  variables: Record<string, ParsedVariable>;
  features: Record<string, ParsedFeature>;
  schemas: Record<string, Schema>;
}

/** Every value a source can hold, or undefined when the project cannot say. */
type Values = unknown[] | undefined;

const segmentsOf = (path: unknown): (string | number)[] =>
  path === undefined
    ? []
    : Array.isArray(path)
      ? path
      : String(path)
          .split(/[.[\]]/)
          .filter(Boolean);

function at(value: unknown, path: (string | number)[]): unknown {
  return path.reduce<unknown>(
    (current, part) =>
      typeof current === "object" && current !== null
        ? (current as Record<string | number, unknown>)[part]
        : undefined,
    value,
  );
}

/** Each value an override and those nested in it give, or undefined once one changes a part of it. */
function overrideValues(overrides: unknown): Values {
  const lists = Array.isArray(overrides)
    ? [overrides]
    : isSchemaNode(overrides)
      ? Object.values(overrides).filter(Array.isArray)
      : [];
  const values: unknown[] = [];
  for (const override of lists.flat()) {
    if (!isSchemaNode(override)) continue;
    if (override.mutate !== undefined) return undefined;
    values.push(override.value);
    const nested = overrideValues(override.overrides);
    if (!nested) return undefined;
    values.push(...nested);
  }
  return values;
}

/** The list of choices a declared type gives, when its items have an `enum`. */
function declaredList(schema: Schema | null | undefined, project: Project): Values {
  const list = schema && resolveSchemaNode(schema, project.schemas);
  const items = list && resolveSchemaNode(list.items, project.schemas);
  return Array.isArray(items?.enum) ? [items.enum] : undefined;
}

function valuesOf(source: SchemaNode, project: Project): Values {
  const path = segmentsOf(source.path);
  if (typeof source.attribute === "string") {
    const [name, ...rest] = source.attribute.split(".");
    const declared = resolveSchemaAtPath(
      (project.attributes[name] as unknown as Schema) || null,
      rest.map((key): PathSegment => ({ key })),
      project.schemas,
    );
    return declaredList(declared, project);
  }
  const key = String(source.variable);
  const feature = typeof source.feature === "string" ? project.features[source.feature] : undefined;
  const variable = (
    source.feature === undefined ? project.variables[key] : feature?.variablesSchema?.[key]
  ) as ParsedVariable | undefined;
  if (!variable) return undefined;
  // A feature's rules and variations can give its variables other values, so only its type can say.
  const own =
    source.feature === undefined && variable.compose === undefined
      ? overrideValues(variable.overrides)
      : undefined;
  if (!own) {
    const declared = resolveSchemaAtPath(
      variable as unknown as Schema,
      path.map(
        (part): PathSegment =>
          typeof part === "number" ? { key: "", index: part } : { key: part },
      ),
      project.schemas,
    );
    return declaredList(declared, project);
  }
  // Where its conditions do not match, it has its disabled value, or no value, which fails closed.
  const { disabledValue } = variable;
  const disabled = disabledValue === undefined || disabledValue === null ? [] : [disabledValue];
  return [variable.defaultValue, ...disabled, ...own].map((value) => at(value, path));
}

/** Whether a value can be `null`, which counts as no value. */
function canBeNull(node: unknown, project: Project, seen: unknown[] = []): boolean {
  const rules = resolveSchemaNode(node, project.schemas);
  // One the project lacks, or that comes back to itself, says nothing, so any value is possible.
  if (!rules || seen.includes(rules)) return true;
  if (rules.const === null || (Array.isArray(rules.enum) && rules.enum.includes(null))) return true;
  return (
    Array.isArray(rules.oneOf) &&
    rules.oneOf.some((branch) => canBeNull(branch, project, [...seen, rules]))
  );
}

/**
 * Whether an object that passes always has a value at a path. A lookup waits
 * for the field its key names, and allows any value until it has one.
 */
function alwaysHas(object: SchemaNode | undefined, path: string, project: Project): boolean {
  let node: unknown = object;
  for (const part of segmentsOf(path)) {
    const rules = resolveSchemaNode(node, project.schemas);
    if (!rules || !Array.isArray(rules.required) || !rules.required.includes(part)) return false;
    node = isSchemaNode(rules.properties) ? rules.properties[part] : undefined;
    if (canBeNull(node, project)) return false;
  }
  return true;
}

/**
 * Every list an `enum` read can give, or undefined when one is unknown or none
 * is needed. `around` is the object the field with the `enum` sits in.
 */
function listsOf(read: SchemaNode, around: SchemaNode | undefined, project: Project): Values {
  const { ifMissing, key } = read;
  // A keyword that is skipped allows any value of the field's type.
  if (ifMissing === "skip") return undefined;
  const instead = isSchemaNode(ifMissing) ? [ifMissing.value] : [];
  // So does one that waits for the field its lookup is keyed by, unless it says what to use instead.
  if (
    isSchemaNode(key) &&
    typeof key.input === "string" &&
    instead.length === 0 &&
    !alwaysHas(around, key.input, project)
  )
    return undefined;
  if (!isSchemaNode(read.lookup)) {
    const values = valuesOf(read, project);
    return values && [...values, ...instead];
  }
  const tables = isSchemaNode(read.lookup.table)
    ? [read.lookup.table]
    : valuesOf(read.lookup, project);
  return tables && [...tables.flatMap((table) => Object.values(table || {})), ...instead];
}

/**
 * Schemas whose `enum`s that are read hold every value they can give, for the
 * types of their fields, as a union is written from a list. One whose values
 * the project cannot say is left out, so its field has its plain type.
 */
export async function withReadEnums(
  schemasByKey: Record<string, Schema>,
  datasource: Datasource,
): Promise<Record<string, Schema>> {
  const sources: SchemaNode[] = [];
  for (const schema of Object.values(schemasByKey))
    forEachSchemaRead(schema, ({ holder, read }) => {
      if (holder === "enum") sources.push(...sourcesOf(read));
    });
  const project: Project = { attributes: {}, variables: {}, features: {}, schemas: schemasByKey };
  for (const { attribute, feature, variable } of sources) {
    try {
      if (typeof attribute === "string") {
        const key = attribute.split(".")[0];
        project.attributes[key] ||= await datasource.readAttribute(key);
      } else if (typeof feature === "string")
        project.features[feature] ||= await datasource.readFeature(feature);
      else if (typeof variable === "string")
        project.variables[variable] ||= await datasource.readVariable(variable);
    } catch {
      // Lint reports a source the project does not have.
    }
  }

  // `whole` is the node with the fields a variant shares, and `around` the object it sits in.
  const literal = (node: unknown, whole: SchemaNode, around?: SchemaNode): unknown => {
    if (!isSchemaNode(node)) return node;
    const copy = mapSchemaChildren(node, (child, part) =>
      literal(
        child,
        wholeChild(whole, child, part, schemasByKey),
        part[0] === "properties" || part[0] === "additionalProperties" ? whole : around,
      ),
    );
    if (!isRead(copy.enum)) return copy;
    const lists = listsOf(copy.enum, around, project);
    delete copy.enum;
    if (!lists || !lists.every(Array.isArray)) return copy;
    const seen = new Set<string>();
    const values = (lists as unknown[][]).flat().filter((value) => {
      const text = JSON.stringify(value);
      return !seen.has(text) && seen.add(text);
    });
    if (values.length > 0) copy.enum = values;
    return copy;
  };
  return Object.fromEntries(
    Object.entries(schemasByKey).map(([key, schema]) => [
      key,
      literal(schema, schema as SchemaNode) as Schema,
    ]),
  );
}
