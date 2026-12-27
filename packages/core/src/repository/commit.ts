import type { RepositoryResponse, UncommittedFile } from "@featurevisor/catalog";

import type { Git, GitAnswer } from "./git";
import type { Repository } from "./read";

type Outcome = Pick<RepositoryResponse, "committed" | "error">;

/** A list of paths as Git reads one from its input, however many and whatever is in their names */
const FROM_INPUT = ["--pathspec-from-file=-", "--pathspec-file-nul"];
const toInput = (paths: string[]) => paths.map((path) => `:(top,literal)${path}`).join("\0");

/** What a hook prints may be more than anybody reads, and its last words say what went wrong */
const MOST_SAID = 8000;

function refuse(message: string, answer?: GitAnswer): Outcome {
  // Without what colours it in a terminal
  const output = answer?.said
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
    .replace(/.*\r(?!\n)/g, "")
    .trim();
  return { error: { message, ...(output && { output: output.slice(-MOST_SAID) }) } };
}

const readHead = async (git: Git) => {
  const { ok, output } = await git(["rev-parse", "--verify", "--quiet", "HEAD"]);
  return ok ? output.toString("utf8").trim() : undefined;
};

/**
 * Commits files as they are in the project, and nothing else, also where something else is staged.
 * The hooks of the repository run as they do for anybody, and it is never pushed.
 */
export async function commitFiles(
  git: Git,
  { state, paths, untracked }: Repository,
  message: string,
  wanted: Array<Pick<UncommittedFile, "file" | "hash">>,
): Promise<Outcome> {
  if (state.blocked !== undefined) return refuse(state.blocked);
  if (message.trim() === "") return refuse("A commit needs a message.");
  if (wanted.length === 0) return refuse("Choose at least one file to commit.");
  const changed = wanted.filter(
    ({ file, hash }) => !state.files.some((each) => each.file === file && each.hash === hash),
  );
  if (changed.length > 0) {
    return refuse(
      `${changed[0].file} changed in the meantime, so nothing was committed. Have another look at it.`,
    );
  }

  const chosen = wanted.flatMap(({ file }) => paths.get(file)!);
  // Git commits only what it knows of, so of a new file it is told that there will be one
  const added = chosen.filter((path) => untracked.has(path));
  const write = (args: string[], input: string[]) =>
    git([...args, ...FROM_INPUT], { input: toInput(input), writes: true });
  if (added.length > 0) {
    const answer = await write(["add", "--intent-to-add"], added);
    if (!answer.ok)
      return refuse("Nothing was committed, as Git could not add a new file.", answer);
  }
  const answer = await write(["commit", "--only", `--message=${message}`], chosen);
  if (!answer.ok) {
    if (added.length > 0) await write(["rm", "--cached", "--force", "--quiet"], added);
    return refuse("Nothing was committed. This is what Git and its hooks had to say.", answer);
  }
  return { committed: await readHead(git) };
}

/** Takes back the last commit, while it is only here. Its files stay as they are. */
export async function undoCommit(
  git: Git,
  { state }: Repository,
  commit: string,
): Promise<Outcome> {
  if (state.blocked !== undefined) return refuse(state.blocked);
  if ((await readHead(git)) !== commit) {
    return refuse("There is a newer commit by now, so this one stays.");
  }
  const pushed = await git(["for-each-ref", `--contains=${commit}`, "--count=1", "refs/remotes"]);
  if (pushed.output.length > 0) {
    return refuse("It is pushed already, so it stays. Commit what puts it right.");
  }
  const { output } = await git([
    "diff-tree",
    "--root",
    "--no-commit-id",
    "--name-only",
    "--no-renames",
    "-r",
    "-z",
    commit,
  ]);
  const files = output.toString("utf8").split("\0").filter(Boolean);
  const { ok: hasParent } = await git(["rev-parse", "--verify", "--quiet", `${commit}^`]);
  const back = await git(
    hasParent
      ? ["reset", "--soft", `${commit}^`]
      : ["update-ref", "-m", "undo the first commit", "-d", "HEAD", commit],
    { writes: true },
  );
  if (!back.ok) return refuse("The commit could not be taken back.", back);
  // They would be staged now, which they were not before
  await git(
    [
      ...(hasParent ? ["reset", "--quiet"] : ["rm", "--cached", "--force", "--quiet"]),
      ...FROM_INPUT,
    ],
    { input: toInput(files), writes: true },
  );
  return {};
}
