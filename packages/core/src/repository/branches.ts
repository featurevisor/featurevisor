import type { RepositoryBranch, RepositoryRequest } from "@featurevisor/catalog";

import type { Git } from "./git";
import { readHead, refuse, type Outcome } from "./outcome";
import type { Repository } from "./read";

/** Every branch there is to go on with, the one that was committed to last first */
export async function listBranches(git: Git): Promise<RepositoryBranch[]> {
  const list = async (...args: string[]) => {
    const { output } = await git(["for-each-ref", "--sort=-committerdate", ...args]);
    return output.toString("utf8").split("\n").filter(Boolean);
  };
  const [here, there] = await Promise.all([
    list("--format=%(refname:lstrip=2)", "refs/heads"),
    // What only leads to another one is none itself, such as the default branch of a remote
    list("--format=%(if)%(symref)%(then)%(else)%(refname:lstrip=2)%(end)", "refs/remotes"),
  ]);
  const known = new Set(here);
  const branches: RepositoryBranch[] = here.map((name) => ({ name }));
  for (const each of there) {
    const [remote, ...rest] = each.split("/");
    const name = rest.join("/");
    if (known.has(name)) continue;
    known.add(name);
    branches.push({ name, remote });
  }
  return branches;
}

/**
 * Checks out a branch. What is not committed comes along, and where a file of it is another one there
 * Git refuses and leaves everything as it is.
 */
export async function switchBranch(
  git: Git,
  { state }: Repository,
  { name, isNew }: NonNullable<RepositoryRequest["branch"]>,
): Promise<Outcome> {
  if (state.blocked !== undefined) return refuse(state.blocked);
  // It must not be taken for an option, or for one of the ways Git has to say "the last one"
  const { ok: isName } = await git(["check-ref-format", `refs/heads/${name}`]);
  if (!isName || name.startsWith("-")) return refuse(`A branch cannot be called “${name}”.`);
  const answer = (await readHead(git))
    ? await git(["switch", ...(isNew ? ["--no-track", "--create"] : ["--guess"]), name], {
        writes: true,
      })
    : // Before the first commit a branch is no more than what that will be on
      await git(["symbolic-ref", "HEAD", `refs/heads/${name}`], { writes: true });
  const { output } = await git(["symbolic-ref", "--short", "--quiet", "HEAD"]);
  // A hook that runs after it may fail, which changes nothing about where this is
  if (output.toString("utf8").trim() === name) return {};
  const stays = state.branch === undefined ? "Nothing was checked out" : `Still on ${state.branch}`;
  return refuse(`${stays}, as Git did not switch to ${name}.`, answer);
}

/** Removes a branch that has nothing of its own */
export const removeBranch = (git: Git, name: string) =>
  git(["branch", "--delete", "--", name], { writes: true });
