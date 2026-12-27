import type { RepositoryState } from "@featurevisor/catalog";

import { readBranch } from "./commit";
import type { Git } from "./git";
import { readCommit, refuse, type Outcome } from "./outcome";
import { findUnderway, readUnderway, unreadable, type Repository } from "./read";

const readCount = async (git: Git, ...range: string[]) => {
  const answer = await git(["rev-list", "--count", ...range]);
  if (!answer.ok) throw unreadable("what is on the remote", answer);
  return Number(answer.output.toString("utf8"));
};

/** As many as there is room to read before a push */
const MOST_MESSAGES = 10;

async function readMessages(git: Git, ...range: string[]) {
  const { output } = await git(["log", "-z", "--format=%s", `-${MOST_MESSAGES}`, ...range]);
  return output.toString("utf8").split("\0").filter(Boolean);
}

const nameThere = (remote: string, branch: string) => `refs/remotes/${remote}/${branch}`;

/**
 * Where a branch is pushed to, and where what others do comes from, which in a fork is another
 * place. It is always one of the same name, also where the branch follows another one, so that
 * nothing is pushed to `main` from a branch that was made from it.
 */
export async function readRemote(
  git: Git,
  branch: string,
  head: string | undefined,
): Promise<RepositoryState["remote"]> {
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
  const followed = settings.get(`branch.${branch}.remote`);
  const isFollowed =
    followed !== undefined &&
    names.includes(followed) &&
    settings.get(`branch.${branch}.merge`) === `refs/heads/${branch}`;
  const from = isFollowed ? followed : name;
  const [there, theirs] = [nameThere(name, branch), nameThere(from, branch)];
  const isPushed = (await readCommit(git, there)) !== undefined;
  const isThere = from === name ? isPushed : (await readCommit(git, theirs)) !== undefined;
  const common = { name, isPushed, ...(isThere && { from }) };
  // Before the first commit there is nothing to push
  if (head === undefined) return { ...common, unpushed: 0, unpulled: 0, messages: [] };
  // A new branch has what the one that it was made from has there already
  const own = [head, "--not", isPushed ? there : `--remotes=${name}`];
  const [unpushed, unpulled, messages] = await Promise.all([
    readCount(git, ...own),
    isThere ? readCount(git, theirs, "--not", head) : 0,
    readMessages(git, ...own),
  ]);
  return { ...common, unpushed, unpulled, messages };
}

/** Pushes the branch up to the commit that was seen of it, and never over anything that is there */
export async function pushBranch(
  git: Git,
  { state: { branch, head, remote } }: Repository,
  name: string,
): Promise<Outcome> {
  if (branch === undefined || head === undefined) return refuse("There is no commit to push yet.");
  if (remote?.name !== name) return refuse(`The branch is not pushed to ${name} any more.`);
  const { ok: follows } = await git(["config", "--get", `branch.${branch}.merge`]);
  // By its commit, as another one may be made while the remote is waited for
  const answer = await git(["push", name, `${head}:refs/heads/${branch}`], { writes: true });
  if (answer.ok) {
    if (!follows) {
      // What `--set-upstream` does, which it only does for a branch by its name
      const follow = (key: string, value: string) =>
        git(["config", `branch.${branch}.${key}`, value], { writes: true, settles: true });
      await follow("remote", name);
      await follow("merge", `refs/heads/${branch}`);
    }
    return {};
  }
  if (/\[rejected\]/.test(answer.said)) {
    // Somebody else pushed to it, and what they did can be looked at once it is here
    await git(["fetch", name], { writes: true });
    const there = nameThere(name, branch);
    const count = (await readCommit(git, there)) ? await readCount(git, there, "--not", head) : 0;
    if (count > 0) {
      const next =
        (remote.from ?? name) === name ? "Pull first." : "Bring them here with Git first.";
      return refuse(
        `${name} has ${count === 1 ? "a commit" : `${count} commits`} on ${branch} that ${count === 1 ? "is" : "are"} not here yet, so nothing was pushed. ${next}`,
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

/** What was pulled, on which branch, and where that was before */
export interface Pulled {
  branch: string;
  before: string;
  after: string;
}

/**
 * Takes what others pushed to the branch that is checked out. What is not committed stays, and where
 * both sides changed the same lines, or a file that is not committed, everything is left as it was.
 */
export async function pullBranch(
  git: Git,
  { state, gitDirectory, paths }: Repository,
  name: string,
  /** Has nobody write to the project meanwhile, which waiting for the remote does not need */
  alone: <T>(work: () => Promise<T>) => Promise<T>,
): Promise<Outcome & { takeBack?: Pulled }> {
  const { blocked, branch, head: before, remote } = state;
  if (blocked !== undefined) return refuse(blocked);
  if (branch === undefined || before === undefined) return refuse("There is no branch to pull to.");
  if (remote?.from !== name) return refuse(`The branch does not come from ${name} any more.`);
  const fetched = await git(["fetch", name], { writes: true });
  if (!fetched.ok) {
    return refuse(
      `Nothing was pulled, as ${fetched.stopped ?? `Git could not get it from ${name}`}.`,
      fetched,
    );
  }
  // What it is by now, whatever is fetched while this goes on
  const there = await readCommit(git, nameThere(name, branch));
  if (there === undefined) return refuse(`${name} does not have ${branch} any more.`);
  const [pulled, own] = await Promise.all([
    readCount(git, there, "--not", before),
    readCount(git, before, "--not", there),
  ]);
  if (pulled === 0) return { pulled };
  const rebases = own > 0 && (await isRebased(git, branch));
  return alone(async () => {
    const isAsSeen =
      (await readBranch(git)) === `refs/heads/${branch}` && (await readCommit(git)) === before;
    const underway = findUnderway(gitDirectory);
    if (!isAsSeen || underway !== undefined) {
      return refuse(
        `Nothing was pulled. ${underway ?? `Something else was checked out or committed since that was asked.`}`,
      );
    }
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
    const readDone = async () => {
      const after = await readCommit(git);
      return after === undefined || after === before
        ? undefined
        : { pulled, takeBack: { branch, before, after } };
    };
    if (answer.ok) return (await readDone()) ?? { pulled: 0 };
    const { output: conflicted } = await git(["diff", "--name-only", "--diff-filter=U"]);
    // Somebody in a terminal may be in the middle of another one by now
    const isUnderway = readUnderway(gitDirectory, rebases) === there;
    if (isUnderway) {
      await git([rebases ? "rebase" : "merge", "--abort"], { writes: true, settles: true });
    }
    // A hook that comes after all of it can be stopped too
    const done = await readDone();
    if (done) return done;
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
  });
}

/** Goes back to where the branch was before, along with what is not committed */
export async function undoPull(
  git: Git,
  { state }: Repository,
  { branch, before, after }: Pulled,
): Promise<Outcome> {
  if (state.blocked !== undefined) return refuse(state.blocked);
  if (state.branch !== branch) {
    return refuse(`It was pulled to ${branch}, which is not checked out any more, so it stays.`);
  }
  if (state.head !== after) {
    return refuse("There is a newer commit by now, so what was pulled stays.");
  }
  const back = await git(["reset", "--keep", before], { writes: true });
  return back.ok ? {} : refuse("What was pulled could not be taken back.", back);
}
