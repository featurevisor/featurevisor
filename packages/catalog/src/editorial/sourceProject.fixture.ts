import type { DescribedConfig } from "@featurevisor/types";

import type { CatalogIndex } from "../types";
import type { Definition } from "./client";
import type { SourceProject } from "./completeSource";
import { getGrammar, type Vocabulary } from "./grammar";
import type { Read } from "./schemas";

const definitions: Record<string, Record<string, unknown>> = {
  "attribute:country": { type: "string", enum: ["nl", "de"] },
  "attribute:age": { type: "integer" },
  "attribute:userId": { type: "string" },
  "feature:checkout": {
    variations: [{ value: "control" }, { value: "treatment" }],
    variablesSchema: {
      title: { type: "string", defaultValue: "Hello" },
      layout: {
        type: "object",
        properties: { columns: { type: "integer" }, dense: { type: "boolean" } },
        defaultValue: { columns: 2, dense: false },
      },
    },
  },
  "variable:inviteLimit": { type: "integer", defaultValue: 5 },
};
const read: Read = (kind, key) => definitions[`${kind}:${key}`];

const index = {
  entities: {
    attribute: [
      { key: "country", attributeType: "string", description: "Where they are" },
      { key: "age", attributeType: "integer" },
      { key: "userId", attributeType: "string" },
    ],
    segment: [
      { key: "netherlands", description: "In the Netherlands" },
      { key: "old", archived: true },
    ],
    feature: [{ key: "checkout", hasVariations: true, variableKeys: ["title", "layout"] }],
    variable: [{ key: "inviteLimit" }],
    schema: [{ key: "address" }],
    target: [],
    test: [],
  },
} as unknown as CatalogIndex;

/** A small project, for the tests of what its files can say */
export function createProject(
  kind: Definition["kind"],
  config: Partial<DescribedConfig> = {},
): SourceProject {
  const vocabulary: Vocabulary = {
    index,
    read,
    owners: ["team-shire"],
    values: { userId: ["user-1"] },
    config: {
      environments: ["staging", "production"],
      tags: ["all", "web", "yes"],
      conditionExpressions: true,
      ...config,
    } as DescribedConfig,
  };
  return {
    grammar: getGrammar(kind, "own", vocabulary),
    names: { index, read },
    query: {
      environments: ["staging", "production"],
      features: [{ key: "checkout", variables: [] }],
      variables: [],
      segments: ["netherlands"],
      attributes: [{ key: "country" }],
      tags: ["all", "web"],
      owners: ["team-shire"],
    },
  };
}
