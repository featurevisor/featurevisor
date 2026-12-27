import type { Option } from "./parts";
import {
  anything,
  getOperandSchema,
  getOperators,
  getPropertySchema,
  getValueKind,
  listProperties,
  resolveSchema,
  takesList,
  takesNothing,
  takesPattern,
  type Schema,
} from "./schemas";
import {
  BOOLEAN,
  compact,
  describe,
  getContextSchema,
  keysOf,
  oneOf,
  STRING,
  type Project,
} from "./shapes";
import { isObject, omit, type Value } from "./values";

/**
 * What the assertions of a spec may say, told as schemas, so that they are changed as any other
 * object is. What a part may say goes by what it says already, as a check of a feature says other
 * things than one of a variable.
 */

const NUMBER: Schema = { type: "number" };
const WHOLE: Schema = { type: "integer", minimum: 0 };
/** Where something is in a value, by names and by places in lists */
const PATH: Schema = { type: "array", items: { type: ["string", "integer"] } };

const object = (properties: Record<string, Schema | undefined>, required: string[] = []) => ({
  type: "object",
  properties: compact(properties),
  required,
});

/** Things of a kind, one after another, with what one more of them is called and starts as */
const listOf = (noun: string, items: Schema, description: string): Schema => ({
  type: "array",
  noun,
  items,
  description,
});

const toNames = (value: unknown, property: string) =>
  Array.isArray(value) ? value.map((each) => String((each as Value)[property])) : [];

/** What one assertion of a spec may say, by what the spec is for */
export function getAssertionSchema(project: Project, test: Value, assertion: Value): Schema {
  const { index, config } = project;
  return object({
    description: describe(STRING, "what it is about"),
    environment: describe(oneOf(config?.environments || undefined), "where it is evaluated"),
    target: describe(oneOf(keysOf(index, "target")), "whose datafile is read"),
    at: describe({ type: "number", minimum: 0, maximum: 100 }, "place in the rollout, 0 to 100"),
    context: describe(getContextSchema(project, assertion.context), "who it is evaluated for"),
    ...getExpectations(project, test),
    children:
      "segment" in test || "schema" in test
        ? undefined
        : listOf(
            "child",
            {
              type: "object",
              first: { context: {} },
              of: (child: unknown) =>
                object({
                  description: describe(STRING, "what it is about"),
                  context: describe(
                    getContextSchema(project, isObject(child) ? child.context : undefined),
                    "what is known of it besides",
                  ),
                  ...getExpectations(project, test),
                  ...getSticky(project),
                }),
            },
            "instances that go on from this one",
          ),
    ...getSticky(project),
    matrix: describe(
      { type: "object", additionalProperties: { type: "array", items: {} } },
      "the same for each of several values",
    ),
    promotable: BOOLEAN,
  });
}

function getExpectations(project: Project, test: Value): Record<string, Schema | undefined> {
  const { read } = project;
  if ("feature" in test) {
    const feature = read("feature", String(test.feature));
    const properties = isObject(feature?.variablesSchema) ? feature.variablesSchema : undefined;
    const variables = properties && { type: "object", properties };
    const variation = oneOf(toNames(feature?.variations, "value"));
    const evaluation = (more: Record<string, Schema | undefined>) =>
      getEvaluationSchema(feature, more);
    return {
      expectedToBeEnabled: BOOLEAN,
      expectedVariation: variation,
      expectedVariables: variables,
      expectedEvaluations: describe(
        object({
          flag: evaluation({ enabled: BOOLEAN }),
          variation: variation && evaluation({ variationValue: variation }),
          variables:
            properties &&
            object(
              Object.fromEntries(
                Object.entries(properties).map(([key, schema]) => [
                  key,
                  evaluation({ variableValue: schema as Schema, ...OF_VARIABLE }),
                ]),
              ),
            ),
        }),
        "why it comes to that",
      ),
      defaultVariationValue: describe(variation, "what is asked for in case there is none"),
      defaultVariableValues: describe(variables, "what is asked for in case there are none"),
    };
  }
  if ("segment" in test) return { expectedToMatch: BOOLEAN };
  if ("schema" in test) {
    return {
      value: describe(
        loosen(read("schema", String(test.schema)), project),
        "what is validated, right or wrong",
      ),
      expectedToBeValid: BOOLEAN,
      expectedIssues: listOf(
        "issue",
        {
          ...object({
            path: PATH,
            code: STRING,
            mutation: STRING,
            message: STRING,
            params: anything({}),
          }),
          first: { path: [] },
        },
        "every issue it has",
      ),
      expectedConstraints: listOf(
        "field",
        {
          ...object({
            path: PATH,
            required: BOOLEAN,
            minLength: WHOLE,
            maxLength: WHOLE,
            min: NUMBER,
            max: NUMBER,
            step: NUMBER,
            multiple: BOOLEAN,
            minItems: WHOLE,
            maxItems: WHOLE,
          }),
          first: { path: [] },
        },
        "what fields ask for",
      ),
      expectedExcluded: listOf("field", PATH, "fields that are left out"),
    };
  }
  const checks = listOf("check", getCheckShape(project), "comparisons of anything it comes to");
  if (!("variable" in test)) return { checks };
  const variable = omit(read("variable", String(test.variable)) || {}, "description");
  return {
    expectedValue: variable,
    expectedEvaluation: describe(
      getEvaluationSchema(undefined, { variableValue: variable, ...OF_VARIABLE }),
      "why it comes to that",
    ),
    checks,
    defaultVariableValue: describe(variable, "what is asked for in case there is none"),
  };
}

/** What is set beforehand, whatever the rules say */
function getSticky({ index, read }: Project): Record<string, Schema | undefined> {
  const features = keysOf(index, "feature").map((key) => [
    key,
    {
      type: "object",
      first: { enabled: true },
      of: () => {
        const feature = read("feature", key);
        return object({
          enabled: BOOLEAN,
          variation: oneOf(toNames(feature?.variations, "value")),
          variables: isObject(feature?.variablesSchema)
            ? { type: "object", properties: feature.variablesSchema }
            : undefined,
        });
      },
    },
  ]);
  const variables = keysOf(index, "variable").map((key) => [
    key,
    { of: () => omit(read("variable", key) || {}, "description") },
  ]);
  return {
    stickyFeatures: features.length
      ? describe(object(Object.fromEntries(features)), "features that are set beforehand")
      : undefined,
    stickyVariables: variables.length
      ? describe(object(Object.fromEntries(variables)), "variables that are set beforehand")
      : undefined,
  };
}

const REASONS = [
  "rule",
  "allocated",
  "no_match",
  "forced",
  "sticky",
  "disabled",
  "conditions_unmet",
  "variation_disabled",
  "variable_default",
  "variable_composed",
  "variable_disabled",
  "variable_override_rule",
  "variable_override_variation",
  "variable_not_found",
  "feature_not_found",
  "no_variations",
];

const OF_VARIABLE: Record<string, Schema> = {
  variableOverrideIndex: WHOLE,
  variableOverrideKey: STRING,
};

function getEvaluationSchema(
  feature: Value | undefined,
  more: Record<string, Schema | undefined>,
): Schema {
  // Of every environment, as an assertion may be for any
  const rules = [feature?.rules]
    .flatMap((each) => (isObject(each) ? Object.values(each) : [each]))
    .flatMap((each) => toNames(each, "key"));
  return {
    ...object({
      reason: { type: "string", enum: REASONS },
      ruleKey: feature && (oneOf([...new Set(rules)]) || STRING),
      bucketValue: feature && WHOLE,
      forceIndex: feature && WHOLE,
      ...more,
    }),
    first: { reason: REASONS[0] },
  };
}

const LOGIC = ["and", "or", "not"] as const;

/** One check: whether a feature is on, whether a segment matches, or what a variable compares to */
function getCheckShape(project: Project): Schema {
  return {
    type: "object",
    starts: () => listCheckStarts(project),
    of: (value: unknown) => describeCheck(project, isObject(value) ? value : {}),
  };
}

/** Everything a check can be about, with the least it has to say of each */
function listCheckStarts({ index }: Project): Array<Option & { first: unknown }> {
  const list = (kind: "feature" | "variable" | "segment", start: (key: string) => Value) =>
    (index?.entities[kind] || [])
      .filter(({ archived }) => !archived)
      .map(({ key, description }) => ({
        value: `${kind}:${key}`,
        label: key,
        detail: description,
        kind,
        first: start(key),
      }));
  return [
    ...list("feature", (feature) => ({ feature, enabled: true })),
    ...list("variable", (variable) => ({ variable, operator: "exists" })),
    ...list("segment", (segment) => ({ segment, matches: true })),
    { value: "or", label: "any of several", detail: "or", first: { or: [] } },
    { value: "not", label: "the opposite of", detail: "not", first: { not: [] } },
  ];
}

function describeCheck(project: Project, check: Value): Schema {
  const { index, read } = project;
  const about = {
    key: describe(STRING, "what it is called"),
    description: describe(STRING, "what it is about"),
  };
  const logic = LOGIC.find((each) => each in check);
  if (logic) {
    return object({ [logic]: listOf("check", getCheckShape(project), ""), ...about }, [logic]);
  }
  if ("segment" in check) {
    return object({ segment: oneOf(keysOf(index, "segment")), matches: BOOLEAN, ...about }, [
      "segment",
      "matches",
    ]);
  }
  const feature = "feature" in check ? read("feature", String(check.feature)) : undefined;
  const features = "feature" in check ? oneOf(keysOf(index, "feature")) : undefined;
  if (features && !("variable" in check)) {
    return object(
      {
        feature: features,
        enabled: BOOLEAN,
        variation: oneOf(toNames(feature?.variations, "value")),
        variable: isObject(feature?.variablesSchema)
          ? describe(oneOf(Object.keys(feature.variablesSchema)), "to compare one of its variables")
          : undefined,
        ...about,
      },
      ["feature"],
    );
  }

  const { root, schema } = getCompared(project, check);
  const operator = String(check.operator ?? "");
  const isBare = takesNothing(operator);
  const operand = getOperandSchema(schema, operator, read);
  return object(
    {
      ...describeReference(project, check, root),
      operator: { type: "string", enum: getOperators(getValueKind(schema)) },
      value: isBare
        ? undefined
        : takesList(operator)
          ? { type: "array", items: operand || {} }
          : operand || {},
      compareTo:
        isBare || takesPattern(operator)
          ? undefined
          : {
              type: "object",
              description: "another variable, in place of a value",
              first: { variable: "" },
              of: (other: unknown) => {
                const reference = isObject(other) ? other : {};
                return object(
                  describeReference(project, reference, getCompared(project, reference).root),
                );
              },
            },
      regexFlags: takesPattern(operator) ? STRING : undefined,
      ...about,
    },
    ["variable", "operator"],
  );
}

/** Which variable is read, a global one or a feature's, and what of it */
function describeReference(
  { index, read }: Project,
  reference: Value,
  root: Schema | undefined,
): Record<string, Schema | undefined> {
  const isOfFeature = "feature" in reference;
  const own = isOfFeature && read("feature", String(reference.feature))?.variablesSchema;
  const paths = listProperties(root, read);
  return {
    feature: isOfFeature ? oneOf(keysOf(index, "feature")) : undefined,
    variable: oneOf(isObject(own) ? Object.keys(own) : keysOf(index, "variable")),
    path: Array.isArray(reference.path)
      ? PATH
      : paths.length > 0 || "path" in reference
        ? describe({ type: "string", enum: paths, isOpen: true }, "a part of it")
        : undefined,
  };
}

function getCompared({ read }: Project, reference: Value) {
  const own =
    "feature" in reference
      ? (read("feature", String(reference.feature))?.variablesSchema as Value | undefined)?.[
          String(reference.variable)
        ]
      : read("variable", String(reference.variable));
  const root = isObject(own) ? own : undefined;
  const path = Array.isArray(reference.path)
    ? reference.path.map(String)
    : typeof reference.path === "string" && reference.path
      ? reference.path.split(".")
      : [];
  return { root, schema: getPropertySchema(root, path, read) };
}

/** The same fields with nothing asked of them, as being wrong is what much of a spec is for */
function loosen(schema: Schema | undefined, project: Project): Schema {
  const resolved = resolveSchema(schema, project.read);
  const { type, format, description, properties, items } = resolved || {};
  // Each part once it is there, as they may go on for long
  const inner = (part: unknown): Schema => ({
    type: resolveSchema(part as Schema, project.read)?.type,
    description: (part as Schema)?.description,
    of: () => loosen(part as Schema, project),
  });
  if (isObject(properties)) {
    return {
      type: "object",
      description,
      properties: Object.fromEntries(
        Object.entries(properties).map(([key, part]) => [key, inner(part)]),
      ),
      additionalProperties: {},
    };
  }
  if (type === "array" && isObject(items)) return { type, description, items: inner(items) };
  if (type === "object" || type === undefined) return anything({});
  return { type, format, description, enum: resolved?.enum, isOpen: true };
}
