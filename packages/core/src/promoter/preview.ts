import { execFile, spawn } from "node:child_process";
import * as path from "node:path";

import type { CustomParser } from "@featurevisor/parsers";

import type { ProjectConfig } from "../config";
import type { Datasource } from "../datasource";
import { expandConditionExpressions } from "../datasource/expressions";
import {
  CONDITION_KINDS,
  simplestConditions,
  withConfiguredConditions,
  type ConditionKind,
} from "../rewrite/conditions";

import { planEntityPromotion } from ".";

/** Definitions a promotion is previewed for. Each set has tests of its own. */
const PREVIEWED_TYPES = [
  "attribute",
  "segment",
  "schema",
  "target",
  "feature",
  "variable",
] as const;
export type PreviewedType = (typeof PREVIEWED_TYPES)[number];

/** Commits of one definition in one set that are read, newest first, before giving up */
const REVISION_LIMIT = 100;

/** One place in a definition that a promotion would change in the set it goes to */
export interface PromotionChange {
  /** Names on the way there, such as `["rules", "everyone", "percentage"]`, none for all of it */
  path: string[];
  /** What the set it goes to has there, left out when it has nothing */
  current?: unknown;
  /** What it would have */
  next?: unknown;
  /** The same entries in another order, which `current` and `next` name */
  order?: boolean;
  /**
   * Whether the set it goes to changed this itself, which the promotion would undo. It is false
   * for a change on its way there, and left out when Git's history does not tell which it is.
   */
  undoes?: boolean;
}

/** What a promotion from one set to the next would change in one definition */
export interface EntityPromotion {
  from: string;
  to: string;
  changes: PromotionChange[];
}

export interface PreviewPromotionsOptions {
  rootDirectoryPath: string;
  projectConfig: ProjectConfig;
  /** The project's sets in the order a change moves through them */
  sets: Array<{ set: string; datasource: Datasource }>;
  /** Commits that changed a definition in a set */
  getRevisions: (set: string, type: PreviewedType, key: string) => Array<{ commit: string }>;
  /** Definitions read from commits, which never change, to keep from one preview to the next */
  cache?: PromotionPreviewCache;
}

/** By commit and path: a file's text until something reads it, and what it says after that */
export type PromotionPreviewCache = Map<string, { text?: string; definition?: Definition | null }>;

type Definition = Record<string, unknown>;

const isObject = (value: unknown): value is Definition =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** The same text for the same value, in whatever order its properties are written */
function toText(value: unknown): string {
  return (
    JSON.stringify(value, (_key, item) =>
      isObject(item)
        ? Object.fromEntries(
            Object.entries(item).sort(([left], [right]) => (left < right ? -1 : 1)),
          )
        : item,
    ) ?? ""
  );
}

/**
 * With its conditions in their simplest form, which a promotion may write them in, so the same
 * condition written another way is no change
 */
function withSimplestConditions(type: PreviewedType, definition: Definition): Definition {
  if (!CONDITION_KINDS.includes(type)) return definition;
  return withConfiguredConditions(type as ConditionKind, definition, {
    simplify: true,
    keep: (conditions) =>
      typeof conditions === "string" ||
      toText(conditions) === toText(simplestConditions(conditions)),
  });
}

/** What names an entry of a list, such as a rule by its key and a variation by its value */
function getEntryName(item: unknown) {
  if (!isObject(item)) return undefined;
  const name = item.key ?? item.value;
  return typeof name === "string" || typeof name === "number" ? String(name) : undefined;
}

/** The names of a list's entries, when each has one of its own */
function getNames(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const names = value.map(getEntryName);
  return names.includes(undefined) || new Set(names).size !== names.length
    ? undefined
    : (names as string[]);
}

function getPart(value: unknown, name: string): unknown {
  if (Array.isArray(value)) return value.find((item) => getEntryName(item) === name);
  return isObject(value) && Object.prototype.hasOwnProperty.call(value, name)
    ? value[name]
    : undefined;
}

/** Read as one statement, so a change in them is a change of the whole of them */
const WHOLE = new Set(["conditions", "description", "bucketBy", "mutate"]);

/** A change, and how to read what an earlier version of the definition said in the same place */
interface Located {
  change: PromotionChange;
  read: (definition: Definition | undefined) => unknown;
}

/** Where a definition would change, as deep as its parts have names */
function getChanges(current: Definition, next: Definition): Located[] {
  const located: Located[] = [];
  const visit = (before: unknown, after: unknown, at: string[]) => {
    if (toText(before) === toText(after)) return;
    const read = (definition: Definition | undefined) =>
      at.reduce<unknown>((value, name) => getPart(value, name), definition);
    const names = [before, after].map((value) =>
      isObject(value) ? Object.keys(value) : getNames(value),
    );
    if (WHOLE.has(at[at.length - 1]) || !names[0] || !names[1]) {
      located.push({ change: { path: at, current: before, next: after }, read });
      return;
    }
    const [had, has] = names as [string[], string[]];
    for (const name of new Set([...had, ...has])) {
      visit(getPart(before, name), getPart(after, name), [...at, name]);
    }
    if (!Array.isArray(before) || !Array.isArray(after)) return;
    // The first rule that matches decides, so the order of those both have matters by itself
    const shared = had.filter((name) => has.includes(name));
    const order = has.filter((name) => had.includes(name));
    if (toText(shared) !== toText(order)) {
      located.push({
        change: { path: at, current: shared, next: order, order: true },
        read: (definition) => getNames(read(definition))?.filter((name) => shared.includes(name)),
      });
    }
  };
  visit(current, next, []);
  return located;
}

/** A definition as a commit left it, or as it is now, newest first */
interface Revision {
  /** Higher the later it was committed, and the same for what one commit changed at once */
  at: number;
  /** Undefined where the set was without it, and null for a file nothing can read */
  read: () => Definition | undefined | null;
}

interface History {
  revisions: Revision[];
  /** Whether nothing before them is missing */
  complete: boolean;
}

/** When a set came to say what it says now: the first of the revisions that agree with it */
function getChangedAt({ revisions }: History, read: Located["read"]) {
  let now: string | undefined;
  let changedAt = Infinity;
  for (const revision of revisions) {
    const definition = revision.read();
    if (definition === null) continue;
    const text = toText(read(definition));
    if (now !== undefined && text !== now) break;
    now = text;
    changedAt = revision.at;
  }
  return changedAt;
}

/** When a set first had the definition, whatever it said */
function getStartedAt({ revisions }: History) {
  let startedAt = Infinity;
  for (const revision of revisions) if (revision.read()) startedAt = revision.at;
  return startedAt;
}

/** Whether a set says, or ever said, something that passes a test */
function hasSaid(
  { revisions }: History,
  read: Located["read"],
  matches: (value: unknown) => boolean,
) {
  return revisions.some((revision) => {
    const definition = revision.read();
    return definition !== null && matches(read(definition));
  });
}

const isValue = (value: unknown) => {
  const text = toText(value);
  return (other: unknown) => toText(other) === text;
};

/**
 * Whether a set changed something itself, rather than waiting for a change from an earlier set.
 * What it says came from an earlier set if one ever said the same, unless it has since moved on
 * from what the promotion would bring, as when a change is rolled back in production alone. A
 * rollout behind the one before it is on its way too, unless it was further along before.
 */
function isOwnChange(
  { change, read }: Located,
  source: History,
  earlier: History[],
  destination: History,
): boolean | undefined {
  const isLater = () => getChangedAt(destination, read) > getChangedAt(source, read);
  const { path, current, next } = change;
  if (
    path[0] === "rules" &&
    path[path.length - 1] === "percentage" &&
    Number(next) > Number(current)
  ) {
    return hasSaid(destination, read, (value) => Number(value) > Number(current)) && isLater();
  }
  if (change.current === undefined) {
    // Nothing there yet is something new, and nothing there any more was taken away
    return hasSaid(destination, read, (value) => value !== undefined) && isLater();
  }
  const isCurrent = isValue(change.current);
  if (earlier.some((history) => hasSaid(history, read, isCurrent))) {
    return hasSaid(destination, read, isValue(change.next)) && isLater();
  }
  if (!destination.complete || !earlier.every((history) => history.complete)) return undefined;
  // Both may have come with a difference, as when a project moves to Git in one commit
  const [changedAt, startedAt] = [getChangedAt(destination, read), getStartedAt(source)];
  return changedAt === startedAt ? undefined : changedAt > startedAt;
}

/** Each name's content through one Git process, leaving out what is not there */
function readBlobs(cwd: string, names: string[]): Promise<Map<string, string>> {
  return new Promise((resolve) => {
    const contents = new Map<string, string>();
    if (names.length === 0) {
      resolve(contents);
      return;
    }
    const chunks: Buffer[] = [];
    const child = spawn("git", ["cat-file", "--batch"], {
      cwd,
      stdio: ["pipe", "pipe", "ignore"],
    });
    const finish = () => {
      const output = Buffer.concat(chunks);
      let offset = 0;
      for (const name of names) {
        const end = output.indexOf(10, offset);
        if (end === -1) break;
        const header = /^[0-9a-f]{40,64} (\w+) (\d+)$/.exec(output.toString("utf8", offset, end));
        offset = end + 1;
        // "missing", such as in the commit that removed it, which has no content after it
        if (!header) continue;
        const size = Number(header[2]);
        if (header[1] === "blob")
          contents.set(name, output.toString("utf8", offset, offset + size));
        offset += size + 1;
      }
      resolve(contents);
    };
    child.on("error", () => resolve(contents));
    child.on("close", finish);
    child.stdin.on("error", () => undefined);
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stdin.end(names.join("\n") + "\n");
  });
}

/**
 * Every commit that changed something below a directory, with a number that is higher the later
 * it is. Dates do not tell, as rebasing keeps them and a script commits many in one second.
 */
function readCommitOrder(cwd: string, directory: string): Promise<Map<string, number>> {
  return new Promise((resolve) => {
    execFile(
      "git",
      [
        ...["log", "--no-show-signature", "--date-order", "--full-history", "--no-merges"],
        ...["--pretty=%h", "--", directory],
      ],
      { cwd, maxBuffer: Infinity },
      (error, stdout) => {
        const commits = error ? [] : stdout.split("\n").filter(Boolean);
        resolve(new Map(commits.map((commit, index) => [commit, commits.length - index])));
      },
    );
  });
}

/** Whether Git has every commit, which a CI checkout of the last one only does not */
function hasWholeHistory(cwd: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile("git", ["rev-parse", "--is-shallow-repository"], { cwd }, (error, stdout) =>
      resolve(!error && stdout.trim() === "false"),
    );
  });
}

/** Flows that lead forward through the sets, or from each to the next where none are configured */
export function getForwardFlows(
  { promotionFlows }: Pick<ProjectConfig, "promotionFlows">,
  sets: string[],
) {
  const flows = promotionFlows || sets.slice(1).map((to, index) => ({ from: sets[index], to }));
  return flows.filter(({ from, to }, index) => {
    const [start, end] = [sets.indexOf(from), sets.indexOf(to)];
    return (
      start !== -1 &&
      start < end &&
      flows.findIndex((flow) => flow.from === from && flow.to === to) === index
    );
  });
}

function readDefinition(datasource: Datasource, type: PreviewedType, key: string) {
  switch (type) {
    case "attribute":
      return datasource.readAttribute(key);
    case "segment":
      return datasource.readSegment(key);
    case "schema":
      return datasource.readSchema(key);
    case "target":
      return datasource.readTarget(key);
    case "feature":
      return datasource.readFeature(key);
    default:
      return datasource.readVariable(key);
  }
}

function listDefinitions(datasource: Datasource, type: PreviewedType) {
  switch (type) {
    case "attribute":
      return datasource.listAttributes();
    case "segment":
      return datasource.listSegments();
    case "schema":
      return datasource.listSchemas();
    case "target":
      return datasource.listTargets();
    case "feature":
      return datasource.listFeatures();
    default:
      return datasource.listVariables();
  }
}

/**
 * What promoting everything from each set to the next would change, by definition as `type:key`,
 * and whether each change is on its way or would undo one made in the set it goes to. It merges as
 * `featurevisor promote` does, so what is not promotable stays out, and writes nothing.
 */
export async function previewPromotions(
  options: PreviewPromotionsOptions,
): Promise<Record<string, EntityPromotion[]>> {
  const { rootDirectoryPath, projectConfig, sets, getRevisions, cache = new Map() } = options;
  const names = sets.map(({ set }) => set);
  const flows = getForwardFlows(projectConfig, names);
  const parser = projectConfig.parser as CustomParser;
  const idOf = (set: string, type: PreviewedType, key: string) => `${set}\0${type}\0${key}`;

  const definitions = new Map<string, Definition>();
  const keys = new Map<PreviewedType, Set<string>>();
  for (const type of PREVIEWED_TYPES) {
    const all = new Set<string>();
    for (const { set, datasource } of sets) {
      for (const key of await listDefinitions(datasource, type)) {
        all.add(key);
        const definition = await readDefinition(datasource, type, key);
        definitions.set(
          idOf(set, type, key),
          withSimplestConditions(type, definition as unknown as Definition),
        );
      }
    }
    keys.set(type, all);
  }

  const pending: Array<{
    type: PreviewedType;
    key: string;
    from: string;
    to: string;
    located: Located[];
  }> = [];
  for (const [type, all] of keys) {
    for (const key of [...all].sort()) {
      for (const { from, to } of flows) {
        const source = definitions.get(idOf(from, type, key));
        // What a set is without is left alone in the next one, as a promotion removes nothing
        if (!source) continue;
        const current = definitions.get(idOf(to, type, key));
        const plan = planEntityPromotion(type, key, source, current, "source");
        const located = current
          ? getChanges(plan.destination as Definition, plan.merged as Definition)
          : [
              {
                change: { path: [], next: plan.merged },
                // Only whether it is there, as edits to it are not what brought it there
                read: (definition: Definition | undefined) => (definition ? true : undefined),
              },
            ];
        if (located.length > 0) pending.push({ type, key, from, to, located });
      }
    }
  }
  if (pending.length === 0) return {};

  // One Git process for every commit of every definition that needs its history
  const histories = new Map<string, { type: PreviewedType; key: string; set: string }>();
  for (const { type, key, to } of pending) {
    for (const set of names.slice(0, names.indexOf(to) + 1)) {
      histories.set(idOf(set, type, key), { type, key, set });
    }
  }
  const datasources = new Map(sets.map(({ set, datasource }) => [set, datasource]));
  const getFile = ({ type, key, set }: { type: PreviewedType; key: string; set: string }) => {
    const file = datasources.get(set)!.getEntitySourcePath(type, key);
    // Git answers a line for each line it is asked
    return file && !/[\r\n]/.test(file)
      ? path.relative(rootDirectoryPath, file).split(path.sep).join("/")
      : undefined;
  };
  const [isWhole, order] = await Promise.all([
    hasWholeHistory(rootDirectoryPath),
    readCommitOrder(rootDirectoryPath, projectConfig.setsDirectoryPath),
  ]);
  // Newest first
  const commits = new Map(
    [...histories].map(([id, entry]) => {
      const file = getFile(entry);
      const revisions = file ? getRevisions(entry.set, entry.type, entry.key) : [];
      return [
        id,
        revisions
          .map(({ commit }) => ({ at: order.get(commit) ?? 0, blob: `${commit}:./${file}` }))
          .sort((left, right) => right.at - left.at),
      ] as const;
    }),
  );
  const missing = [
    ...new Set(
      [...commits.values()].flatMap((all) => all.slice(0, REVISION_LIMIT).map(({ blob }) => blob)),
    ),
  ].filter((blob) => !cache.has(blob));
  const contents = await readBlobs(rootDirectoryPath, missing);
  for (const blob of missing) cache.set(blob, { text: contents.get(blob) });

  const readRevision = (blob: string, type: PreviewedType, key: string, set: string) => {
    const entry = cache.get(blob)!;
    if (entry.text !== undefined) {
      try {
        const authored = parser.parse(
          entry.text,
          datasources.get(set)!.getEntitySourcePath(type, key),
        ) as Definition;
        entry.definition =
          type === "attribute" || type === "target"
            ? authored
            : withSimplestConditions(
                type,
                expandConditionExpressions(
                  type,
                  key,
                  authored,
                  datasources.get(set)!.getExpressionOptions(),
                ),
              );
      } catch {
        // It said nothing anyone could read, so it is no evidence of what the set had
        entry.definition = null;
      }
      delete entry.text;
    }
    return entry.definition;
  };
  const known = new Map<string, History>();
  const getHistory = (set: string, type: PreviewedType, key: string): History => {
    const id = idOf(set, type, key);
    let history = known.get(id);
    if (!history) {
      const all = commits.get(id)!;
      const definition = definitions.get(id);
      history = {
        revisions: [
          // What is there now, which may not be committed
          { at: Infinity, read: () => definition },
          ...all.slice(0, REVISION_LIMIT).map(({ blob, at }) => ({
            at,
            read: () => readRevision(blob, type, key, set),
          })),
        ],
        complete: isWhole && all.length <= REVISION_LIMIT,
      };
      known.set(id, history);
    }
    return history;
  };

  const promotions: Record<string, EntityPromotion[]> = {};
  for (const { type, key, from, to, located } of pending) {
    const source = getHistory(from, type, key);
    const earlier = names.slice(0, names.indexOf(to)).map((set) => getHistory(set, type, key));
    const destination = getHistory(to, type, key);
    const changes = located.map((item) => {
      const undoes = isOwnChange(item, source, earlier, destination);
      return undoes === undefined ? item.change : { ...item.change, undoes };
    });
    (promotions[`${type}:${key}`] = promotions[`${type}:${key}`] || []).push({ from, to, changes });
  }
  return promotions;
}
