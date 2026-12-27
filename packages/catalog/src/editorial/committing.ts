import type {
  RepositoryRequest,
  RepositoryResponse,
  RepositoryState,
  UncommittedFile,
} from "../repository";
import type { Notice } from "./drafts";
import { suggestMessage } from "./suggest";
import { plural } from "./values";

/*
 * What of the project is not committed, and the commit that is being made of it. It is kept here
 * rather than by the page, so that whoever goes to look at a definition finds the message again.
 */

export interface Committing {
  /** Nothing where there is no repository, and `isKnown` once that has been asked */
  state?: RepositoryState;
  isKnown: boolean;
  /** Why it could not be read the last time that it was asked */
  unread?: string;
  /** Files that are to be left out of the commit */
  left: ReadonlySet<string>;
  /**
   * Those of them that came or changed since the commit was begun, with nobody having seen it. They
   * go in once they are chosen.
   */
  arrived: ReadonlySet<string>;
  /** What was typed, in place of what is suggested */
  subject?: string;
  body: string;
  /** What is being done, one thing at a time */
  busy?: "commit" | "discard" | "branch" | "push" | "pull";
  error?: RepositoryResponse["error"];
}

/** What is said of how it was done goes after what was done */
const withNote = (text: string, note?: string) => (note ? `${text}. ${note}` : text);

type Ask = (request?: RepositoryRequest) => Promise<RepositoryResponse>;
type Say = (notice: Notice | undefined) => void;

const NOBODY = "The Catalog’s server does not answer. Is it still running?";

/** What tells one state of the repository from another */
const identify = (state: RepositoryState | undefined) =>
  JSON.stringify([
    state?.branch,
    state?.head,
    state?.blocked,
    state?.remote,
    state?.files.map(({ file, hash }) => [file, hash]),
    state?.stagedApart,
  ]);

export function createCommitting(
  ask: Ask,
  say: Say,
  /** Tells what this page asks for from what others do */
  visit = Math.random().toString(36).slice(2),
) {
  let now: Committing = { isKnown: false, left: new Set(), arrived: new Set(), body: "" };
  /**
   * What each file was as somebody saw it, from when they began to make a commit of them. Until then
   * whatever there is goes in, and from then on nothing does by itself that is not like that.
   */
  let seen: Map<string, string> | undefined;
  /** Files that were written from here, or by a hook of this commit, which is known of them */
  const own = new Set<string>();
  /** What is asked for right now, as the server is told to stop it */
  let current: string | undefined;
  let requests = 0;
  const listeners = new Set<() => void>();
  /** An answer is older than what is known once something was done after it was asked for */
  let asked = 0;
  let reading: Promise<void> | undefined;
  /** Whether something may have changed since that began */
  let isBehind = false;

  function put(change: Partial<Committing>) {
    now = { ...now, ...change };
    listeners.forEach((listener) => listener());
  }

  /** From now on nothing goes into the commit that nobody has seen */
  function begin() {
    seen ??= new Map(now.state?.files.map(({ file, hash }) => [file, hash]));
  }

  function take(state: RepositoryState | undefined) {
    const files = state?.files.map(({ file }) => file) ?? [];
    // With nothing left of what was looked at, whatever comes is for another commit
    if (files.length === 0) seen = undefined;
    const isNew = new Set<string>();
    for (const { file, hash } of state?.files ?? []) {
      if (!seen || seen.get(file) === hash) continue;
      // Of one that was left out on purpose it makes no difference
      if (now.left.has(file) && !now.arrived.has(file)) continue;
      if (own.has(file)) seen.set(file, hash);
      else isNew.add(file);
    }
    const { branch } = now.state ?? {};
    const isElsewhere = seen && !now.busy && state && now.state && state.branch !== branch;
    put({
      state,
      isKnown: true,
      unread: undefined,
      // What went wrong is about how it was
      ...(identify(state) !== identify(now.state) && { error: undefined }),
      ...(isElsewhere && {
        error: {
          message: `${state.branch ?? "No branch"} is checked out by now, and not ${branch ?? "none"} any more. What you wrote and chose is still here.`,
        },
      }),
      // One that is there again was changed anew, and one that is as it was seen goes in again
      left: new Set(
        [...[...now.left].filter((file) => !now.arrived.has(file)), ...isNew].filter((file) =>
          files.includes(file),
        ),
      ),
      arrived: isNew,
    });
  }

  /**
   * Asks for something to be done where the repository is as it is shown, after which it is another
   * one
   */
  async function act(busy: Committing["busy"], request: RepositoryRequest) {
    asked++;
    current = `${visit}-${++requests}`;
    const { branch, head } = now.state ?? {};
    put({ busy, error: undefined });
    const answer = await ask({ id: current, on: { branch, head }, ...request }).catch(
      (): RepositoryResponse => ({
        error: { message: NOBODY },
      }),
    );
    answer.rewritten?.forEach((file) => own.add(file));
    if (answer.repository) take(answer.repository);
    put({ busy: undefined, error: answer.error });
    // It may have been done without a word of how that left it, or something else was meanwhile
    if (!answer.repository || isBehind) void store.refresh();
    return answer;
  }

  async function read() {
    const order = asked;
    const answer = await ask().catch(() => undefined);
    if (!answer || order !== asked) return;
    if (answer.error) return put({ isKnown: true, unread: answer.error.message });
    take(answer.repository);
    own.clear();
  }

  const nextChange = () =>
    new Promise<void>((resolve) => {
      const leave = store.subscribe(() => {
        leave();
        resolve();
      });
    });

  /**
   * It waits for whatever is being done, as its button is gone by the time that is over. Somebody
   * may be anywhere by then, so what keeps it from being so is told there.
   */
  async function takeBack(request: RepositoryRequest, then?: () => void) {
    while (now.busy) await nextChange();
    const { error } = await act(request.branch ? "branch" : "commit", request);
    if (!error) return then?.();
    put({ error: undefined });
    say({ text: error.message, tone: "danger" });
  }

  const store = {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    get: () => now,

    /** The files that are to go in */
    getChosen: () => (now.state?.files ?? []).filter(({ file }) => !now.left.has(file)),

    getSubject: () => now.subject ?? suggestMessage(store.getChosen()),

    /** One at a time, and once more where it is asked for meanwhile, as each reads every file */
    refresh(): Promise<void> {
      isBehind = true;
      reading ??= (async () => {
        // Whatever is being done says itself what there is by then
        while (isBehind && !now.busy) {
          isBehind = false;
          await read();
        }
      })().finally(() => (reading = undefined));
      return reading;
    },

    /** Leaves files out, or takes them in as they are now */
    choose(files: string[], isIn: boolean) {
      begin();
      const [left, arrived] = [new Set(now.left), new Set(now.arrived)];
      for (const { file, hash } of now.state?.files ?? []) {
        if (!files.includes(file)) continue;
        arrived.delete(file);
        if (!isIn) left.add(file);
        else {
          left.delete(file);
          seen!.set(file, hash);
        }
      }
      put({ left, arrived });
    },

    type(text: Partial<Pick<Committing, "subject" | "body">>) {
      begin();
      put(text);
    },
    /** Somebody is looking at what there is */
    begin,
    /** Files were written from here, which nobody has to be told, nor is what was read before that */
    expect(files: string[]) {
      asked++;
      files.forEach((file) => own.add(file));
    },
    forgetError: () => put({ error: undefined }),

    async commit() {
      const chosen = store.getChosen();
      const subject = store.getSubject().trim();
      if (now.busy || now.state?.blocked || chosen.length === 0 || !subject) return false;
      const { subject: typed, body, left } = now;
      const { committed, undo, note } = await act("commit", {
        commit: {
          message: [subject, body.trim()].filter(Boolean).join("\n\n"),
          files: chosen.map(({ file, hash }) => ({ file, hash })),
        },
      });
      if (!committed) return false;
      seen = undefined;
      put({ subject: undefined, body: "", arrived: new Set() });
      say({
        text: withNote(
          `Committed ${plural(chosen.length, "file")} as ${committed.slice(0, 7)}`,
          note,
        ),
        // As it was, to go on from there
        undo: () =>
          takeBack({ undo }, () => {
            seen = undefined;
            begin();
            put({ subject: typed, body, left, arrived: new Set() });
          }),
      });
      return true;
    },

    /** Puts a file back as the last commit has it */
    async discard({ file, hash, change, definition }: UncommittedFile) {
      if (now.busy) return false;
      const { error, undo, note } = await act("discard", { discard: { file, hash } });
      if (error) return false;
      const name = definition?.key ?? file;
      say({
        text: withNote(
          change === "create"
            ? `Discarded ${name}, which was new`
            : `Discarded what changed in ${name}`,
          note,
        ),
        undo: () => takeBack({ undo }),
      });
      return true;
    },

    /** Goes on on another branch with whatever is not committed */
    async switchTo(name: string, how: { isNew?: boolean; remote?: string } = {}) {
      const from = now.state?.branch;
      if (now.busy || name === from) return false;
      const { error } = await act("branch", { branch: { name, ...how } });
      if (error) return false;
      const isMade = how.isNew || how.remote !== undefined;
      say({
        text: `Switched to ${how.isNew ? "the new branch " : ""}${name}`,
        ...(from !== undefined && {
          undo: () => takeBack({ branch: { name: from, ...(isMade && { remove: name }) } }),
        }),
      });
      return true;
    },

    async push() {
      const { remote } = now.state ?? {};
      if (now.busy || !remote) return false;
      const { error } = await act("push", { push: remote.name });
      if (error) return false;
      say({ text: `Pushed ${plural(remote.unpushed, "commit")} to ${remote.name}` });
      return true;
    },

    async pull() {
      const { from } = now.state?.remote ?? {};
      if (now.busy || from === undefined) return false;
      const { error, pulled = 0, undo } = await act("pull", { pull: from });
      if (error) return false;
      say(
        pulled > 0
          ? {
              text: `Pulled ${plural(pulled, "commit")} from ${from}`,
              undo: () => takeBack({ undo }),
            }
          : { text: `Nothing new on ${from}` },
      );
      return true;
    },

    /** Ends what is being done, which is then answered as such */
    async stop() {
      if (now.busy && current) await ask({ stop: current }).catch(() => undefined);
    },
  };
  return store;
}
