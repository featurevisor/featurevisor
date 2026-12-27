import type { EntityType, InstructionIssue } from "@featurevisor/types";

import { lintProject, type LintErrorItem } from "../linter/lintProject";
import { reference } from "./errors";
import { keyedPointer } from "./pointer";
import type { Stage } from "./stage";

/** A definition as the request leaves it, or undefined when it cannot be read */
async function staged(stage: Stage, type: EntityType, key: string): Promise<unknown> {
  try {
    return await stage.read(type, key);
  } catch {
    return undefined;
  }
}

/**
 * A lint finding as an instruction issue, naming the instruction that last changed its definition.
 * Its path names list items by key where it can, so a client can patch it as it is.
 */
async function lintIssue(item: LintErrorItem, stage: Stage): Promise<InstructionIssue> {
  const type = item.entityType as EntityType;
  const instruction = stage.touchedBy(type, item.key);
  return {
    // Zod's generic "custom" says nothing a client could act on
    code: item.code && item.code !== "custom" ? item.code : "lint_error",
    message: item.message,
    ...reference(type, item.key),
    ...(item.path?.length
      ? { path: keyedPointer(await staged(stage, type, item.key), item.path) }
      : {}),
    ...(item.filePath ? { file: stage.relative(item.filePath) } : {}),
    ...(item.hint ? { hint: item.hint } : {}),
    ...(item.line !== undefined ? { line: item.line, column: item.column } : {}),
    ...(instruction !== undefined ? { instruction } : {}),
  } as InstructionIssue;
}

export function lintIssues(items: LintErrorItem[], stage: Stage): Promise<InstructionIssue[]> {
  return Promise.all(items.map((item) => lintIssue(item, stage)));
}

const signature = (item: LintErrorItem) =>
  JSON.stringify([item.entityType, item.key, item.code, item.path, item.message]);

async function lint(stage: Stage, datasource: Stage["deps"]["datasource"]) {
  return lintProject(
    {
      rootDirectoryPath: stage.deps.rootDirectoryPath,
      projectConfig: stage.config,
      datasource,
      options: {},
    },
    { json: true },
  );
}

/**
 * Lints the project as the request leaves it. A request may not leave a definition it changes
 * invalid, and may not break one it does not touch. An error that was already there, in a
 * definition the request leaves alone, does not block it, so work can go on beside a broken file.
 */
export async function validate(
  stage: Stage,
): Promise<{ errors: InstructionIssue[]; warnings: InstructionIssue[] }> {
  const after = await lint(stage, stage.datasource);
  const touched = (item: LintErrorItem) => stage.isTouched(item.entityType as EntityType, item.key);

  const errors = after.errors.filter(touched);
  const untouched = after.errors.filter((item) => !touched(item));
  const warnings = await lintIssues((after.warnings || []).filter(touched), stage);

  if (untouched.length) {
    const before = new Set((await lint(stage, stage.deps.datasource)).errors.map(signature));
    const existing = untouched.filter((item) => before.has(signature(item)));
    errors.push(...untouched.filter((item) => !before.has(signature(item))));
    if (existing.length) {
      const files = [...new Set(existing.map((item) => stage.relative(item.filePath) || item.key))];
      warnings.push({
        code: "existing_errors",
        message: `The project already had ${existing.length} lint error${existing.length === 1 ? "" : "s"} this request did not cause, in ${files.join(", ")}. Run featurevisor lint to see them.`,
        details: { count: existing.length, files },
      });
    }
  }
  return { errors: await lintIssues(errors, stage), warnings };
}
