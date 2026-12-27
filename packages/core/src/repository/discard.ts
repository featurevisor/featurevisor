import * as path from "node:path";

import type { UncommittedFile } from "@featurevisor/catalog";

import { hashText } from "../instructions/hash";
import { InstructionError, messageOf } from "../instructions/errors";
import { writeFiles, type FileWrite } from "../instructions/write";
import type { Git } from "./git";
import { refuse, type Outcome } from "./outcome";
import type { Repository, Version } from "./read";
import { isAsSeen, pickSame, putStaged, readStaged, NOT_AS_STAGED, unstage } from "./staged";

const CHANGED = "changed in the meantime, so it stays. Have another look at it.";

/** Has one version of a file in place of another, where either may be that there is none */
function replace(root: string, keep: string[], from?: Version, to?: Version) {
  const at = ({ file }: Version) => path.join(root, ...file.split("/"));
  const isSame = from?.file === to?.file;
  const writes: FileWrite[] = [];
  if (to) {
    writes.push({
      file: at(to),
      text: to.text,
      isExecutable: to.isExecutable,
      hash: from && isSame ? hashText(from.text) : undefined,
    });
  }
  if (from && !isSame) writes.push({ file: at(from), text: null, hash: hashText(from.text) });
  writeFiles(root, writes, keep);
}

/**
 * Puts a file back as the last commit has it, and answers with what takes that back, along with what
 * was staged of it, as nobody else has what was in it.
 */
export async function discardFile(
  git: Git,
  { root, keep }: { root: string; keep: string[] },
  repository: Repository,
  { file, hash }: Pick<UncommittedFile, "file" | "hash">,
): Promise<
  Outcome & { size?: number; takeBack?: (git: Git, now: Repository) => Promise<Outcome> }
> {
  const { state, paths, versions } = repository;
  if (state.blocked !== undefined) return refuse(state.blocked);
  const seen = state.files.find((each) => each.file === file && each.hash === hash);
  if (!seen) return refuse(`${file} ${CHANGED}`);
  if (seen.isStagedApart) {
    // Nobody has seen it here, and there would be no way back to it
    return refuse(
      `Git has something of ${file} staged that is neither in the last commit nor in the file, so it stays. Commit or unstage that with Git first.`,
    );
  }
  const { branch, head } = state;
  const { after, before: committed } = versions.get(file)!;
  let before: Version | undefined;
  if (committed) {
    // As it is checked out, which on Windows may be with other line endings than it is kept with
    const answer = await git(["cat-file", "--filters", `${head}:${paths.get(file)![0]}`]);
    if (!answer.ok) return refuse(`Git could not read ${committed.file}, so it stays.`, answer);
    before = { ...committed, text: answer.output.toString("utf8") };
  }
  const put = (from?: Version, to?: Version): Outcome => {
    try {
      replace(root, keep, from, to);
      return {};
    } catch (error) {
      const isChanged = error instanceof InstructionError && error.code === "conflict";
      return refuse(isChanged ? `${(from ?? to)!.file} ${CHANGED}` : messageOf(error));
    }
  };
  const all = paths.get(file)!;
  const staged = await readStaged(git, all);
  if (!isAsSeen(all, repository.staged, staged)) return refuse(`${file} ${CHANGED}`);
  const outcome = put(after, before);
  if (outcome.error) return outcome;
  // It may have been staged as it was, and what somebody staged just now is theirs
  const same = pickSame(staged, await readStaged(git, all));
  const isDone = (await unstage(git, same)) && same.length === all.length;
  const left = await readStaged(git, all);
  return {
    ...(!isDone && { note: NOT_AS_STAGED }),
    size: (after?.text.length ?? 0) + (before?.text.length ?? 0),
    async takeBack(git, now) {
      if (now.state.branch !== branch) {
        return refuse(`${file} was discarded on another branch than this, so it stays as it is.`);
      }
      const back = put(before, after);
      if (back.error) return back;
      // What was staged of it since stays
      const same = pickSame(left, await readStaged(git, all));
      const { ok } = await putStaged(git, new Map(same.map((each) => [each, staged.get(each)])));
      return ok ? {} : { note: NOT_AS_STAGED };
    },
  };
}
