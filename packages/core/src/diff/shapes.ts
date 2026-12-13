import { HOUSE_STYLE } from "../formatter/style";
import { record, type ValueFormat } from "./values";

/**
 * What each part of a definition is, so one walk can compare and describe every entity type.
 * It mirrors the formatter's layout (formatter/layout.ts) and reads its key orders from the
 * house style, adding what a reader needs: how list items are matched, what they are called,
 * and how values read.
 */
export type Shape =
  /** Featurevisor's own keys, read as titles in house order */
  | {
      kind: "map";
      order: readonly string[];
      fields: () => Record<string, Shape>;
      /** The map on one line, when that says all it holds */
      brief?: Brief;
    }
  /** Keys chosen by the author, every value of the same shape, each named by `noun` */
  | { kind: "dict"; value: Shape; noun?: string; brief?: Brief }
  | { kind: "list"; item: Shape; noun: string; identity: Identity; brief?: Brief }
  /** A value, or one value per environment, each read as `<label> in <environment>` */
  | { kind: "environments"; value: Shape }
  /** Names, such as tags and patterns, whose order means nothing: read as items added and removed */
  | { kind: "names" }
  | { kind: "conditions" }
  /** Variable mutations, a map of paths or a list of them */
  | { kind: "mutations" }
  /** A definition's metadata: the owner, each deadline by its type, then the project's keys */
  | { kind: "metadata" }
  /** A value. `absent` is what leaving it out means, which it reads as when added or removed */
  | { kind: "value"; format?: ValueFormat; absent?: unknown };

/**
 * How the items of a list are matched between the two sides:
 *
 * - `key` and `value`: by that field, or by position when it is missing or repeated, which the
 *   report says
 * - `optionalKey`: by `key` when every item has a unique one, otherwise by position, silently,
 *   since the key is optional
 * - `assertion`: by `key`, then by `description`, then by position
 * - `position`: by position
 */
type Identity = "key" | "value" | "optionalKey" | "assertion" | "position";

/** An item on one line, when it says everything the item holds */
export type Brief = (item: Record<string, unknown>, words: BriefWords) => string | undefined;

export interface BriefWords {
  conditions(value: unknown): string;
  value(value: unknown, format?: ValueFormat): string;
}

const { keyOrder } = HOUSE_STYLE;

const VALUE: Shape = { kind: "value" };
const SWITCH: Shape = { kind: "value", format: "switch" };
const PERCENT: Shape = { kind: "value", format: "percent" };
const NAME: Shape = { kind: "value", format: "names" };
const NAMES: Shape = { kind: "names" };
const CONDITIONS: Shape = { kind: "conditions" };
const MUTATIONS: Shape = { kind: "mutations" };
const METADATA: Shape = { kind: "metadata" };

function map(
  order: readonly string[],
  fields: () => Record<string, Shape> = () => ({}),
  brief?: Brief,
): Shape {
  let resolved: Record<string, Shape> | undefined;
  return { kind: "map", order, fields: () => (resolved ??= fields()), brief };
}

const dict = (value: Shape, noun?: string, brief?: Brief): Shape => ({
  kind: "dict",
  value,
  noun,
  brief,
});

const list = (item: Shape, noun: string, identity: Identity, brief?: Brief): Shape => ({
  kind: "list",
  item,
  noun,
  identity,
  brief,
});

const environments = (value: Shape): Shape => ({ kind: "environments", value });

/** Whether an item holds only these keys, so a brief line says all of it */
const only = (item: Record<string, unknown>, keys: string[]) =>
  Object.keys(item).every((key) => keys.includes(key));

/** Switches whose absence means off, or on, so writing one reads `off → on` */
const OFF_UNLESS_WRITTEN: Shape = { kind: "value", format: "switch", absent: false };
const ON_UNLESS_WRITTEN: Shape = { kind: "value", format: "switch", absent: true };
const LIFECYCLE = {
  archived: OFF_UNLESS_WRITTEN,
  deprecated: OFF_UNLESS_WRITTEN,
  promotable: ON_UNLESS_WRITTEN,
};

const schemaMutation: Shape = map(keyOrder.schemaMutation, () => ({
  conditions: CONDITIONS,
  mutations: list(schemaMutation, "Mutation", "optionalKey"),
}));

const schemaIssue: Shape = map(keyOrder.schemaIssue, () => ({
  conditions: CONDITIONS,
  issues: list(schemaIssue, "Issue", "optionalKey"),
}));

function schemaFields(): Record<string, Shape> {
  return {
    ...LIFECYCLE,
    type: NAME,
    schema: NAME,
    oneOf: list(schemaNode, "Option", "position"),
    format: NAME,
    enum: NAMES,
    items: schemaNode,
    uniqueItems: OFF_UNLESS_WRITTEN,
    properties: dict(schemaNode, "Property"),
    required: NAMES,
    optionSchema: schemaNode,
    annotationsSchema: schemaNode,
    mutations: environments(list(schemaMutation, "Mutation", "optionalKey")),
    issues: environments(list(schemaIssue, "Issue", "optionalKey")),
  };
}

/** A schema on one line, when it is only a type: `string`, `array of string`, `schema link` */
const schemaBrief: Brief = (item, words) => {
  if (only(item, ["schema"]) && typeof item.schema === "string") return `schema ${item.schema}`;
  if (typeof item.type !== "string") return undefined;
  if (only(item, ["type"])) return item.type;
  if (only(item, ["type", "items"]) && record(item.items)) {
    const items = schemaBrief(item.items, words);
    return items && `${item.type} of ${items}`;
  }
  if (only(item, ["type", "enum"]) && Array.isArray(item.enum)) {
    return `${item.type}, one of ${words.value(item.enum, "names")}`;
  }
  if (only(item, ["type", "format"]) && typeof item.format === "string") {
    return `${item.type}, format ${item.format}`;
  }
  return undefined;
};

const schemaNode: Shape = map(keyOrder.schemaNode, schemaFields, schemaBrief);

const featureVariableOverride: Shape = map(keyOrder.featureVariableOverride, () => ({
  promotable: ON_UNLESS_WRITTEN,
  conditions: CONDITIONS,
  segments: CONDITIONS,
  mutate: MUTATIONS,
}));

const overrideBrief: Brief = (item, words) =>
  only(item, ["key", "conditions", "value"]) && "value" in item && "conditions" in item
    ? `${words.value(item.value)} when ${words.conditions(item.conditions)}`
    : undefined;

const variableOverridesByVariable = dict(
  list(featureVariableOverride, "Override", "optionalKey", overrideBrief),
  "Overrides of variable",
);

const rule: Shape = map(keyOrder.rule, () => ({
  promotable: ON_UNLESS_WRITTEN,
  conditions: CONDITIONS,
  segments: CONDITIONS,
  percentage: PERCENT,
  enabled: SWITCH,
  variation: NAME,
  variationWeights: dict(PERCENT),
  variables: dict(VALUE, "Variable"),
  variableOverrides: variableOverridesByVariable,
}));

const ruleBrief: Brief = (item, words) =>
  only(item, ["key", "conditions", "segments", "percentage", "variation"]) &&
  typeof item.percentage === "number"
    ? `${item.percentage}% of ${words.conditions(item.conditions ?? item.segments)}${
        item.variation !== undefined ? `, variation ${words.value(item.variation, "names")}` : ""
      }`
    : undefined;

const force: Shape = map(keyOrder.force, () => ({
  conditions: CONDITIONS,
  segments: CONDITIONS,
  enabled: SWITCH,
  variation: NAME,
  variables: dict(VALUE, "Variable"),
}));

const forceBrief: Brief = (item, words) => {
  if (!only(item, ["conditions", "segments", "enabled", "variation"])) return undefined;
  const what = [
    item.enabled !== undefined ? (item.enabled ? "enabled" : "disabled") : undefined,
    item.variation !== undefined ? `variation ${words.value(item.variation, "names")}` : undefined,
  ].filter(Boolean);
  const when = item.conditions ?? item.segments;
  return `${what.join(", ") || "forced"}${when !== undefined ? ` when ${words.conditions(when)}` : ""}`;
};

const variation: Shape = map(keyOrder.variation, () => ({
  value: NAME,
  weight: PERCENT,
  variables: dict(VALUE, "Variable"),
  variableOverrides: variableOverridesByVariable,
}));

const variationBrief: Brief = (item) =>
  only(item, ["value", "weight"]) && typeof item.weight === "number"
    ? `weight ${item.weight}%`
    : undefined;

const variableSchema: Shape = map(keyOrder.variableSchema, () => ({
  ...schemaFields(),
  useDefaultWhenDisabled: OFF_UNLESS_WRITTEN,
}));

const variableSchemaBrief: Brief = (item, words) =>
  only(item, ["type", "defaultValue", "description"]) && typeof item.type === "string"
    ? `${item.type}, default ${words.value(item.defaultValue)}`
    : undefined;

const variableOverride: Shape = map(keyOrder.variableOverride, () => ({
  promotable: ON_UNLESS_WRITTEN,
  conditions: CONDITIONS,
  continue: OFF_UNLESS_WRITTEN,
  mutate: MUTATIONS,
  overrides: list(variableOverride, "Override", "key", overrideBrief),
}));

/** A check on one line, without what it is about, which its label names */
const checkBrief: Brief = (item, words) => {
  if (typeof item.segment === "string" && only(item, ["segment", "matches", "key"])) {
    return item.matches === false ? "does not match" : "matches";
  }
  if (
    typeof item.variable === "string" &&
    typeof item.operator === "string" &&
    only(item, ["feature", "variable", "path", "operator", "value", "regexFlags", "key"])
  ) {
    const name = typeof item.feature === "string" ? `variable ${item.variable}` : "";
    const path = typeof item.path === "string" ? `.${item.path}` : "";
    const value = "value" in item ? ` ${words.value(item.value)}` : "";
    return `${name}${path ? (name ? path : path.slice(1)) : ""} ${item.operator}${value}`.trim();
  }
  if (typeof item.feature !== "string" || "variable" in item) return undefined;
  if (only(item, ["feature", "enabled", "key"])) {
    return item.enabled === false ? "is disabled" : "is enabled";
  }
  if (only(item, ["feature", "enabled", "variation", "key"]) && item.variation !== undefined) {
    const variation = words.value(item.variation);
    return item.enabled === false
      ? `is disabled with variation ${variation}`
      : `has variation ${variation}`;
  }
  return undefined;
};

const check: Shape = map(keyOrder.check, () => ({
  feature: NAME,
  segment: NAME,
  variable: NAME,
  enabled: VALUE,
  and: list(check, "Check", "optionalKey", checkBrief),
  or: list(check, "Check", "optionalKey", checkBrief),
  not: list(check, "Check", "optionalKey", checkBrief),
}));

function assertionFields(): Record<string, Shape> {
  return {
    promotable: ON_UNLESS_WRITTEN,
    matrix: dict(VALUE),
    environment: NAME,
    target: NAME,
    context: dict(VALUE),
    defaultVariableValues: dict(VALUE),
    expectedVariables: dict(VALUE),
    // a query's rows by key, in the order it returns them
    expectedKeys: NAMES,
    checks: list(check, "Check", "optionalKey", checkBrief),
    children: list(assertion, "Child assertion", "assertion"),
  };
}

const assertion: Shape = map(keyOrder.assertion, assertionFields);

/** The shape of each entity type's file */
export const ENTITY_SHAPES: Record<string, Shape> = {
  feature: map(keyOrder.feature, () => ({
    ...LIFECYCLE,
    tags: NAMES,
    metadata: METADATA,
    bucketBy: NAME,
    conditions: CONDITIONS,
    variablesSchema: dict(variableSchema, "Variable", variableSchemaBrief),
    variations: list(variation, "Variation", "value", variationBrief),
    force: environments(list(force, "Force entry", "position", forceBrief)),
    rules: environments(list(rule, "Rule", "key", ruleBrief)),
    // a feature is exposed unless told otherwise
    expose: environments({ kind: "value", format: "names", absent: true }),
  })),
  variable: map(keyOrder.variable, () => ({
    ...schemaFields(),
    tags: NAMES,
    metadata: METADATA,
    conditions: CONDITIONS,
    useDefaultWhenDisabled: OFF_UNLESS_WRITTEN,
    overrides: environments(list(variableOverride, "Override", "key", overrideBrief)),
  })),
  segment: map(keyOrder.segment, () => ({
    ...LIFECYCLE,
    metadata: METADATA,
    conditions: CONDITIONS,
  })),
  attribute: map(keyOrder.attribute, () => ({ ...schemaFields(), metadata: METADATA })),
  schema: map(keyOrder.schema, () => ({
    ...schemaFields(),
    tags: NAMES,
    metadata: METADATA,
    embed: dict(NAME, "Embedded in"),
  })),
  target: map(keyOrder.target, () => ({
    promotable: ON_UNLESS_WRITTEN,
    metadata: METADATA,
    tag: NAME,
    tags: NAMES,
    includeFeatures: NAMES,
    excludeFeatures: NAMES,
    includeVariables: NAMES,
    excludeVariables: NAMES,
    includeSchemas: NAMES,
    excludeSchemas: NAMES,
    includeAnnotations: NAMES,
    context: dict(VALUE),
  })),
  test: map(keyOrder.test, () => ({
    feature: NAME,
    segment: NAME,
    variable: NAME,
    schema: NAME,
    query: NAME,
    promotable: ON_UNLESS_WRITTEN,
    assertions: list(assertion, "Assertion", "assertion"),
  })),
  // a query kept in the project: its FQL, which reads as the lines that changed
  query: map(keyOrder.query, () => ({ metadata: METADATA, query: VALUE })),
  // a scenario spec is one assertion at the top level of its file
  scenario: map(keyOrder.assertion, assertionFields),
};

/** A key's title: `percentage` reads as Rollout, `bucketBy` as Bucket by */
export function titleOf(key: string): string {
  if (key === "percentage") return "Rollout";
  if (key === "mutate") return "Mutations";
  if (key === "variablesSchema") return "Variables";
  if (key === "oneOf") return "One of";
  // the groups of a scenario's checks
  if (key === "and") return "All of";
  if (key === "or") return "Any of";
  if (key === "not") return "Not";
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2");
  return words.charAt(0).toUpperCase() + words.slice(1).toLowerCase();
}
