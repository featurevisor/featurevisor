import type { EntityChange, InstructionIssue, InstructionsResponse } from "@featurevisor/types";

import type { ProjectConfig } from "../config";
import type { Datasource } from "../datasource";
import { suggestKey } from "../linter/diagnostics";
import { InstructionError, reference } from "./errors";
import { FilesystemAdapter } from "../datasource/filesystemAdapter";
import { KINDS } from "../rewrite/files";
import { describeProject, projectHash, runOperation } from "./operations";
import { RequestError, readRequest } from "./request";
import { Stage, type StagedChange } from "./stage";
import { validate } from "./validate";
import { writeFiles } from "./write";

export interface InstructionsDependencies {
  rootDirectoryPath: string;
  projectConfig: ProjectConfig;
  datasource: Datasource;
}

export interface ExecuteOptions {
  /** Preview, whatever the request says */
  dryRun?: boolean;
  /** The Set to work in, over the request's */
  set?: string;
}

function issueOf(error: unknown, instruction?: number): InstructionIssue {
  const at = instruction === undefined ? {} : { instruction };
  if (error instanceof InstructionError) {
    return { code: error.code, message: error.message, ...at, ...error.extra } as InstructionIssue;
  }
  return {
    code: "internal_error",
    message: error instanceof Error ? error.message : String(error),
    ...at,
  };
}

/** A staged change as the response shows it, with files relative to the project */
function present(change: StagedChange, stage: Stage): EntityChange {
  const file = stage.relative(change.path ?? change.previousPath);
  const previousFile =
    change.change === "rename" && change.previousPath !== change.path
      ? stage.relative(change.previousPath)
      : undefined;
  return {
    ...reference(change.type, change.key),
    change: change.change,
    ...(change.from !== undefined ? { from: change.from } : {}),
    ...(file !== undefined ? { file } : {}),
    ...(previousFile !== undefined ? { previousFile } : {}),
    ...(change.hash !== undefined ? { hash: change.hash } : {}),
    ...(change.previousHash !== undefined ? { previousHash: change.previousHash } : {}),
    diff: change.diff,
  } as EntityChange;
}

/**
 * Runs a request: its instructions in order over a staged copy of the project, then validation,
 * then, unless it is a dry run, writing every change or none. Any input is accepted, and a
 * malformed request is answered with errors, never thrown.
 */
export async function executeInstructions(
  deps: InstructionsDependencies,
  input: unknown,
  options: ExecuteOptions = {},
): Promise<InstructionsResponse> {
  const response: InstructionsResponse = {
    version: 1,
    ok: false,
    dryRun: options.dryRun === true,
    written: false,
    results: [],
    changes: [],
    errors: [],
    warnings: [],
  };

  let request;
  try {
    request = readRequest(input);
  } catch (error) {
    if (error instanceof RequestError) response.errors.push(...error.issues);
    else response.errors.push(issueOf(error));
    return response;
  }
  response.dryRun = options.dryRun === true || request.dryRun === true;
  const set = options.set ?? request.set;

  try {
    // A Set is the boundary of a request, and only describing a project needs none
    const sets = deps.projectConfig.sets ? await deps.datasource.listSets() : false;
    let { datasource, projectConfig } = deps;
    if (sets) {
      if (set !== undefined) {
        if (!sets.includes(set)) {
          throw new InstructionError(
            "invalid_set",
            `Unknown Set "${set}".${suggestKey(set, sets) || ` The Sets are ${sets.join(", ")}.`}`,
          );
        }
        datasource = deps.datasource.forSet(set);
        projectConfig = datasource.getConfig();
      } else if (request.instructions.some((instruction) => instruction.op !== "describe")) {
        throw new InstructionError(
          "invalid_set",
          `This project uses Sets, so a request works in one. Add "set", one of ${sets.map((name) => `"${name}"`).join(", ")}.`,
        );
      } else {
        // without a Set, there is no hash or counts to give
        const atomic = deps.datasource.getAdapter() instanceof FilesystemAdapter;
        const described = describeProject(projectConfig, sets, atomic);
        response.results = request.instructions.map(() => described);
        response.ok = true;
        return response;
      }
    } else if (set !== undefined) {
      throw new InstructionError(
        "invalid_set",
        `This project does not use Sets, so a request takes no "set".`,
      );
    }

    const stage = new Stage({
      rootDirectoryPath: deps.rootDirectoryPath,
      projectConfig,
      datasource,
    });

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

    for (let index = 0; index < request.instructions.length; index++) {
      try {
        response.results.push(
          await runOperation(request.instructions[index], {
            stage,
            index,
            warnings: response.warnings,
            set,
            sets,
          }),
        );
      } catch (error) {
        response.errors.push(issueOf(error, index));
        return response;
      }
    }

    const changes = stage.hasChanges() ? await stage.changes() : [];
    response.changes = changes.map((change) => present(change, stage));
    for (const change of changes) {
      if (change.merged) continue;
      const file = stage.relative(change.path);
      response.warnings.push({
        code: "file_rewritten",
        message: `${file} was written whole, since the change could not be merged into its lines. Check its comments in the diff.`,
        ...reference(change.type, change.key),
        ...(file ? { file } : {}),
        instruction: change.instruction,
      } as InstructionIssue);
    }
    if (changes.length) {
      const validation = await validate(stage);
      response.errors.push(...validation.errors);
      response.warnings.push(...validation.warnings);
      if (validation.errors.length === 0 && !response.dryRun) {
        if (stage.fileBacked) {
          // a deletion never removes a definition directory, even one it empties
          const keep = KINDS.map(
            ([, setting]) => projectConfig[setting as keyof ProjectConfig] as string,
          );
          await writeFiles(deps.rootDirectoryPath, stage.writes(changes), keep);
        } else {
          const adapter = datasource.getAdapter();
          for (const change of changes) {
            if (change.change === "rename") await adapter.deleteEntity(change.type, change.from!);
            if (change.change === "delete") await adapter.deleteEntity(change.type, change.key);
            else
              await adapter.writeEntity(
                change.type,
                change.key,
                await stage.read(change.type, change.key),
              );
          }
        }
        response.written = true;
      }
    }
    response.ok = response.errors.length === 0;
  } catch (error) {
    response.errors.push(issueOf(error));
  }
  return response;
}
