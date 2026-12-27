import { READ_KEYWORDS } from "../components/schemaNodes";
import type { CatalogIndex } from "../types";
import type { Action, Option } from "./parts";
import {
  getPropertySchema,
  getValueKind,
  listProperties,
  resolveSchema,
  type Read,
  type Schema,
} from "./schemas";
import { getAt, isObject, omit, type Path, type Value } from "./values";

/**
 * Limits that are read as a value is checked, such as `at least variable minimumOrderTotal`: from
 * where, which part of what is there, and what goes for a value while there is nothing.
 */

export const isReadable = (key: string) => (READ_KEYWORDS as readonly string[]).includes(key);

/** Whether a rule reads what it takes, in a way that is told in a sentence */
export const isRead = (key: string, value: unknown): value is Value =>
  isReadable(key) &&
  isObject(value) &&
  !(isObject(value.lookup) && value.lookup.table !== undefined);

/** Where it is read from, which for one of many by its key is where those are */
export const getSource = (value: unknown): Value =>
  !isObject(value) ? {} : isObject(value.lookup) ? value.lookup : value;

/** In place of a rule, for what takes anything at all, such as a value of a message */
export const ANY_VALUE = "*";

const COUNTED = /Length$|Items$/;
/** Whether something of this type can be what a rule takes: a list for choices, or else a number */
const fits = (key: string, type: unknown) =>
  key === ANY_VALUE
    ? type !== "object"
    : key === "enum"
      ? type === "array"
      : type === "integer" || (!COUNTED.test(key) && (type === "number" || type === "double"));
/** Which may have what fits within it, or say nothing of what they are yet */
const mayHold = (type: unknown) =>
  !["string", "boolean", "number", "integer", "double", "array", "date", "semver"].includes(
    String(type),
  );

/** One place to read from is told by what a file has for it */
export const write = (value: Value) => JSON.stringify(value);
const SOURCES = ["input", "attribute", "feature", "variable"];
export const writeSource = (source: Value) => write(pick(source, ...SOURCES));

const pick = (value: Value, ...keys: string[]): Value =>
  Object.fromEntries(keys.flatMap((key) => (value[key] === undefined ? [] : [[key, value[key]]])));

/** What a rule can take its value from: anything in a project, after any of these fields */
export function listSources(
  index: CatalogIndex | null,
  key: string,
  inputs: Record<string, Schema> = {},
): Option[] {
  const fields = Object.entries(inputs).map(
    ([path, { annotations }]): Option => ({
      value: write({ input: path }),
      label: path,
      detail:
        isObject(annotations) && annotations.title
          ? `field, ${String(annotations.title)}`
          : "field",
      kind: "schema",
    }),
  );
  if (!index) return fields;
  const { variable, attribute, feature } = index.entities;
  const there = <T extends { archived?: boolean }>(entities: T[]) =>
    entities.filter(({ archived }) => !archived);
  return [
    ...fields,
    ...there(variable)
      .filter(({ variableType: type }) => fits(key, type) || mayHold(type))
      .map(
        ({ key: name, description }): Option => ({
          value: write({ variable: name }),
          label: name,
          detail: description,
          kind: "variable",
        }),
      ),
    ...there(attribute)
      .filter(({ attributeType: type }) => fits(key, type) || mayHold(type))
      .map(
        ({ key: name, description }): Option => ({
          value: write({ attribute: name }),
          label: name,
          detail: description,
          kind: "attribute",
        }),
      ),
    ...there(feature).flatMap(({ key: name, variableKeys = [] }) =>
      variableKeys.map(
        (own): Option => ({
          value: write({ feature: name, variable: own }),
          label: `${name} › ${own}`,
          detail: "a variable of this feature",
          kind: "feature",
        }),
      ),
    ),
  ];
}

/** What is known of what is there, once its definition is here */
export function getSourceSchema(source: Value, read: Read): Schema | undefined {
  if (typeof source.attribute === "string") {
    const [name] = source.attribute.split(".");
    return resolveSchema(read("attribute", name) as Schema | undefined, read);
  }
  if (typeof source.variable !== "string") return undefined;
  const own =
    typeof source.feature === "string"
      ? (read("feature", source.feature)?.variablesSchema as Value | undefined)?.[source.variable]
      : read("variable", source.variable);
  return resolveSchema(own as Schema | undefined, read);
}

/**
 * What there is of an object to read: a part of it by its name, or the one of many whose key is
 * said by something else, such as a field of the same form
 */
export function listPartsOf(
  key: string,
  source: Schema | undefined,
  read: Read,
  inputs: Record<string, Schema>,
  index: CatalogIndex | null,
): Option[] {
  if (getValueKind(source) !== "object") return [];
  const paths = listProperties(source, read).filter((path) =>
    fits(key, getPropertySchema(source, path.split("."), read)?.type),
  );
  const own = Object.values(isObject(source?.properties) ? source.properties : {}) as Schema[];
  const others = isObject(source?.additionalProperties) ? [source.additionalProperties] : [];
  const isMap = [...own, ...others].some((each) => fits(key, resolveSchema(each, read)?.type));
  const by = (kind: string, value: Value, detail?: string): Option => ({
    value: write({ key: value }),
    label: `by ${kind} ${String(Object.values(value).pop())}`,
    detail,
  });
  const isKey = (type: unknown) => type === "string";
  return [
    ...paths.map((path): Option => ({ value: write({ path }), label: `.${path}` })),
    ...(isMap
      ? [
          ...listKeys(inputs).map((input) => by("field", { input })),
          ...(index?.entities.attribute ?? [])
            .filter(({ archived, attributeType }) => !archived && isKey(attributeType))
            .map(({ key: name, description }) => by("attribute", { attribute: name }, description)),
          ...(index?.entities.variable ?? [])
            .filter(({ archived, variableType }) => !archived && isKey(variableType))
            .map(({ key: name, description }) => by("variable", { variable: name }, description)),
        ]
      : []),
  ];
}

/** How many objects are looked into for whether there is anything in them that a rule takes */
const MOST_LOOKED_INTO = 40;

/** Those of all sources that do not turn out to be an object with nothing in it that fits */
export function dropUnfit(
  sources: Option[],
  key: string,
  read: Read,
  inputs: Record<string, Schema>,
  index: CatalogIndex | null,
): Option[] {
  const holders = new Set(
    (["variable", "attribute"] as const).flatMap((kind) =>
      (index?.entities[kind] ?? [])
        .filter((each) => mayHold(kind === "variable" ? each.variableType : each.attributeType))
        .map(({ key: name }) => write({ [kind]: name })),
    ),
  );
  if (key === ANY_VALUE || holders.size > MOST_LOOKED_INTO) return sources;
  return sources.filter(({ value }) => {
    if (!holders.has(value)) return true;
    const schema = getSourceSchema(JSON.parse(value) as Value, read);
    return (
      getValueKind(schema) !== "object" || listPartsOf(key, schema, read, inputs, index).length > 0
    );
  });
}

/** A read of another place, or of another part of it, with what goes while there is nothing there */
export function readFrom(value: unknown, source: Value, part: Value = {}): Value {
  const missing = isObject(value) ? pick(value, "ifMissing") : {};
  const own = pick(source, ...SOURCES);
  if (part.key !== undefined) return { lookup: own, key: part.key, ...missing };
  if (typeof own.attribute === "string" && part.path !== undefined) {
    return { attribute: `${own.attribute.split(".")[0]}.${String(part.path)}`, ...missing };
  }
  return { ...own, ...part, ...missing };
}

/** Which part of what is there it reads */
export function getPart(value: Value): Value {
  if (isObject(value.lookup)) return pick(value, "key");
  if (typeof value.attribute === "string") {
    const [, ...path] = value.attribute.split(".");
    return path.length > 0 ? { path: path.join(".") } : {};
  }
  const { path } = value;
  return path === undefined ? {} : { path: Array.isArray(path) ? path.join(".") : path };
}

/** The fields that can say which of many it is, text before numbers */
const listKeys = (inputs: Record<string, Schema>) =>
  ["string", "integer"].flatMap((type) =>
    Object.keys(inputs).filter((path) => (inputs[path].type ?? "string") === type),
  );

/** The other fields of the object that a part of a schema is in, whichever form of it that is */
export function getFieldsAround(root: Schema, at: Path, read: Read): Record<string, Schema> {
  const last = at.lastIndexOf("properties");
  if (last === -1) return {};
  let holder = at.slice(0, last);
  let properties: Value = {};
  for (;;) {
    const own = getAt(root, holder);
    if (isObject(own) && isObject(own.properties))
      properties = { ...own.properties, ...properties };
    if (holder[holder.length - 2] !== "oneOf") break;
    holder = holder.slice(0, -2);
  }
  const schema = { type: "object", properties: omit(properties, String(at[last + 1])) };
  return Object.fromEntries(
    listProperties(schema, read).map((path) => [
      path,
      getPropertySchema(schema, path.split("."), read) ?? {},
    ]),
  );
}

export const IF_MISSING: Option[] = [
  {
    value: "fail",
    label: "nothing passes",
    inWords: true,
    detail: "Every value fails until there is one",
  },
  {
    value: "skip",
    label: "it goes without",
    inWords: true,
    detail: "The limit is left out until there is one",
  },
  {
    value: "value",
    label: "another value",
    inWords: true,
    detail: "One that is written here goes instead",
  },
];

/** What a rule says of nothing being there, for a choice of `IF_MISSING` */
export function withMissing(value: Value, chosen: string, first: unknown): Value {
  const rest = omit(value, "ifMissing");
  if (chosen === "fail") return rest;
  return { ...rest, ifMissing: chosen === "skip" ? chosen : { value: first } };
}

/** What a field's menu has for a limit: to read it from elsewhere, or what goes while it can't */
export function getReadActions(
  rules: Array<{
    rule: { key: string; label: string; initial: unknown };
    schema: Schema;
    set: (value: unknown) => void;
    isOfItems: boolean;
    at: Path;
  }>,
  onRead: (at: Path, key: string) => void,
  onMissing: (at: Path, key: string) => void,
): Action[] {
  return rules
    .filter(({ rule }) => isReadable(rule.key))
    .flatMap(({ rule, schema, set, at, isOfItems }): Action[] => {
      const value = schema[rule.key];
      const name = `“${isOfItems ? "each item: " : ""}${rule.label.toLowerCase()}”`;
      if (!isRead(rule.key, value)) {
        return isObject(value)
          ? []
          : [
              {
                label: `Read ${name} from elsewhere`,
                detail: "A variable, or an attribute",
                run: () => onRead(at, rule.key),
              },
            ];
      }
      const source = getSource(value);
      return [
        {
          label: `If ${String(source.variable ?? source.attribute)} is missing`,
          actions: IF_MISSING.map(({ value: chosen, label, detail }) => ({
            label: label![0].toUpperCase() + label!.slice(1),
            detail,
            run: () => {
              set(withMissing(value, chosen, rule.initial));
              if (chosen === "value") onMissing(at, rule.key);
            },
          })),
        },
      ];
    });
}
