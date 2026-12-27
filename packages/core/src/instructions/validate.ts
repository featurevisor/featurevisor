import type { EntityType, InstructionIssue } from "@featurevisor/types";

import { lintProject, type LintErrorItem } from "../linter/lintProject";
import { count, describe, reference } from "./errors";
import { keyedPointer } from "./pointer";
import { entityOf } from "./request";
import type { Stage, StagedChange } from "./stage";
import { usedBy } from "./usages";
import { exactly } from "./values";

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

/** What lint finds in the project as the request has it, or in one definition */
export function lintStaged(stage: Stage, type?: EntityType, key = "") {
  const only = type ? { entityType: type, keyPattern: exactly(key) } : {};
  const readFile = (file: string) => stage.text(file);
  return stage.derive(`lint ${JSON.stringify(only)}`, () =>
    lintProject(stage.dependencies, { ...only, json: true, readFile }),
  );
}

/**
 * What still names a definition the request deletes where lint allows it, such as a Target that
 * includes the feature or a saved query about it
 */
async function leftBehind(stage: Stage, changes: StagedChange[]): Promise<InstructionIssue[]> {
  const issues: InstructionIssue[] = [];
  for (const { type, key, change, instruction } of changes) {
    if (change !== "delete") continue;
    for (const place of await usedBy(stage, type, key)) {
      const { type: kind, key: name } = entityOf(place)!;
      issues.push({
        code: "dangling_reference",
        message: `${describe(kind, name, true)} still names ${describe(type, key)}, which this request deletes.`,
        ...place,
        instruction,
      });
    }
  }
  return issues;
}

/**
 * Lints the project as the request leaves it. A request may not leave a definition it changes
 * invalid, and may not break one it does not touch. An error that was already there, in a
 * definition the request leaves alone, does not block it, so work can go on beside a broken file.
 */
export async function validate(
  stage: Stage,
  changes: StagedChange[],
): Promise<{ errors: InstructionIssue[]; warnings: InstructionIssue[] }> {
  const after = await lintStaged(stage);
  const touched = (item: LintErrorItem) =>
    stage.touchedBy(item.entityType as EntityType, item.key) !== undefined;

  const errors = after.errors.filter(touched);
  const untouched = after.errors.filter((item) => !touched(item));
  const warnings = await lintIssues((after.warnings || []).filter(touched), stage);

  if (untouched.length) {
    const asRead = { ...stage.dependencies, datasource: stage.deps.datasource };
    const before = new Set((await lintProject(asRead, { json: true })).errors.map(signature));
    const existing = untouched.filter((item) => before.has(signature(item)));
    errors.push(...untouched.filter((item) => !before.has(signature(item))));
    if (existing.length) {
      const files = [...new Set(existing.map((item) => stage.relative(item.filePath) || item.key))];
      warnings.push({
        code: "existing_errors",
        message: `The project already had ${count(existing.length, "lint error")} this request did not cause, in ${files.join(", ")}. Run featurevisor lint to see them.`,
        details: { count: existing.length, files },
      });
    }
  }
  if (!errors.length) warnings.push(...(await leftBehind(stage, changes)));
  return { errors: await lintIssues(errors, stage), warnings };
}
