import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import type { RepositoryRequest, RepositoryResponse } from "@featurevisor/catalog";

import { getProjectConfig } from "../config";
import { messageOf } from "../instructions/errors";
import { HttpError, readJson, refuseOthers } from "../utils/localRequests";
import { listBranches, removeBranch, switchBranch } from "./branches";
import { commitFiles, undoCommit } from "./commit";
import { discardFile } from "./discard";
import { createGit } from "./git";
import { readCommit, refuse, type Outcome } from "./outcome";
import { getDefinitionDirectories, readRepository, type Repository } from "./read";
import { pullBranch, pushBranch, undoPull } from "./remote";
import { readVersion } from "./version";

/**
 * The Git repository of a project over HTTP, for the Catalog that edits: GET says what is not
 * committed, with `?branches` which branches there are, and with `?commit=` and `file=` what a file
 * said as of a commit. POST commits, discards, checks out a branch, pushes and pulls, and takes back
 * what was done here. It is apart from instructions, which only ever write definitions.
 */

const isText = (value: unknown): value is string => typeof value === "string";

const isFile = (value: unknown): value is { file: string; hash: string } => {
  const { file, hash } = (value ?? {}) as Record<string, unknown>;
  return isText(file) && isText(hash);
};

function readRequest(input: unknown): RepositoryRequest {
  const asked = (input ?? {}) as Partial<RepositoryRequest>;
  const { commit, discard, branch, push, pull, undo, stop } = asked;
  if (stop === true) return { stop };
  if (isText(undo)) return { undo };
  if (isText(push)) return { push };
  if (isText(pull)) return { pull };
  if (isFile(discard)) return { discard };
  if (isText(branch?.name) && (branch.remote === undefined || isText(branch.remote))) {
    return { branch };
  }
  if (isText(commit?.message) && Array.isArray(commit.files) && commit.files.every(isFile)) {
    return { commit };
  }
  throw new HttpError(
    400,
    "Ask to commit files with a message, to discard one, for a branch, a push, a pull or an undo.",
  );
}

export function createRepositoryHandler(options: {
  rootDirectoryPath: string;
  /**
   * Is told while Git changes the repository, along with its hooks. It does so in a session of its
   * own, so whoever is stopped by then has to `close` this first, or Git goes on without them.
   */
  onWorking?: (isWorking: boolean) => void;
}) {
  const { rootDirectoryPath, onWorking } = options;
  const { git, stop } = createGit(rootDirectoryPath, onWorking);
  // The configuration is as whoever serves instructions beside this loaded it last
  const readConfig = () => getProjectConfig(rootDirectoryPath);
  const read = async () => readRepository(git, rootDirectoryPath, readConfig());
  /** What takes back what was done here, and only that is ever taken back */
  const done = new Map<string, (before: Repository) => Promise<Outcome>>();
  const madeBranches = new Set<string>();
  let last: Promise<unknown> = Promise.resolve();

  async function act(before: Repository, asked: RepositoryRequest): Promise<Outcome> {
    const { commit, discard, branch, push, pull, undo } = asked;
    if (commit) {
      const outcome = await commitFiles(git, before, commit.message, commit.files);
      const { committed } = outcome;
      if (committed === undefined) return outcome;
      done.set(committed, (now) => undoCommit(git, now, committed));
      return { ...outcome, undo: committed };
    }
    if (discard) {
      const where = { root: rootDirectoryPath, keep: getDefinitionDirectories(readConfig()) };
      const { takeBack, ...outcome } = await discardFile(git, where, before, discard);
      if (!takeBack) return outcome;
      const id = randomUUID();
      done.set(id, takeBack);
      return { ...outcome, undo: id };
    }
    if (branch) {
      const { name, isNew, remote, remove } = branch;
      const outcome = await switchBranch(git, before, branch);
      if (outcome.error) return outcome;
      if (isNew || remote !== undefined) madeBranches.add(name);
      if (remove && madeBranches.delete(remove)) await removeBranch(git, remove);
      return outcome;
    }
    if (push !== undefined) return pushBranch(git, before, push);
    if (pull !== undefined) {
      const { before: from, ...outcome } = await pullBranch(git, before, pull);
      const after = from && (await readCommit(git));
      if (!from || !after) return outcome;
      const id = randomUUID();
      done.set(id, (now) => undoPull(git, now, { before: from, after }));
      return { ...outcome, undo: id };
    }
    const takeBack = done.get(undo!);
    if (!takeBack) return refuse("Only what was done here is taken back here.");
    const outcome = await takeBack(before);
    if (!outcome.error) done.delete(undo!);
    return outcome;
  }

  async function run(request: RepositoryRequest): Promise<RepositoryResponse> {
    const before = await read();
    if (!before) return refuse("The project is not in a Git repository.");
    const outcome = await act(before, request);
    // What was done is done, also where the project cannot be read any more after it
    const after = await read().catch(() => undefined);
    return { ...outcome, repository: after?.state };
  }

  async function handler(request: IncomingMessage, response: ServerResponse) {
    const send = (status: number, body: RepositoryResponse) => {
      response.writeHead(status, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      response.end(JSON.stringify(body));
    };
    try {
      refuseOthers(request);
      if (request.method === "GET") {
        const { searchParams } = new URL(request.url ?? "", "http://localhost");
        if (searchParams.has("branches")) return send(200, { branches: await listBranches(git) });
        const commit = searchParams.get("commit");
        if (commit !== null) {
          const file = searchParams.get("file") ?? "";
          return send(
            200,
            await readVersion(git, rootDirectoryPath, readConfig(), { commit, file }),
          );
        }
        return send(200, { repository: (await read())?.state });
      }
      if (request.method !== "POST") {
        response.setHeader("Allow", "GET, POST");
        throw new HttpError(405, "GET what is not committed, or POST what to do.");
      }
      const asked = readRequest(await readJson(request));
      if (asked.stop) {
        // Whoever asked for what is being done is answered that it was stopped
        stop();
        return send(200, {});
      }
      // One after another, as Git has one index for all of them
      const answer = last.then(() => run(asked));
      last = answer.catch(() => undefined);
      return send(200, await answer);
    } catch (error) {
      send(error instanceof HttpError ? error.status : 500, {
        error: { message: messageOf(error) },
      });
    }
  }

  return Object.assign(handler, {
    /** Ends what is being done */
    async close() {
      stop();
      await last;
    },
  });
}
