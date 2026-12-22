import type { Schema } from "@featurevisor/types";
import { isDefaultRead, isRead, READ_KEYWORDS } from "@featurevisor/schemas/internal";

import {
  forEachSchemaChild,
  hasOwn,
  isSchemaNode,
  resolveSchemaNode,
  schemaEntryLists,
  type SchemaNode,
  wholeChild,
  withEveryField,
} from "../schemaNodes";
import { valueMatchesSchema } from "./featureSchema";
import { getKinds } from "./readTypes";
import type { ReadOther } from "./requiredVariablesSchema";
import { withoutReads } from "./schemaReadShapes";

type Path = (string | number)[];

export interface ReadFinding {
  path: Path;
  message: string;
  code?: string;
}

/** A read's value as lint knows it: its type, or the values it can be. */
interface Known {
  label: string;
  schema?: Schema;
  /** Every value, for an entry of a table written in place. */
  values?: unknown[];
}

/** The kinds of value each keyword judges, apart from `enum` and `default`, which judge any. */
const keywordKinds = (keyword: string): string[] =>
  /imum$/.test(keyword)
    ? ["number"]
    : /Items$/.test(keyword)
      ? ["array"]
      : /Length$/.test(keyword)
        ? ["string", "semver", "date-time"]
        : [];

const SCALARS = ["string", "number", "boolean", "semver", "date-time"];

/** What working out a read's value needs, and where it reports to. */
interface ReadCheck {
  schemasByKey: Record<string, Schema>;
  readOther: ReadOther | undefined;
  add: (path: Path, message: string, code?: string) => void;
}

/** A source outside the schema, or undefined when it cannot be known, reported when it does not exist. */
function sourceOf(
  source: SchemaNode,
  path: Path,
  { readOther, add }: ReadCheck,
): Known | undefined {
  const { attribute, feature, variable, path: at } = source;
  const read = readOther?.({
    ...(attribute !== undefined ? { attribute } : {}),
    ...(feature !== undefined ? { feature } : {}),
    ...(variable !== undefined ? { variable } : {}),
    ...(at !== undefined ? { path: at } : {}),
  });
  if (!read || "stop" in read) return undefined;
  if ("issue" in read) {
    add(
      [...path, ...read.issue.path.slice(1)],
      read.issue.message.replace(/ To compare with the text .*? in YAML\./, ""),
      (read.issue.params as { code?: string } | undefined)?.code,
    );
    return undefined;
  }
  return read.read;
}

/** The field a lookup's key reads, in the object around the one that looks it up. */
function inputOf(
  input: string,
  owner: SchemaNode | undefined,
  path: Path,
  { schemasByKey, add }: ReadCheck,
): Known | undefined {
  const label = `field "${input}"`;
  if (!owner) {
    add(
      path,
      "`input` reads a field of the object around this one, and there is none in this file. Look the value up by an attribute, or write the rule where the object is.",
    );
    return undefined;
  }
  let current: SchemaNode | undefined = owner;
  for (const part of input.split(".")) {
    const properties: unknown = withEveryField(current, schemasByKey)?.properties;
    if (!isSchemaNode(properties) || !hasOwn(properties, part)) {
      const fields = withEveryField(owner, schemasByKey)?.properties;
      add(
        path,
        `\`${input}\` names no field beside this one, whose fields are ${isSchemaNode(fields) ? Object.keys(fields).join(", ") : "none"}. A lookup's \`input\` is relative to the object the field sits in.`,
      );
      return undefined;
    }
    current = properties[part] as SchemaNode;
  }
  return { label, schema: current as Schema };
}

/** What a read gives: its value's type, or every value a table written in place holds. */
function knownOf(
  read: SchemaNode,
  owner: SchemaNode | undefined,
  path: Path,
  check: ReadCheck,
): Known | undefined {
  const { schemasByKey, add } = check;
  if (!isSchemaNode(read.lookup)) return sourceOf(read, path, check);
  const { lookup, key, ifMissing } = read;
  const by = !isSchemaNode(key)
    ? undefined
    : typeof key.input === "string"
      ? inputOf(key.input, owner, [...path, "key", "input"], check)
      : sourceOf(key, [...path, "key"], check);
  const kinds = getKinds(by?.schema, schemasByKey);
  if (by && kinds.length > 0 && !kinds.some((kind) => SCALARS.includes(kind)))
    add(
      [...path, "key"],
      `${by.label} is ${kinds[0] === "array" ? "a list" : "an object"}, and a table is keyed by text, a number or a boolean.`,
    );

  const at = [...path, "lookup"];
  if (isSchemaNode(lookup.table)) {
    const { table } = lookup;
    // Every value the key can be has an entry, unless the read says what a missing one does.
    const choices = by?.schema && resolveSchemaNode(by.schema, schemasByKey)?.enum;
    if (Array.isArray(choices) && ifMissing === undefined) {
      const lacking = choices.filter((choice) => !hasOwn(table, String(choice)));
      if (lacking.length > 0)
        add(
          [...at, "table"],
          `The table has no entry for ${lacking.map((choice) => JSON.stringify(choice)).join(", ")}, which ${by.label} can be, so every value would fail. Add ${lacking.length === 1 ? "it" : "them"}, or say what the keyword does with \`ifMissing\`.`,
        );
    }
    return { label: "the table", values: Object.values(table) };
  }
  const source = sourceOf(lookup, at, check);
  if (!source) return undefined;
  const tables = getKinds(source.schema, schemasByKey);
  if (tables.length > 0 && !tables.includes("object")) {
    add(at, `${source.label} is not an object, so it has no entries to look up.`);
    return undefined;
  }
  const resolved = source.schema && resolveSchemaNode(source.schema, schemasByKey);
  const entries = [
    ...Object.values(isSchemaNode(resolved?.properties) ? resolved.properties : {}),
    ...(isSchemaNode(resolved?.additionalProperties) ? [resolved.additionalProperties] : []),
  ];
  const label = `an entry of ${source.label}`;
  // Entries of one type say what the read gives. Others are left to the runtime.
  const shared = new Set(entries.map((entry) => getKinds(entry as Schema, schemasByKey).join()));
  return { label, ...(shared.size === 1 ? { schema: entries[0] as Schema } : {}) };
}

/**
 * What every value a schema reads can be, checked against the keyword that
 * reads it: each source exists, its type is one the keyword takes, a `key`
 * names a field and reads something a table can be keyed by, a table written
 * in place covers each value its key can be, and what `ifMissing` uses instead
 * fits too.
 */
export function getSchemaReadFindings(
  root: unknown,
  schemasByKey: Record<string, Schema>,
  readOther: ReadOther | undefined,
): ReadFinding[] {
  const findings: ReadFinding[] = [];
  const add = (path: Path, message: string, code?: string) =>
    findings.push({ path, message, ...(code ? { code } : {}) });
  const kindsOf = (schema: Schema | undefined) => getKinds(schema, schemasByKey);
  const reading: ReadCheck = { schemasByKey, readOther, add };

  /** Whether a written value fits a keyword of a node, in words when it does not. */
  const misfit = (keyword: string, value: unknown, node: SchemaNode): string | undefined => {
    if (keyword === "default")
      return valueMatchesSchema(withoutReads(node), value, schemasByKey)
        ? undefined
        : "does not pass the field's own rules";
    if (keyword === "enum") {
      if (!Array.isArray(value)) return "is not a list of the values it allows";
      const own = { ...withoutReads(node) };
      delete own.enum;
      return value.every((item) => valueMatchesSchema(own, item, schemasByKey))
        ? undefined
        : "lists a value the field's own rules refuse";
    }
    if (typeof value !== "number" || !Number.isFinite(value)) return "is not a number";
    if (/imum$/.test(keyword) || (Number.isInteger(value) && value >= 0)) return undefined;
    return "is not a whole number of 0 or more";
  };

  const check = (
    keyword: string,
    read: SchemaNode,
    node: SchemaNode,
    owner: SchemaNode | undefined,
    path: Path,
  ) => {
    const judged = keywordKinds(keyword);
    const own = kindsOf(node as Schema);
    if (judged.length > 0 && own.length > 0 && !own.some((kind) => judged.includes(kind)))
      add(path, `\`${keyword}\` judges no value of this field, which is ${own.join(" or ")}.`);
    if (isSchemaNode(read.ifMissing)) {
      const wrong = misfit(keyword, read.ifMissing.value, node);
      if (wrong)
        add([...path, "ifMissing", "value"], `The value \`${keyword}\` uses instead ${wrong}.`);
    }
    const known = knownOf(read, owner, path, reading);
    if (!known) return;
    if (known.values) {
      known.values.forEach((value, index) => {
        const wrong = misfit(keyword, value, node);
        const { table } = read.lookup as { table: SchemaNode };
        if (wrong)
          add(
            [...path, "lookup", "table", Object.keys(table)[index]],
            `This entry ${wrong}, and \`${keyword}\` reads it.`,
          );
      });
      return;
    }
    const kinds = kindsOf(known.schema);
    if (kinds.length === 0) return;
    if (keyword === "enum") {
      if (!kinds.includes("array"))
        return add(path, `${known.label} is not a list, and \`enum\` takes a list of values.`);
      const items = kindsOf(
        resolveSchemaNode(known.schema, schemasByKey)?.items as Schema | undefined,
      );
      if (own.length > 0 && items.length > 0 && !items.some((kind) => own.includes(kind)))
        add(
          path,
          `${known.label} is a list of ${items.join(" or ")} values, and this field's are ${own.join(" or ")}.`,
        );
      return;
    }
    if (keyword === "default") {
      if (own.length > 0 && !kinds.some((kind) => own.includes(kind)))
        add(
          path,
          `${known.label} is ${kinds.join(" or ")}, and this field's values are ${own.join(" or ")}.`,
        );
      return;
    }
    if (!kinds.includes("number"))
      add(path, `${known.label} is not a number, and \`${keyword}\` takes one.`);
    else if (!/imum$/.test(keyword)) {
      const resolved = resolveSchemaNode(known.schema, schemasByKey);
      if (resolved?.type === "number")
        add(
          path,
          `${known.label} can hold a fraction, and \`${keyword}\` counts whole things. Give it \`type: integer\`.`,
        );
    }
  };

  // `whole` is the node as its own fields and issues read it, and `owner` the object around it.
  const visit = (node: unknown, whole: SchemaNode, path: Path, owner: SchemaNode | undefined) => {
    if (!isSchemaNode(node)) return;
    for (const keyword of READ_KEYWORDS)
      if (isRead(node[keyword]))
        check(keyword, node[keyword] as SchemaNode, node, owner, [...path, keyword]);
    if (isDefaultRead(node)) {
      const annotations = node.annotations as SchemaNode;
      check("default", annotations.default as SchemaNode, node, owner, [
        ...path,
        "annotations",
        "default",
      ]);
    }
    const visitIssues = (list: unknown[], at: Path): void =>
      list.forEach((entry, index) => {
        if (!isSchemaNode(entry)) return;
        for (const [name, param] of Object.entries(isSchemaNode(entry.params) ? entry.params : {}))
          if (isRead(param) && typeof param.input !== "string")
            knownOf(param, whole, [...at, index, "params", name], reading);
        if (Array.isArray(entry.issues)) visitIssues(entry.issues, [...at, index, "issues"]);
      });
    for (const { list, path: at } of schemaEntryLists(node.issues))
      visitIssues(list, [...path, "issues", ...at]);
    forEachSchemaChild(node, (child, part) => {
      const inside = part[0] === "properties" || part[0] === "additionalProperties";
      visit(
        child,
        wholeChild(whole, child, part, schemasByKey),
        [...path, ...part],
        inside ? whole : owner,
      );
    });
  };
  visit(root, root as SchemaNode, [], undefined);
  return findings;
}
