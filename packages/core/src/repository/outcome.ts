import type { RepositoryResponse } from "@featurevisor/catalog";

import type { Git, GitAnswer } from "./git";

/** What came of something that was asked of the repository */
export type Outcome = Pick<
  RepositoryResponse,
  "committed" | "rewritten" | "pulled" | "undo" | "message" | "note" | "error"
>;

/** What a hook prints may be more than anybody reads, and its last words say what went wrong */
const MOST_SAID = 8000;

export function refuse(message: string, answer?: GitAnswer): Outcome {
  const output = answer?.said
    // Without what colours it in a terminal
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
    .replace(/.*\r(?!\n)/g, "")
    .trim();
  return { error: { message, ...(output && { output: output.slice(-MOST_SAID) }) } };
}

/** The commit that a name leads to. A new repository has none that is checked out. */
export async function readCommit(git: Git, name = "HEAD") {
  const { ok, output } = await git(["rev-parse", "--verify", "--quiet", `${name}^{commit}`]);
  return ok ? output.toString("utf8").trim() : undefined;
}

/** What it logs, without the signatures that some have it show, which would be read as commits */
export const readLog = (git: Git, ...args: string[]) =>
  git(["log", "--no-show-signature", ...args]);

export const NO_BRANCH = "No branch is checked out, so a commit could get lost.";
