import * as fs from "node:fs";
import * as path from "node:path";

import type { EntityType, InstructionIssue } from "@featurevisor/types";

import type { ProjectConfig } from "../config";
import { getDeadlineWarnings } from "../linter/deadlineWarnings";
import { lintProject, type LintErrorItem } from "../linter/lintProject";
import { getDeadlineClock } from "../metadata";
import { KINDS } from "../rewrite/files";
import { count, describe, reference } from "./errors";
import { keyedPointer } from "./pointer";
import { ENTITY_TYPES, entityOf } from "./request";
import { Stage, type StagedChange } from "./stage";
import { usedBy, usesOf } from "./usages";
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

/** What makes an error the same before and after, whatever key its message suggests now */
const signature = ({ entityType, key, code, path, message }: LintErrorItem) =>
  JSON.stringify([entityType, key, code, path, message.split(" Did you mean ")[0]]);

/** Every file, link and directory in the directories of a project's definitions that `is` accepts */
function entriesIn(config: ProjectConfig, is: (entry: fs.Dirent) => boolean): string[] {
  return KINDS.map(([, setting]) => config[setting as keyof ProjectConfig] as string)
    .filter((directory) => fs.existsSync(directory))
    .flatMap((directory) => fs.readdirSync(directory, { recursive: true, withFileTypes: true }))
    .filter(is)
    .map((entry) => path.join(entry.parentPath, entry.name));
}

/** Directories lint reports for the namespace character in their names, definitions in them or not */
const misnamedDirectories = (config: ProjectConfig) =>
  entriesIn(config, (at) => at.isDirectory() && at.name.includes(config.namespaceCharacter));

/** The deadlines lint warns of now, which come with time while the project stays as it is */
async function dueDeadlines(stage: Stage) {
  const clock = getDeadlineClock();
  const due: unknown[] = [];
  for (const type of ENTITY_TYPES) {
    for (const key of await stage.keys(type)) {
      if (!(await stage.mayHold(type, key, "deadlines"))) continue;
      // one that cannot be read has none, and lint says so
      const value = await stage.load(type, key).catch(() => undefined);
      due.push(
        ...getDeadlineWarnings(value, clock).map(({ code, path }) => [type, key, code, path]),
      );
    }
  }
  return due;
}

/** What lint finds in the project as the request has it, or in one definition */
export async function lintStaged(stage: Stage, type?: EntityType, key = "") {
  const only = type ? { entityType: type, keyPattern: exactly(key) } : {};
  const readFile = (file: string) => stage.text(file);
  const due = await stage.derive("due deadlines", () => dueDeadlines(stage));
  const name = JSON.stringify(["lint", only, misnamedDirectories(stage.config), due]);
  return stage.remember(name, ENTITY_TYPES, () =>
    lintProject(stage.dependencies, { ...only, json: true, readFile }),
  );
}

/** The definition an issue or a place is about, to look it up by */
function definitionOf(at: object): string {
  const { type, key } = entityOf(at)!;
  return `${type} ${key}`;
}

/** Where a file really is, or undefined when there is none, as at the end of a broken link */
function realPath(file: string): string | undefined {
  try {
    return fs.realpathSync(file);
  } catch {
    return undefined;
  }
}

/**
 * A definition can be a link to the file of another, so that both are always the same. A request
 * says what it does to each definition, so it may not change the other through the link, or take
 * away what a link leads to.
 */
function brokenLinks(stage: Stage, changes: StagedChange[]): InstructionIssue[] {
  if (!stage.fileBacked) return [];
  const links = entriesIn(stage.config, (entry) => entry.isSymbolicLink());
  if (!links.length) return [];
  const leaving = changes.filter(({ change }) => change === "delete" || change === "rename");
  const gone = new Set(leaving.map((change) => change.previousPath));
  const directories = KINDS.map(([, setting]) => {
    const directory = stage.config[setting as keyof ProjectConfig] as string;
    return { directory, real: realPath(directory) + path.sep };
  });

  return links.flatMap((link) => {
    const file = realPath(link);
    const own = directories.find(({ real }) => file?.startsWith(real));
    if (!file || !own || gone.has(link)) return [];
    const from = stage.relative(link);
    const to = stage.relative(path.join(own.directory, file.slice(own.real.length)));
    const issue = (change: StagedChange, message: string, hint: string): InstructionIssue => ({
      code: "linked_file",
      message,
      ...reference(change.type, change.from ?? change.key),
      file: from,
      hint,
      instruction: change.instruction,
    });
    return changes.flatMap((change) => {
      if (change.change === "update" && change.path === link) {
        return issue(
          change,
          `${from} is a link to ${to}, so changing it would change that definition too.`,
          "Change the definition it links to, or put a file in place of the link first.",
        );
      }
      if (leaving.includes(change) && realPath(change.previousPath!) === file) {
        return issue(
          change,
          `${from} is a link to ${to}, which this request ${change.change}s.`,
          "Delete the definition that is a link in the same request.",
        );
      }
      return [];
    });
  });
}

/**
 * What still names a definition the request deletes or renames. Lint allows it in some places,
 * such as a Target that includes the feature or a saved query about it.
 */
async function leftBehind(stage: Stage, changes: StagedChange[]): Promise<InstructionIssue[]> {
  const issues: InstructionIssue[] = [];
  for (const { type, key: at, change, from: key = at, instruction } of changes) {
    if (change !== "delete" && change !== "rename") continue;
    for (const place of await usedBy(stage, type, key)) {
      const { type: kind, key: name } = entityOf(place)!;
      issues.push({
        code: "dangling_reference",
        message: `${describe(kind, name, true)} still names ${describe(type, key)}, which this request ${change === "rename" ? `renames to "${at}"` : "deletes"}.`,
        ...place,
        file: await stage.file(kind, name),
        hint: "Change or delete it in the same request.",
        instruction,
      });
    }
  }
  return issues;
}

/**
 * A new error in a definition the request leaves alone comes from a change to something else, so
 * it carries that change's instruction: to what is named where the error is, to anything the
 * definition names, or to anything at all, as long as only one instruction can be meant
 */
async function withCause(
  stage: Stage,
  changes: StagedChange[],
  issue: InstructionIssue,
): Promise<InstructionIssue> {
  if (issue.instruction !== undefined) return issue;
  const { type, key } = entityOf(issue)!;
  const places = await usesOf(stage, type, key).catch(() => []);
  const named = places.flatMap((place) => {
    const { type: kind, key: name } = entityOf(place)!;
    const instruction = stage.touchedBy(kind, name);
    return instruction === undefined ? [] : [{ at: `${place.path}/`, instruction }];
  });
  const at = `${issue.path ?? ""}/`;
  const there = named.filter((place) => place.at.startsWith(at) || at.startsWith(place.at));
  const candidates = [there, named, changes].find((some) => some.length) ?? [];
  const [instruction, ...others] = new Set(candidates.map((each) => each.instruction));
  return instruction === undefined || others.length ? issue : { ...issue, instruction };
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

  const errors = [
    ...brokenLinks(stage, changes),
    ...(await lintIssues(after.errors.filter(touched), stage)),
  ];
  const untouched = after.errors.filter((item) => !touched(item));
  const warnings = await lintIssues((after.warnings || []).filter(touched), stage);

  const dangling = await leftBehind(stage, changes);
  const naming = new Set(dangling.map(definitionOf));
  const broken = new Set(errors.map(definitionOf));

  if (untouched.length) {
    const before = new Set((await lintStaged(new Stage(stage.deps))).errors.map(signature));
    const existing = untouched.filter((item) => before.has(signature(item)));
    const caused = untouched.filter((item) => !before.has(signature(item)));
    for (const issue of await lintIssues(caused, stage)) {
      broken.add(definitionOf(issue));
      // all that is wrong with one that names what is deleted is that it does
      if (!naming.has(definitionOf(issue))) {
        errors.push(await withCause(stage, changes, issue));
      }
    }
    if (existing.length) {
      const files = [...new Set(existing.map((item) => stage.relative(item.filePath) || item.key))];
      warnings.push({
        code: "existing_errors",
        message: `The project already had ${count(existing.length, "lint error")} this request did not cause, in ${files.join(", ")}. Run featurevisor lint to see them.`,
        details: { count: existing.length, files },
      });
    }
  }
  for (const issue of dangling) (broken.has(definitionOf(issue)) ? errors : warnings).push(issue);
  return { errors, warnings };
}
