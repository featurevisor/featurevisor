import type { UncommittedFile } from "@featurevisor/catalog";

import type { Git } from "./git";
import { NO_BRANCH, readCommit, refuse, type Outcome } from "./outcome";
import type { Repository } from "./read";

/** A list of paths as Git reads one from its input, however many and whatever is in their names */
const FROM_INPUT = ["--pathspec-from-file=-", "--pathspec-file-nul"];
const toInput = (paths: string[]) => paths.map((path) => `:(top,literal)${path}`).join("\0");

/** Every path that a commit is about */
async function listPaths(git: Git, commit: string) {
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
  return output.toString("utf8").split("\0").filter(Boolean);
}

/** Has Git stage these files as the last commit has them */
export async function unstage(git: Git, paths: string[]) {
  // Without any it would be all there are
  if (paths.length === 0) return;
  await git(["reset", "--quiet", ...FROM_INPUT], { input: toInput(paths), writes: true });
}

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
  if (state.branch === undefined) return refuse(NO_BRANCH);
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
  const before = await readCommit(git);
  const answer = await write(
    // A line that begins with "#", such as the number of an issue, is part of the message
    ["commit", "--only", "--cleanup=whitespace", `--message=${message}`],
    chosen,
  );
  // A hook that runs after it may fail or be stopped, which changes nothing about the commit
  const committed = await readCommit(git);
  if (committed === undefined || committed === before) {
    if (added.length > 0) await write(["rm", "--cached", "--force", "--quiet"], added);
    const why = answer.stopped ?? "Git or one of its hooks did not take it";
    return refuse(`Nothing was committed, as ${why}.`, answer);
  }
  // What a hook changed on the way is staged as it was before, and the next commit would undo it
  await unstage(git, await listPaths(git, committed));
  return { committed };
}

/** Takes back the last commit, while it is only here. Its files stay as they are. */
export async function undoCommit(
  git: Git,
  { state }: Repository,
  commit: string,
): Promise<Outcome> {
  if (state.blocked !== undefined) return refuse(state.blocked);
  if ((await readCommit(git)) !== commit) {
    return refuse("There is a newer commit by now, so this one stays.");
  }
  const pushed = await git(["for-each-ref", `--contains=${commit}`, "--count=1", "refs/remotes"]);
  if (pushed.output.length > 0) {
    return refuse("It is pushed already, so it stays. Commit what puts it right.");
  }
  const files = await listPaths(git, commit);
  const hasParent = (await readCommit(git, `${commit}^`)) !== undefined;
  const back = await git(
    hasParent
      ? ["reset", "--soft", `${commit}^`]
      : ["update-ref", "-m", "undo the first commit", "-d", "HEAD", commit],
    { writes: true },
  );
  if (!back.ok) return refuse("The commit could not be taken back.", back);
  // They would be staged now, which they were not before
  if (hasParent) await unstage(git, files);
  else
    await git(["rm", "--cached", "--force", "--quiet", ...FROM_INPUT], {
      input: toInput(files),
      writes: true,
    });
  return {};
}
