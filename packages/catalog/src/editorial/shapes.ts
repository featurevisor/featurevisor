import type { DescribedConfig } from "@featurevisor/types";

import type { CatalogIndex } from "../types";
import type { Option } from "./parts";
import type { Read, Schema } from "./schemas";
import { isObject, type Value } from "./values";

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

export const BOOLEAN: Schema = { type: "boolean" };
export const STRING: Schema = { type: "string" };

export const oneOf = (values: string[] | undefined): Schema | undefined =>
  values?.length ? { type: "string", enum: values } : undefined;

/** What to say of one that is not there, as another cannot be made where it is asked for */
export const NO_SUCH = {
  tags: "None of the tags that the project’s config names",
  owners: "None of the owners that the project’s config names",
};

/** One of the project's tags, which its config names all of */
export const oneOfTags = (tags: string[] | undefined): Schema | undefined => {
  const schema = oneOf(tags);
  return schema && { ...schema, missing: NO_SUCH.tags };
};

type Kind = keyof CatalogIndex["entities"];

export const keysOf = (index: CatalogIndex | null, type: Kind) =>
  (index?.entities[type] || []).filter(({ archived }) => !archived).map(({ key }) => key);

/** The same of a few kinds, to choose from */
export const listEntities = (index: CatalogIndex | null, ...kinds: Kind[]): Option[] =>
  kinds.flatMap((kind) =>
    (index?.entities[kind] || [])
      .filter(({ archived }) => !archived)
      .map(({ key, description }) => ({
        value: `${kind}:${key}`,
        label: key,
        detail: description,
        kind,
      })),
  );

/** Only what there is anything to choose from, or to say of */
export const compact = (properties: Record<string, Schema | undefined>) =>
  Object.fromEntries(
    Object.entries(properties).filter((entry): entry is [string, Schema] => Boolean(entry[1])),
  );

export const describe = (schema: Schema | undefined, description: string) =>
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
    if (entity.archived || properties[entity.key]) continue;
    properties[entity.key] = {
      type: entity.attributeType,
      format: entity.attributeFormat,
      description: entity.description,
    };
  }
  return { type: "object", properties };
}

/** What a feature buckets by that is no attribute yet, as in a project that has none to begin with */
export function getMissingAttributes(bucketBy: unknown, index: CatalogIndex | null): string[] {
  if (!index) return [];
  const names = isObject(bucketBy) ? bucketBy.or : bucketBy;
  return [names]
    .flat()
    .filter(
      (name): name is string =>
        typeof name === "string" && !index.entities.attribute?.some(({ key }) => key === name),
    );
}

/** What a new assertion says to begin with, which is what is likely meant or easily changed */
export function getFirstAssertion(test: Value, { config, read }: Project): Value {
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
  if ("scenario" in test) return { ...situation, checks: [] };
  return { ...situation, at: 50, expectedToBeEnabled: true };
}

const YES_OR_NO = ["expectedToBeEnabled", "expectedToMatch", "expectedToBeValid", "enabled"];

/**
 * A new test with its expectations the other way round, for where they do not hold. What it began
 * with was only a guess, and one that fails says something is wrong when nothing is.
 */
export function expectOtherwise(test: Value): Value {
  const turn = (item: Value) =>
    Object.fromEntries(
      Object.entries(item).map(([key, value]) => [key, YES_OR_NO.includes(key) ? !value : value]),
    );
  const list = Array.isArray(test.checks) ? "checks" : "assertions";
  return { ...test, [list]: (test[list] as Value[]).map(turn) };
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

/** A target has one tag or several, so the one goes along once there are more */
export function joinTags(target: Value): Value {
  const { tag, tags } = target;
  if (tag === undefined || tags === undefined) return target;
  const joined = Array.isArray(tags) ? [...new Set([tag, ...tags])] : tags;
  // Where the one stood, so that nothing beside it moves
  return Object.fromEntries(
    Object.entries(target)
      .filter(([name]) => name !== "tags")
      .map(([name, value]) => (name === "tag" ? ["tags", joined] : [name, value])),
  );
}

/** What a target selects by, and what its datafiles are made for */
export function getTargetSchema(project: Project, target: Value): Schema {
  const { index, config } = project;
  const tags: Schema = { type: "array", items: oneOfTags(config?.tags) || STRING };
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
      tag: target.tag === undefined ? undefined : oneOfTags(config?.tags),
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
