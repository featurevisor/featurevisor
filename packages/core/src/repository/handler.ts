import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import type { RepositoryRequest, RepositoryResponse, RepositoryState } from "@featurevisor/catalog";

import { getProjectConfig } from "../config";
import { messageOf } from "../instructions/errors";
import { withLock } from "../instructions/write";
import { HttpError, readJson, refuseOthers } from "../utils/localRequests";
import { listBranches, removeBranch, switchBranch } from "./branches";
import { commitFiles, undoCommit } from "./commit";
import { discardFile } from "./discard";
import { createGit, type Git } from "./git";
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

const isTextOrNone = (value: unknown) => value === undefined || isText(value);

/** What is asked for, which is one thing, along with where whoever asks has seen it */
function readRequest(input: unknown): RepositoryRequest {
  const asked = (input ?? {}) as Partial<RepositoryRequest>;
  const { id, on, commit, discard, branch, push, pull, undo, stop } = asked;
  if (isText(stop)) return { stop };
  if (isTextOrNone(id)) {
    if (isText(undo)) return { id, undo };
    const isOn = Boolean(on) && isTextOrNone(on!.branch) && isTextOrNone(on!.head);
    if (isText(branch?.name) && isTextOrNone(branch.remote) && (isOn || !on)) {
      return { id, on, branch };
    }
    if (isOn) {
      if (isText(push)) return { id, on, push };
      if (isText(pull)) return { id, on, pull };
      if (isFile(discard)) return { id, on, discard };
      if (isText(commit?.message) && Array.isArray(commit.files) && commit.files.every(isFile)) {
        return { id, on, commit };
      }
    }
  }
  throw new HttpError(
    400,
    "Ask to commit files with a message, to discard one, for a branch, a push, a pull or an undo, and say which branch and commit that is on.",
  );
}

/** Why nothing is done where something else is checked out than whoever asks has seen */
function findMoved({ on }: RepositoryRequest, { branch, head }: RepositoryState) {
  if (!on || (on.branch === branch && on.head === head)) return undefined;
  const isElsewhere = on.branch !== branch;
  const now = branch === undefined ? "no branch is checked out" : `${branch} is checked out`;
  const why = isElsewhere ? `${now} by now` : `${branch} is at another commit by now`;
  return `Nothing was done, as ${why}. Have another look, and then do it again.`;
}

/** As many as anybody goes back to */
const MOST_UNDONE = 50;
/** What was discarded is kept for as long as that, and may be all the text of large files */
const MOST_UNDONE_LENGTH = 32 * 1024 * 1024;

interface Undoable {
  takeBack: (now: Repository) => Promise<Outcome>;
  size: number;
}

/** What was done here and can be taken back, the latest of it */
function createUndo() {
  const done = new Map<string, Undoable>();
  return {
    get: (id: string) => done.get(id)?.takeBack,
    delete: (id: string) => done.delete(id),
    add(takeBack: Undoable["takeBack"], size = 0) {
      const id = randomUUID();
      done.set(id, { takeBack, size });
      let length = [...done.values()].reduce((sum, each) => sum + each.size, 0);
      for (const [oldest, each] of done) {
        if (oldest === id || (done.size <= MOST_UNDONE && length <= MOST_UNDONE_LENGTH)) break;
        done.delete(oldest);
        length -= each.size;
      }
      return id;
    },
  };
}

export function createRepositoryHandler(options: {
  rootDirectoryPath: string;
  /**
   * Is told while something is done in the repository, or waits to be. Git and its hooks run in a
   * session of their own, so whoever is stopped by then has to `close` this first, or they go on
   * without them.
   */
  onWorking?: (isWorking: boolean) => void;
}) {
  const { rootDirectoryPath, onWorking = () => undefined } = options;
  const { git: look } = createGit(rootDirectoryPath);
  // The configuration is as whoever serves instructions beside this loaded it last
  const readConfig = () => getProjectConfig(rootDirectoryPath);
  const read = async () => readRepository(look, rootDirectoryPath, readConfig());
  /** Has no instructions write to the project meanwhile */
  const alone = <T>(work: () => Promise<T>) => withLock(rootDirectoryPath, work);
  const undoable = createUndo();
  /** The last branch that was made here, and where that was */
  let made: { name: string; commit?: string } | undefined;
  /** What is being done and what waits for that, by what whoever asked calls it */
  const asked = new Map<string, { stop: () => void }>();
  let last: Promise<unknown> = Promise.resolve();
  let isClosed = false;

  async function act(git: Git, before: Repository, request: RepositoryRequest): Promise<Outcome> {
    const { commit, discard, branch, push, pull, undo } = request;
    if (commit) {
      const { takeBack, ...outcome } = await commitFiles(git, before, commit.message, commit.files);
      if (!takeBack) return outcome;
      return {
        ...outcome,
        undo: undoable.add((now) => undoCommit(look, now, takeBack)),
      };
    }
    if (discard) {
      const where = { root: rootDirectoryPath, keep: getDefinitionDirectories(readConfig()) };
      const { takeBack, size, ...outcome } = await discardFile(git, where, before, discard);
      return takeBack ? { ...outcome, undo: undoable.add(takeBack, size) } : outcome;
    }
    if (branch) {
      const { name, isNew, remote, remove } = branch;
      const outcome = await switchBranch(git, before, branch);
      if (outcome.error) return outcome;
      const previous = made;
      if (isNew || remote !== undefined) made = { name, commit: await readCommit(git) };
      if (remove !== undefined && previous?.name === remove) await removeBranch(git, previous);
      return outcome;
    }
    if (push !== undefined) return pushBranch(git, before, push);
    if (pull !== undefined) {
      const { takeBack, ...outcome } = await pullBranch(git, before, pull, alone);
      if (!takeBack) return outcome;
      return { ...outcome, undo: undoable.add((now) => undoPull(look, now, takeBack)) };
    }
    const takeBack = undoable.get(undo!);
    if (!takeBack) return refuse("Only what was done here is taken back here.");
    const outcome = await takeBack(before);
    if (!outcome.error) undoable.delete(undo!);
    return outcome;
  }

  /** Does what is asked for once all that was asked for before is done, as there is one index */
  async function run(request: RepositoryRequest): Promise<RepositoryResponse> {
    const { id = randomUUID() } = request;
    const { git, stop } = createGit(rootDirectoryPath);
    let isStopped = isClosed;
    const operation = {
      stop() {
        isStopped = true;
        stop();
      },
    };
    if (asked.set(id, operation).size === 1) onWorking(true);
    const work = async (): Promise<RepositoryResponse> => {
      const before = isStopped ? undefined : await read();
      if (isStopped) return refuse("Nothing was done, as it was stopped before its turn.");
      if (!before) return refuse("The project is not in a Git repository.");
      const moved = findMoved(request, before.state);
      const outcome = moved === undefined ? await act(git, before, request) : refuse(moved);
      // What was done is done, also where the project cannot be read any more after it
      const after = await read().catch(() => undefined);
      return { ...outcome, repository: after?.state };
    };
    // A commit is of files as they were seen, and a pull has to wait for the remote first
    const isAlone = request.commit === undefined && (request.push ?? request.pull) === undefined;
    const answer = last
      .then(() => (isAlone ? alone(work) : work()))
      .finally(() => {
        if (asked.get(id) === operation) asked.delete(id);
        if (asked.size === 0) onWorking(false);
      });
    last = answer.catch(() => undefined);
    return answer;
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
        if (searchParams.has("branches")) return send(200, { branches: await listBranches(look) });
        const commit = searchParams.get("commit");
        if (commit !== null) {
          const file = searchParams.get("file") ?? "";
          return send(
            200,
            await readVersion(look, rootDirectoryPath, readConfig(), { commit, file }),
          );
        }
        return send(200, { repository: (await read())?.state });
      }
      if (request.method !== "POST") {
        response.setHeader("Allow", "GET, POST");
        throw new HttpError(405, "GET what is not committed, or POST what to do.");
      }
      const wanted = readRequest(await readJson(request));
      if (wanted.stop === undefined) return send(200, await run(wanted));
      // Whoever asked for what that ends is answered that it was stopped
      asked.get(wanted.stop)?.stop();
      return send(200, {});
    } catch (error) {
      send(error instanceof HttpError ? error.status : 500, {
        error: { message: messageOf(error) },
      });
    }
  }

  return Object.assign(handler, {
    /** Ends what is being done, and all that waits for it */
    async close() {
      isClosed = true;
      asked.forEach(({ stop }) => stop());
      await last;
    },
  });
}
