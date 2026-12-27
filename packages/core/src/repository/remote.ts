import type { RepositoryState } from "@featurevisor/catalog";

import type { Git } from "./git";
import { refuse, type Outcome } from "./outcome";
import type { Repository } from "./read";

const readCount = async (git: Git, ...range: string[]) => {
  const { ok, output } = await git(["rev-list", "--count", ...range]);
  return ok ? Number(output.toString("utf8")) : 0;
};

/**
 * Where a branch is pushed to. It is always one of the same name, also where the branch follows
 * another one, so that nothing is pushed to `main` from a branch that was made from it.
 */
export async function readRemote(git: Git, branch: string): Promise<RepositoryState["remote"]> {
  const { output } = await git(["config", "-z", "--get-regexp", "^(remote|branch)\\."]);
  const settings = new Map<string, string>();
  for (const setting of output.toString("utf8").split("\0")) {
    const [key, ...value] = setting.split("\n");
    settings.set(key, value.join("\n"));
  }
  const names = [...settings.keys()].flatMap((key) => /^remote\.(.+)\.url$/.exec(key)?.[1] ?? []);
  const name =
    [
      settings.get(`branch.${branch}.pushremote`),
      settings.get("remote.pushdefault"),
      settings.get(`branch.${branch}.remote`),
      "origin",
    ].find((each) => each !== undefined && names.includes(each)) ?? names[0];
  if (name === undefined) return undefined;
  const there = `refs/remotes/${name}/${branch}`;
  const { ok: isPushed } = await git(["rev-parse", "--verify", "--quiet", there]);
  // A new branch has what the one that it was made from has there already
  const unpushed = await readCount(git, "HEAD", "--not", isPushed ? there : `--remotes=${name}`);
  return { name, isPushed, unpushed };
}

/** Pushes the branch that is checked out, and never over anything that is there */
export async function pushBranch(
  git: Git,
  { state }: Repository,
  branch: string,
): Promise<Outcome> {
  if (state.branch !== branch) {
    return refuse(`${branch} is not checked out any more, so nothing was pushed.`);
  }
  if (!state.remote) return refuse("The repository has no remote to push to.");
  const { name } = state.remote;
  const { ok: follows } = await git(["config", "--get", `branch.${branch}.merge`]);
  const answer = await git(
    [
      "push",
      ...(follows ? [] : ["--set-upstream"]),
      name,
      `refs/heads/${branch}:refs/heads/${branch}`,
    ],
    { writes: true, isApart: true },
  );
  if (answer.ok) return {};
  return refuse(`Nothing was pushed, as Git or ${name} did not take it.`, answer);
}
