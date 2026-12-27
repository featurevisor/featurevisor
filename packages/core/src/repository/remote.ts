import type { RepositoryRequest, RepositoryState } from "@featurevisor/catalog";

import { readBranch } from "./commit";
import type { Git, GitAnswer } from "./git";
import { readCommit, readLog, refuse, type Outcome } from "./outcome";
import { findInTheWay, findUnderway, readUnderway, unreadable, type Repository } from "./read";
import { listOf, listStagedApart, putStaged, readStaged, NOT_AS_STAGED } from "./staged";

const readCount = async (git: Git, ...range: string[]) => {
  const answer = await git(["rev-list", "--count", ...range]);
  if (!answer.ok) throw unreadable("what is on the remote", answer);
  return Number(answer.output.toString("utf8"));
};

/** As many as there is room to read before a push or a pull */
const MOST_MESSAGES = 10;

/** What the latest commits of a range say in their first line, and who made them */
async function readMessages(git: Git, ...range: string[]) {
  const { output } = await readLog(git, "-z", "--format=%an%n%s", `-${MOST_MESSAGES}`, ...range);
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

/** What Git is told of remotes and branches, wherever that is written down */
async function readSettings(git: Git) {
  const { output } = await git(["config", "-z", "--get-regexp", "^(remote|branch|fetch|pull)\\."]);
  const settings = new Map<string, string[]>();
  for (const setting of listOf(output)) {
    const [key, ...value] = setting.split("\n");
    settings.set(key, [...(settings.get(key) ?? []), value.join("\n")]);
  }
  const all = (key: string) => settings.get(key) ?? [];
  return {
    all,
    /** Of several the last one counts */
    get: (key: string): string | undefined => all(key).slice(-1)[0],
    remotes: [...settings.keys()].flatMap((key) => /^remote\.(.+)\.url$/.exec(key)?.[1] ?? []),
  };
}

type Settings = Awaited<ReturnType<typeof readSettings>>;

const isRemote = (settings: Settings, name: string | undefined): name is string =>
  name !== undefined && settings.remotes.includes(name);

/** The remotes there are by name, of which one may have slashes in it */
export const listRemotes = async (git: Git) => (await readSettings(git)).remotes;

/** Whether a fetch brings what a remote has on a branch, which in a clone of only one it does not */
function isFetched(settings: Settings, remote: string, branch: string) {
  const ref = `refs/heads/${branch}`;
  return settings.all(`remote.${remote}.fetch`).some((each) => {
    const [from, to = ""] = each.replace(/^\+/, "").split(":");
    const [start, end = ""] = from.split("*");
    return (
      ref.startsWith(start) &&
      ref.endsWith(end) &&
      to.replace("*", () => ref.slice(start.length, ref.length - end.length)) ===
        nameThere(remote, branch)
    );
  });
}

/** What the branch has to do with remotes, all of it as of when Git asked them last */
export async function readRemotes(
  git: Git,
  branch: string | undefined,
  head: string | undefined,
): Promise<Pick<RepositoryState, "remote" | "main">> {
  const settings = await readSettings(git);
  if (settings.remotes.length === 0) return {};
  const [remote, main] = await Promise.all([
    branch === undefined ? undefined : readRemote(git, settings, branch, head),
    readMain(git, settings, head),
  ]);
  return { ...(remote && { remote }), ...(main && { main }) };
}

/** Which one others are made from where a remote does not say */
const MAIN_NAMES = ["main", "master"];

/** The branch that a remote has as its main one. Of a fork, that is the one it was made from. */
async function readMain(
  git: Git,
  settings: Settings,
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
  const { remotes } = settings;
  const ordered = ["upstream", "origin", ...remotes].filter((each) => remotes.includes(each));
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
  branch: string,
  head: string | undefined,
): Promise<NonNullable<RepositoryState["remote"]>> {
  const name =
    [
      settings.get(`branch.${branch}.pushremote`),
      settings.get("remote.pushdefault"),
      settings.get(`branch.${branch}.remote`),
      "origin",
    ].find((each) => isRemote(settings, each)) ?? settings.remotes[0];
  const followed = settings.get(`branch.${branch}.remote`);
  const isFollowed =
    isRemote(settings, followed) &&
    settings.get(`branch.${branch}.merge`) === `refs/heads/${branch}`;
  const from = isFollowed ? followed : name;
  const [there, theirs] = [nameThere(name, branch), nameThere(from, branch)];
  const isPushed = (await readCommit(git, there)) !== undefined;
  const isThere = from === name ? isPushed : (await readCommit(git, theirs)) !== undefined;
  const isGone = isFollowed && !isThere && isFetched(settings, from, branch);
  const common = { name, isPushed, ...(isThere && { from }), ...(isGone && { isGone }) };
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
 * Asks a remote what it has by now, on this branch as well where only another one was cloned. What
 * it does not have any more is forgotten, unless Git is told otherwise. Where the branch `isNeeded`,
 * it is only done with what the remote has on that right now.
 */
async function fetchFrom(
  git: Git,
  name: string,
  branch: string | undefined,
  { isQuiet = false, isNeeded = false } = {},
): Promise<GitAnswer> {
  const settings = await readSettings(git);
  const isToldToPrune = [`remote.${name}.prune`, "fetch.prune"].some(
    (key) => settings.get(key) !== undefined,
  );
  const how = { writes: true, isQuiet };
  const answer = await git(["fetch", ...(isToldToPrune ? [] : ["--prune"]), name], how);
  if (!answer.ok || branch === undefined) return answer;
  // One that is gone there may still be known here where that is not forgotten
  if (isFetched(settings, name, branch) && !(isNeeded && isToldToPrune)) return answer;
  const ref = `+refs/heads/${branch}:${nameThere(name, branch)}`;
  const own = await git(["fetch", "--append", name, ref], how);
  // It fails where the remote does not have it, which is nothing to tell whoever only looks
  return isNeeded ? own : answer;
}

/**
 * Asks each remote that the branch has to do with what there is by now. That only changes what is
 * known of them here.
 */
export async function fetchRemotes(
  git: Git,
  { branch, remote, main }: Pick<RepositoryState, "branch" | "remote" | "main">,
  { isQuiet = false } = {},
): Promise<Outcome> {
  const names = [...new Set([remote?.name, remote?.from, main?.remote])].filter(
    (each) => each !== undefined,
  );
  let outcome: Outcome = {};
  for (const name of names) {
    const answer = await fetchFrom(git, name, branch, { isQuiet });
    // The others may well answer
    if (answer.ok || outcome.error) continue;
    const why = answer.stopped === undefined ? "" : `, as ${answer.stopped}`;
    outcome = refuse(`${name} could not be reached${why}.`, answer);
  }
  return outcome;
}

/** Pushes the branch up to the commit that was seen of it, and never over anything that is there */
export async function pushBranch(
  git: Git,
  { state: { branch, head, remote } }: Repository,
  name: string,
): Promise<Outcome> {
  if (branch === undefined || head === undefined) return refuse("There is no commit to push yet.");
  if (remote?.name !== name) return refuse(`The branch is not pushed to ${name} any more.`);
  const settings = await readSettings(git);
  const there = nameThere(name, branch);
  // By its commit, as another one may be made while the remote is waited for
  const answer = await git(["push", name, `${head}:refs/heads/${branch}`], { writes: true });
  if (answer.ok) {
    // Which Git only sees to itself where a fetch brings it as well
    if (!isFetched(settings, name, branch)) {
      await git(["update-ref", there, head], { writes: true, settles: true });
    }
    if (settings.get(`branch.${branch}.merge`) === undefined) {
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
    await fetchFrom(git, name, branch);
    const count = (await readCommit(git, there)) ? await readCount(git, there, "--not", head) : 0;
    if (count > 0) {
      const next =
        (remote.from ?? name) === name ? "Pull first." : "Bring them here with Git first.";
      return refuse(
        `${name} has ${count === 1 ? "a commit" : `${count} commits`} on ${branch} that ${count === 1 ? "is" : "are"} not here yet, so nothing was pushed. ${next}`,
      );
    }
  }
  if (answer.stopped !== undefined) {
    return refuse(
      `The push was not waited for, as ${answer.stopped}. ${name} may have it by now. Sync to see.`,
      answer,
    );
  }
  return refuse(`Nothing was pushed, as Git or ${name} did not take it.`, answer);
}

/** How whoever set this up has their own commits put on top of the others, if not merged with them */
function getRebase(settings: Settings, branch: string): string[] | undefined {
  const how = settings.get(`branch.${branch}.rebase`) ?? settings.get("pull.rebase") ?? "";
  if (/^(false|no|off|0|)$/i.test(how)) return undefined;
  return ["rebase", ...(/^m(erges)?$/.test(how) ? ["--rebase-merges"] : [])];
}

/** How many files are named of those that both sides changed */
const MOST_NAMED = 3;

/** What was pulled, on which branch, and where that was before */
interface Pulled {
  branch: string;
  before: string;
  after: string;
}

/** Why Git did not even begin with a pull, where that is for something that is not committed */
async function findUncommitted(
  git: Git,
  repository: Pick<Repository, "state" | "paths">,
  { there, from }: { there: string; from: string },
  how?: "merge" | "rebase",
): Promise<string | undefined> {
  if (how === "rebase" && !(await git(["diff", "--quiet", "HEAD"])).ok) {
    return "pulling rebases here, which Git only does once everything is committed. Commit or discard your changes first.";
  }
  const inTheWay = await findInTheWay(git, repository, `HEAD...${there}`);
  if (inTheWay !== undefined) {
    return `${inTheWay} changed on ${from} too. Commit or discard yours first.`;
  }
  if (how === "merge" && !(await git(["diff", "--cached", "--quiet"])).ok) {
    return "Git merges only once nothing is staged. Commit or unstage what is staged first.";
  }
  return undefined;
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
  const fetched = await fetchFrom(git, name, source, { isNeeded: true });
  if (!fetched.ok) {
    return refuse(
      `Nothing was pulled, as ${fetched.stopped ?? `Git could not get ${source} from ${name}`}.`,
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
  const isShared = remote?.isPushed && !(isOwn && remote.name === name);
  const rebase = own > 0 && !isShared ? getRebase(await readSettings(git), branch) : undefined;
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
        ...(rebase
          ? [...rebase, there]
          : own > 0
            ? [
                "merge",
                // Which Git may be told to do with nothing else
                "--ff",
                "-m",
                `Merge branch '${source}' of ${name}${isOwn ? "" : ` into ${branch}`}`,
                there,
              ]
            : ["merge", "--ff-only", there]),
      ],
      { writes: true },
    );
    // What Git answers does not say it, as somebody may have done something else here meanwhile, and
    // a hook that comes after all of it can fail or be stopped
    const readDone = async () => {
      const after = await readCommit(git, `refs/heads/${branch}`);
      if (after === undefined || after === before) return undefined;
      const { ok: isThere } = await git(["merge-base", "--is-ancestor", there, after]);
      if (!isThere) return undefined;
      const made = await readCount(git, after, "--not", there, before);
      // With a commit of somebody else on top there is no way back that would not take that along
      const isLast = made <= (rebase ? own : own > 0 ? 1 : 0);
      return { pulled, ...(isLast && { takeBack: { branch, before, after } }) };
    };
    const unmerged = await git(["diff", "--name-only", "--diff-filter=U", "-z"]);
    const conflicted = listOf(unmerged.output);
    // Somebody in a terminal may be in the middle of another one by now
    const isHalfway = () => readUnderway(gitDirectory, rebase !== undefined) === there;
    const isUnderway = isHalfway();
    if (isUnderway) {
      const how = rebase ? "rebase" : "merge";
      const aborted = await git([how, "--abort"], { writes: true, settles: true });
      if (isHalfway()) {
        return refuse(
          `The pull stopped halfway, and Git could not take that back. ${findUnderway(gitDirectory)}`,
          aborted,
        );
      }
    }
    const done = await readDone();
    if (done) return done;
    if (answer.ok) {
      return refuse(
        `Git pulled, but ${branch} does not have it, as something else was checked out or committed meanwhile. Have a look at what there is.`,
      );
    }
    if (answer.stopped) return refuse(`Nothing was pulled, as ${answer.stopped}.`, answer);
    if (!isUnderway) {
      const where = { there, from: isOwn ? name : source };
      const how = rebase ? "rebase" : own > 0 ? "merge" : undefined;
      const uncommitted = await findUncommitted(git, { state, paths }, where, how);
      if (uncommitted !== undefined) return refuse(`Nothing was pulled, as ${uncommitted}`);
    }
    if (conflicted.length > 0) {
      // What Git says of it is to be done in files that are as they were before by now
      const files = [
        ...conflicted.slice(0, MOST_NAMED),
        ...(conflicted.length > MOST_NAMED ? [`${conflicted.length - MOST_NAMED} more`] : []),
      ];
      const named = files.join(", ").replace(/, ([^,]*)$/, " and $1");
      return refuse(
        `Nothing was pulled, as both sides changed the same lines of ${named}. Run \`git pull ${rebase ? "" : "--no-rebase "}${name} ${source}\` in a terminal, which lets you choose.`,
      );
    }
    return refuse("Nothing was pulled, as Git or one of its hooks did not take it.", answer);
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
  // It has nothing staged any more
  const staged = await readStaged(git, [...(await listStagedApart(git, after))]);
  const back = await git(["reset", "--keep", before], { writes: true });
  // A hook that runs after it can be stopped too
  if (!back.ok && (await readCommit(git)) !== before) {
    return refuse(`What was pulled stays, as ${back.stopped ?? "Git did not take it back"}.`, back);
  }
  const isStaged = staged.size === 0 || (await putStaged(git, staged)).ok;
  return isStaged ? {} : { note: NOT_AS_STAGED };
}
