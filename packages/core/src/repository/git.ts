import { spawn } from "node:child_process";

export interface GitAnswer {
  ok: boolean;
  /** What it answered, all of it or `ok` is false. What changes the repository has none. */
  output: Buffer;
  /** What it said, in the order it said it, with what the hooks of the repository said */
  said: string;
  /** Why it was ended before it was done, where it was */
  stopped?: string;
}

export interface GitOptions {
  input?: string;
  /** It changes the repository, so it may wait for hooks, and for the locks that Git takes */
  writes?: boolean;
  /** It puts things back, so it is done as well once the rest was stopped */
  settles?: boolean;
  /** The index it goes by, in place of the one of the repository */
  index?: string;
  /** Nobody asked for it, so it asks nobody for anything, and is not waited for as long */
  isQuiet?: boolean;
}

export type Git = (args: string[], options?: GitOptions) => Promise<GitAnswer>;

/** Hooks may run every test there is, and one that waits for an answer would wait forever */
const WRITE_MINUTES = 10;
const READ_MINUTES = 1;
const QUIET_MINUTES = 0.5;

/** What has Git, SSH and Git's own credential manager open no window to ask for a password in */
const ASKS_NOBODY = { GIT_ASKPASS: "", SSH_ASKPASS_REQUIRE: "never", GCM_INTERACTIVE: "never" };
/** How long what a hook left running may hold on to what Git writes to, after Git has ended */
const LEFT_OPEN_MS = 500;
/** What a hook prints may be more than anybody reads, and its last words say what went wrong */
const MOST_SAID = 64 * 1024;

/**
 * Runs Git in a directory without waiting for it. What changes the repository runs in a session of
 * its own, so neither SSH nor a hook finds the terminal of whoever started this to ask in, where
 * nobody would see it. Once it is stopped it changes nothing more, whatever is asked of it.
 */
export function createGit(directory: string): { git: Git; stop: () => void } {
  const running = new Set<(why: string) => void>();
  let ended: string | undefined;

  const git: Git = (args, options = {}) =>
    new Promise((resolve) => {
      const { input = "", writes = false, settles = false, index, isQuiet = false } = options;
      if (writes && !settles && ended !== undefined) {
        return resolve({ ok: false, output: Buffer.alloc(0), said: "", stopped: ended });
      }
      // Windows would open a window for it
      const isApart = writes && process.platform !== "win32";
      const child = spawn("git", args, {
        cwd: directory,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: "0",
          ...(index !== undefined && { GIT_INDEX_FILE: index }),
          ...(isQuiet && ASKS_NOBODY),
          // Looking must not get in the way of whoever is at work in the same repository, and what
          // goes wrong is told apart by what Git says of it
          ...(!writes && { GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" }),
        },
        detached: isApart,
        windowsHide: true,
      });
      const output: Buffer[] = [];
      let said: Buffer[] = [];
      let saidLength = 0;
      let stopped: string | undefined;
      let isAnswered = false;
      let leftOpen: NodeJS.Timeout | undefined;

      const end = () => {
        if (child.pid === undefined) return;
        try {
          // Along with the hooks that it waits for
          process.kill(isApart ? -child.pid : child.pid, "SIGTERM");
        } catch {
          // It ended by itself
        }
      };
      const stop = (why: string) => {
        stopped = why;
        end();
      };
      const minutes = isQuiet ? QUIET_MINUTES : writes ? WRITE_MINUTES : READ_MINUTES;
      const timer = setTimeout(() => {
        stop(`it was not done after ${minutes} minute${minutes === 1 ? "" : "s"}`);
        // What it left behind may hold on to its output for good
        if (!writes) answer(false);
      }, minutes * 60_000);
      if (writes && !settles) running.add(stop);

      function answer(ok: boolean) {
        if (isAnswered) return;
        isAnswered = true;
        clearTimeout(timer);
        clearTimeout(leftOpen);
        running.delete(stop);
        resolve({
          ok,
          output: Buffer.concat(output),
          said: Buffer.concat(said).toString("utf8"),
          ...(stopped !== undefined && { stopped }),
        });
      }
      const hear = (chunk: Buffer) => {
        said.push(chunk);
        saidLength += chunk.length;
        if (saidLength < 2 * MOST_SAID) return;
        said = [Buffer.concat(said).subarray(-MOST_SAID)];
        saidLength = MOST_SAID;
      };
      child.stdout.on("data", (chunk) => (writes ? hear(chunk) : output.push(chunk)));
      child.stderr.on("data", hear);
      // It may end before it has read all of it, and without Git there is nobody to read it
      child.stdin.on("error", () => undefined);
      child.on("error", () => answer(false));
      child.on("close", (code) => answer(code === 0));
      child.on("exit", (code) => {
        // An answer counts only once all of it is here, and nothing but Git writes to that
        if (!writes || isAnswered) return;
        leftOpen = setTimeout(() => {
          answer(code === 0);
          child.stdout.destroy();
          child.stderr.destroy();
        }, LEFT_OPEN_MS);
        leftOpen.unref();
      });
      child.stdin.end(input);
    });

  return {
    git,
    stop() {
      ended = "it was stopped";
      running.forEach((stop) => stop(ended!));
    },
  };
}
