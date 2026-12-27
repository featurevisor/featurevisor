import {
  anything,
  getChoices,
  getValueKind,
  listProperties,
  resolveSchema,
  type Read,
  type Schema,
} from "./schemas";
import { isObject, omit } from "./values";

/**
 * What a schema can say of a value: the words for each of its rules, and what those take, told as
 * schemas themselves so that a rule is changed in the way any other value is.
 */
export interface Rule {
  key: string;
  label: string;
  /** What stands before and after it in a sentence, as its page has it */
  words?: [before: string, after?: string];
  /** The only values it takes, in words */
  options?: Array<{ value: string; label: string; detail?: string }>;
  /** What it starts as */
  initial: unknown;
  /** Only offered in a schema of the project, where forms go by it */
  ofForms?: boolean;
}

export const FORMATS = [
  { value: "date", label: "a date", detail: "such as 2027-01-31" },
  { value: "date-time", label: "a timestamp", detail: "a moment, with its time zone" },
  { value: "semver", label: "a version", detail: "such as 2.1.0" },
];
const BLANKS = [
  { value: "absent", label: "missing", detail: "as if nothing was entered" },
  { value: "value", label: "entered", detail: "as text with nothing in it" },
];

const CHOICES: Rule = { key: "enum", label: "Choices", words: [""], initial: [] };
const RULES: Record<string, Rule[]> = {
  string: [
    CHOICES,
    { key: "minLength", label: "Shortest", words: ["at least", "characters"], initial: 1 },
    { key: "maxLength", label: "Longest", words: ["up to", "characters"], initial: 100 },
    { key: "pattern", label: "Pattern", words: ["matches"], initial: "" },
    { key: "format", label: "Format", words: [""], initial: "date-time", options: FORMATS },
    {
      key: "trim",
      label: "Trimmed",
      words: ["white space around it ignored"],
      initial: true,
      ofForms: true,
    },
    {
      key: "blank",
      label: "When blank",
      words: ["empty counts as"],
      initial: "value",
      options: BLANKS,
      ofForms: true,
    },
  ],
  number: [
    CHOICES,
    { key: "minimum", label: "At least", words: ["at least"], initial: 0 },
    { key: "maximum", label: "At most", words: ["at most"], initial: 100 },
    { key: "exclusiveMinimum", label: "More than", words: ["above"], initial: 0 },
    { key: "exclusiveMaximum", label: "Less than", words: ["below"], initial: 100 },
    { key: "multipleOf", label: "In steps of", words: ["a multiple of"], initial: 1 },
  ],
  array: [
    { key: "minItems", label: "Fewest items", words: ["at least", "items"], initial: 1 },
    { key: "maxItems", label: "Most items", words: ["up to", "items"], initial: 10 },
    { key: "uniqueItems", label: "No item twice", words: ["no item twice"], initial: true },
  ],
  boolean: [{ key: "const", label: "Always", initial: true, ofForms: true }],
  object: [
    { key: "dependentRequired", label: "Asks for more", initial: {} },
    { key: "additionalProperties", label: "Any other", initial: true },
  ],
};
const OF_ANY: Rule[] = [
  {
    key: "excluded",
    label: "Left out",
    words: ["left out until a mutation includes it"],
    initial: true,
    ofForms: true,
  },
  { key: "annotations", label: "Annotations", initial: { title: "" }, ofForms: true },
  { key: "messages", label: "Messages", initial: {}, ofForms: true },
];
/** Shown where a schema has them, and written in its source where it does not */
const ELSEWHERE: Rule[] = [
  { key: "const", label: "Always", initial: "" },
  { key: "oneOf", label: "One of", initial: [] },
];
/** Said once for all of a schema: what its annotations and its choices can carry */
export const VOCABULARIES: Rule[] = [
  {
    key: "annotationsSchema",
    label: "Annotations follow",
    initial: { type: "object", properties: {} },
  },
  { key: "optionSchema", label: "Choices follow", initial: { type: "object", properties: {} } },
];

/** Two that are told as one where a value has both, such as `0 to 100` */
const RANGES = [
  ["minLength", "maxLength"],
  ["minimum", "maximum"],
  ["minItems", "maxItems"],
];

/** What stands before and after a rule that a schema has */
export function getWords({ key, label, words }: Rule, schema: Schema): [string, string?] {
  const range = RANGES.find((keys) => keys.includes(key));
  const isRange = range?.every((each) => typeof schema[each] === "number");
  if (isRange && key === range![0]) return [""];
  if (isRange) return ["to", words?.[1]];
  // Read from elsewhere, choices are told in a sentence too
  if (key === "enum" && isObject(schema.enum)) return ["one of"];
  return words ?? [label[0].toLowerCase() + label.slice(1)];
}

/** Every rule there is for values of a schema's type, those it has and those it could */
export function listRules(schema: Schema): { has: Rule[]; could: Rule[] } {
  const isReference = typeof schema.schema === "string";
  const type = schema.type === "integer" ? "number" : String(schema.type);
  const own = isReference ? [] : (RULES[type] ?? []);
  const all = [
    ...own,
    ...ELSEWHERE.filter(({ key }) => !own.some((rule) => rule.key === key)),
    ...OF_ANY,
  ];
  return {
    has: all.filter(({ key }) => schema[key] !== undefined),
    could: all.filter((rule) => schema[rule.key] === undefined && !ELSEWHERE.includes(rule)),
  };
}

const STRING: Schema = { type: "string" };
const BOOLEAN: Schema = { type: "boolean" };
const list = (items: Schema, suggestions?: string[]): Schema => ({
  type: "array",
  items,
  ...(suggestions ? { suggestions } : {}),
});

const propertiesOf = (schema: Schema | undefined) =>
  (isObject(schema?.properties) ? schema.properties : {}) as Record<string, Schema>;

/** What a rule takes, for the schema that has it and the root whose vocabulary it goes by */
export function getRuleSchema(
  key: string,
  schema: Schema,
  root: Schema,
  read: Read,
): Schema | undefined {
  const scalar: Schema = { type: schema.type ?? "string" };
  switch (key) {
    case "minimum":
    case "maximum":
    case "exclusiveMinimum":
    case "exclusiveMaximum":
    case "multipleOf":
      return { type: "number" };
    case "minLength":
    case "maxLength":
    case "minItems":
    case "maxItems":
      return { type: "integer" };
    case "trim":
    case "excluded":
    case "uniqueItems":
      return BOOLEAN;
    case "blank":
      return { type: "string", enum: ["absent", "value"] };
    case "format":
      return { type: "string", enum: FORMATS.map(({ value }) => value) };
    case "pattern":
      return { ...STRING, placeholder: "^[a-z]+$" };
    case "const":
      return scalar;
    case "enum":
      return list(scalar);
    case "required":
      return list(STRING, Object.keys(propertiesOf(schema)));
    case "oneOf":
      return getChoices(schema) && !schema.enum ? getChoiceList(schema, root, read) : anything([]);
    case "annotations":
      return getAnnotationsSchema(schema, root, read);
    case "messages":
      return getMessagesSchema(schema, read);
    case "dependentRequired": {
      const names = Object.keys(propertiesOf(schema));
      return {
        type: "object",
        properties: Object.fromEntries(names.map((name) => [name, list(STRING, names)])),
      };
    }
  }
  return anything({});
}

/** Choices that say more than their value, each with its title and whatever else describes it */
function getChoiceList(schema: Schema, root: Schema, read: Read): Schema {
  const [first] = getChoices(schema) || [];
  const type = typeof first === "number" || typeof first === "boolean" ? typeof first : "string";
  return list({
    type: "object",
    properties: { const: { type }, annotations: getChoiceSchema(schema, root, read) },
    required: ["const"],
    additionalProperties: {},
  });
}

export function getChoiceSchema(schema: Schema, root: Schema, read: Read): Schema {
  const own = resolveSchema((schema.optionSchema ?? root.optionSchema) as Schema, read);
  return { type: "object", properties: { title: STRING, ...propertiesOf(own) } };
}

function getAnnotationsSchema(schema: Schema, root: Schema, read: Read): Schema {
  const resolved = resolveSchema(schema, read) || {};
  const plain = omit(resolved, "annotations");
  const vocabulary = resolveSchema(root.annotationsSchema as Schema | undefined, read);
  const names = Object.keys(propertiesOf(resolved));
  const describe = (each: Schema, description: string): Schema => ({ ...each, description });
  return {
    type: "object",
    properties: {
      title: describe(STRING, "what it is called"),
      default: describe(plain, "what it is before anything is filled in"),
      ...(Array.isArray(resolved.enum)
        ? {
            options: describe(
              {
                type: "object",
                properties: Object.fromEntries(
                  resolved.enum.map((value) => [
                    String(value),
                    getChoiceSchema(resolved, root, read),
                  ]),
                ),
              },
              "what its choices are called",
            ),
          }
        : {}),
      ...(names.length > 0
        ? { order: describe(list(STRING, names), "in which its fields come") }
        : {}),
      examples: describe(list(plain), "values it may have"),
      readOnly: describe(BOOLEAN, "shown without being asked for"),
      deprecated: describe(BOOLEAN, "about to go"),
      ...propertiesOf(vocabulary),
    },
  };
}

/** What is wrong with a value, for each word that a message goes by */
export const MESSAGES: Record<string, string> = {
  required: "Nothing was filled in",
  type: "Not of its type",
  enum: "None of its choices",
  const: "Not what it has to be",
  pattern: "Does not match its pattern",
  minLength: "Too short",
  maxLength: "Too long",
  format: "Not in its format",
  minimum: "Too low",
  maximum: "Too high",
  exclusiveMinimum: "Too low, or exactly the least",
  exclusiveMaximum: "Too high, or exactly the most",
  multipleOf: "Not in its steps",
  minItems: "Too few items",
  maxItems: "Too many items",
  uniqueItems: "An item is there twice",
  dependentRequired: "Something that goes with it is missing",
  additionalProperties: "Something it has no place for",
};

/** What each type can be told it lacks, by the names a message goes by */
const CODES: Record<string, string[]> = {
  string: ["enum", "pattern", "minLength", "maxLength", "format"],
  number: ["enum", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf"],
  array: ["minItems", "maxItems", "uniqueItems"],
  object: ["dependentRequired", "additionalProperties"],
  boolean: ["const"],
};

/** Messages by what is wrong with a value, and in an object, by the property it is wrong with */
function getMessagesSchema(schema: Schema | undefined, read: Read, depth = 3): Schema {
  const resolved = resolveSchema(schema, read);
  const kind = getValueKind(resolved);
  const codes = ["required", "type", ...((kind && CODES[kind]) || CODES.string)];
  const nested =
    depth === 0
      ? []
      : [
          ...Object.entries(propertiesOf(resolved)),
          ...(isObject(resolved?.items) ? [["[]", resolved.items as Schema] as const] : []),
        ];
  return {
    type: "object",
    properties: {
      ...Object.fromEntries(codes.map((code) => [code, STRING])),
      ...Object.fromEntries(
        nested.map(([name, property]) => [name, getMessagesSchema(property, read, depth - 1)]),
      ),
    },
    additionalProperties: STRING,
  };
}

/** What a schema's mutations and issues can read of the value it is about, as `address.country` */
export function listInputs(schema: Schema | undefined, read: Read): string[] {
  return listProperties(schema, read);
}

/** The part of a schema that a mutation's path leads to, and the rule of it that is changed */
export function resolveRulePath(schema: Schema | undefined, notation: string, read: Read) {
  const [path, operation] = notation.trim().split(/:(?=[A-Za-z]+$)/);
  const parts = path.split(".");
  let node = resolveSchema(schema, read);
  let index = 0;
  while (index < parts.length) {
    const part = parts[index];
    const isLast = index === parts.length - 1;
    if (part === "properties" && !isLast) {
      node = resolveSchema(propertiesOf(node)[parts[index + 1]], read);
      index += 2;
    } else if ((part === "items" || part === "additionalProperties") && !isLast) {
      node = resolveSchema(isObject(node?.[part]) ? (node[part] as Schema) : undefined, read);
      index += 1;
    } else break;
  }
  return { node, rule: parts.slice(index), operation };
}

/** What a mutation puts at a path */
export function getMutatedRuleSchema(
  schema: Schema | undefined,
  notation: string,
  root: Schema,
  read: Read,
): Schema | undefined {
  const { node, rule, operation } = resolveRulePath(schema, notation, read);
  if (!node || rule.length === 0) return anything({});
  let result = getRuleSchema(rule[0], node, root, read);
  for (const part of rule.slice(1)) result = propertiesOf(result)[part];
  const takesItem = operation && operation !== "remove" && isObject(result?.items);
  if (!takesItem) return result;
  const items = result!.items as Schema;
  const { suggestions } = result!;
  return Array.isArray(suggestions) ? { ...items, enum: suggestions } : items;
}

/** What a mutation is likely to change: each property's own rules, and what the whole asks for */
export function listRulePaths(
  schema: Schema | undefined,
  read: Read,
  prefix = "",
  depth = 3,
): Array<{ value: string; detail: string; label?: string }> {
  const node = resolveSchema(schema, read);
  if (!node || depth === 0) return [];
  const names = Object.keys(propertiesOf(node));
  const listOwn = (own: Schema, at: string) => {
    const { has, could } = listRules(own);
    return [...has, ...could]
      .filter(({ key }) => key !== "oneOf" && key !== "additionalProperties")
      .map(({ key, label }) =>
        key === "annotations"
          ? { value: `${at}annotations.default`, detail: "Default" }
          : { value: `${at}${key}`, detail: label },
      );
  };
  return [
    ...(prefix === "" && names.length === 0 ? listOwn(node, "") : []),
    ...(names.length > 0
      ? [
          { value: `${prefix}required:appendUnique`, detail: "one more that has to be there" },
          { value: `${prefix}required:removeValue`, detail: "one that no longer has to be" },
        ]
      : []),
    ...names.flatMap((name) => {
      const property = propertiesOf(node)[name];
      const at = `${prefix}properties.${name}.`;
      return [
        ...listOwn(resolveSchema(property, read) || property, at),
        ...listRulePaths(property, read, at, depth - 1),
      ];
    }),
    ...(isObject(node.items)
      ? listRulePaths(node.items as Schema, read, `${prefix}items.`, depth - 1)
      : []),
  ];
}
