import { spawn } from "node:child_process";

export interface GitAnswer {
  ok: boolean;
  output: Buffer;
  /** All that it said, in the order it said it, with what the hooks of the repository said */
  said: string;
}

export interface GitOptions {
  input?: string;
  /** It changes the repository, so it may wait for hooks, and for the locks that Git takes */
  writes?: boolean;
  /** Nothing it runs may ask in the terminal of whoever started this, as SSH would for a password */
  isApart?: boolean;
}

export type Git = (args: string[], options?: GitOptions) => Promise<GitAnswer>;

/** Hooks may run every test there is, and one that waits for an answer would wait forever */
const WRITE_MS = 10 * 60_000;
const READ_MS = 60_000;
/** How long what a hook left running may hold on to what Git writes to, after Git has ended */
const LEFT_OPEN_MS = 500;

/** Runs Git in a directory without waiting for it, and without a terminal that it could ask in */
export function createGit(directory: string): Git {
  return (args, { input = "", writes = false, isApart = false } = {}) =>
    new Promise((resolve) => {
      const child = spawn("git", args, {
        cwd: directory,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: "0",
          // Looking must not get in the way of whoever is at work in the same repository
          ...(!writes && { GIT_OPTIONAL_LOCKS: "0" }),
        },
        timeout: writes ? WRITE_MS : READ_MS,
        // In a session of its own there is no terminal to find
        detached: isApart,
      });
      const output: Buffer[] = [];
      const said: Buffer[] = [];
      const answer = (ok: boolean) =>
        resolve({
          ok,
          output: Buffer.concat(output),
          said: Buffer.concat(said).toString("utf8"),
        });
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
}
