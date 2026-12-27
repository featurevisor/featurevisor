import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import type { UncommittedFile } from "@featurevisor/catalog";

import type { Git } from "./git";
import { NO_BRANCH, readCommit, readLog, refuse, type Outcome } from "./outcome";
import { readBlobs, unixLines, unreadable, type Repository } from "./read";
import {
  findOther,
  FROM_INPUT,
  listOf,
  listStagedApart,
  pickSame,
  putStaged,
  readStaged,
  NOT_AS_STAGED,
  toInput,
  unstage,
  type Staged,
} from "./staged";

/** Every path that a commit is about, or that two trees have something else of */
async function listPaths(git: Git, ...trees: string[]) {
  const answer = await git([
    "diff-tree",
    "--root",
    "--no-commit-id",
    "--name-only",
    "--no-renames",
    "-r",
    "-z",
    ...trees,
  ]);
  if (!answer.ok) throw unreadable("what the commit is about", answer);
  return listOf(answer.output);
}

/** The branch that is checked out right now, by all of its name */
export async function readBranch(git: Git) {
  const { ok, output } = await git(["symbolic-ref", "--quiet", "HEAD"]);
  return ok ? output.toString("utf8").trim() : undefined;
}

/** The first of the files of which something else was staged than somebody has seen of it */
async function findUnseen(
  git: Git,
  index: string,
  { paths, versions }: Repository,
  files: string[],
): Promise<string | undefined> {
  const staged = await readStaged(
    git,
    files.flatMap((file) => paths.get(file)!),
    index,
  );
  const blobOf = (each: string) => staged.get(each)?.split(" ")[1];
  const blobs = [...staged.keys()].flatMap((each) => blobOf(each) ?? []);
  const texts = await readBlobs(git, [...new Set(blobs)]);
  for (const file of files) {
    const all = paths.get(file)!;
    const seen = versions.get(file)!.after?.text;
    // Of one that was renamed, the name that it had is to be gone
    if (all.slice(0, -1).some((each) => blobOf(each) !== undefined)) return file;
    const blob = blobOf(all[all.length - 1]);
    if ((blob === undefined) !== (seen === undefined)) return file;
    if (blob === undefined || unixLines(texts.get(blob)!) === unixLines(seen!)) continue;
    // Git may be told to keep it in another way than it is checked out
    const kept = await git(["hash-object", "--stdin", `--path=${file}`], { input: seen });
    if (kept.output.toString("utf8").trim() !== blob) return file;
  }
  return undefined;
}

/** The commits of the branch since one of them, the oldest first */
async function listSince(git: Git, base: string | undefined) {
  const range = base === undefined ? "HEAD" : `${base}..HEAD`;
  const { output } = await readLog(git, "--first-parent", "-z", "--format=%H %T %P", range);
  return listOf(output)
    .reverse()
    .map((record) => {
      const [commit, tree, parent] = record.trim().split(" ");
      return { commit, tree, parent };
    });
}

/**
 * Commits files as they were seen, and nothing else, also where something else is staged. They are
 * staged apart from what the repository has staged, in an index of their own, and looked at there,
 * so that nobody can change them any more on their way into the commit. The hooks of the repository
 * run as they do for anybody, and it is never pushed.
 */
export async function commitFiles(
  git: Git,
  repository: Repository,
  message: string,
  wanted: Array<Pick<UncommittedFile, "file" | "hash">>,
): Promise<Outcome & { takeBack?: Committed }> {
  const { state, paths, gitDirectory } = repository;
  const { blocked, branch, head } = state;
  if (blocked !== undefined) return refuse(blocked);
  if (branch === undefined) return refuse(NO_BRANCH);
  if (message.trim() === "") return refuse("A commit needs a message.");
  if (wanted.length === 0) return refuse("Choose at least one file to commit.");
  const other = findOther(gitDirectory);
  if (other !== undefined) return refuse(`Nothing was committed, as ${other}.`);
  const isChanged = (file: string) =>
    refuse(`${file} changed in the meantime, so nothing was committed. Have another look at it.`);
  const changed = wanted.find(
    ({ file, hash }) => !state.files.some((each) => each.file === file && each.hash === hash),
  );
  if (changed) return isChanged(changed.file);

  const files = wanted.map(({ file }) => file);
  const chosen = files.flatMap((file) => paths.get(file)!);
  const index = path.join(gitDirectory, `featurevisor-${randomUUID()}.index`);
  const apart: Git = (args, options) => git(args, { ...options, index });
  const readTree = async () => {
    const answer = await apart(["write-tree"]);
    if (!answer.ok) throw unreadable("what is to be committed", answer);
    return answer.output.toString("utf8").trim();
  };
  try {
    const before = await readStaged(git, chosen);
    // With what Git knows of each file by now, or it would read every file there is anew
    const known = path.join(gitDirectory, "index");
    if (head !== undefined && fs.existsSync(known)) {
      const { mtimeMs } = fs.statSync(known);
      fs.copyFileSync(known, index);
      // Git reads those again that were written in the second that it was, or later
      const second = Math.floor(mtimeMs / 1000);
      fs.utimesSync(index, second, second);
    }
    for (const [args, input] of [
      [head === undefined ? ["read-tree", "--empty"] : ["read-tree", "--reset", head], undefined],
      [["add", "--all", "--force", ...FROM_INPUT], toInput(chosen)],
    ] as const) {
      const answer = await apart([...args], { input, writes: true });
      if (!answer.ok) {
        const why = answer.stopped ?? "Git could not take the files";
        return refuse(`Nothing was committed, as ${why}.`, answer);
      }
    }
    const late = await findUnseen(git, index, repository, files);
    if (late !== undefined) return isChanged(late);
    const seen = await readTree();
    if ((await readBranch(git)) !== `refs/heads/${branch}` || (await readCommit(git)) !== head) {
      return refuse(
        `Something else was checked out or committed on ${branch} in the meantime, so nothing was committed.`,
      );
    }
    const answer = await apart(
      // A line that begins with "#", such as the number of an issue, is part of the message
      ["commit", "--cleanup=whitespace", `--message=${message}`],
      { writes: true },
    );

    // A hook that runs after it may fail or be stopped, which changes nothing about the commit. And
    // that there is another commit by now does not say that it is this one.
    const tree = await readTree();
    const since = await listSince(git, head);
    const made = since.find((each) => each.tree === tree);
    if (made && made.parent !== head) {
      // It is made of what there was before that one, and so would take it back
      const back = ["update-ref", `refs/heads/${branch}`, made.parent, made.commit];
      if ((await git(back, { writes: true, settles: true })).ok) {
        return refuse(`Somebody else committed on ${branch} just now, so nothing was committed.`);
      }
    }
    const last = since[since.length - 1]?.commit;
    const committed = made?.commit ?? (answer.ok ? last : undefined);
    const byHooks = await listPaths(git, seen, tree);
    const tell = (some: string[]) =>
      `A hook changed ${some.map((each) => path.posix.basename(each)).join(" and ")} on the way`;
    if (committed === undefined) {
      const why = answer.stopped ?? "Git or one of its hooks did not take it";
      // As one that formats does, which then wants to have it committed again
      const { output } = await apart(["diff", "--name-only", "--no-renames", "-z"]);
      const written = [...byHooks, ...listOf(output)];
      const rewritten = files.filter((file) => paths.get(file)!.some((p) => written.includes(p)));
      if (rewritten.length === 0) return refuse(`Nothing was committed, as ${why}.`, answer);
      const next = "and the next try takes that along";
      return {
        ...refuse(`Nothing was committed, as ${why}. ${tell(rewritten)}, ${next}.`, answer),
        rewritten,
      };
    }

    // What the repository has staged is still as it was before, and the next commit would undo this.
    // What somebody staged of what a hook took along is theirs.
    const byOthers = await readStaged(
      git,
      (await listPaths(git, committed)).filter((each) => !chosen.includes(each)),
    );
    const theirs = head === undefined ? undefined : await listStagedApart(git, head);
    const isTheirs = (each: string) =>
      theirs ? theirs.has(each) : byOthers.get(each) !== undefined;
    const isDone = await unstage(git, [
      ...pickSame(before, await readStaged(git, chosen)),
      ...[...byOthers.keys()].filter((each) => !isTheirs(each)),
    ]);
    const notes = [byHooks.length > 0 && `${tell(byHooks)}.`, !isDone && NOT_AS_STAGED].filter(
      Boolean,
    );
    return {
      committed,
      ...(notes.length > 0 && { note: notes.join(" ") }),
      takeBack: { commit: committed, staged: new Map([...before, ...byOthers]) },
    };
  } finally {
    for (const file of [index, `${index}.lock`]) fs.rmSync(file, { force: true });
  }
}

/** A commit that was made here, and what was staged of all in it before */
interface Committed {
  commit: string;
  staged: Staged;
}

/**
 * Takes back the last commit of the branch that is checked out, while it is only here. Its files stay
 * as they are. Of one that was made elsewhere it is not known what was staged before it, so nothing
 * of it is.
 */
export async function undoCommit(
  git: Git,
  { state, gitDirectory }: Repository,
  { commit, staged }: Pick<Committed, "commit"> & Partial<Committed>,
): Promise<Outcome> {
  const { blocked, branch, head } = state;
  if (blocked !== undefined) return refuse(blocked);
  if (branch === undefined) return refuse(NO_BRANCH);
  const held = findOther(gitDirectory);
  if (held !== undefined) return refuse(`The commit stays, as ${held}.`);
  if (head !== commit) return refuse("Another commit is the last one by now, so this one stays.");
  const pushed = await git(["for-each-ref", `--contains=${commit}`, "--count=1", "refs/remotes"]);
  if (!pushed.ok) throw unreadable("what is pushed", pushed);
  if (pushed.output.length > 0) {
    return refuse("It is pushed already, so it stays. Commit what puts it right.");
  }
  if ((await readCommit(git, `${commit}^2`)) !== undefined) {
    return refuse(
      "It merges another branch, so it stays. Take it back with Git where that is meant.",
    );
  }
  const [since, parent, files, { output: message }] = await Promise.all([
    listStagedApart(git, commit),
    readCommit(git, `${commit}^`),
    listPaths(git, commit),
    readLog(git, "-1", "--format=%B", commit),
  ]);
  const name = `refs/heads/${branch}`;
  // Only while the branch still is at that commit, which Git sees to itself
  const back = await git(
    ["update-ref", "-m", "undo a commit", ...(parent ? [name, parent] : ["-d", name]), commit],
    { writes: true },
  );
  if (!back.ok) return refuse("The commit could not be taken back.", back);
  // Its files would be staged now. What was staged of them since stays.
  const isDone = staged
    ? (await putStaged(git, new Map([...staged].filter(([file]) => !since.has(file))))).ok
    : await unstage(
        git,
        files.filter((file) => !since.has(file)),
      );
  return { message: message.toString("utf8").trim(), ...(!isDone && { note: NOT_AS_STAGED }) };
}
