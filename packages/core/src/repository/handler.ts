import type { IncomingMessage, ServerResponse } from "node:http";

import type { RepositoryRequest, RepositoryResponse } from "@featurevisor/catalog";

import { getProjectConfig } from "../config";
import { messageOf } from "../instructions/errors";
import { HttpError, readJson, refuseOthers } from "../utils/localRequests";
import { listBranches, removeBranch, switchBranch } from "./branches";
import { commitFiles, undoCommit } from "./commit";
import { createGit } from "./git";
import { refuse, type Outcome } from "./outcome";
import { readRepository, type Repository } from "./read";
import { pushBranch } from "./remote";

/**
 * The Git repository of a project over HTTP, for the Catalog that edits: GET says what is not
 * committed, or with `?branches` which branches there are. POST commits, takes back what was
 * committed here, checks out a branch or pushes it. It is apart from instructions, which only ever
 * write definitions.
 */

const isText = (value: unknown): value is string => typeof value === "string";

function readRequest(input: unknown): RepositoryRequest {
  const { commit, undo, branch, push } = (input ?? {}) as Partial<RepositoryRequest>;
  if (isText(undo)) return { undo };
  if (isText(push)) return { push };
  if (isText(branch?.name)) return { branch };
  if (
    isText(commit?.message) &&
    Array.isArray(commit.files) &&
    commit.files.every((each) => isText(each?.file) && isText(each.hash))
  ) {
    return { commit };
  }
  throw new HttpError(
    400,
    "Ask to commit files with a message, to undo a commit, or for a branch or a push.",
  );
}

export function createRepositoryHandler(options: { rootDirectoryPath: string }) {
  const { rootDirectoryPath } = options;
  const git = createGit(rootDirectoryPath);
  // The configuration is as whoever serves instructions beside this loaded it last
  const read = () => readRepository(git, rootDirectoryPath, getProjectConfig(rootDirectoryPath));
  /** Commits and branches that were made here, which are the only ones that are taken back */
  const made = { commits: new Set<string>(), branches: new Set<string>() };
  let last: Promise<unknown> = Promise.resolve();

  async function act(
    before: Repository,
    { commit, undo, branch, push }: RepositoryRequest,
  ): Promise<Outcome> {
    if (commit) {
      const outcome = await commitFiles(git, before, commit.message, commit.files);
      if (outcome.committed) made.commits.add(outcome.committed);
      return outcome;
    }
    if (branch) {
      const outcome = await switchBranch(git, before, branch);
      if (outcome.error) return outcome;
      if (branch.isNew) made.branches.add(branch.name);
      if (branch.remove && made.branches.delete(branch.remove)) {
        await removeBranch(git, branch.remove);
      }
      return outcome;
    }
    if (push !== undefined) return pushBranch(git, before, push);
    if (made.commits.has(undo!)) return undoCommit(git, before, undo!);
    return refuse("Only a commit that was made here is taken back here.");
  }

  async function run(request: RepositoryRequest): Promise<RepositoryResponse> {
    const before = await read();
    if (!before) return refuse("The project is not in a Git repository.");
    const outcome = await act(before, request);
    return { ...outcome, repository: (await read())?.state };
  }

  return async function handler(request: IncomingMessage, response: ServerResponse) {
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
        return send(200, { repository: (await read())?.state });
      }
      if (request.method !== "POST") {
        response.setHeader("Allow", "GET, POST");
        throw new HttpError(405, "GET what is not committed, or POST what to commit.");
      }
      const asked = readRequest(await readJson(request));
      // One after another, as Git has one index for all of them
      const done = last.then(() => run(asked));
      last = done.catch(() => undefined);
      return send(200, await done);
    } catch (error) {
      send(error instanceof HttpError ? error.status : 500, {
        error: { message: messageOf(error) },
      });
    }
  };
}
