import { spawn } from "node:child_process";

export interface GitAnswer {
  ok: boolean;
  output: Buffer;
  /** All that it said, in the order it said it, with what the hooks of the repository said */
  said: string;
  /** Why it was ended before it was done, where it was */
  stopped?: string;
}

export interface GitOptions {
  input?: string;
  /** It changes the repository, so it may wait for hooks, and for the locks that Git takes */
  writes?: boolean;
}

export type Git = (args: string[], options?: GitOptions) => Promise<GitAnswer>;

/** Hooks may run every test there is, and one that waits for an answer would wait forever */
const WRITE_MINUTES = 10;
const READ_MINUTES = 1;
/** How long what a hook left running may hold on to what Git writes to, after Git has ended */
const LEFT_OPEN_MS = 500;

/**
 * Runs Git in a directory without waiting for it. What changes the repository runs in a session of
 * its own, so neither SSH nor a hook finds the terminal of whoever started this to ask in, where
 * nobody would see it.
 */
export function createGit(
  directory: string,
  /** Is told once something is being changed, and once nothing is any more */
  onWorking: (isWorking: boolean) => void = () => undefined,
): { git: Git; stop: () => void } {
  const running = new Set<(why: string) => void>();

  const git: Git = (args, { input = "", writes = false } = {}) =>
    new Promise((resolve) => {
      // Windows would open a window for it
      const isApart = writes && process.platform !== "win32";
      const child = spawn("git", args, {
        cwd: directory,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: "0",
          // Looking must not get in the way of whoever is at work in the same repository
          ...(!writes && { GIT_OPTIONAL_LOCKS: "0" }),
        },
        detached: isApart,
        windowsHide: true,
      });
      const output: Buffer[] = [];
      const said: Buffer[] = [];
      let stopped: string | undefined;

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
      const minutes = writes ? WRITE_MINUTES : READ_MINUTES;
      const timer = setTimeout(
        () => stop(`it was not done after ${minutes} minute${minutes === 1 ? "" : "s"}`),
        minutes * 60_000,
      );
      if (writes && running.add(stop).size === 1) onWorking(true);

      const answer = (ok: boolean) => {
        clearTimeout(timer);
        if (running.delete(stop) && running.size === 0) onWorking(false);
        resolve({
          ok,
          output: Buffer.concat(output),
          said: Buffer.concat(said).toString("utf8"),
          ...(stopped !== undefined && { stopped }),
        });
      };
      child.stdout.on("data", (chunk) => {
        output.push(chunk);
        if (writes) said.push(chunk);
      });
      child.stderr.on("data", (chunk) => said.push(chunk));
      // It may end before it has read all of it, and without Git there is nobody to read it
      child.stdin.on("error", () => undefined);
      child.on("error", () => answer(false));
      child.on("close", (code) => answer(code === 0));
      child.on("exit", (code) => {
        const letGo = () => {
          answer(code === 0);
          child.stdout.destroy();
          child.stderr.destroy();
        };
        setTimeout(letGo, LEFT_OPEN_MS).unref();
      });
      child.stdin.end(input);
    });

  return { git, stop: () => running.forEach((stop) => stop("it was stopped")) };
}
