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
  isCommitting: boolean;
  error?: RepositoryResponse["error"];
}

type Ask = (request?: RepositoryRequest) => Promise<RepositoryResponse>;
type Say = (notice: Notice | undefined) => void;

const NOBODY = "The Catalog’s server does not answer. Is it still running?";

export function createCommitting(ask: Ask, say: Say) {
  let now: Committing = { isKnown: false, left: new Set(), body: "", isCommitting: false };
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
      if (now.isCommitting) return;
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
      if (now.isCommitting || now.state?.blocked || chosen.length === 0 || !subject) return false;
      const { subject: typed, body, left } = now;
      asked++;
      put({ isCommitting: true, error: undefined });
      const answer = await ask({
        commit: {
          message: [subject, body.trim()].filter(Boolean).join("\n\n"),
          files: chosen.map(({ file, hash }) => ({ file, hash })),
        },
      }).catch((): RepositoryResponse => ({ error: { message: NOBODY } }));
      const { committed, error, repository } = answer;
      put({ isCommitting: false, error, ...(committed && { subject: undefined, body: "" }) });
      if (repository) take(repository);
      if (!committed) return false;
      const files = chosen.length === 1 ? "1 file" : `${chosen.length} files`;
      say({
        text: `Committed ${files} as ${committed.slice(0, 7)}`,
        undo: async () => {
          const back = await ask({ undo: committed }).catch(
            (): RepositoryResponse => ({ error: { message: NOBODY } }),
          );
          if (back.repository) take(back.repository);
          if (back.error) return say({ text: back.error.message, tone: "danger" });
          // As it was, to go on from there
          put({ subject: typed, body, left });
        },
      });
      return true;
    },
  };
  return store;
}
