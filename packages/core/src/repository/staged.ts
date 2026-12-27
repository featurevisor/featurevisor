import * as fs from "node:fs";
import * as path from "node:path";

import type { Git, GitAnswer } from "./git";
import { literal, unreadable } from "./read";

/*
 * What Git has staged, which is somebody's work as much as a file is. It is put back as it was
 * after whatever was done here is taken back, and what was staged meanwhile is left alone.
 */

/**
 * Of each path what is staged, by its mode and its blob, or nothing where the path is not there. One
 * that is only announced with `git add --intent-to-add` is not there yet.
 */
export type Staged = Map<string, string | undefined>;

/** The paths that Git answers with where it is asked to end each with a zero */
export const listOf = (output: Buffer) => output.toString("utf8").split("\0").filter(Boolean);

/** Said where Git could not be told what is staged by now, as when somebody else is at work in it */
export const NOT_AS_STAGED = "Check what Git has staged, as that may not be right.";

/** A command line can only be so long, on Windows above all */
const PATHS_AT_ONCE = 100;

/**
 * Why nothing can be staged right now, if so. Git keeps that to itself for as long as it works on it,
 * and what is committed meanwhile would be staged as taken back again.
 */
export const findOther = (gitDirectory: string) =>
  fs.existsSync(path.join(gitDirectory, "index.lock"))
    ? "another Git is at work here. Try again in a moment. If nothing is running, remove index.lock from the .git directory"
    : undefined;

export async function readStaged(git: Git, paths: string[], index?: string): Promise<Staged> {
  const staged: Staged = new Map(paths.map((each) => [each, undefined]));
  for (let at = 0; at < paths.length; at += PATHS_AT_ONCE) {
    const some = paths.slice(at, at + PATHS_AT_ONCE).map(literal);
    const [answer, announced] = await Promise.all([
      git(["ls-files", "--stage", "-z", "--full-name", "--", ...some], { index }),
      // Told apart by nothing else, as it is staged as an empty file until then
      git(["diff-files", "--diff-filter=A", "--name-only", "-z", "--", ...some], { index }),
    ]);
    for (const each of [answer, announced]) {
      if (!each.ok) throw unreadable("what is staged", each);
    }
    const empty = listOf(announced.output);
    for (const record of listOf(answer.output)) {
      const end = record.indexOf("\t");
      const [mode, blob] = record.slice(0, end).split(" ");
      const file = record.slice(end + 1);
      if (staged.has(file) && !empty.includes(file)) staged.set(file, `${mode} ${blob}`);
    }
  }
  return staged;
}

/** Every path of which something else is staged than a commit has */
export async function listStagedApart(git: Git, commit: string) {
  const answer = await git(["diff-index", "--cached", "--name-only", "-z", commit]);
  if (!answer.ok) throw unreadable("what is staged", answer);
  return new Set(listOf(answer.output));
}

/** Those of these paths of which the same is staged as before */
export const pickSame = (before: Staged, now: Staged) =>
  [...before.keys()].filter((file) => before.get(file) === now.get(file));

/** Whether what is staged of these paths is what somebody has seen of them */
export const isAsSeen = (paths: string[], seen: Staged, now: Staged) =>
  paths.every((file) => seen.get(file) === now.get(file));

/** Stages just this, whatever the files say */
export function putStaged(git: Git, staged: Staged): Promise<GitAnswer> {
  const input = [...staged]
    .map(([file, entry]) => `${entry ?? `0 ${"0".repeat(40)}`}\t${file}\0`)
    .join("");
  return git(["update-index", "-z", "--index-info"], { input, writes: true, settles: true });
}

/** A list of paths as Git reads one from its input, however many and whatever is in their names */
export const FROM_INPUT = ["--pathspec-from-file=-", "--pathspec-file-nul"];
export const toInput = (paths: string[]) => paths.map(literal).join("\0");

/** Stages these paths as the last commit has them, and says whether that is so */
export async function unstage(git: Git, paths: string[]): Promise<boolean> {
  // Without any it would be all there are
  if (paths.length === 0) return true;
  const { ok } = await git(["reset", "--quiet", ...FROM_INPUT], {
    input: toInput(paths),
    writes: true,
    settles: true,
  });
  return ok;
}
