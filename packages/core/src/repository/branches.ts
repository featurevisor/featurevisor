import type { RepositoryBranch, RepositoryRequest } from "@featurevisor/catalog";

import type { Git } from "./git";
import { readCommit, refuse, type Outcome } from "./outcome";
import { findInTheWay, type Repository } from "./read";
import { nameThere } from "./remote";

/** Every branch there is to go on with, the one that was committed to last first */
export async function listBranches(git: Git): Promise<RepositoryBranch[]> {
  const list = async (...args: string[]) => {
    const { output } = await git(["for-each-ref", "--sort=-committerdate", ...args]);
    return output.toString("utf8").split("\n").filter(Boolean);
  };
  const about = "%(HEAD)%(refname:lstrip=2)%00%(committerdate:iso-strict)%00%(authorname)";
  const [here, there] = await Promise.all([
    list(`--format=${about}`, "refs/heads"),
    // What only leads to another one is none itself, such as the default branch of a remote
    list(`--format=%(if)%(symref)%(then)%(else)${about}%(end)`, "refs/remotes"),
  ]);
  const branches: RepositoryBranch[] = here.map((each) => {
    const [name, at, author] = each.slice(1).split("\0");
    return { name, at, author };
  });
  // The one that is checked out is where everything starts
  const current = here.findIndex((each) => each.startsWith("*"));
  if (current > 0) branches.unshift(...branches.splice(current, 1));
  const known = new Set(branches.map(({ name }) => name));
  for (const each of there) {
    const [place, at, author] = each.slice(1).split("\0");
    const [remote, ...rest] = place.split("/");
    const name = rest.join("/");
    if (known.has(name)) continue;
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
  const there = from
    ? nameThere(from.remote, from.branch)
    : isNew
      ? "HEAD"
      : remote !== undefined
        ? // More than one may have it, as where somebody works in a fork
          nameThere(remote, name)
        : `refs/heads/${name}`;
  const how =
    isNew || from
      ? ["--no-track", "--create", name, there]
      : remote !== undefined
        ? ["--track", "--create", name, there]
        : ["--no-guess", name];
  const answer = (await readCommit(git))
    ? await git(["switch", ...how], { writes: true })
    : // Before the first commit a branch is no more than what that will be on
      await git(["symbolic-ref", "HEAD", `refs/heads/${name}`], { writes: true });
  const { output } = await git(["symbolic-ref", "--quiet", "HEAD"]);
  // A hook that runs after it may fail, which changes nothing about where this is
  if (output.toString("utf8").trim() === `refs/heads/${name}`) return {};
  const stays = state.branch === undefined ? "Nothing was checked out" : `Still on ${state.branch}`;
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

/** Removes a branch that was made here, while nothing came of it */
export async function removeBranch(git: Git, made: { name: string; commit?: string }) {
  const { name, commit } = made;
  if (commit === undefined || (await readCommit(git, `refs/heads/${name}`)) !== commit) return;
  // It has nothing that is not where it was made from, whatever is checked out by now
  await git(["branch", "--delete", "--force", "--", name], { writes: true });
}
