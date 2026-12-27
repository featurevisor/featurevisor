import type {
  EntityChange,
  Instruction,
  InstructionIssue,
  InstructionResult,
  InstructionsRequest,
  InstructionsResponse,
} from "@featurevisor/types";

import type { ProjectConfig } from "../config";
import type { Datasource } from "../datasource";
import { suggestKey } from "../linter/suggestKey";
import { directoriesOf } from "../rewrite/files";
import { InstructionError, messageOf, reference, unanswered } from "./errors";
import { describeProject, projectHash, runOperation, type OperationContext } from "./operations";
import { RequestError, isWrite, readRequest } from "./request";
import { Stage, type StagedChange } from "./stage";
import { uninterrupted, withLock, writeFiles } from "./write";

export interface InstructionsDependencies {
  rootDirectoryPath: string;
  projectConfig: ProjectConfig;
  /** Kept between requests, it also keeps parsed files, so only those that changed are read again */
  datasource: Datasource;
}

export interface ExecuteOptions {
  /** Preview, whatever the request says */
  dryRun?: boolean;
  /** The Set to work in, for a request that names none. One that names another is refused. */
  set?: string;
}

function issueOf(error: unknown, instruction?: number): InstructionIssue {
  const { code, extra } =
    error instanceof InstructionError ? error : { code: "internal_error", extra: {} };
  const at = instruction === undefined ? {} : { instruction };
  return { code, message: messageOf(error), ...at, ...extra } as InstructionIssue;
}

/** A staged change as the response shows it, with files relative to the project */
function present(change: StagedChange, stage: Stage): EntityChange {
  const file = stage.relative(change.path ?? change.previousPath);
  const previousFile = change.change === "rename" ? stage.relative(change.previousPath) : undefined;
  return {
    ...reference(change.type, change.key),
    change: change.change,
    ...(change.from !== undefined ? { from: change.from } : {}),
    ...(file !== undefined ? { file } : {}),
    ...(previousFile !== undefined ? { previousFile } : {}),
    ...(change.hash !== undefined ? { hash: change.hash } : {}),
    ...(change.previousHash !== undefined ? { previousHash: change.previousHash } : {}),
    ...(change.hints.length ? { hints: change.hints } : {}),
    diff: change.diff,
  } as EntityChange;
}

/** Refuses a Set the project does not have, or one given where there are none */
function checkSet(set: string | undefined, sets: string[] | false) {
  if (set === undefined) return;
  if (!sets) {
    throw new InstructionError(
      "invalid_set",
      `This project does not use Sets, so a request takes no "set".`,
    );
  }
  if (!sets.includes(set)) {
    throw new InstructionError(
      "invalid_set",
      `Unknown Set "${set}".${suggestKey(set, sets) || ` The Sets are ${sets.join(", ")}.`}`,
    );
  }
}

/** A change is written only when every `test` in its request passed, whose results say what failed */
function failedTests(results: InstructionResult[]) {
  return results.flatMap((result, index): InstructionIssue[] =>
    "passed" in result && !result.passed
      ? [
          {
            code: "tests_failed",
            message: `Specs failed, so the change cannot be written. This instruction's result lists each failure. Correct the change or its specs, or leave "test" out.`,
            instruction: index,
          },
        ]
      : [],
  );
}

/** Writes every change through the adapter, one by one, with deletions last */
async function writeThroughAdapter(
  stage: Stage,
  changes: StagedChange[],
  response: InstructionsResponse,
) {
  const adapter = stage.deps.datasource.getAdapter();
  try {
    for (const { type, key, change } of changes) {
      if (change === "delete") continue;
      await adapter.writeEntity(type, key, await stage.read(type, key));
      response.written = true;
    }
    for (const { type, key, change, from } of changes) {
      if (change !== "delete" && change !== "rename") continue;
      await adapter.deleteEntity(type, from ?? key);
      response.written = true;
    }
  } catch (error) {
    throw new InstructionError(
      "write_failed",
      `${response.written ? "Only some changes were written, since this project's adapter failed part way" : "Nothing was written, since this project's adapter failed"}: ${messageOf(error)}`,
    );
  }
}

/** The datasource of each Set, kept as long as the project's, so what one has read stays read */
const setDatasources = new WeakMap<Datasource, Map<string, Datasource>>();

function datasourceOf(project: Datasource, set: string | undefined): Datasource {
  if (set === undefined) return project;
  const kept = setDatasources.get(project) ?? new Map<string, Datasource>();
  setDatasources.set(project, kept);
  const datasource = kept.get(set) ?? project.forSet(set);
  kept.set(set, datasource);
  return datasource;
}

/** Runs a request that has been read, filling in its response */
async function run(
  load: () => InstructionsDependencies,
  request: InstructionsRequest,
  options: ExecuteOptions,
  response: InstructionsResponse,
) {
  const deps = load();
  // A Set is the boundary of a request, and only describing a project needs none
  const sets: string[] | false = deps.projectConfig.sets ? await deps.datasource.listSets() : false;
  const set = request.set ?? options.set;
  checkSet(set, sets);
  if (options.set !== undefined && options.set !== set) {
    throw new InstructionError(
      "invalid_set",
      `The request works in Set "${set}", but it was run for Set "${options.set}". Name one of them.`,
    );
  }
  const datasource = datasourceOf(deps.datasource, set);
  const projectConfig = set === undefined ? deps.projectConfig : datasource.getConfig();
  const stage = new Stage({ ...deps, projectConfig, datasource });

  if (sets && set === undefined) {
    if (request.ifMatch !== undefined || request.instructions.some(({ op }) => op !== "describe")) {
      throw new InstructionError(
        "invalid_set",
        `This project uses Sets, so a request works in one. Add "set", one of ${sets.map((name) => `"${name}"`).join(", ")}.`,
      );
    }
    response.results = request.instructions.map(() => describeProject(stage, sets));
    response.ok = true;
    return;
  }

  if (request.ifMatch !== undefined) {
    const actual = await projectHash(stage);
    if (actual !== request.ifMatch) {
      throw new InstructionError(
        "conflict",
        "The project changed since its hash was read. Describe it again, then retry with its new hash.",
        { details: { expected: request.ifMatch, actual } },
      );
    }
  }

  try {
    const isCurrent = () => load() === deps;
    await runStaged(stage, request.instructions, { set, sets }, response, isCurrent);
  } finally {
    response.warnings.push(...stage.unread.values());
  }
  response.ok = response.errors.length === 0;
}

/** Why an instruction could not run where the project cannot be built, as its changes may have left it */
const UNBUILDABLE = ["build_failed", "test_failed"];

/** Runs instructions over the stage, and validates and writes what they change */
async function runStaged(
  stage: Stage,
  instructions: Instruction[],
  project: Pick<OperationContext, "set" | "sets">,
  response: InstructionsResponse,
  isCurrent: () => boolean,
) {
  let stopped: InstructionIssue | undefined;
  for (const [index, instruction] of instructions.entries()) {
    const context = { ...project, stage, index, warnings: response.warnings };
    try {
      response.results.push(await runOperation(instruction, context));
    } catch (error) {
      stopped = issueOf(error, index);
      break;
    }
  }
  if (stopped && !UNBUILDABLE.includes(stopped.code)) {
    response.errors.push(stopped);
    return;
  }

  const changes = await stage.changes();
  response.changes = changes.map((change) => present(change, stage));
  for (const { type, key, path, merged, unshared, instruction } of changes) {
    const file = stage.relative(path);
    const warn = (code: string, message: string) =>
      response.warnings.push({ code, message, ...reference(type, key), file, instruction });
    if (!merged) {
      warn(
        "file_rewritten",
        `${file} was written whole, since the change could not be merged into its lines. Check its comments in the diff.`,
      );
    }
    if (unshared) {
      warn(
        "alias_written_out",
        `${file} has a YAML anchor whose value was changed in one place only, so what goes by it is written out.`,
      );
    }
  }
  if (changes.length) {
    const { validate } = require("./validate") as typeof import("./validate");
    const { errors, warnings } = await validate(stage, changes);
    response.errors.push(...errors, ...failedTests(response.results));
    response.warnings.push(...warnings);
  }
  // what is wrong with the changes says why, and where
  if (stopped && !response.errors.length) response.errors.push(stopped);

  if (changes.length && !response.errors.length && !response.dryRun) {
    if (!isCurrent()) {
      throw new InstructionError(
        "conflict",
        "The project's configuration changed while the request ran. Nothing was written. Try again, to have it checked against the new one.",
      );
    }
    if (stage.fileBacked) {
      // a deletion never removes a definition directory, even one it empties
      const keep = directoriesOf(stage.config).map(([, directory]) => directory);
      try {
        await uninterrupted(() =>
          writeFiles(stage.deps.rootDirectoryPath, stage.writes(changes), keep),
        );
        response.written = true;
      } catch (error) {
        // a file that could not be put back stays changed
        response.written =
          error instanceof InstructionError && error.extra.details?.left !== undefined;
        throw error;
      }
    } else {
      await writeThroughAdapter(stage, changes, response);
    }
  }
}

/**
 * Runs a request: its instructions in order over a staged copy of the project, then validation,
 * then, unless it is a dry run, writing every change or none. Any input is accepted, and a
 * malformed request is answered with errors, never thrown.
 */
export function executeInstructions(
  deps: InstructionsDependencies,
  input: unknown,
  options: ExecuteOptions = {},
): Promise<InstructionsResponse> {
  return executeWith(deps.rootDirectoryPath, () => deps, input, options);
}

/**
 * The same for a project that may be another by the time that it is the request's turn. It is asked
 * for then, and once more right before anything is written, and is the same one for as long as its
 * configuration is.
 */
export async function executeWith(
  rootDirectoryPath: string,
  load: () => InstructionsDependencies,
  input: unknown,
  options: ExecuteOptions,
): Promise<InstructionsResponse> {
  const response = unanswered(options.dryRun === true);
  try {
    const request = readRequest(input);
    response.dryRun = options.dryRun === true || request.dryRun === true;
    const work = () => run(load, request, options, response);
    if (!response.dryRun && request.instructions.some(isWrite)) {
      await withLock(rootDirectoryPath, work);
    } else {
      await work();
    }
  } catch (error) {
    if (error instanceof RequestError) response.errors.push(...error.issues);
    else response.errors.push(issueOf(error));
  }
  return response;
}
