import type { RepositoryRequest, RepositoryState } from "@featurevisor/catalog";

import { readBranch } from "./commit";
import type { Git } from "./git";
import { readCommit, refuse, type Outcome } from "./outcome";
import { findInTheWay, findUnderway, readUnderway, unreadable, type Repository } from "./read";

const readCount = async (git: Git, ...range: string[]) => {
  const answer = await git(["rev-list", "--count", ...range]);
  if (!answer.ok) throw unreadable("what is on the remote", answer);
  return Number(answer.output.toString("utf8"));
};

/** As many as there is room to read before a push or a pull */
const MOST_MESSAGES = 10;

/** What the latest commits of a range say in their first line, and who made them */
async function readMessages(git: Git, ...range: string[]) {
  const { output } = await git(["log", "-z", "--format=%an%n%s", `-${MOST_MESSAGES}`, ...range]);
  return output
    .toString("utf8")
    .split("\0")
    .filter(Boolean)
    .map((each) => {
      const [author, message] = each.split("\n");
      return { author, message };
    });
}

/** What is known here of a branch that is on a remote */
export const nameThere = (remote: string, branch: string) => `refs/remotes/${remote}/${branch}`;

type Settings = ReadonlyMap<string, string>;

const isRemote = (settings: Settings, name: string | undefined): name is string =>
  settings.has(`remote.${name}.url`);

/** What the branch has to do with remotes, all of it as of when Git asked them last */
export async function readRemotes(
  git: Git,
  branch: string | undefined,
  head: string | undefined,
): Promise<Pick<RepositoryState, "remote" | "main">> {
  const { output } = await git(["config", "-z", "--get-regexp", "^(remote|branch)\\."]);
  const settings = new Map<string, string>();
  for (const setting of output.toString("utf8").split("\0")) {
    const [key, ...value] = setting.split("\n");
    settings.set(key, value.join("\n"));
  }
  const names = [...settings.keys()].flatMap((key) => /^remote\.(.+)\.url$/.exec(key)?.[1] ?? []);
  if (names.length === 0) return {};
  const [remote, main] = await Promise.all([
    branch === undefined ? undefined : readRemote(git, settings, names, branch, head),
    readMain(git, settings, names, head),
  ]);
  return { ...(remote && { remote }), ...(main && { main }) };
}

/** Which one others are made from where a remote does not say */
const MAIN_NAMES = ["main", "master"];

/** The branch that a remote has as its main one. Of a fork, that is the one it was made from. */
async function readMain(
  git: Git,
  settings: Settings,
  names: string[],
  head: string | undefined,
): Promise<RepositoryState["main"]> {
  const { output } = await git(["for-each-ref", "--format=%(refname) %(symref)", "refs/remotes"]);
  const refs = new Map(
    output
      .toString("utf8")
      .split("\n")
      .map((line) => line.split(" ") as [string, string]),
  );
  const findOn = (remote: string) => {
    const said = refs.get(nameThere(remote, "HEAD"))?.slice(nameThere(remote, "").length);
    return [...(said ? [said] : []), ...MAIN_NAMES].find((each) =>
      refs.has(nameThere(remote, each)),
    );
  };
  const ordered = ["upstream", "origin", ...names].filter((each) => names.includes(each));
  const first = ordered.find(findOn);
  if (first === undefined) return undefined;
  const branch = findOn(first)!;
  // One that is called upstream says it all. A fork's own main branch follows the fork at first.
  const followed = first === "upstream" ? undefined : settings.get(`branch.${branch}.remote`);
  const remote = followed !== undefined && refs.has(nameThere(followed, branch)) ? followed : first;
  if (head === undefined) return { remote, branch, missing: 0, own: 0 };
  const there = nameThere(remote, branch);
  const answer = await git(["rev-list", "--left-right", "--count", `${there}...${head}`]);
  if (!answer.ok) throw unreadable("what is on the remote", answer);
  const [missing, own] = answer.output.toString("utf8").trim().split("\t").map(Number);
  return { remote, branch, missing, own };
}

/**
 * Where a branch is pushed to, and where what others do comes from, which in a fork is another
 * place. It is always one of the same name, also where the branch follows another one, so that
 * nothing is pushed to `main` from a branch that was made from it.
 */
async function readRemote(
  git: Git,
  settings: Settings,
  names: string[],
  branch: string,
  head: string | undefined,
): Promise<NonNullable<RepositoryState["remote"]>> {
  const name =
    [
      settings.get(`branch.${branch}.pushremote`),
      settings.get("remote.pushdefault"),
      settings.get(`branch.${branch}.remote`),
      "origin",
    ].find((each) => isRemote(settings, each)) ?? names[0];
  const followed = settings.get(`branch.${branch}.remote`);
  const isFollowed =
    isRemote(settings, followed) &&
    settings.get(`branch.${branch}.merge`) === `refs/heads/${branch}`;
  const from = isFollowed ? followed : name;
  const [there, theirs] = [nameThere(name, branch), nameThere(from, branch)];
  const isPushed = (await readCommit(git, there)) !== undefined;
  const isThere = from === name ? isPushed : (await readCommit(git, theirs)) !== undefined;
  const common = { name, isPushed, ...(isThere && { from }) };
  // Before the first commit there is nothing to push
  if (head === undefined) {
    return { ...common, unpushed: 0, messages: [], unpulled: 0, arriving: [] };
  }
  // A new branch has what the one that it was made from has there already
  const own = [head, "--not", isPushed ? there : `--remotes=${name}`];
  const others = [theirs, "--not", head];
  const [unpushed, unpulled, leaving, arriving] = await Promise.all([
    readCount(git, ...own),
    isThere ? readCount(git, ...others) : 0,
    readMessages(git, ...own),
    isThere ? readMessages(git, ...others) : [],
  ]);
  return {
    ...common,
    unpushed,
    messages: leaving.map(({ message }) => message),
    unpulled,
    arriving,
  };
}

/**
 * Asks each remote that the branch has to do with what there is by now. That only changes what is
 * known of them here.
 */
export async function fetchRemotes(
  git: Git,
  { remote, main }: Pick<RepositoryState, "remote" | "main">,
  { isQuiet = false } = {},
): Promise<Outcome> {
  const names = [...new Set([remote?.name, remote?.from, main?.remote])].filter(
    (each) => each !== undefined,
  );
  for (const name of names) {
    const answer = await git(["fetch", name], { writes: true, isQuiet });
    if (answer.ok) continue;
    const why = answer.stopped === undefined ? "" : `, as ${answer.stopped}`;
    return refuse(`${name} could not be reached${why}.`, answer);
  }
  return {};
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
 * Takes what others pushed to the branch that is checked out, or to the main one since that was
 * made. What is not committed stays, and where both sides changed the same lines, or a file that is
 * not committed, everything is left as it was.
 */
export async function pullBranch(
  git: Git,
  { state, gitDirectory, paths }: Repository,
  { remote: name, branch: source }: NonNullable<RepositoryRequest["pull"]>,
  /** Has nobody write to the project meanwhile, which waiting for the remote does not need */
  alone: <T>(work: () => Promise<T>) => Promise<T>,
): Promise<Outcome & { takeBack?: Pulled }> {
  const { blocked, branch, head: before, remote, main } = state;
  if (blocked !== undefined) return refuse(blocked);
  if (branch === undefined || before === undefined) return refuse("There is no branch to pull to.");
  const isOwn = source === branch && name === remote?.from;
  if (!isOwn && !(source === main?.branch && name === main.remote)) {
    return refuse(`The branch is not pulled from ${name}/${source} any more.`);
  }
  const fetched = await git(["fetch", name], { writes: true });
  if (!fetched.ok) {
    return refuse(
      `Nothing was pulled, as ${fetched.stopped ?? `Git could not get it from ${name}`}.`,
      fetched,
    );
  }
  // What it is by now, whatever is fetched while this goes on
  const there = await readCommit(git, nameThere(name, source));
  if (there === undefined) return refuse(`${name} does not have ${source} any more.`);
  const [pulled, own] = await Promise.all([
    readCount(git, there, "--not", before),
    readCount(git, before, "--not", there),
  ]);
  if (pulled === 0) return { pulled };
  // What was pushed by itself is not made again on top of another one, as that takes force to push
  const rebases = own > 0 && (isOwn || !remote?.isPushed) && (await isRebased(git, branch));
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
            ? [
                "merge",
                "-m",
                `Merge branch '${source}' of ${name}${isOwn ? "" : ` into ${branch}`}`,
                there,
              ]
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
    const inTheWay =
      isUnderway || answer.stopped
        ? undefined
        : await findInTheWay(git, { state, paths }, `HEAD...${there}`);
    if (inTheWay !== undefined) {
      return refuse(
        `Nothing was pulled, as ${inTheWay} changed on ${isOwn ? name : source} too. Commit or discard yours first.`,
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
