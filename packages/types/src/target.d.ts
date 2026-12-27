import type { Metadata } from "./metadata";
import type { Context } from "./context";
import type { FeatureKey, Tag, VariableKey } from "./feature";
import type { SchemaKey } from "./schema";

export type TargetKey = string;

export interface TargetOrTags {
  or: Tag[];
}

export interface TargetAndTags {
  and: Tag[];
}

export type TargetTags = Tag[] | TargetOrTags | TargetAndTags;
export type TargetFeatures = "*" | FeatureKey[];
export type TargetVariables = "*" | VariableKey[];
export type TargetSchemas = "*" | SchemaKey[];

export interface TargetEngines {
  featurevisor: string;
}

export interface Target {
  key?: TargetKey;
  promotable?: boolean;
  description: string;
  metadata?: Metadata;
  tag?: Tag;
  tags?: TargetTags;
  includeFeatures?: TargetFeatures;
  excludeFeatures?: TargetFeatures;
  includeVariables?: TargetVariables;
  excludeVariables?: TargetVariables;
  /** Schemas to deliver whatever their tags, by key or `*` pattern. */
  includeSchemas?: TargetSchemas;
  /** Schemas never to deliver, winning over tags and `includeSchemas`. Their references still come along. */
  excludeSchemas?: TargetSchemas;
  /** False leaves annotations out of delivered schemas, for a target that only serves a backend. True by default. */
  includeAnnotations?: boolean;
  context?: Context;
  /**
   * The lowest Featurevisor release the SDKs reading this target's datafiles support, as a
   * lower bound such as ">=4.16". Lint refuses newer constructs in what the target delivers.
   */
  engines?: TargetEngines;
  /**
   * Datafile schema to write. "4" by default. "2" writes datafiles that the
   * latest v3 JavaScript SDK, @featurevisor/sdk 3.8, can read.
   */
  schemaVersion?: "2" | "4";
}
