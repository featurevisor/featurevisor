import * as fs from "node:fs";
import * as path from "node:path";

import type { EntityType } from "@featurevisor/types";
import type { RepositoryState, UncommittedFile } from "@featurevisor/catalog";
import type { CustomParser } from "@featurevisor/parsers";

import { CONFIG_MODULE_NAME, getProjectConfigForSet, type ProjectConfig } from "../config";
import { FilesystemAdapter } from "../datasource/filesystemAdapter";
import { isScenarioSpec, testSpecKeyFromStorageKey } from "../datasource/testSpecs";
import { describeHints, describeRenameHints } from "../diff/hints";
import { hashText } from "../instructions/hash";
import { placeOf } from "../instructions/place";
import { unifiedDiff } from "../rewrite/diff";
import { directoriesOf } from "../rewrite/files";
import type { Git, GitAnswer } from "./git";
import { readLog } from "./outcome";
import { readRemotes } from "./remote";
import { listOf, type Staged } from "./staged";

/** What the repository has, along with what it takes to commit it */
export interface Repository {
  state: RepositoryState;
  /** Where Git keeps what it knows of it */
  gitDirectory: string;
  /** By file of the state, all the paths that a commit of it is about, as Git is given them */
  paths: Map<string, string[]>;
  /** By file of the state, what the last commit has and what there is now, from the project's root */
  versions: Map<string, { before?: Version; after?: Version }>;
  /** What was staged of each path that is not as the last commit has it */
  staged: Staged;
}

export interface Version {
  file: string;
  text: string;
  isExecutable: boolean;
}

/** A path that Git says is not as the last commit has it, from the root of the repository */
interface Changed {
  file: string;
  /** What the last commit has there */
  blob?: string;
  isExecutable?: boolean;
  /** What Git has staged there, whether that is what the last commit has or not */
  staged?: string;
  isStagedApart?: boolean;
  /** A link or another repository, there or in the last commit, which is no definition */
  isOther?: boolean;
  /** It can be run by now, or cannot any more */
  isModeChanged?: boolean;
  isConflicted?: boolean;
}

/** For Git, a path from the root of the repository with nothing in it that stands for others */
export const literal = (file: string) => `:(top,literal)${file}`;

/** Why Git could not tell what was asked of it, which is never the same as that there is nothing */
export const unreadable = (what: string, { said, stopped }: GitAnswer) =>
  new Error(`Git could not read ${what}${stopped ? `, as ${stopped}` : ""}. ${said}`.trim());

const EXECUTABLE = "100755";
/** What Git says of the kind of a file that is not there, or that it knows nothing of */
const isNone = (mode: string) => /^0+$/.test(mode);

/** The status of some of the project, as `git status --porcelain=v2 -z` prints it */
function parseStatus(output: string) {
  let branch: string | undefined;
  let head: string | undefined;
  const changed = new Map<string, Changed>();
  const add = (file: string, more: Omit<Changed, "file">) =>
    changed.set(file, { ...changed.get(file), ...more, file });
  for (const record of output.split("\0")) {
    if (record.startsWith("# branch.head ")) {
      const name = record.slice("# branch.head ".length);
      if (name !== "(detached)") branch = name;
    } else if (record.startsWith("# branch.oid ")) {
      const commit = record.slice("# branch.oid ".length);
      if (commit !== "(initial)") head = commit;
    } else if (record[0] === "?") {
      const file = record.slice(2);
      // That it is gone is staged, and it is there again
      add(file, { ...(changed.has(file) && { isStagedApart: true }) });
    } else if (record[0] === "1" || record[0] === "u") {
      // What says something of the file stands before it, and only the file may have spaces
      const isConflicted = record[0] === "u";
      const fields = record.split(" ");
      if (isConflicted) {
        const [, , , , , , , , blob, , ...file] = fields;
        add(file.join(" "), { ...(!isNone(blob) && { blob }), isConflicted });
        continue;
      }
      const [, [ofIndex, ofFile], , ...rest] = fields;
      const [atCommit, inIndex, onDisk, blob, stagedBlob, ...file] = rest;
      const modes = [atCommit, inIndex, onDisk].filter((mode) => !isNone(mode));
      add(file.join(" "), {
        ...(!isNone(blob) && { blob }),
        ...(!isNone(inIndex) && { staged: `${inIndex} ${stagedBlob}` }),
        ...(ofIndex !== "." && ofFile !== "." && { isStagedApart: true }),
        ...(atCommit === EXECUTABLE && { isExecutable: true }),
        ...(modes.some((mode) => !mode.startsWith("100")) && { isOther: true }),
        ...(new Set(modes).size > 1 && { isModeChanged: true }),
      });
    }
  }
  return { branch, head, changed };
}

/**
 * What Git has by these names, all of it asked for at once. It is all there or it throws, as a file
 * whose last version is not known must not be taken for a new one.
 */
export async function readBlobs(git: Git, blobs: string[]): Promise<Map<string, string>> {
  const texts = new Map<string, string>();
  if (blobs.length === 0) return texts;
  const answer = await git(["cat-file", "--batch"], { input: `${blobs.join("\n")}\n` });
  const { output } = answer;
  let at = 0;
  for (const blob of blobs) {
    const end = output.indexOf(10, at);
    const [name, type, size] = output.subarray(at, Math.max(at, end)).toString().split(" ");
    const until = end + 1 + Number(size);
    if (name !== blob || type !== "blob" || output[until] !== 10) break;
    texts.set(blob, output.subarray(end + 1, until).toString("utf8"));
    at = until + 1;
  }
  if (!answer.ok || texts.size < new Set(blobs).size || at !== output.length) {
    throw unreadable("what the last commit has", answer);
  }
  return texts;
}

/** What a file is now, with nothing where it is gone, or false where it is not a file */
async function readFile(file: string): Promise<Omit<Version, "file"> | undefined | false> {
  try {
    const status = await fs.promises.lstat(file);
    if (!status.isFile()) return false;
    const text = await fs.promises.readFile(file, "utf8");
    return { text, isExecutable: (status.mode & 0o100) !== 0 };
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    return code === "ENOENT" || code === "ENOTDIR" ? undefined : false;
  }
}

/** Says which definition a file is, by the directory that it is in */
export function createIdentify(config: ProjectConfig) {
  const extension = `.${(config.parser as CustomParser).extension}`;
  const bySet = new Map<string | undefined, Array<[EntityType, string]>>();
  const directoriesIn = (set: string | undefined) => {
    const known = bySet.get(set);
    if (known) return known;
    const own = set === undefined ? config : getProjectConfigForSet(config, set);
    const directories = directoriesOf(own).sort(([, one], [, other]) => other.length - one.length);
    bySet.set(set, directories);
    return directories;
  };
  return (file: string) => {
    if (!file.endsWith(extension)) return undefined;
    const set = config.sets
      ? path.relative(config.setsDirectoryPath, file).split(path.sep)[0]
      : undefined;
    if (set === "..") return undefined;
    const [kind, directory] =
      directoriesIn(set).find(([, each]) => file.startsWith(each + path.sep)) ?? [];
    if (!kind || !directory) return undefined;
    const key = path
      .relative(directory, file)
      .slice(0, -extension.length)
      .split(path.sep)
      .join(config.namespaceCharacter);
    return { kind, key: kind === "test" ? testSpecKeyFromStorageKey(key) : key, set };
  };
}

/** What Git is in the middle of, by the file it keeps for as long as it is */
const UNDERWAY: Array<[string, string]> = [
  ["MERGE_HEAD", "A merge is not finished yet. Commit or abort it with Git first."],
  ["rebase-merge", "A rebase is not finished yet. Continue or abort it with Git first."],
  ["rebase-apply", "A rebase is not finished yet. Continue or abort it with Git first."],
  ["CHERRY_PICK_HEAD", "A cherry-pick is not finished yet. Continue or abort it with Git first."],
  ["REVERT_HEAD", "A revert is not finished yet. Continue or abort it with Git first."],
];

/** Why nothing else can be done until something is over that Git is in the middle of */
export const findUnderway = (gitDirectory: string) =>
  UNDERWAY.find(([name]) => fs.existsSync(path.join(gitDirectory, name)))?.[1];

/** What a merge or a rebase that is not finished goes on to, by its commit */
export function readUnderway(gitDirectory: string, isRebase: boolean): string | undefined {
  for (const name of isRebase ? ["rebase-merge/onto", "rebase-apply/onto"] : ["MERGE_HEAD"]) {
    try {
      return fs.readFileSync(path.join(gitDirectory, name), "utf8").trim();
    } catch {
      // It is not that
    }
  }
  return undefined;
}

/** When a remote last answered what it has, which Git keeps the answer of. It is empty without one. */
function readAskedAt(gitDirectory: string): string | undefined {
  const answer = fs.statSync(path.join(gitDirectory, "FETCH_HEAD"), { throwIfNoEntry: false });
  return answer?.size ? answer.mtime.toISOString() : undefined;
}

/**
 * The first file that is not committed and that a range of commits changes as well, which is what
 * has Git do nothing at all
 */
export async function findInTheWay(
  git: Git,
  { state, paths }: Pick<Repository, "state" | "paths">,
  range: string,
): Promise<string | undefined> {
  const { output } = await git(["diff", "--name-only", "--no-renames", "-z", range]);
  const theirs = new Set(output.toString("utf8").split("\0"));
  return state.files.find(({ file }) => paths.get(file)!.some((each) => theirs.has(each)))?.file;
}

/** Windows line endings are how a file is checked out, and no change of it */
export const unixLines = (text: string) => text.replace(/\r\n/g, "\n");

/** Each line of a text that says something, and how often, along with how long they all are */
function countLines(text: string) {
  const lines = new Map<string, number>();
  let length = 0;
  for (const each of text.split("\n")) {
    const line = each.trim();
    if (line === "") continue;
    lines.set(line, (lines.get(line) ?? 0) + 1);
    length += line.length;
  }
  return { lines, length };
}

type Lines = ReturnType<typeof countLines>;

/**
 * Less than this in common and they are two files. Both go along with whatever is done with one that
 * was renamed, and any two attributes are alike in some of what they say.
 */
const RENAMED_FROM = 0.8;

/** How much of the longer one of two texts the other has as well, or 0 where that is too little */
function getLikeness(one: Lines, other: Lines) {
  const longest = Math.max(one.length, other.length);
  const least = longest * RENAMED_FROM;
  let shared = one.length;
  if (Math.min(shared, other.length) < least || longest === 0) return 0;
  for (const [line, count] of one.lines) {
    shared -= Math.max(0, count - (other.lines.get(line) ?? 0)) * line.length;
    if (shared < least) return 0;
  }
  return shared / longest;
}

interface Found extends Changed {
  definition?: UncommittedFile["definition"];
  before?: string;
  after?: Omit<Version, "file">;
}

/**
 * Those that are gone and are there again under another name, by the new one. They are more like each
 * other than either is like any other one, as one of several would only be a guess.
 */
function findRenames(found: Found[]): Map<Found, Found> {
  const list = (some: Found[], textOf: (each: Found) => string) =>
    some.map((each) => ({
      each,
      of: `${each.definition!.kind} ${each.definition!.set ?? ""}`,
      lines: countLines(textOf(each)),
      most: 0,
      like: undefined as Found | undefined,
    }));
  const gone = list(
    found.filter(({ after, definition }) => !after && definition),
    ({ before }) => before!,
  );
  const come = list(
    found.filter(({ before, definition }) => before === undefined && definition),
    ({ after }) => after!.text,
  );
  type Listed = (typeof gone)[number];
  const note = (one: Listed, other: Listed, likeness: number) => {
    if (likeness < one.most) return;
    one.like = likeness === one.most ? undefined : other.each;
    one.most = likeness;
  };
  for (const next of come) {
    for (const previous of gone) {
      if (previous.of !== next.of) continue;
      const likeness = getLikeness(previous.lines, next.lines);
      if (likeness === 0) continue;
      note(next, previous, likeness);
      note(previous, next, likeness);
    }
  }
  const byGone = new Map(gone.map((previous) => [previous.each, previous.like]));
  return new Map(
    come.flatMap(({ each, like }) => (like && byGone.get(like) === each ? [[each, like]] : [])),
  );
}

/** Where the project keeps its definitions */
export const getDefinitionDirectories = (config: ProjectConfig): string[] =>
  config.sets
    ? [config.setsDirectoryPath]
    : directoriesOf(config).map(([, directory]) => directory);

/**
 * What the last commit says, where it can be taken back: no remote has it, and it goes on from one
 * other. More than one are merged by it, and without any there would be nothing to go back to. One
 * that changed more than the project is left alone, as nobody would see here what comes back of it.
 */
async function readLast(git: Git, prefix: string): Promise<string | undefined> {
  const { output } = await readLog(
    git,
    ...["-1", "-z", "--name-only", "--no-renames", "--format=%P%n%s"],
    ...["HEAD", "--not", "--remotes"],
  );
  const [about, ...files] = listOf(output);
  const [parents, message] = (about ?? "").split("\n");
  const isOwn = files.every((file) => file.trimStart().startsWith(prefix));
  return /^\S+$/.test(parents) && isOwn ? message : undefined;
}

/** Other requests have their turn after each few files */
const FILES_AT_ONCE = 20;

/**
 * What of the project is not committed. Nothing where the project is in no repository, or keeps its
 * definitions somewhere else than in files. Where Git cannot tell, it throws.
 */
export async function readRepository(
  git: Git,
  rootDirectoryPath: string,
  config: ProjectConfig,
): Promise<Repository | undefined> {
  if (config.adapter !== FilesystemAdapter) return undefined;
  const located = await git([
    "rev-parse",
    "--show-toplevel",
    "--show-prefix",
    "--absolute-git-dir",
  ]);
  if (!located.ok) {
    // Without Git there is nothing said, and none of its repositories
    if (!located.said || /not a git repository/i.test(located.said)) return undefined;
    throw unreadable("the repository", located);
  }
  const [, prefix, gitDirectory] = located.output.toString("utf8").split("\n");

  // Paths go through the project's own as Git has it, as that may lead there by a symbolic link
  const toRepository = (file: string) =>
    path.posix.join(prefix, path.relative(rootDirectoryPath, file).split(path.sep).join("/"));
  const toProject = (file: string) => path.posix.relative(prefix, file);
  const toDisk = (file: string) => path.join(rootDirectoryPath, ...toProject(file).split("/"));

  const directories = getDefinitionDirectories(config);
  const configFile = path.join(rootDirectoryPath, CONFIG_MODULE_NAME);
  const own = [...directories, configFile]
    .map(toRepository)
    .filter((file) => !/^\.\.(\/|$)/.test(file));
  const made = [
    config.datafilesDirectoryPath,
    config.catalogDirectoryPath,
    config.stateDirectoryPath,
  ].map(toRepository);
  const status = (untracked: "all" | "normal", paths: string[]) =>
    git([
      "status",
      "--porcelain=v2",
      "--branch",
      "--no-ahead-behind",
      "-z",
      "--no-renames",
      `--untracked-files=${untracked}`,
      "--",
      ...paths.map(literal),
    ]);
  const [ofDefinitions, ofProject] = await Promise.all([
    status("all", own),
    status("normal", [prefix]),
  ]);
  for (const status of [ofDefinitions, ofProject]) {
    if (!status.ok) throw unreadable("what is not committed", status);
  }
  const { branch, head, changed } = parseStatus(ofDefinitions.output.toString("utf8"));

  const identify = createIdentify(config);
  const isWithin = (file: string, directory: string) => `${file}/`.startsWith(`${directory}/`);
  const others = [...parseStatus(ofProject.output.toString("utf8")).changed.keys()]
    // Those of definitions are known better by now
    .filter(
      (file) =>
        ![...own, ...made].some(
          (each) => isWithin(file, each) || isWithin(each, file.replace(/\/$/, "")),
        ),
    )
    .map(toProject);

  const [blobs, remotes, last] = await Promise.all([
    readBlobs(git, [...new Set([...changed.values()].flatMap(({ blob }) => blob ?? []))]),
    readRemotes(git, branch, head),
    branch === undefined || head === undefined ? undefined : readLast(git, prefix),
  ]);
  const askedAt = readAskedAt(gitDirectory);
  const found: Found[] = [];
  const stagedApart: string[] = [];
  for (const each of changed.values()) {
    const file = toDisk(each.file);
    const definition = identify(file);
    const isOwn = !each.isOther && (definition || file === configFile);
    const after = isOwn && (await readFile(file));
    if (after === false) {
      others.push(toProject(each.file));
      continue;
    }
    const before = each.blob === undefined ? undefined : blobs.get(each.blob);
    const isSame =
      before !== undefined && after
        ? unixLines(before) === unixLines(after.text)
        : before === undefined && !after;
    if (!isSame) found.push({ ...each, definition, before, after });
    else if (each.isStagedApart) stagedApart.push(toProject(each.file));
    // Nothing here can say more of it than that
    else if (each.isModeChanged) others.push(toProject(each.file));
  }

  const parse = (text: string | undefined, file: string): unknown => {
    if (text === undefined) return undefined;
    try {
      return (config.parser as CustomParser).parse(text, toDisk(file));
    } catch {
      return undefined;
    }
  };

  const renames = findRenames(found);
  const renamed = new Set(renames.values());
  const paths: Repository["paths"] = new Map();
  const versions: Repository["versions"] = new Map();
  const files: UncommittedFile[] = [];
  for (const each of found) {
    if (renamed.has(each)) continue;
    if (files.length % FILES_AT_ONCE === 0) await new Promise((resolve) => setImmediate(resolve));
    const previous = renames.get(each);
    const { definition } = each;
    const after = each.after?.text;
    const { before, isExecutable = false } = previous ?? each;
    const from = previous?.file ?? each.file;
    const was = definition && parse(before, from);
    const is = definition && parse(after, each.file);
    const [file, fromFile] = [toProject(each.file), toProject(from)];
    paths.set(file, previous ? [previous.file, each.file] : [each.file]);
    versions.set(file, {
      ...(before !== undefined && { before: { file: fromFile, text: before, isExecutable } }),
      ...(each.after && { after: { ...each.after, file } }),
    });
    files.push({
      file,
      change: previous
        ? "rename"
        : before === undefined
          ? "create"
          : after === undefined
            ? "delete"
            : "update",
      ...(previous && { from: fromFile, previousKey: previous.definition!.key }),
      ...(definition && {
        definition: {
          ...definition,
          kind:
            definition.kind === "test" && isScenarioSpec(is ?? was) ? "scenario" : definition.kind,
        },
      }),
      hash: hashText(
        JSON.stringify([
          ...(previous ? [previous.file, previous.blob, previous.staged] : []),
          each.blob,
          each.staged,
          each.after ? [hashText(each.after.text), each.after.isExecutable] : null,
        ]),
      ),
      ...((each.isStagedApart || previous?.isStagedApart) && { isStagedApart: true }),
      diff:
        before !== undefined && after !== undefined && unixLines(before) === unixLines(after)
          ? ""
          : unifiedDiff(
              before === undefined ? "/dev/null" : `a/${fromFile}`,
              after === undefined ? "/dev/null" : `b/${file}`,
              unixLines(before ?? ""),
              unixLines(after ?? ""),
              definition && placeOf,
            ),
      hints: definition
        ? [
            ...(previous ? describeRenameHints(definition.kind) : []),
            ...describeHints(definition.kind, was, is, config.defaultBucketBy),
          ]
        : [],
    });
  }

  const conflicted = found.filter(({ isConflicted }) => isConflicted);
  const blocked =
    conflicted.length > 0
      ? `Git has conflicts in ${conflicted.map(({ file }) => toProject(file)).join(" and ")}. Settle them first.`
      : findUnderway(gitDirectory);
  return {
    state: {
      ...(branch !== undefined && { branch }),
      ...(head !== undefined && { head }),
      ...(last !== undefined && blocked === undefined && { last }),
      ...remotes,
      ...(askedAt !== undefined && { askedAt }),
      ...(blocked !== undefined && { blocked }),
      files,
      others,
      stagedApart,
    },
    gitDirectory,
    paths,
    versions,
    staged: new Map([...changed.values()].map(({ file, staged }) => [file, staged])),
  };
}
