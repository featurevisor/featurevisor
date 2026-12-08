import { getComparisonReads } from "@featurevisor/expressions";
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

export * from "./constructs";

export interface EnginesIssue {
  entityType: "feature" | "segment" | "variable" | "schema";
  key: string;
  path: ConditionPath;
  construct: EngineConstructId;
  targets: Array<{ key: string; floor: string }>;
}

type Kind = EnginesIssue["entityType"];

/** Every construct with a release in a definition, and where it sits. */
export function findEngineConstructs(
  entityType: Kind,
  definition: unknown,
): Array<{ path: ConditionPath; construct: EngineConstructId }> {
  const found: Array<{ path: ConditionPath; construct: EngineConstructId }> = [];
  visitConditionLocations(entityType, definition, (_location, conditions, path) =>
    walkConditionLeaves(conditions as never, (leaf, leafPath) => {
      for (const read of getComparisonReads(leaf)) {
        const construct = read.side === "other" ? VALUE_FROM_CONSTRUCTS[read.kind] : undefined;
        if (construct) found.push({ path: [...path, ...leafPath, "valueFrom"], construct });
      }
    }),
  );
  return found;
}

/**
 * Constructs newer than a target's `engines` in the definitions it delivers. Each target is
 * built for every environment to learn what it delivers, so a project without `engines` pays
 * nothing.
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
        for (const key of Object.keys(entries || {})) {
          const id = JSON.stringify([kind, key]);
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
  for (const [id, deliveredBy] of delivered) {
    const [entityType, key] = JSON.parse(id) as [Kind, string];
    let definition;
    try {
      definition = await read[entityType](key);
    } catch {
      continue;
    }
    for (const { path, construct } of findEngineConstructs(entityType, definition)) {
      const since = ENGINE_CONSTRUCTS[construct].since;
      const targets = deliveredBy.filter((target) => isNewerThan(since, target.floor));
      if (targets.length) issues.push({ entityType, key, path, construct, targets });
    }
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
