import type { CompletionItem, CompletionKind } from "../completion";
import type { CatalogIndex } from "../types";
import type { Definition } from "./client";
import type { Names } from "./completeExpression";
import { getMetadataFields, getOwnerSchema } from "./metadataFields";
import { getMutatedSchema, listPlaces } from "./places";
import {
  findBranch,
  getBranches,
  getChoices,
  getOperandSchema,
  getOperators,
  getPropertySchema,
  getValueKind,
  listProperties,
  OPERATOR_HINTS,
  resolveSchema,
  shapeOf,
  takesList,
  takesNothing,
  takesPattern,
  type Schema,
} from "./schemas";
import { getEmbedSchema, getTargetSchema, type Project } from "./shapes";
import { getAssertionSchema } from "./testShapes";
import { isObject, omit, type Path, type Value } from "./values";

/**
 * What the file of each kind of definition may say, place by place, and what each of it is for.
 * It is there to be offered and told apart by colour. Whether something is right is for lint to
 * say, which knows far more about it.
 */

/** Something that a place can be */
export interface Choice {
  value: unknown;
  about?: string;
  kind?: CompletionKind;
  icon?: CompletionItem["icon"];
}

export interface Shape {
  about?: string;
  /** What it can say, in the order it is mostly written */
  keys?: () => Record<string, Grammar>;
  /** Any other key it can have, by a name of the project's own */
  others?: Grammar;
  /** Its keys are names the project gave, such as those of environments */
  isNamed?: boolean;
  /** What it has to say */
  needs?: string[];
  items?: Grammar;
  values?: () => Choice[];
  language?: "expression" | "fql";
  /** What is written of it along with everything else that is needed, to be changed from there */
  start?: string;
}

/** What a place may say, which can depend on what it says already */
export type Grammar = (value: unknown) => Shape;

/** What a grammar goes by: the project, and names that only its definitions have */
export interface Vocabulary extends Project {
  owners: string[];
  /** What the project's conditions compare each attribute with already */
  values?: Record<string, unknown[]>;
}

const text =
  (about: string, start?: string): Grammar =>
  () => ({ about, start });

const flag =
  (about: string): Grammar =>
  () => ({ about, values: () => YES_OR_NO });

const YES_OR_NO: Choice[] = [{ value: true }, { value: false }];

const oneOf =
  (about: string, values: () => Choice[], more?: Partial<Shape>): Grammar =>
  () => ({ about, values, ...more });

const listOf =
  (about: string, items: Grammar): Grammar =>
  () => ({ about, items });

/** Things by names the project gives them */
const mapOf =
  (about: string, others: Grammar): Grammar =>
  () => ({ about, others, isNamed: true });

const toChoices = (values: Array<string | [string, string]>): Choice[] =>
  values.map((each) =>
    Array.isArray(each) ? { value: each[0], about: each[1] } : { value: each },
  );

/** The definitions there are of a kind, but for those that are archived */
export const refer = (
  index: CatalogIndex | null,
  type: "feature" | "variable" | "attribute" | "segment" | "schema",
): Choice[] =>
  (index?.entities[type] || [])
    .filter(({ archived }) => !archived)
    .map(({ key, description }) => ({
      value: key,
      about: description,
      kind: type === "variable" || type === "attribute" ? type : "feature",
      icon: type,
    }));

const DAY = 24 * 60 * 60 * 1000;
const toDay = (days: number) => new Date(Date.now() + days * DAY).toISOString().slice(0, 10);

const listMoments = (days: Array<[string, number]>, isDay = false): Choice[] =>
  days.map(([about, count]) => ({
    value: isDay ? toDay(count) : `${toDay(count)}T00:00:00Z`,
    about,
  }));

const SOON: Array<[string, number]> = [
  ["today", 0],
  ["tomorrow", 1],
  ["in a week", 7],
  ["in 30 days", 30],
];

/** What a value may be, by the schema that the project has of it */
export function fromSchema(schema: Schema | undefined, project: Project, more?: Shape): Grammar {
  const { read } = project;
  return (value) => {
    const resolved = resolveSchema(shapeOf(schema, value), read);
    if (!resolved) return { ...more };
    const branches = getBranches(resolved, read);
    const own = branches ? branches[findBranch(resolved, value, read)] : resolved;
    const { properties, additionalProperties, items, required, suggestions } = own;
    const choices = getChoices(own) ?? (Array.isArray(suggestions) ? suggestions : undefined);
    const about = resolved.description ?? own.description;
    const kind = getValueKind(own);
    return {
      about: typeof about === "string" ? about : undefined,
      ...(isObject(properties) && {
        isNamed: true,
        keys: () =>
          Object.fromEntries(
            Object.entries(properties).map(([key, each]) => [
              key,
              fromSchema(each as Schema, project),
            ]),
          ),
        needs: Array.isArray(required) ? required.map(String) : [],
      }),
      ...((kind === "object" || isObject(additionalProperties)) && {
        isNamed: true,
        others: fromSchema(
          isObject(additionalProperties) ? additionalProperties : undefined,
          project,
        ),
      }),
      // What is chosen from for a list are its items
      ...(kind === "array" && {
        items: (item) => {
          const shape = fromSchema(items as Schema | undefined, project)(item);
          return choices ? { ...shape, values: () => toChoices(choices.map(String)) } : shape;
        },
      }),
      ...(kind === "boolean" && { values: () => YES_OR_NO }),
      ...(kind === "date" && { values: () => listMoments(SOON, own.format === "date") }),
      ...(choices &&
        kind !== "array" && { values: () => choices.map((choice) => ({ value: choice })) }),
      ...more,
    };
  };
}

/** Where a schema leaves it open, the values that conditions compare it with are likely again */
function withUsed(schema: Schema | undefined, used: unknown[] = []): Schema | undefined {
  const isOpen = !schema || ["string", "integer", "double"].includes(getValueKind(schema) ?? "");
  const values = used.filter((value) => ["string", "number"].includes(typeof value));
  return isOpen && values.length > 0 ? { suggestions: values, ...schema } : schema;
}

const TYPES: Array<[string, string]> = [
  ["string", "text"],
  ["boolean", "true or false"],
  ["integer", "a whole number"],
  ["number", "a number"],
  ["object", "several properties"],
  ["array", "a list"],
];

const FORMATS: Array<[string, string]> = [
  ["date", "a day, such as 2027-01-31"],
  ["date-time", "a moment, with its timezone"],
  ["semver", "a version, such as 1.2.3"],
];

/** Which file a schema is in, as some of what it can say is only for some of them */
type SchemaPlace = "attribute" | "variable" | "feature" | "schema";

/** The grammar of a definition, by its kind */
export function getGrammar(kind: Definition["kind"], key: string, vocabulary: Vocabulary): Grammar {
  const { index, config, read, owners } = vocabulary;
  const environments = Array.isArray(config?.environments) ? config.environments : [];
  const names = (type: Parameters<typeof refer>[1]) => () => refer(index, type);

  const about = (what: string) => text(what, "");
  const tags = (what: string) =>
    listOf(
      what,
      oneOf("", () => toChoices(config?.tags || [])),
    );
  const LIFECYCLE = {
    archived: flag("no longer used, and left out of datafiles"),
    deprecated: flag("on its way out, which whoever reads it is told"),
    promotable: flag("whether promoting takes it along"),
  };

  /** The same for each environment, or once where the project has none */
  const byEnvironment =
    (what: string, item: Grammar, isOpen = false): Grammar =>
    (value) => {
      const list: Grammar = listOf(what, item);
      if (environments.length === 0 || Array.isArray(value)) return list(value);
      return {
        about: what,
        isNamed: true,
        keys: () =>
          Object.fromEntries(
            environments.map((environment) => {
              const from = config?.inheritEnvironments?.[environment]?.from;
              return [environment, listOf(from ? `as ${from}, if left out` : "", item)];
            }),
          ),
        ...(isOpen && { items: item }),
      };
    };

  /** Conditions, in words where the project writes them so, and otherwise as a tree */
  const conditions = (what: string, isEveryone = true): Grammar => {
    const isInWords = config?.conditionExpressions;
    return (value) => ({
      about: what,
      ...(isInWords && { language: "expression" }),
      start: isEveryone ? '"*"' : "",
      values: () => [
        ...(isEveryone ? [{ value: "*", about: "everyone", kind: "operator" } as Choice] : []),
        ...(isInWords ? [] : refer(index, "segment")),
      ],
      // A word by itself may yet become a key
      ...((!isInWords || typeof value !== "string" || /^\w*$/.test(value)) && {
        items: condition,
        keys: condition(isObject(value) ? value : undefined).keys,
      }),
    });
  };

  const condition: Grammar = (value) => {
    const said = isObject(value) ? value : {};
    const { subject, schema } = describeSubject(said, vocabulary);
    const operator = String(said.operator ?? "");
    const operand = withUsed(
      getOperandSchema(schema, operator, read),
      vocabulary.values?.[String(said.attribute)],
    );
    const starts: Record<string, Grammar> = {
      attribute: oneOf("what is known of someone", names("attribute")),
      feature: oneOf("a feature that they have", names("feature")),
      variable: oneOf("what a variable comes to", () =>
        isObject(subject) ? toChoices(Object.keys(subject)) : refer(index, "variable"),
      ),
      and: listOf("all of these", condition),
      or: listOf("any of these", condition),
      not: listOf("none of these", condition),
    };
    const isCompared = "attribute" in said || "variable" in said;
    const compared: Record<string, Grammar> = {
      operator: oneOf("how it is compared", () =>
        getOperators(getValueKind(schema), config?.disallowOperators).map((each) => ({
          value: each,
          about: OPERATOR_HINTS[each],
          kind: "operator",
        })),
      ),
      ...(!takesNothing(operator) && {
        value: fromSchema(
          takesList(operator) ? { type: "array", items: operand || {} } : operand,
          vocabulary,
          { about: "what it is compared with" },
        ),
        valueFrom: () => ({
          about: "or what else it is compared with",
          keys: () => omitFrom(starts, "and", "or", "not"),
        }),
      }),
      ...(takesPattern(operator) && { regexFlags: about("such as i, for any case") }),
    };
    const path = about("a part of it, by dots");
    const { attribute, feature, variable } = starts;
    return {
      // Within a list as well, a string is an expression where conditions are written as such
      ...(config?.conditionExpressions
        ? { language: "expression" as const }
        : { values: names("segment") }),
      keys: () =>
        "attribute" in said
          ? { attribute, ...compared }
          : "variable" in said
            ? { feature, variable, path, ...compared }
            : "feature" in said
              ? {
                  feature,
                  variable,
                  enabled: flag("whether it is on"),
                  variation: oneOf("the one they have", () => listVariations(subject)),
                }
              : starts,
      needs: isCompared ? ["operator"] : [],
    };
  };

  /** What a project records of a definition, by what it says it does */
  const metadata: Grammar = () => {
    const fields = getMetadataFields(config);
    const owner = getOwnerSchema(fields, owners);
    const types = fields.fields.deadlines?.properties;
    const deadline = (type?: unknown): Grammar => {
      const own = isObject(type) && isObject(type.properties) ? type.properties : {};
      return () => ({
        about: isObject(type) && typeof type.description === "string" ? type.description : "",
        keys: () => ({
          by: oneOf("the moment it is due", () =>
            listMoments([
              ["in 30 days", 30],
              ["in 90 days", 90],
              ["in half a year", 182],
              ["in a year", 365],
            ]),
          ),
          done: oneOf("true, or when it was done", () => YES_OR_NO),
          description: about("what is to be done"),
          ...describeAll(own),
        }),
        needs: ["by"],
      });
    };
    const describeAll = (all: Value) =>
      Object.fromEntries(
        Object.entries(all).map(([name, each]) => [name, fromSchema(each as Schema, vocabulary)]),
      );
    return {
      about: "what the team records of it",
      keys: () => ({
        owner: (value) => {
          const shape = fromSchema(owner, vocabulary, { about: "whose it is" })(value);
          return { items: oneOf("", () => shape.values?.() || []), ...shape };
        },
        deadlines: () => ({
          about: "when something is to happen to it",
          isNamed: true,
          keys: () =>
            isObject(types)
              ? Object.fromEntries(
                  Object.entries(types).map(([name, each]) => [name, deadline(each)]),
                )
              : { review: deadline(), remove: deadline() },
          others: deadline(),
        }),
        ...describeAll(omit(fields.fields, "owner", "deadlines")),
      }),
      needs: fields.required,
      ...(fields.isOpen && { others: () => ({}) }),
    };
  };

  /** The rules of a value, of which only those for its type are of use */
  const schemaKeys = (place: SchemaPlace, value: unknown, isRoot: boolean) => {
    const said = isObject(value) ? value : {};
    const { type } = said;
    const inner = schemaNode(place);
    const properties = isObject(said.properties) ? Object.keys(said.properties) : [];
    const own = fromSchema(omit(said, "description"), vocabulary);
    const isDeep = place !== "attribute";
    const all: Array<[string, Grammar, types?: string[]]> = [
      [
        "type",
        oneOf("what kind of value it is", () =>
          toChoices([
            ...TYPES,
            ...(isRoot && (place === "variable" || place === "feature")
              ? [["json", "JSON, as text"] as [string, string]]
              : []),
          ]),
        ),
      ],
      ...(isRoot && place === "attribute"
        ? []
        : [["schema", oneOf("a reusable one instead", names("schema"))] as [string, Grammar]]),
      ["format", oneOf("what its text is", () => toChoices(FORMATS)), ["string"]],
      ["enum", listOf("the only values it can have", text(""))],
      ["const", text("the only value it can have")],
      ["minimum", about("the least it can be"), NUMBERS],
      ["maximum", about("the most it can be"), NUMBERS],
      ...((isRoot && place === "feature") || !isDeep
        ? []
        : ([
            ["exclusiveMinimum", about("what it is more than"), NUMBERS],
            ["exclusiveMaximum", about("what it is less than"), NUMBERS],
            ["multipleOf", about("what it divides by evenly"), ["integer"]],
          ] as Array<[string, Grammar, string[]]>)),
      ["minLength", about("the shortest it can be"), ["string"]],
      ["maxLength", about("the longest it can be"), ["string"]],
      ["pattern", about("a pattern it fits"), ["string"]],
      ["items", (item) => ({ ...inner(item), about: "what each of them is" }), ["array"]],
      ["minItems", about("the fewest there can be"), ["array"]],
      ["maxItems", about("the most there can be"), ["array"]],
      ["uniqueItems", flag("no two are the same"), ["array"]],
      ["properties", mapOf("what it has, by name", inner), ["object"]],
      [
        "required",
        listOf(
          "what it cannot go without",
          oneOf("", () => toChoices(properties)),
        ),
        ["object"],
      ],
      ...((isRoot && place === "feature") || !isDeep
        ? []
        : ([
            [
              "dependentRequired",
              () => ({
                about: "what it needs once it has another",
                isNamed: true,
                keys: () =>
                  Object.fromEntries(
                    properties.map((name) => [
                      name,
                      listOf(
                        "",
                        oneOf("", () => toChoices(properties.filter((each) => each !== name))),
                      ),
                    ]),
                  ),
              }),
              ["object"],
            ],
          ] as Array<[string, Grammar, string[]]>)),
      [
        "additionalProperties",
        (item) => ({ ...inner(item), about: "what any other property is" }),
        ["object"],
      ],
      ["oneOf", listOf("exactly one of these", inner)],
      ...(place === "schema"
        ? ([
            ["excluded", flag("it does not apply, such as after a mutation")],
            [
              "blank",
              oneOf("what empty text is read as", () =>
                toChoices([
                  ["absent", "as if it were not there"],
                  ["value", "a value like any other"],
                ]),
              ),
            ],
            ["trim", flag("read without the space around it"), ["string"]],
            ["messages", mapOf("what is said of its issues", about(""))],
            [
              "optionSchema",
              (item) => ({ ...inner(item), about: "what each of its options carries" }),
            ],
            ["annotations", annotations(own, properties)],
            ["mutations", changes("rules that change with conditions", mutation, isRoot)],
            ["issues", changes("what is wrong once conditions match", issue, isRoot), ["object"]],
          ] as Array<[string, Grammar, string[]?]>)
        : []),
    ];
    // What only refers to another says nothing of its rules
    const isUseful = ([name, , types]: (typeof all)[number]) =>
      said.schema !== undefined
        ? ["schema", "messages", "annotations", "mutations", "issues"].includes(name)
        : !(name === "schema" && type !== undefined) &&
          (types === undefined || type === undefined || types.includes(String(type)));
    return { said, own, keys: Object.fromEntries(all.filter(isUseful)) };
  };

  const schemaNode =
    (place: SchemaPlace): Grammar =>
    (value) => ({
      keys: () => ({
        description: about("what it is for"),
        ...schemaKeys(place, value, false).keys,
      }),
      needs: isObject(value) && ("schema" in value || "oneOf" in value) ? [] : ["type"],
    });

  const annotations =
    (own: Grammar, properties: string[]): Grammar =>
    () => ({
      about: "for forms, which validation never reads",
      keys: () => ({
        title: about("its name for people"),
        default: (value) => ({ ...own(value), about: "what a form starts with" }),
        examples: listOf("values it could have", own),
        readOnly: flag("shown, and not changed here"),
        deprecated: flag("on its way out"),
        order: listOf(
          "the order of its fields",
          oneOf("", () => toChoices(properties)),
        ),
        options: mapOf("what each choice carries", () => ({})),
      }),
      others: () => ({}),
    });

  const changes = (what: string, item: Grammar, isRoot: boolean) =>
    isRoot ? byEnvironment(what, item, true) : listOf(what, item);

  const mutation: Grammar = () => ({
    keys: () => ({
      key: about("what it is called"),
      description: about("what it is for"),
      conditions: conditions("when it applies"),
      mutate: mapOf("the rules that change, such as minLength", () => ({})),
      mutations: listOf("others, once it applies", mutation),
    }),
    needs: ["key", "conditions", "mutate"],
  });

  const issue: Grammar = () => ({
    keys: () => ({
      key: about("what it is called"),
      description: about("what it is for"),
      conditions: conditions("when something is wrong", false),
      path: about("the field that it is told at"),
      params: mapOf("values for its message", () => ({})),
      message: about("what is said of it"),
      issues: listOf("others, once it applies", issue),
    }),
    needs: ["key", "conditions", "message"],
  });

  /** What changes in a value: places in it, by what it has, and what is there instead */
  const mutate =
    (schema: Schema): Grammar =>
    () => ({
      about: "only what changes in it",
      isNamed: true,
      keys: () => listChanges(schema, vocabulary),
      others: () => ({}),
    });

  const override =
    (schema: Schema, more: Record<string, Grammar> = {}): Grammar =>
    (value) => {
      const said = isObject(value) ? value : {};
      return {
        keys: () => ({
          key: about("what it is called"),
          description: about("what it is for"),
          promotable: LIFECYCLE.promotable,
          conditions: conditions("who gets it"),
          ...more,
          ...(!("mutate" in said) && {
            value: fromSchema(schema, vocabulary, { about: "what it is instead", start: "" }),
          }),
          ...(!("value" in said) && { mutate: mutate(schema) }),
        }),
        needs: ["key", "conditions", ...("mutate" in said ? [] : ["value"])],
      };
    };

  const defaults = (own: Grammar, conditionsToo = false): Record<string, Grammar> => ({
    defaultValue: (value) => ({ ...own(value), about: "what it is unless something else applies" }),
    ...(conditionsToo && { conditions: conditions("who it is for at all") }),
    disabledValue: (value) => ({ ...own(value), about: "what it is while it is off" }),
    useDefaultWhenDisabled: flag("its default while it is off, instead of null"),
  });

  const COMMON = { description: about("what it is for") };

  const feature: Grammar = (value) => {
    const said = isObject(value) ? value : {};
    const schemas = (isObject(said.variablesSchema) ? said.variablesSchema : {}) as Record<
      string,
      Schema
    >;
    const variations = () => listVariations(said);
    const variables = (what: string): Grammar => {
      // All of them as one object, so that a part of one can be said as well
      const whole: Schema = {
        type: "object",
        properties: schemas,
        defaultValue: Object.fromEntries(
          Object.entries(schemas).map(([name, schema]) => [name, schema?.defaultValue]),
        ),
      };
      return () => ({
        about: what,
        isNamed: true,
        keys: () => listChanges(whole, vocabulary),
        others: () => ({}),
      });
    };
    const variableOverrides: Grammar = () => ({
      about: "what variables are for some of them",
      isNamed: true,
      keys: () =>
        Object.fromEntries(
          Object.entries(schemas).map(([name, schema]) => [
            name,
            listOf(describeType(schema), override(schema)),
          ]),
        ),
    });
    const share = (what: string, start?: string) =>
      oneOf(what, () => SHARES, start === undefined ? undefined : { start });
    const rule: Grammar = () => ({
      keys: () => ({
        key: about("what it is called"),
        ...COMMON,
        promotable: LIFECYCLE.promotable,
        conditions: conditions("who it is for"),
        percentage: share("how many of them get it, 0 to 100", "100"),
        enabled: flag("false keeps it off for them"),
        ...(variations().length > 0 && {
          variation: oneOf("one for all of them", variations),
          variationWeights: () => ({
            about: "other shares of its variations",
            isNamed: true,
            keys: () =>
              Object.fromEntries(
                variations().map(({ value: name }) => [String(name), share("0 to 100")]),
              ),
          }),
        }),
        ...(Object.keys(schemas).length > 0 && {
          variables: variables("what its variables are for them"),
          variableOverrides,
        }),
      }),
      needs: ["key", "conditions", "percentage"],
    });
    const force: Grammar = () => ({
      keys: () => ({
        conditions: conditions("who it is for"),
        enabled: flag("whether they have it"),
        ...(variations().length > 0 && { variation: oneOf("the one they get", variations) }),
        ...(Object.keys(schemas).length > 0 && {
          variables: variables("what its variables are for them"),
        }),
      }),
      needs: ["conditions"],
    });
    const variation: Grammar = () => ({
      keys: () => ({
        value: about("what it is called"),
        ...COMMON,
        weight: share("its share, of 100 for all of them", ""),
        ...(Object.keys(schemas).length > 0 && {
          variables: variables("what its variables are with it"),
          variableOverrides,
        }),
      }),
      needs: ["value", "weight"],
    });
    const variableSchema: Grammar = (item) => {
      const { said, own, keys } = schemaKeys("feature", item, true);
      return {
        keys: () => ({
          ...COMMON,
          deprecated: LIFECYCLE.deprecated,
          ...keys,
          ...defaults(own),
        }),
        needs: [...("schema" in said || "oneOf" in said ? [] : ["type"]), "defaultValue"],
      };
    };
    return {
      keys: () => ({
        ...LIFECYCLE,
        ...COMMON,
        tags: tags("which targets have it"),
        metadata,
        bucketBy: bucketBy,
        conditions: conditions("who can get it at all"),
        ...(variations().length > 0 && {
          disabledVariationValue: oneOf("the variation while it is off", variations),
        }),
        variablesSchema: mapOf("the variables it has, by name", variableSchema),
        variations: listOf("the versions there are of it", variation),
        force: byEnvironment("who gets what, whatever the rules say", force),
        rules: byEnvironment("who gets it, by the first that matches", rule),
        expose: (item) => ({
          about: "where it is delivered at all",
          values: () => YES_OR_NO,
          ...(environments.length > 0 && !Array.isArray(item)
            ? {
                isNamed: true,
                keys: () =>
                  Object.fromEntries(
                    environments.map((environment) => [
                      environment,
                      () => ({ values: () => YES_OR_NO, items: tags("")(undefined).items }),
                    ]),
                  ),
              }
            : { items: tags("")(undefined).items }),
        }),
      }),
      needs: ["description", "bucketBy", "rules"],
    };
  };

  const bucketBy: Grammar = () => ({
    about: "what keeps someone in one place of a rollout",
    values: names("attribute"),
    items: oneOf("", names("attribute")),
    keys: () => ({ or: listOf("the first of these there is", oneOf("", names("attribute"))) }),
  });

  const variable: Grammar = (value) => {
    const { said, own, keys } = schemaKeys("variable", value, true);
    const whole = said as Schema;
    const nested: Grammar = (item) => {
      const shape = override(whole, { continue: flag("goes on with the next that matches") })(item);
      const overrides = listOf("others, once it applies", nested);
      return { ...shape, keys: () => ({ ...shape.keys?.(), overrides }) };
    };
    const isComposed = "compose" in said;
    return {
      keys: () => ({
        ...LIFECYCLE,
        ...COMMON,
        tags: tags("which targets have it"),
        metadata,
        ...(!("type" in said || "schema" in said) && { compose }),
        ...(isComposed ? {} : keys),
        ...(isComposed ? omitFrom(defaults(own, true), "defaultValue") : defaults(own, true)),
        overrides: byEnvironment("what it is for some, by the first that matches", nested),
      }),
      needs: [
        "description",
        ...(isComposed || "schema" in said || "oneOf" in said ? [] : ["type"]),
        ...(isComposed ? [] : ["defaultValue"]),
      ],
    };
  };

  const compose: Grammar = () => ({
    about: "made of what others come to",
    values: names("variable"),
    isNamed: true,
    others: (value) => {
      const said = isObject(value) ? value : {};
      const schemas = read("feature", String(said.feature ?? ""))?.variablesSchema;
      return {
        keys: () => ({
          feature: oneOf("whether a feature is on", names("feature")),
          variable: oneOf(said.feature ? "one of its variables" : "a global variable", () =>
            said.feature
              ? toChoices(isObject(schemas) ? Object.keys(schemas) : [])
              : refer(index, "variable"),
          ),
          ...(said.feature !== undefined && { variation: flag("its variation instead") }),
        }),
      };
    },
  });

  const segment: Grammar = () => ({
    keys: () => ({
      archived: LIFECYCLE.archived,
      promotable: LIFECYCLE.promotable,
      description: about("who is in it"),
      metadata,
      conditions: conditions("what they have in common", false),
    }),
    needs: ["description", "conditions"],
  });

  const attribute: Grammar = (value) => ({
    keys: () => ({
      archived: LIFECYCLE.archived,
      promotable: LIFECYCLE.promotable,
      description: about("what it says of someone"),
      metadata,
      ...schemaKeys("attribute", value, true).keys,
    }),
    needs: ["description", ...(isObject(value) && "oneOf" in value ? [] : ["type"])],
  });

  const schema: Grammar = (value) => {
    const root = {
      promotable: LIFECYCLE.promotable,
      ...COMMON,
      tags: tags("which targets have it"),
      metadata,
    };
    const said = isObject(value) ? value : {};
    const embed: Grammar = (item) => ({
      ...fromSchema(getEmbedSchema(vocabulary, key), vocabulary)(item),
      about: "which schema each environment uses",
    });
    return {
      keys: () =>
        "embed" in said
          ? { ...root, embed }
          : {
              ...root,
              ...(environments.length > 0 && !("type" in said) && { embed }),
              annotationsSchema: (item) => ({
                ...schemaNode("schema")(item),
                about: "what its annotations can say",
              }),
              // At the root it stands before the rules, as the other schema of a schema's own
              optionSchema: schemaNode("schema"),
              ...schemaKeys("schema", value, true).keys,
            },
      needs: [
        "description",
        ...(["embed", "schema", "oneOf"].some((each) => each in said) ? [] : ["type"]),
      ],
    };
  };

  const target: Grammar = (value) => {
    const said = isObject(value) ? value : {};
    const { keys, needs } = fromSchema(getTargetSchema(vocabulary, said), vocabulary)(value);
    return {
      keys: () => {
        const { tags: several, ...others } = keys?.() || {};
        // Only one of both can be said
        return {
          promotable: LIFECYCLE.promotable,
          description: about("who reads it"),
          metadata,
          ...(!("tags" in said) && {
            tag: oneOf("what has this tag", () => toChoices(config?.tags || [])),
          }),
          ...(!("tag" in said) && several && { tags: several }),
          ...others,
        };
      },
      needs: ["description", ...(needs || [])],
    };
  };

  const query: Grammar = () => ({
    keys: () => ({
      description: about("what it asks"),
      metadata,
      query: () => ({ about: "the question, in FQL", language: "fql", start: "" }),
    }),
    needs: ["description", "query"],
  });

  const TESTED = ["feature", "variable", "segment", "schema"] as const;
  const assertion = (test: Value): Grammar => {
    return (value) =>
      fromSchema(
        getAssertionSchema(vocabulary, test, isObject(value) ? value : {}),
        vocabulary,
        // Its keys are ours, unlike those of a value that the project describes
        { isNamed: false },
      )(value);
  };
  const test: Grammar = (value) => {
    const said = isObject(value) ? value : {};
    const subject = TESTED.find((type) => type in said);
    return {
      keys: () => ({
        ...Object.fromEntries(
          (subject ? [subject] : TESTED).map((type) => [
            type,
            oneOf(`the ${type} it is for`, names(type)),
          ]),
        ),
        promotable: LIFECYCLE.promotable,
        ...(subject && { assertions: listOf("what is expected of it", assertion(said)) }),
      }),
      needs: subject ? ["assertions"] : [],
    };
  };
  const scenario: Grammar = (value) =>
    assertion({ scenario: key })(isObject(value) ? value : undefined);

  return { feature, variable, segment, attribute, schema, target, query, test, scenario }[kind];
}

const NUMBERS = ["integer", "number"];

const SHARES: Choice[] = [
  { value: 100, about: "all of them" },
  { value: 50, about: "half of them" },
  { value: 10 },
  { value: 0, about: "none of them" },
];

const omitFrom = (all: Record<string, Grammar>, ...names: string[]) =>
  Object.fromEntries(Object.entries(all).filter(([name]) => !names.includes(name)));

function listVariations(feature: unknown): Choice[] {
  const variations =
    isObject(feature) && Array.isArray(feature.variations) ? feature.variations : [];
  return variations
    .filter(isObject)
    .flatMap(({ value, description }) =>
      typeof value === "string"
        ? [{ value, about: typeof description === "string" ? description : undefined }]
        : [],
    );
}

const describeType = (schema: Schema | undefined) =>
  String(schema?.description ?? schema?.type ?? schema?.schema ?? "");

/** Every place where a value can be changed, with what can be there */
function listChanges(schema: Schema, project: Project): Record<string, Grammar> {
  return Object.fromEntries(
    listPlaces(schema, schema.defaultValue, project.read).map(({ value: place, detail }) => [
      place,
      (value) => ({
        ...fromSchema(getMutatedSchema(schema, place, project.read), project)(value),
        ...(place.endsWith(":remove") && { values: () => [{ value: true }] }),
        about: detail,
      }),
    ]),
  );
}

/** What a condition compares, or the feature that it is about */
function describeSubject(said: Value, { read }: Project): { subject?: Value; schema?: Schema } {
  if (typeof said.attribute === "string") {
    const [name, ...path] = said.attribute.split(".");
    return { schema: getPropertySchema(read("attribute", name), path, read) };
  }
  const feature = typeof said.feature === "string" ? read("feature", said.feature) : undefined;
  const variables = isObject(feature?.variablesSchema) ? feature.variablesSchema : undefined;
  if (typeof said.variable !== "string")
    return { subject: feature && { ...feature, ...variables } };
  const root = "feature" in said ? variables?.[said.variable] : read("variable", said.variable);
  const path = typeof said.path === "string" ? said.path.split(".") : [];
  return {
    subject: variables,
    schema: isObject(root) ? getPropertySchema(root, path, read) : undefined,
  };
}

/** What a place of a file may say, going by what the file says on the way there */
export function followGrammar(grammar: Grammar, value: unknown, path: Path): Shape | undefined {
  let current = value;
  let shape: Shape | undefined = grammar(value);
  for (const part of path) {
    const next = getInner(shape, part);
    if (!next) return undefined;
    current = isObject(current) || Array.isArray(current) ? (current as Value)[part] : undefined;
    shape = next(current);
  }
  return shape;
}

export const getInner = (shape: Shape, part: string | number): Grammar | undefined =>
  typeof part === "number"
    ? shape.items
    : (new Map(Object.entries(shape.keys?.() || {})).get(part) ?? shape.others);

/** The names that conditions at a place can say, with the fields of a schema they are in */
export function getInputs(value: unknown, path: Path, read: Project["read"]): Names["inputs"] {
  const end = path.findIndex((part) => part === "mutations" || part === "issues");
  if (end === -1) return undefined;
  let node = value;
  for (const part of path.slice(0, end)) node = (node as Value | undefined)?.[part];
  const schema = isObject(node) ? node : {};
  return Object.fromEntries(
    listProperties(schema, read).map((name) => [
      name,
      getPropertySchema(schema, name.split("."), read) || {},
    ]),
  );
}
