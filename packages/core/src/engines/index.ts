import { getComparisonReads } from "@featurevisor/expressions";
import { getPortableTimestamp } from "@featurevisor/sdk";
import type { Target } from "@featurevisor/types";

import type { ProjectConfig } from "../config";
import type { Datasource } from "../datasource";
import { walkConditionLeaves } from "../datasource/conditions";
import type { ConditionPath } from "../datasource/conditions";
import { visitConditionLocations } from "../datasource/conditionLocations";
import { buildTargetDatafile } from "../builder/buildProject";
import { resolveBuildEnvironments } from "../builder/environments";
import {
  ENGINE_CONSTRUCTS,
  NEXT_RELEASE,
  VALUE_FROM_CONSTRUCTS,
  isNewerThan,
  parseEnginesFloor,
} from "./constructs";
import type { EngineConstructId } from "./constructs";
import { findSchemaConstructs } from "./schemaConstructs";

export * from "./constructs";
export { findSchemaConstructs } from "./schemaConstructs";

export interface EnginesIssue {
  entityType: "feature" | "segment" | "variable" | "schema";
  key: string;
  path: ConditionPath;
  construct: EngineConstructId;
  targets: Array<{ key: string; floor: string }>;
}

type Kind = EnginesIssue["entityType"];

/**
 * The constructs with a release one comparison uses, through what its `valueFrom` reads or the
 * date alone it compares with, and the key that holds each. A date alone that arrives when a
 * comparison is evaluated cannot be seen here.
 */
function constructsOf(
  leaf: unknown,
): Array<{ construct: EngineConstructId; at: "value" | "valueFrom" }> {
  const { operator, value } = leaf as { operator?: unknown; value?: unknown };
  if (
    (operator === "before" || operator === "after") &&
    typeof value === "string" &&
    getPortableTimestamp(value) === null &&
    getPortableTimestamp(value, true) !== null
  )
    return [{ construct: "condition.date", at: "value" }];
  const reads = getComparisonReads(leaf);
  const other = reads.find((read) => read.side === "other");
  // An input compared with an input is as old as schemas.
  if (!other || (other.kind === "input" && reads[0].kind === "input")) return [];
  return [{ construct: VALUE_FROM_CONSTRUCTS[other.kind], at: "valueFrom" }];
}

/** Every construct with a release in a definition, and where it sits. */
export function findEngineConstructs(
  entityType: Kind,
  definition: unknown,
): Array<{ path: ConditionPath; construct: EngineConstructId }> {
  const found: Array<{ path: ConditionPath; construct: EngineConstructId }> = [];
  visitConditionLocations(entityType, definition, (_location, conditions, path) =>
    walkConditionLeaves(conditions as never, (leaf, leafPath) => {
      for (const { construct, at } of constructsOf(leaf))
        found.push({ path: [...path, ...leafPath, at], construct });
    }),
  );
  if (entityType === "schema")
    findSchemaConstructs(definition, (construct, path) => found.push({ path, construct }));
  return found;
}

/**
 * Every construct with a release in an entry of a built datafile, whose conditions Core wrote
 * as JSON text. What the build folded away or copied in, such as a schema's `embed`, is as
 * the datafile delivers it.
 */
export function findBuiltConstructs(entry: unknown, entityType?: Kind): Set<EngineConstructId> {
  const found = new Set<EngineConstructId>();
  if (entityType === "schema") findSchemaConstructs(entry, (construct) => found.add(construct));
  const visit = (value: unknown): void => {
    if (typeof value === "string") {
      if (/^\s*[[{]/.test(value))
        try {
          visit(JSON.parse(value));
        } catch {
          // Text that is not conditions.
        }
      return;
    }
    if (Array.isArray(value)) return value.forEach(visit);
    if (!value || typeof value !== "object") return;
    const record = value as Record<string, unknown>;
    if (typeof record.operator === "string" && ("valueFrom" in record || "value" in record))
      for (const { construct } of constructsOf(record)) found.add(construct);
    for (const child of Object.values(record)) visit(child);
  };
  visit(entry);
  return found;
}

/**
 * Constructs newer than a target's `engines` in the datafiles it delivers. Each target is
 * built for every environment, so a comparison the target's context folds away needs nothing,
 * and a project without `engines` pays nothing. Each is reported where its definition writes
 * it, or on the definition when only the build brought it in.
 */
export async function findEnginesIssues(
  projectConfig: ProjectConfig,
  datasource: Datasource,
  targets: Array<Target & { key: string }>,
  cliVersion: string,
): Promise<EnginesIssue[]> {
  const selected: Array<{ target: Target & { key: string }; floor: string }> = [];
  for (const target of targets) {
    const range = target.engines?.featurevisor;
    if (typeof range !== "string" || target.schemaVersion === "2") continue;
    const parsed = parseEnginesFloor(range, cliVersion);
    if ("floor" in parsed) selected.push({ target, floor: parsed.floor });
  }
  if (!selected.length) return [];

  // The targets that deliver each construct in each entity, older than the construct.
  const delivered = new Map<string, Array<{ key: string; floor: string }>>();
  for (const environment of resolveBuildEnvironments(projectConfig, undefined)) {
    const existingState = await datasource.readState(environment);
    for (const { target, floor } of selected) {
      let datafile;
      try {
        datafile = await buildTargetDatafile({
          projectConfig,
          datasource,
          target,
          environment,
          existingState,
          revision: "lint",
        });
      } catch {
        // Other checks report why this target cannot build.
        continue;
      }
      const sections: Array<[Kind, Record<string, unknown> | undefined]> = [
        ["feature", datafile.features],
        ["segment", datafile.segments],
        ["variable", datafile.variables],
        ["schema", (datafile as { schemas?: Record<string, unknown> }).schemas],
      ];
      for (const [kind, entries] of sections)
        for (const [key, entry] of Object.entries(entries || {}))
          for (const construct of findBuiltConstructs(entry, kind)) {
            if (!isNewerThan(ENGINE_CONSTRUCTS[construct].since, floor)) continue;
            const id = JSON.stringify([kind, key, construct]);
            const list = delivered.get(id) || [];
            if (!list.some((entry) => entry.key === target.key))
              list.push({ key: target.key, floor });
            delivered.set(id, list);
          }
    }
  }

  const issues: EnginesIssue[] = [];
  const read = {
    feature: (key: string) => datasource.readFeature(key),
    segment: (key: string) => datasource.readSegment(key),
    variable: (key: string) => datasource.readVariable(key),
    schema: (key: string) => datasource.readSchema(key),
  };
  for (const [id, targets] of delivered) {
    const [entityType, key, construct] = JSON.parse(id) as [Kind, string, EngineConstructId];
    let authored: ConditionPath[] = [];
    try {
      authored = findEngineConstructs(entityType, await read[entityType](key))
        .filter((found) => found.construct === construct)
        .map((found) => found.path);
    } catch {
      // Other checks report a definition that cannot be read.
    }
    for (const path of authored.length ? authored : [[]])
      issues.push({ entityType, key, path, construct, targets });
  }
  return issues;
}

export function describeEnginesIssue(issue: EnginesIssue): string {
  const { label, since } = ENGINE_CONSTRUCTS[issue.construct];
  const needs =
    (since as string) === NEXT_RELEASE
      ? "needs the next Featurevisor release"
      : `needs Featurevisor ${since}`;
  const targets = issue.targets
    .map((target) => `"${target.key}" supports ${target.floor} and later`)
    .join(", target ");
  return `${label[0].toUpperCase()}${label.slice(1)} ${needs}, and target ${targets} (engines.featurevisor). Keep it out of what ${issue.targets.length === 1 ? "that target delivers" : "those targets deliver"}, or raise engines.featurevisor once the applications' SDKs support it.`;
}
