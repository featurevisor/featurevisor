import type { DescribedConfig, MetadataKind } from "@featurevisor/types";

import type { Schema } from "./schemas";
import { isObject } from "./values";

/** What a project says of the metadata its definitions have */
export interface MetadataFields {
  fields: Record<string, Schema>;
  required: string[];
  /** Others than its fields can be there too */
  isOpen: boolean;
}

export function getMetadataFields(config: DescribedConfig | undefined): MetadataFields {
  const schema = config?.metadataSchema || {};
  const fields = (isObject(schema.properties) ? schema.properties : {}) as Record<string, Schema>;
  return {
    fields,
    required: Array.isArray(schema.required) ? schema.required.map(String) : [],
    // As lint has it, a project that names none takes any
    isOpen: Object.keys(fields).length === 0 || isObject(schema.additionalProperties),
  };
}

/** Owners to choose from: those the project names, or those its definitions have and any other */
export function getOwnerSchema({ fields }: MetadataFields, used: string[]): Schema {
  return fields.owner ?? (used.length > 0 ? { type: "string", enum: used, isOpen: true } : STRING);
}

const STRING: Schema = { type: "string" };

/** What is to be said along with a new definition, which lint refuses without it */
export function getRequiredMetadata(
  config: DescribedConfig | undefined,
  kind: string,
  owners: string[],
): Array<[name: string, schema: Schema]> {
  if (!config?.requireMetadataIn?.includes(kind as MetadataKind)) return [];
  const metadata = getMetadataFields(config);
  // Where it may be anything at all, whose it is says the most
  const names = metadata.required.length > 0 ? metadata.required : ["owner"];
  return names.map((name) => [
    name,
    name === "owner" ? getOwnerSchema(metadata, owners) : (metadata.fields[name] ?? STRING),
  ]);
}
