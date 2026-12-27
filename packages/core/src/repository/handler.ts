import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import type { RepositoryRequest, RepositoryResponse, RepositoryState } from "@featurevisor/catalog";

import { getProjectConfig } from "../config";
import { messageOf } from "../instructions/errors";
import { withLock } from "../instructions/write";
import { HttpError, readJson, refuseOthers } from "../utils/localRequests";
import { listBranches, removeBranch, switchBranch } from "./branches";
import { commitFiles, readBranch, undoCommit, undoLastCommit } from "./commit";
import { discardFile } from "./discard";
import { createGit, type Git } from "./git";
import { readCommit, refuse, type Outcome } from "./outcome";
import { getDefinitionDirectories, readRepository, type Repository } from "./read";
import { fetchRemotes, pullBranch, pushBranch, readRemotes, undoPull } from "./remote";
import { readVersion } from "./version";

/**
 * The Git repository of a project over HTTP, for the Catalog that edits: GET says what is not
 * committed, with `?branches` which branches there are, and with `?commit=` and `file=` what a file
 * said as of a commit. POST commits, discards, checks out a branch, fetches, pulls and pushes, and
 * takes back what was done here. It is apart from instructions, which only ever write definitions.
 */

const isText = (value: unknown): value is string => typeof value === "string";

const isFile = (value: unknown): value is { file: string; hash: string } => {
  const { file, hash } = (value ?? {}) as Record<string, unknown>;
  return isText(file) && isText(hash);
};

const isTextOrNone = (value: unknown) => value === undefined || isText(value);

/** A branch as a remote has it */
const isThere = (value: unknown): value is { remote: string; branch: string } => {
  const { remote, branch } = (value ?? {}) as Record<string, unknown>;
  return isText(remote) && isText(branch);
};

/** What is asked for, which is one thing, along with where whoever asks has seen it */
function readRequest(input: unknown): RepositoryRequest {
  const asked = (input ?? {}) as Partial<RepositoryRequest>;
  const { id, on, commit, discard, branch, fetch, push, pull, undo, undoLast, stop } = asked;
  if (isText(stop)) return { stop };
  if (isTextOrNone(id)) {
    if (isText(undo)) return { id, undo };
    if (fetch) return { id, fetch };
    const isOn = Boolean(on) && isTextOrNone(on!.branch) && isTextOrNone(on!.head);
    const isBranch =
      isText(branch?.name) &&
      isTextOrNone(branch.remote) &&
      (branch.from === undefined || isThere(branch.from));
    if (isBranch && (isOn || !on)) return { id, on, branch };
    if (isOn) {
      if (undoLast === true) return { id, on, undoLast };
      if (isText(push)) return { id, on, push };
      if (isThere(pull)) return { id, on, pull };
      if (isFile(discard)) return { id, on, discard };
      if (isText(commit?.message) && Array.isArray(commit.files) && commit.files.every(isFile)) {
        return { id, on, commit };
      }
    }
  }
  throw new HttpError(
    400,
    "Ask to commit files with a message, to discard one, for a branch, a fetch, a pull, a push or an undo, and say which branch and commit that is on.",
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

/** How long somebody who makes a branch waits for what a remote has on the main one by now */
const LOOK_MS = 5000;
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref());

/** As many as anybody goes back to */
const MOST_UNDONE = 50;
/**
 * What was discarded is kept for as long as that, by the characters of its text, which take one or
 * two bytes each. The latest is kept whatever its size. Anything else is a few names and hashes.
 */
const MOST_UNDONE_TEXT = 32 * 1024 * 1024;

interface Undoable {
  /** With the Git of whoever asks for that, who may stop it */
  takeBack: (git: Git, now: Repository) => Promise<Outcome>;
  size: number;
  /** Of a commit, which branch and which one it is */
  at?: string;
}

/** What was done here and can be taken back, the latest of it, by an id that only that has */
function createUndo() {
  const done = new Map<string, Undoable>();
  return {
    get: (id: string) => done.get(id)?.takeBack,
    find: (at: string) => [...done].find(([, each]) => each.at === at)?.[0],
    delete: (id: string) => done.delete(id),
    add(takeBack: Undoable["takeBack"], { size = 0, at }: Partial<Undoable> = {}) {
      const id = randomUUID();
      done.set(id, { takeBack, size, at });
      let text = [...done.values()].reduce((sum, each) => sum + each.size, 0);
      for (const [oldest, each] of done) {
        if (oldest === id || (done.size <= MOST_UNDONE && text <= MOST_UNDONE_TEXT)) break;
        done.delete(oldest);
        text -= each.size;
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
  const { git: read } = createGit(rootDirectoryPath);
  // The configuration is as whoever serves instructions beside this loaded it last
  const readConfig = () => getProjectConfig(rootDirectoryPath);
  /** When a remote last answered. Git forgets it once one does not, though it knows no less since. */
  let askedAt: string | undefined;
  const readState = async () => {
    const repository = await readRepository(read, rootDirectoryPath, readConfig());
    askedAt = repository?.state.askedAt ?? askedAt;
    if (repository && askedAt !== undefined) repository.state.askedAt = askedAt;
    return repository;
  };
  /** Has no instructions write to the project meanwhile */
  const alone = <T>(work: () => Promise<T>) => withLock(rootDirectoryPath, work);
  const undoable = createUndo();
  /** The last branch that was made here, and where that was */
  let made: { name: string; commit?: string } | undefined;
  /** What is being done and what waits for that, by what whoever asked calls it */
  const asked = new Map<string, { stop: () => void }>();
  let last: Promise<unknown> = Promise.resolve();
  /** What asks the remotes what there is while everything else goes on */
  let looking: { stop: () => void; answer: Promise<RepositoryResponse> } | undefined;
  /** Whether a remote is asked for something by what is being done */
  let isAtRemote = false;
  let isClosed = false;

  async function act(git: Git, before: Repository, request: RepositoryRequest): Promise<Outcome> {
    const { commit, discard, branch, fetch, push, pull, undoLast } = request;
    if (commit) {
      const { takeBack, ...outcome } = await commitFiles(git, before, commit.message, commit.files);
      if (!takeBack) return outcome;
      const at = `${takeBack.branch} ${takeBack.commit}`;
      const undo = undoable.add((own, now) => undoCommit(own, now, takeBack), { at });
      return { ...outcome, undo };
    }
    if (discard) {
      const where = { root: rootDirectoryPath, keep: getDefinitionDirectories(readConfig()) };
      const { takeBack, size, ...outcome } = await discardFile(git, where, before, discard);
      return takeBack ? { ...outcome, undo: undoable.add(takeBack, { size }) } : outcome;
    }
    if (branch) {
      const { name, isNew, from, remote, remove } = branch;
      const outcome = await switchBranch(git, before, branch);
      if (outcome.error) return outcome;
      const previous = made;
      if (isNew || from || remote !== undefined) made = { name, commit: await readCommit(git) };
      if (remove !== undefined && previous?.name === remove) await removeBranch(git, previous);
      return outcome;
    }
    if (fetch) return fetchRemotes(git, before.state);
    if (push !== undefined) return pushBranch(git, before, push);
    if (pull) {
      const { takeBack, ...outcome } = await pullBranch(git, before, pull, alone);
      if (!takeBack) return outcome;
      return { ...outcome, undo: undoable.add((own, now) => undoPull(own, now, takeBack)) };
    }
    // One that was made here is known better, by what was staged before it
    const { branch: on, head } = before.state;
    const undo = undoLast ? undoable.find(`${on} ${head}`) : request.undo;
    const takeBack = undo === undefined ? undoLastCommit : undoable.get(undo);
    if (!takeBack) {
      return refuse("It stays, as only the latest of what was done here can still be taken back.");
    }
    const outcome = await takeBack(git, before);
    if (undo !== undefined && !outcome.error) undoable.delete(undo);
    return outcome;
  }

  /** Git for one thing that is asked for, which can be stopped before it has begun as well */
  function startGit() {
    const { git, stop } = createGit(rootDirectoryPath);
    const operation = {
      git,
      isStopped: isClosed,
      stop() {
        operation.isStopped = true;
        stop();
      },
    };
    return operation;
  }

  /** Has whoever started this know of it for as long as it takes */
  function keepAsked<T>(id: string, operation: { stop: () => void }, answer: () => Promise<T>) {
    if (asked.set(id, operation).size === 1) onWorking(true);
    return answer().finally(() => {
      if (asked.get(id) === operation) asked.delete(id);
      if (asked.size === 0) onWorking(false);
    });
  }

  /**
   * Asks the remotes what there is, in the way of nobody. Two of them at once would get in each
   * other's way, so it is not done where that is asked anyway, and ends once somebody wants it.
   */
  function look(id: string = randomUUID()): Promise<RepositoryResponse> {
    if (isAtRemote || isClosed) return Promise.resolve({});
    if (looking) return looking.answer;
    const operation = startGit();
    const answer = keepAsked(id, operation, async () => {
      const branch = (await readBranch(read))?.slice("refs/heads/".length);
      const remotes = await readRemotes(read, branch, undefined);
      const outcome = await fetchRemotes(operation.git, { branch, ...remotes }, { isQuiet: true });
      return operation.isStopped ? {} : outcome;
    }).finally(() => (looking = undefined));
    looking = { stop: operation.stop, answer };
    return answer;
  }

  /** Does what is asked for once all that was asked for before is done, as there is one index */
  async function run(request: RepositoryRequest): Promise<RepositoryResponse> {
    const { id = randomUUID() } = request;
    const operation = startGit();
    const needsRemote = Boolean(request.fetch || request.pull) || request.push !== undefined;
    const work = async (): Promise<RepositoryResponse> => {
      const before = operation.isStopped ? undefined : await readState();
      if (operation.isStopped)
        return refuse("Nothing was done, as it was stopped before its turn.");
      if (!before) return refuse("The project is not in a Git repository.");
      const moved = findMoved(request, before.state);
      if (moved === undefined && needsRemote) {
        isAtRemote = true;
        looking?.stop();
        await looking?.answer.catch(() => undefined);
      }
      const doing = moved === undefined ? act(operation.git, before, request) : refuse(moved);
      const outcome = await Promise.resolve(doing).finally(() => (isAtRemote = false));
      // What was done is done, also where the project cannot be read any more after it
      const after = await readState().catch(() => undefined);
      return { ...outcome, repository: after?.state };
    };
    // A commit is of files as they were seen, and a pull has to wait for the remote first
    const isAlone = request.commit === undefined && !needsRemote;
    const answer = keepAsked(id, operation, async () => {
      await last;
      // The main branch as it is by now, where that is being asked anyway
      if (request.branch?.from) await Promise.race([looking?.answer, wait(LOOK_MS)]);
      return isAlone ? alone(work) : work();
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
        if (searchParams.has("branches")) return send(200, { branches: await listBranches(read) });
        const commit = searchParams.get("commit");
        if (commit !== null) {
          const file = searchParams.get("file") ?? "";
          return send(
            200,
            await readVersion(read, rootDirectoryPath, readConfig(), { commit, file }),
          );
        }
        return send(200, { repository: (await readState())?.state });
      }
      if (request.method !== "POST") {
        response.setHeader("Allow", "GET, POST");
        throw new HttpError(405, "GET what is not committed, or POST what to do.");
      }
      const wanted = readRequest(await readJson(request));
      if (wanted.fetch?.quietly) return send(200, await look(wanted.id));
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
      await Promise.all([last, looking?.answer.catch(() => undefined)]);
    },
  });
}
