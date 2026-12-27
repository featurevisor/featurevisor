import * as path from "node:path";

import type { UncommittedFile } from "@featurevisor/catalog";

import { hashText } from "../instructions/hash";
import { InstructionError, messageOf } from "../instructions/errors";
import { withLock, writeFiles, type FileWrite } from "../instructions/write";
import { unstage } from "./commit";
import type { Git } from "./git";
import { refuse, type Outcome } from "./outcome";
import type { Repository, Version } from "./read";

const CHANGED = "changed in the meantime, so it stays. Have another look at it.";

/** Has one version of a file in place of another, where either may be that there is none */
async function replace(root: string, keep: string[], from?: Version, to?: Version) {
  const at = ({ file }: Version) => path.join(root, ...file.split("/"));
  const isSame = from?.file === to?.file;
  const writes: FileWrite[] = [];
  if (to) {
    writes.push({
      file: at(to),
      text: to.text,
      hash: from && isSame ? hashText(from.text) : undefined,
    });
  }
  if (from && !isSame) writes.push({ file: at(from), text: null, hash: hashText(from.text) });
  await withLock(root, async () => writeFiles(root, writes, keep));
}

/**
 * Puts a file back as the last commit has it, and answers with what takes that back, as nobody else
 * has what was in it.
 */
export async function discardFile(
  git: Git,
  { root, keep }: { root: string; keep: string[] },
  { state, paths, versions }: Repository,
  { file, hash }: Pick<UncommittedFile, "file" | "hash">,
): Promise<Outcome & { takeBack?: () => Promise<Outcome> }> {
  if (state.blocked !== undefined) return refuse(state.blocked);
  if (!state.files.some((each) => each.file === file && each.hash === hash)) {
    return refuse(`${file} ${CHANGED}`);
  }
  const { after, before: committed } = versions.get(file)!;
  let before: Version | undefined;
  if (committed) {
    // As it is checked out, which on Windows may be with other line endings than it is kept with
    const answer = await git(["cat-file", "--filters", `HEAD:${paths.get(file)![0]}`]);
    if (!answer.ok) return refuse(`Git could not read ${committed.file}, so it stays.`, answer);
    before = { file: committed.file, text: answer.output.toString("utf8") };
  }
  const put = async (from?: Version, to?: Version): Promise<Outcome> => {
    try {
      await replace(root, keep, from, to);
      return {};
    } catch (error) {
      const isChanged = error instanceof InstructionError && error.code === "conflict";
      return refuse(isChanged ? `${(from ?? to)!.file} ${CHANGED}` : messageOf(error));
    }
  };
  const outcome = await put(after, before);
  if (outcome.error) return outcome;
  // It may have been staged as it was
  await unstage(git, paths.get(file)!);
  return { takeBack: () => put(before, after) };
}
