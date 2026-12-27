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
  /** What is being done, one thing at a time. An update is a pull of the main branch. */
  busy?: "commit" | "discard" | "undo" | "branch" | "push" | "pull" | "update";
  error?: Failure;
  /** Whether the remotes are asked what there is, which is in the way of nothing */
  isLooking: boolean;
  /** Why that could not be told the last time that it was asked */
  unreachable?: RepositoryResponse["error"];
}

/** Where what went wrong is shown, which is where somebody was as it did */
export type Teller = "bar" | "menu";

type Failure = NonNullable<RepositoryResponse["error"]> & { teller?: Teller };

/** What is said of how it was done goes after what was done */
const withNote = (text: string, note?: string) => (note ? `${text}. ${note}` : text);

/** A branch as a remote has it */
type Source = Pick<NonNullable<RepositoryState["main"]>, "remote" | "branch">;

/** What the main branch is called, with its remote where this one is called the same */
export const nameMain = ({ branch, main }: RepositoryState) =>
  main && (main.branch === branch ? `${main.remote}/${main.branch}` : main.branch);

/** The remote that what others do comes from, or that they would push to */
export const nameRemote = ({ remote, main }: RepositoryState) =>
  remote?.from ?? remote?.name ?? main?.remote;

/** Whether what is new on the main branch is missing here. The own one of its remote is pulled. */
export const isBehindMain = ({ branch, main, remote }: RepositoryState) =>
  main !== undefined &&
  main.missing > 0 &&
  branch !== undefined &&
  !(main.branch === branch && main.remote === remote?.from);

/** Whether the remote would take what is only here, and does not have the branch gone from it */
export const isPushable = ({
  unpushed,
  unpulled,
  isGone,
}: NonNullable<RepositoryState["remote"]>) => unpushed > 0 && unpulled === 0 && !isGone;

type Ask = (request?: RepositoryRequest) => Promise<RepositoryResponse>;
type Say = (notice: Notice | undefined) => void;

const NOBODY = "The editor’s server does not answer. Is it still running?";

/** How long after the remotes were asked they are not asked again by itself */
const LOOKED_LATELY = 15_000;

/** What tells one state of the repository from another, whatever others did on a remote */
const identify = (state: RepositoryState | undefined) =>
  JSON.stringify([
    state?.branch,
    state?.head,
    state?.blocked,
    [state?.remote?.name, state?.remote?.isPushed, state?.remote?.unpushed],
    state?.files.map(({ file, hash }) => [file, hash]),
    state?.stagedApart,
  ]);

export function createCommitting(
  ask: Ask,
  say: Say,
  /** Whether something was changed here that is in no file yet */
  hasUnsaved: () => boolean = () => false,
  /** Tells what this page asks for from what others do */
  visit = Math.random().toString(36).slice(2),
) {
  let now: Committing = {
    isKnown: false,
    left: new Set(),
    arrived: new Set(),
    body: "",
    isLooking: false,
  };
  /**
   * What each file was as somebody saw it, from when they began to make a commit of them. Until then
   * whatever there is goes in, and from then on nothing does by itself that is not like that.
   */
  let seen: Map<string, string> | undefined;
  /** The files of a commit that was taken back, as long as its message is what is there of one */
  let returned: string[] | undefined;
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
  /** Those that are on the page, of which the last one was opened over the others */
  let tellers: Teller[] = [];
  let lookedAt = 0;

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
    const isOver = returned && !returned.some((file) => files.includes(file));
    if (isOver) returned = undefined;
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
      ...(state?.askedAt !== now.state?.askedAt && { unreachable: undefined }),
      // What went wrong is about how it was
      ...(identify(state) !== identify(now.state) && { error: undefined }),
      ...(isElsewhere && {
        error: {
          teller: "bar" as const,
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
      // It said what is gone by now
      ...(isOver && { subject: undefined, body: "" }),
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
    const teller = tellers[tellers.length - 1];
    put({ busy: undefined, error: answer.error && { ...answer.error, teller } });
    // It may have been done without a word of how that left it, or something else was meanwhile
    if (!answer.repository || isBehind) void store.refresh();
    return answer;
  }

  /** Somebody may be anywhere by then, so what keeps it from being done is told there */
  function sayError(text: string) {
    put({ error: undefined });
    say({ text, tone: "danger" });
  }

  /** The same, and says what went wrong where there is nothing on the page that shows it */
  async function actAndTell(busy: Committing["busy"], request: RepositoryRequest) {
    const answer = await act(busy, request);
    if (now.error && !now.error.teller) sayError(now.error.message);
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

  /** It waits for whatever is being done, as its button is gone by the time that is over */
  async function takeBack(request: RepositoryRequest, then?: () => void) {
    while (now.busy) await nextChange();
    const { error } = await act(request.branch ? "branch" : "undo", request);
    if (error) sayError(error.message);
    else then?.();
  }

  /** Takes what a remote has on a branch, whichever that is */
  async function pull(busy: "pull" | "update", { remote, branch }: Source, from: string) {
    const { error, pulled = 0, undo } = await actAndTell(busy, { pull: { remote, branch } });
    if (error) return false;
    const { state } = now;
    // Which is one press further, and not what was asked for
    const isBehind = busy === "pull" && state && isBehindMain(state);
    say(
      pulled > 0
        ? {
            text: `Pulled ${plural(pulled, "commit")} from ${from}`,
            undo: () => takeBack({ undo }),
          }
        : {
            text: isBehind
              ? `Nothing new on ${from}/${branch}, but ${plural(state.main!.missing, "commit")} on ${nameMain(state)}`
              : `Nothing new on ${from}`,
          },
    );
    return true;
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
      returned = undefined;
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
    /** Has what goes wrong from now on be shown there, until what this answers is called */
    tell(teller: Teller) {
      tellers = [...tellers, teller];
      return () => {
        const at = tellers.lastIndexOf(teller);
        tellers = tellers.filter((_, index) => index !== at);
      };
    },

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
      seen = returned = undefined;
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

    /**
     * Takes back the last commit, whoever made it and however long ago, as long as it is only here.
     * What it said is there again, unless something else was typed by now.
     */
    async undoLast() {
      const { state, subject: typed, body } = now;
      if (now.busy || !state?.head || state.last === undefined) return false;
      // Its files are no news to whoever has them back
      const [before, had] = [seen, state.files.map(({ file }) => file)];
      seen = undefined;
      const { error, message = state.last, note } = await actAndTell("undo", { undoLast: true });
      if (error) {
        seen = before;
        return false;
      }
      begin();
      const [subject, ...why] = message.split("\n");
      if (returned || (typed === undefined && !body.trim())) {
        const files = now.state?.files.map(({ file }) => file) ?? [];
        const back = files.filter((file) => !had.includes(file));
        returned = back.length > 0 ? back : files;
        put({ subject, body: why.join("\n").trim() });
      }
      say({ text: withNote(`Took back “${subject}”`, note), isWritten: true });
      return true;
    },

    /** Puts a file back as the last commit has it */
    async discard({ file, hash, change, from, definition, previousKey = from }: UncommittedFile) {
      if (now.busy) return false;
      const { error, undo, note } = await act("discard", { discard: { file, hash } });
      if (error) return false;
      const name = definition?.key ?? file;
      say({
        text: withNote(
          change === "create"
            ? `Discarded ${name}, which was new`
            : change === "rename"
              ? `Put ${name} back as ${previousKey}`
              : `Discarded what changed in ${name}`,
          note,
        ),
        undo: () => takeBack({ undo }),
      });
      return true;
    },

    /** Goes on on another branch with whatever is not committed */
    async switchTo(name: string, how: { isNew?: boolean; from?: Source; remote?: string } = {}) {
      const { branch: before, remote } = now.state ?? {};
      if (now.busy || name === before) return false;
      const { error } = await actAndTell("branch", { branch: { name, ...how } });
      if (error) return false;
      const isNew = how.isNew || how.from;
      const isMade = isNew || how.remote !== undefined;
      const notes = [
        // They would be found on none of the pages from now on
        !how.isNew &&
          remote &&
          !remote.isGone &&
          remote.unpushed > 0 &&
          `${plural(remote.unpushed, "commit")} on ${before} ${remote.unpushed === 1 ? "is" : "are"} not pushed yet`,
        !how.isNew && hasUnsaved() && "What is not saved came along",
      ].filter(Boolean);
      say({
        text: withNote(
          `Switched to ${isNew ? "the new branch " : ""}${name}`,
          notes.length > 0 ? notes.join(". ") : undefined,
        ),
        ...(before !== undefined && {
          undo: () => takeBack({ branch: { name: before, ...(isMade && { remove: name }) } }),
        }),
      });
      return true;
    },

    /** Leaves a branch that is done with for the main one, as that is by now */
    async goToMain(remote?: string) {
      const { branch: before, main } = now.state ?? {};
      if (!main || !(await store.switchTo(main.branch, { remote }))) return false;
      const { from, unpulled = 0 } = now.state?.remote ?? {};
      if (from === undefined || unpulled === 0) return true;
      const pulling = { pull: { remote: from, branch: main.branch } };
      const { error, pulled = 0, undo } = await actAndTell("pull", pulling);
      if (error) return false;
      say({
        text: `Switched to ${main.branch}, and pulled ${plural(pulled, "commit")} from ${from}`,
        undo: () =>
          takeBack(
            { undo },
            before === undefined ? undefined : () => takeBack({ branch: { name: before } }),
          ),
      });
      return true;
    },

    async push() {
      const { remote } = now.state ?? {};
      if (now.busy || !remote) return false;
      const { error } = await actAndTell("push", { push: remote.name });
      if (error) return false;
      say({ text: `Pushed ${plural(remote.unpushed, "commit")} to ${remote.name}` });
      return true;
    },

    /**
     * Has here what others pushed, to this branch where a remote has it, and which others there are.
     * Nothing is pushed by it, as that cannot be taken back.
     */
    async sync() {
      const { branch, remote, main } = now.state ?? {};
      const name = now.state && nameRemote(now.state);
      if (now.busy || name === undefined) return false;
      if (branch !== undefined && remote?.from !== undefined) {
        const isDone = await pull("pull", { remote: name, branch }, name);
        // Which only asked that one, and in a fork the main branch is somewhere else
        if (isDone && main && main.remote !== name) void store.look(true);
        return isDone;
      }
      const { error } = await actAndTell("pull", { fetch: {} });
      if (error) return false;
      say({ text: `Fetched from ${name}` });
      return true;
    },

    /** Has here what came to the main branch since this one was made */
    async update() {
      const { main } = now.state ?? {};
      if (now.busy || !main) return false;
      return pull("update", main, nameMain(now.state!)!);
    },

    /**
     * Asks the remotes what there is by now, for whoever looks at where the branch stands. It
     * changes nothing here, and nobody waits for it.
     */
    async look(isWanted = false) {
      const { state, isLooking, busy } = now;
      if (isLooking || busy || !(state?.remote ?? state?.main)) return;
      const last = Math.max(Date.parse(state?.askedAt ?? "") || 0, lookedAt);
      if (!isWanted && Date.now() - last < LOOKED_LATELY) return;
      lookedAt = Date.now();
      put({ isLooking: true });
      const { error } = await ask({ fetch: { quietly: true } }).catch(
        (): RepositoryResponse => ({}),
      );
      // Where one of them does not answer, another may have
      await store.refresh();
      put({ isLooking: false, ...(error && { unreachable: error }) });
    },

    /** Ends what is being done, which is then answered as such */
    async stop() {
      if (now.busy && current) await ask({ stop: current }).catch(() => undefined);
    },
  };
  return store;
}
