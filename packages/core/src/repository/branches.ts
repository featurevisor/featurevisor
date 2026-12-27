import type { RepositoryBranch, RepositoryRequest } from "@featurevisor/catalog";

import { CONFIG_MODULE_NAME } from "../config";
import { readBranch } from "./commit";
import type { Git } from "./git";
import { readCommit, refuse, type Outcome } from "./outcome";
import { findInTheWay, unreadable, type Repository } from "./read";
import { listRemotes, nameThere } from "./remote";

/** Every branch there is to go on with, the one that was committed to last first */
export async function listBranches(git: Git): Promise<RepositoryBranch[]> {
  const list = async (...args: string[]) => {
    const { output } = await git(["for-each-ref", "--sort=-committerdate", ...args]);
    return output.toString("utf8").split("\n").filter(Boolean);
  };
  const about = "%(HEAD)%(refname:lstrip=2)%00%(committerdate:iso-strict)%00%(authorname)";
  const [here, there, remotes] = await Promise.all([
    list(`--format=${about}`, "refs/heads"),
    // What only leads to another one is none itself, such as the default branch of a remote
    list(`--format=%(if)%(symref)%(then)%(else)${about}%(end)`, "refs/remotes"),
    listRemotes(git),
  ]);
  const branches: RepositoryBranch[] = here.map((each) => {
    const [name, at, author] = each.slice(1).split("\0");
    return { name, at, author };
  });
  // The one that is checked out is where everything starts
  const current = here.findIndex((each) => each.startsWith("*"));
  if (current > 0) branches.unshift(...branches.splice(current, 1));
  const known = new Set(branches.map(({ name }) => name));
  const longestFirst = remotes.sort((one, other) => other.length - one.length);
  for (const each of there) {
    const [place, at, author] = each.slice(1).split("\0");
    const remote = longestFirst.find((name) => place.startsWith(`${name}/`));
    const name = place.slice((remote ?? "").length + 1);
    if (remote === undefined || known.has(name)) continue;
    known.add(name);
    branches.push({ name, remote, at, author });
  }
  return branches;
}

/**
 * Checks out a branch. What is not committed comes along, and where a file of it is another one there
 * Git refuses and leaves everything as it is.
 */
export async function switchBranch(
  git: Git,
  { state, paths }: Repository,
  { name, isNew, from, remote }: NonNullable<RepositoryRequest["branch"]>,
): Promise<Outcome> {
  const { blocked, main } = state;
  if (blocked !== undefined) return refuse(blocked);
  if (from && !(from.remote === main?.remote && from.branch === main.branch)) {
    return refuse(`${from.remote} does not have ${from.branch} as its main branch any more.`);
  }
  // It must not be taken for an option, or for one of the ways Git has to say "the last one"
  const { ok: isName } = await git(["check-ref-format", `refs/heads/${name}`]);
  if (!isName || name.startsWith("-")) return refuse(`A branch cannot be called “${name}”.`);
  const own = `refs/heads/${name}`;
  const isHere = (await readCommit(git, own)) !== undefined;
  const isMade = isNew || from !== undefined || remote !== undefined;
  if (isMade && isHere) return refuse(`There is a branch called ${name} already.`);
  const there = from
    ? nameThere(from.remote, from.branch)
    : isNew
      ? "HEAD"
      : remote !== undefined
        ? // More than one may have it, as where somebody works in a fork
          nameThere(remote, name)
        : own;
  // Before its first commit a branch is no more than what that will be on, and nothing to go back to
  const isFirst = state.head === undefined && !from && remote === undefined && !isHere;
  const how = isFirst
    ? ["--create", name]
    : isNew || from
      ? ["--no-track", "--create", name, there]
      : remote !== undefined
        ? ["--track", "--create", name, there]
        : ["--no-guess", name];
  const stays = state.branch === undefined ? "Nothing was checked out" : `Still on ${state.branch}`;
  if (there !== "HEAD" && state.head !== undefined) {
    if (state.branch === undefined && !(await isOnAny(git, state.head))) {
      return refuse(
        `${stays}, as there are commits here that no branch has, and they would get lost. Make a new branch from here first.`,
      );
    }
    // Everything here goes by that, and would have nothing to go on with, the way back included
    const has = async (commit: string) =>
      (await git(["cat-file", "-e", `${commit}:./${CONFIG_MODULE_NAME}`])).ok;
    if ((await has("HEAD")) && (await readCommit(git, there)) && !(await has(there))) {
      return refuse(`${stays}, as ${from?.branch ?? name} does not have this project.`);
    }
  }
  const answer = await git(["switch", ...how], { writes: true });
  // A hook that runs after it may fail, which changes nothing about where this is
  if ((await readBranch(git)) === own) return {};
  const inTheWay = answer.stopped
    ? undefined
    : await findInTheWay(git, { state, paths }, `HEAD..${there}`);
  if (inTheWay !== undefined) {
    return refuse(
      `${stays}, as ${inTheWay} is different on ${from?.branch ?? name}. Commit or discard yours first.`,
    );
  }
  return refuse(`${stays}, as ${answer.stopped ?? `Git did not switch to ${name}`}.`, answer);
}

/** Whether a branch or anything else has a commit, so that it is not lost once another is checked out */
async function isOnAny(git: Git, commit: string) {
  const answer = await git(["for-each-ref", `--contains=${commit}`, "--count=1"]);
  if (!answer.ok) throw unreadable("which branches there are", answer);
  return answer.output.length > 0;
}

/** Removes a branch that was made here, while nothing came of it */
export async function removeBranch(git: Git, made: { name: string; commit?: string }) {
  const { name, commit } = made;
  if (commit === undefined || (await readCommit(git, `refs/heads/${name}`)) !== commit) return;
  // It has nothing that is not where it was made from, whatever is checked out by now
  await git(["branch", "--delete", "--force", "--", name], { writes: true });
}
