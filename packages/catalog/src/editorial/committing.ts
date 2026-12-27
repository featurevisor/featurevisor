import type { RepositoryRequest, RepositoryResponse, RepositoryState } from "../repository";
import type { Notice } from "./drafts";
import { suggestMessage } from "./suggest";

/*
 * What of the project is not committed, and the commit that is being made of it. It is kept here
 * rather than by the page, so that whoever goes to look at a definition finds the message again.
 */

export interface Committing {
  /** Nothing where there is no repository, and `isKnown` once that has been asked */
  state?: RepositoryState;
  isKnown: boolean;
  /** Files that are to be left out of the commit */
  left: ReadonlySet<string>;
  /** What was typed, in place of what is suggested */
  subject?: string;
  body: string;
  /** What is being done, one thing at a time */
  busy?: "commit" | "branch" | "push";
  error?: RepositoryResponse["error"];
}

type Ask = (request?: RepositoryRequest) => Promise<RepositoryResponse>;
type Say = (notice: Notice | undefined) => void;

const NOBODY = "The Catalog’s server does not answer. Is it still running?";

const countOf = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

export function createCommitting(ask: Ask, say: Say) {
  let now: Committing = { isKnown: false, left: new Set(), body: "" };
  const listeners = new Set<() => void>();
  /** An answer is older than what is known once something else was asked after it */
  let asked = 0;

  function put(change: Partial<Committing>) {
    now = { ...now, ...change };
    listeners.forEach((listener) => listener());
  }

  function take(state: RepositoryState | undefined) {
    const files = state?.files.map(({ file }) => file) ?? [];
    put({
      state,
      isKnown: true,
      // One that is there again was changed anew
      left: new Set([...now.left].filter((file) => files.includes(file))),
    });
  }

  /** Asks for something to be done, after which the repository is another one */
  async function act(busy: Committing["busy"], request: RepositoryRequest) {
    asked++;
    put({ busy, error: undefined });
    const answer = await ask(request).catch(
      (): RepositoryResponse => ({
        error: { message: NOBODY },
      }),
    );
    put({ busy: undefined, error: answer.error });
    if (answer.repository) take(answer.repository);
    return answer;
  }

  /** From wherever somebody went on to by then, so what keeps it from being so is told there */
  async function takeBack(request: RepositoryRequest, then?: () => void) {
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

    async refresh() {
      // It says itself what there is by then
      if (now.busy) return;
      const order = ++asked;
      const answer = await ask().catch(() => undefined);
      if (answer && order === asked) take(answer.repository);
    },

    /** Leaves files out, or takes them in again */
    choose(files: string[], isIn: boolean) {
      const left = new Set(now.left);
      files.forEach((file) => (isIn ? left.delete(file) : left.add(file)));
      put({ left });
    },

    type: (text: Partial<Pick<Committing, "subject" | "body">>) => put(text),
    forgetError: () => put({ error: undefined }),

    async commit() {
      const chosen = store.getChosen();
      const subject = store.getSubject().trim();
      if (now.busy || now.state?.blocked || chosen.length === 0 || !subject) return false;
      const { subject: typed, body, left } = now;
      const { committed } = await act("commit", {
        commit: {
          message: [subject, body.trim()].filter(Boolean).join("\n\n"),
          files: chosen.map(({ file, hash }) => ({ file, hash })),
        },
      });
      if (!committed) return false;
      put({ subject: undefined, body: "" });
      say({
        text: `Committed ${countOf(chosen.length, "file")} as ${committed.slice(0, 7)}`,
        // As it was, to go on from there
        undo: () => takeBack({ undo: committed }, () => put({ subject: typed, body, left })),
      });
      return true;
    },

    /** Goes on on another branch with whatever is not committed */
    async switchTo(name: string, isNew = false) {
      const from = now.state?.branch;
      if (now.busy || name === from) return false;
      const { error } = await act("branch", { branch: { name, isNew } });
      if (error) return false;
      say({
        text: `Switched to ${isNew ? "the new branch " : ""}${name}`,
        ...(from !== undefined && {
          undo: () => takeBack({ branch: { name: from, ...(isNew && { remove: name }) } }),
        }),
      });
      return true;
    },

    async push() {
      const { branch, remote } = now.state ?? {};
      if (now.busy || !branch || !remote) return false;
      const { error } = await act("push", { push: branch });
      if (error) return false;
      say({ text: `Pushed ${countOf(remote.unpushed, "commit")} to ${remote.name}` });
      return true;
    },
  };
  return store;
}
