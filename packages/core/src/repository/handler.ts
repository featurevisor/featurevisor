import type { IncomingMessage, ServerResponse } from "node:http";

import type { RepositoryRequest, RepositoryResponse } from "@featurevisor/catalog";

import { getProjectConfig } from "../config";
import { messageOf } from "../instructions/errors";
import { HttpError, readJson, refuseOthers } from "../utils/localRequests";
import { commitFiles, undoCommit } from "./commit";
import { createGit } from "./git";
import { readRepository } from "./read";

/**
 * The Git repository of a project over HTTP, for the Catalog that edits: GET says what is not
 * committed, and POST commits some of it, or takes back what was committed here. It is apart from
 * instructions, which only ever write definitions.
 */

const isText = (value: unknown): value is string => typeof value === "string";

function readRequest(input: unknown): RepositoryRequest {
  const { commit, undo } = (input ?? {}) as Partial<RepositoryRequest>;
  if (isText(undo)) return { undo };
  if (
    isText(commit?.message) &&
    Array.isArray(commit.files) &&
    commit.files.every((each) => isText(each?.file) && isText(each.hash))
  ) {
    return { commit };
  }
  throw new HttpError(400, "Ask to commit files with a message, or to undo a commit.");
}

export function createRepositoryHandler(options: { rootDirectoryPath: string }) {
  const { rootDirectoryPath } = options;
  const git = createGit(rootDirectoryPath);
  // The configuration is as whoever serves instructions beside this loaded it last
  const read = () => readRepository(git, rootDirectoryPath, getProjectConfig(rootDirectoryPath));
  /** Commits that were made here, which are the only ones that are taken back */
  const made = new Set<string>();
  let last: Promise<unknown> = Promise.resolve();

  async function run({ commit, undo }: RepositoryRequest): Promise<RepositoryResponse> {
    const before = await read();
    if (!before) return { error: { message: "The project is not in a Git repository." } };
    let outcome: Pick<RepositoryResponse, "committed" | "error">;
    if (commit) {
      outcome = await commitFiles(git, before, commit.message, commit.files);
      if (outcome.committed) made.add(outcome.committed);
    } else if (made.has(undo!)) outcome = await undoCommit(git, before, undo!);
    else outcome = { error: { message: "Only a commit that was made here is taken back here." } };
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
      if (request.method === "GET") return send(200, { repository: (await read())?.state });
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
