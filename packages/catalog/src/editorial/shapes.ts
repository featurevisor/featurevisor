import type { DescribedConfig } from "@featurevisor/types";

import type { CatalogIndex } from "../types";
import { anything, type Read, type Schema } from "./schemas";
import { isObject, omit, type Value } from "./values";

/**
 * Parts of a definition that no schema of the project describes, told as one, so that they are
 * changed in the way any other object is.
 */

/** What a shape is worked out from */
export interface Project {
  index: CatalogIndex | null;
  config: DescribedConfig | undefined;
  read: Read;
}

const BOOLEAN: Schema = { type: "boolean" };
const STRING: Schema = { type: "string" };

const oneOf = (values: string[] | undefined): Schema | undefined =>
  values?.length ? { type: "string", enum: values } : undefined;

const keysOf = (index: CatalogIndex | null, type: keyof CatalogIndex["entities"]) =>
  (index?.entities[type] || []).filter(({ archived }) => !archived).map(({ key }) => key);

/** Only what there is anything to choose from, or to say of */
const compact = (properties: Record<string, Schema | undefined>) =>
  Object.fromEntries(
    Object.entries(properties).filter((entry): entry is [string, Schema] => Boolean(entry[1])),
  );

const describe = (schema: Schema | undefined, description: string) =>
  schema && { ...schema, description };

/** A context: every attribute there is, with those it has read in full and where they are */
export function getContextSchema({ index, read }: Project, value: unknown): Schema {
  const has = isObject(value) ? Object.keys(value) : [];
  const properties: Record<string, Schema> = {};
  for (const key of has) {
    const attribute = read("attribute", key);
    if (attribute) properties[key] = attribute;
  }
  for (const entity of index?.entities.attribute || []) {
    if (entity.archived || entity.key in properties) continue;
    properties[entity.key] = {
      type: entity.attributeType,
      format: entity.attributeFormat,
      description: entity.description,
    };
  }
  return { type: "object", properties };
}

/** What one assertion of a spec may say, by what the spec is for */
export function getAssertionSchema(project: Project, test: Value, assertion: Value): Schema {
  const { index, config, read } = project;
  const situation = {
    description: describe(STRING, "what it is about"),
    environment: describe(oneOf(config?.environments || undefined), "where it is evaluated"),
    target: describe(oneOf(keysOf(index, "target")), "whose datafile is read"),
    at: describe({ type: "number", minimum: 0, maximum: 100 }, "place in the rollout, 0 to 100"),
    context: describe(getContextSchema(project, assertion.context), "who it is evaluated for"),
  };
  const more = {
    stickyFeatures: describe(anything({}), "features that are set beforehand"),
    stickyVariables: describe(anything({}), "variables that are set beforehand"),
    matrix: describe(
      { type: "object", additionalProperties: { type: "array", items: {} } },
      "the same for each of several values",
    ),
    promotable: BOOLEAN,
  };
  const checks = {
    checks: describe(anything([]), "comparisons of anything it comes to"),
    children: describe(anything([]), "child instances"),
  };

  let expected: Record<string, Schema | undefined> = {};
  if ("feature" in test) {
    const feature = read("feature", String(test.feature));
    const variables: Schema = {
      type: "object",
      properties: isObject(feature?.variablesSchema) ? feature.variablesSchema : {},
    };
    const variations = Array.isArray(feature?.variations)
      ? feature.variations.map((each) => String((each as Value).value))
      : [];
    const variation: Schema = oneOf(variations) || STRING;
    expected = {
      expectedToBeEnabled: BOOLEAN,
      expectedVariation: variations.length > 0 ? variation : undefined,
      expectedVariables: feature?.variablesSchema ? variables : undefined,
      expectedEvaluations: describe(anything({}), "why it comes to that"),
      defaultVariationValue: variations.length > 0 ? variation : undefined,
      defaultVariableValues: feature?.variablesSchema ? variables : undefined,
      children: checks.children,
    };
  } else if ("segment" in test) {
    expected = { expectedToMatch: BOOLEAN };
  } else if ("variable" in test) {
    const variable = omit(read("variable", String(test.variable)) || {}, "description");
    expected = {
      expectedValue: variable,
      expectedEvaluation: describe(anything({}), "why it comes to that"),
      defaultVariableValue: describe(variable, "what is asked for in case there is none"),
      ...checks,
    };
  } else if ("schema" in test) {
    expected = {
      // Anything goes, as being wrong is what much of it is for
      value: describe(anything({}), "what is validated"),
      expectedToBeValid: BOOLEAN,
      expectedIssues: describe(anything([]), "every issue it has"),
      expectedConstraints: describe(anything([]), "what fields ask for"),
      expectedExcluded: describe(anything([]), "fields that are left out"),
    };
  } else expected = checks;

  return { type: "object", properties: compact({ ...situation, ...expected, ...more }) };
}

/** What a new assertion says to begin with, which is what is likely meant or easily changed */
export function getFirstAssertion(test: Value, { index, config, read }: Project): Value {
  const environments = Array.isArray(config?.environments) ? config.environments : [];
  const situation = {
    ...(environments.length > 0 ? { environment: environments[environments.length - 1] } : {}),
    context: {},
  };
  if ("segment" in test) return { context: {}, expectedToMatch: true };
  if ("schema" in test) return { ...situation, value: {}, expectedToBeValid: true };
  if ("variable" in test) {
    const variable = read("variable", String(test.variable));
    return { ...situation, expectedValue: variable?.defaultValue ?? null };
  }
  if ("scenario" in test) {
    // One of each kind of check to go by, about what the project has
    const [feature] = keysOf(index, "feature");
    const [variable] = keysOf(index, "variable");
    return {
      ...situation,
      checks: [
        ...(feature ? [{ feature, enabled: true }] : []),
        ...(variable ? [{ variable, operator: "exists" }] : []),
      ],
    };
  }
  return { ...situation, at: 50, expectedToBeEnabled: true };
}

/** Which schema each environment uses, of all others there are */
export function getEmbedSchema({ index, config }: Project, own: string): Schema {
  const others = oneOf(keysOf(index, "schema").filter((key) => key !== own)) || STRING;
  const environments = config?.environments || [];
  return {
    type: "object",
    properties: Object.fromEntries(environments.map((environment) => [environment, others])),
  };
}

/** What a target selects by, and what its datafiles are made for */
export function getTargetSchema(project: Project, target: Value): Schema {
  const { index, config } = project;
  const tags: Schema = { type: "array", items: oneOf(config?.tags) || STRING };
  const list = (type: "feature" | "variable" | "schema"): Schema | undefined =>
    keysOf(index, type).length === 0
      ? undefined
      : { type: "array", items: STRING, suggestions: ["*", ...keysOf(index, type)] };
  const of = (key: string, schema: Schema | undefined, description: string) => {
    const value = target[key];
    // `*` by itself, or tags within `or` or `and`, are written as they are
    const isOther = value !== undefined && !Array.isArray(value) && schema?.type === "array";
    return describe(
      isOther ? (typeof value === "string" ? STRING : undefined) : schema,
      description,
    );
  };
  return {
    type: "object",
    properties: compact({
      tag: target.tag === undefined ? undefined : oneOf(config?.tags),
      tags: isObject(target.tags)
        ? { type: "object", properties: { or: tags, and: tags } }
        : describe(tags, "what has any of these"),
      includeFeatures: of("includeFeatures", list("feature"), "besides those its tags select"),
      excludeFeatures: of("excludeFeatures", list("feature"), "whatever their tags"),
      includeVariables: of("includeVariables", list("variable"), "besides those its tags select"),
      excludeVariables: of("excludeVariables", list("variable"), "whatever their tags"),
      includeSchemas: of("includeSchemas", list("schema"), "besides those its tags select"),
      excludeSchemas: of("excludeSchemas", list("schema"), "whatever their tags"),
      includeAnnotations: list("schema") && describe(BOOLEAN, "titles and such of its schemas"),
      context: describe(getContextSchema(project, target.context), "known of whoever reads it"),
      engines: describe(
        { type: "object", properties: { featurevisor: STRING }, required: ["featurevisor"] },
        "the lowest release its SDKs have",
      ),
      schemaVersion: describe({ type: "string", enum: ["4", "2"] }, "2 is for SDKs of v3"),
    }),
  };
}
