import type { RepositoryState } from "@featurevisor/catalog";

import type { Git } from "./git";
import { readCommit, refuse, type Outcome } from "./outcome";
import { findUnderway, type Repository } from "./read";

const readCount = async (git: Git, ...range: string[]) => {
  const { ok, output } = await git(["rev-list", "--count", ...range]);
  return ok ? Number(output.toString("utf8")) : 0;
};

/** As many as there is room to read before a push */
const MOST_MESSAGES = 10;

async function readMessages(git: Git, ...range: string[]) {
  const { output } = await git(["log", "-z", "--format=%s", `-${MOST_MESSAGES}`, ...range]);
  return output.toString("utf8").split("\0").filter(Boolean);
}

const nameThere = (remote: string, branch: string) => `refs/remotes/${remote}/${branch}`;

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
  const there = nameThere(name, branch);
  const isPushed = (await readCommit(git, there)) !== undefined;
  // A new branch has what the one that it was made from has there already
  const own = ["HEAD", "--not", isPushed ? there : `--remotes=${name}`];
  const [unpushed, unpulled, messages] = await Promise.all([
    readCount(git, ...own),
    isPushed ? readCount(git, there, "--not", "HEAD") : 0,
    readMessages(git, ...own),
  ]);
  return { name, isPushed, unpushed, unpulled, messages };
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
    { writes: true },
  );
  if (answer.ok) return {};
  if (/\[rejected\]/.test(answer.said)) {
    // Somebody else pushed to it, and what they did can be looked at once it is here
    await git(["fetch", name], { writes: true });
    const count = await readCount(git, nameThere(name, branch), "--not", "HEAD");
    if (count > 0) {
      return refuse(
        `${name} has ${count === 1 ? "a commit" : `${count} commits`} on ${branch} that ${count === 1 ? "is" : "are"} not here yet, so nothing was pushed. Pull first.`,
      );
    }
  }
  return refuse(
    `Nothing was pushed, as ${answer.stopped ?? `Git or ${name} did not take it`}.`,
    answer,
  );
}

/** Whether whoever set this up has their own commits put on top of the others, not merged with them */
async function isRebased(git: Git, branch: string) {
  for (const setting of [`branch.${branch}.rebase`, "pull.rebase"]) {
    const { ok, output } = await git(["config", "--get", setting]);
    if (ok) return !/^(false|no|off|0|)$/i.test(output.toString("utf8").trim());
  }
  return false;
}

/**
 * Takes what others pushed to the branch that is checked out. What is not committed stays, and where
 * both sides changed the same lines, or a file that is not committed, everything is left as it was.
 */
export async function pullBranch(
  git: Git,
  { state, gitDirectory, paths }: Repository,
  branch: string,
): Promise<Outcome & { before?: string }> {
  if (state.blocked !== undefined) return refuse(state.blocked);
  if (state.branch !== branch) {
    return refuse(`${branch} is not checked out any more, so nothing was pulled.`);
  }
  if (!state.remote) return refuse("The repository has no remote to pull from.");
  const { name } = state.remote;
  const fetched = await git(["fetch", name], { writes: true });
  if (!fetched.ok) {
    return refuse(
      `Nothing was pulled, as ${fetched.stopped ?? `Git could not get it from ${name}`}.`,
      fetched,
    );
  }
  const there = nameThere(name, branch);
  const [pulled, own, before] = await Promise.all([
    readCount(git, there, "--not", "HEAD"),
    readCount(git, "HEAD", "--not", there),
    readCommit(git),
  ]);
  if (pulled === 0) return { pulled };
  const rebases = own > 0 && (await isRebased(git, branch));
  const answer = await git(
    [
      // It would try what is not committed on top, and could leave it with conflicts
      ...["-c", "merge.autoStash=false", "-c", "rebase.autoStash=false"],
      ...(rebases
        ? ["rebase", there]
        : own > 0
          ? ["merge", "-m", `Merge branch '${branch}' of ${name}`, there]
          : ["merge", "--ff-only", there]),
    ],
    { writes: true },
  );
  if (answer.ok) return { pulled, before };
  const { output: conflicted } = await git(["diff", "--name-only", "--diff-filter=U"]);
  const isUnderway = findUnderway(gitDirectory) !== undefined;
  if (isUnderway) await git([rebases ? "rebase" : "merge", "--abort"], { writes: true });
  // A hook that comes after all of it can be stopped too
  if ((await readCommit(git)) !== before) return { pulled, before };
  if (rebases && !isUnderway && !answer.stopped && !(await git(["diff", "--quiet", "HEAD"])).ok) {
    return refuse(
      "Nothing was pulled, as pulling rebases here, which Git only does once everything is committed. Commit or discard your changes first.",
    );
  }
  const { output } = await git(["diff", "--name-only", "--no-renames", "-z", `HEAD...${there}`]);
  const theirs = output.toString("utf8").split("\0");
  const inTheWay = state.files.find(({ file }) =>
    paths.get(file)!.some((each) => theirs.includes(each)),
  );
  if (inTheWay && !isUnderway && !answer.stopped) {
    return refuse(
      `Nothing was pulled, as ${inTheWay.file} changed on ${name} too. Commit or discard yours first.`,
    );
  }
  const why =
    answer.stopped ??
    (conflicted.length > 0
      ? "both sides changed the same lines. Pull with Git, which lets you choose"
      : "Git or one of its hooks did not take it");
  return refuse(`Nothing was pulled, as ${why}.`, answer);
}

/** Goes back to where the branch was before, along with what is not committed */
export async function undoPull(
  git: Git,
  { state }: Repository,
  { before, after }: { before: string; after: string },
): Promise<Outcome> {
  if (state.blocked !== undefined) return refuse(state.blocked);
  if ((await readCommit(git)) !== after) {
    return refuse("There is a newer commit by now, so what was pulled stays.");
  }
  const back = await git(["reset", "--keep", before], { writes: true });
  return back.ok ? {} : refuse("What was pulled could not be taken back.", back);
}
