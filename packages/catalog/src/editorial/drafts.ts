import type {
  DatafileResult,
  EntityType,
  Instruction,
  InstructionIssue,
  InstructionsResponse,
  LintInstructionResult,
  ReadResult,
  TestInstructionResult,
} from "@featurevisor/types";

import {
  definitionOf,
  execute as executeOnServer,
  idOf,
  refer,
  subjectOf,
  testOf,
  type Definition,
  type Execute,
} from "./client";
import { merge, type Conflict, type Side } from "./merge";
import { mergeLines } from "./mergeLines";
import { createPatch } from "./patch";
import { equal, type Value } from "./values";

/** A definition's file, as it was read */
export interface DefinitionFile {
  value: Value;
  source: string;
  hash: string;
  /** Relative to the project */
  path?: string;
}

/** What the reader changed: a definition's value, beside the file it began from */
export interface Draft {
  base: DefinitionFile;
  value: Value;
  /** The file as typed, when it was */
  text?: FileText;
}

/** A file as text, with the value it was last read as */
interface FileText {
  source: string;
  value: Value;
}

/** What a definition was before a change, and which it was of all that were made */
interface Step extends Draft {
  order: number;
}

export type Problem = InstructionIssue & {
  /** It is in the file as it is, so nothing that was changed here has to do with it */
  isOld?: boolean;
};

/** What the project makes of a draft, as if it were saved */
export interface Check {
  problems: Problem[];
  /** Of other definitions, which need this one as it was, such as a segment that is archived */
  elsewhere: InstructionIssue[];
  /** Expectations of its specs that it would break, which does not keep it from being saved */
  failures: InstructionIssue[];
  /** What it means for users that is easily missed, such as that all of them are bucketed again */
  hints: string[];
  /** The file's change, as Git would show it */
  diff: string;
  /** The file it would leave */
  text?: FileText;
  /** Other drafts that it is only right with, such as of an attribute that a rule goes by */
  needs?: Definition[];
}

export interface Entry {
  definition: Definition;
  file?: DefinitionFile;
  /** Asked for, and there is no such definition */
  missing?: boolean;
  draft?: Draft;
  /** Of this very draft, so it is gone while the next one is looked at */
  check?: Check;
  /** The last check, which stays in view until the next one is here */
  lastCheck?: Check;
  /**
   * Where the file changed as well as the draft, so the reader says which of them it is to be. All
   * of it when the file is gone.
   */
  conflicts?: Conflict[];
  saving?: boolean;
  /** When it was saved last, which the marks on what was changed go by */
  savedAt?: number;
  past: Step[];
  future: Step[];
}

/** What was written of one set, and what puts it back */
interface Saved {
  set?: string;
  paths: string[];
  undo: Instruction[];
}

/** A definition that is to be read, along with others */
interface Asked {
  definition: Definition;
  file: Promise<ReadResult | undefined>;
  /** With nothing where there is none, or with why it could not be asked for */
  done: (file: ReadResult | undefined | Error) => void;
}

const isDrafted = ({ draft }: Entry) => draft !== undefined;

/** Whether they were changed in one step: see `follow` */
const isFollowed = (entry: Entry, other: Entry) =>
  entry.past.some(({ order }) => other.past.some((step) => step.order === order));

/** The same for an issue that is told twice */
function sayIssue(issue: InstructionIssue) {
  const about = definitionOf(issue);
  return [about && idOf(about), issue.path, issue.message].join(" ");
}

/** What keeps it from being saved, which a spec that would fail does not */
const getErrors = ({ errors }: InstructionsResponse) =>
  errors.filter(({ code }) => code !== "tests_failed");

/** The file with what is unsaved in it, which what was only just changed on the page follows into */
export const getText = ({ file, draft, lastCheck }: Entry): FileText | undefined =>
  (draft && (draft.text ?? lastCheck?.text)) ?? file;

/** A text as fields have it, whose lines end in one way whatever its file has */
export const toTyped = (source: string) => source.replace(/\r\n?/g, "\n");

/** What was typed, with its lines ending as those of the file do */
function withBreaksOf(source: string, typed: string) {
  if (typed === toTyped(source)) return source;
  return source.includes("\r\n") ? typed.replace(/\n/g, "\r\n") : typed;
}

/** Something that was done, and how to take it back */
export interface Notice {
  text: string;
  tone?: "danger";
  /** The tests that fail now that it is saved */
  failures?: Array<{ issue: InstructionIssue; set?: string }>;
  /** Of what was done at once, which is said before drafts until one of them is changed again */
  isApart?: boolean;
  undo?: () => Promise<unknown> | void;
}

/** Of `localStorage`, what drafts are kept with */
export type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/**
 * Whether it is about what an override only takes over from the default as it changes another part
 * of it, where the default itself is told to be wrong already
 */
function isTakenOver({ path, message }: InstructionIssue, all: InstructionIssue[]) {
  const [, place] = /\/mutate(\/.*)$/.exec(path || "") || [];
  return (
    place !== undefined &&
    all.some((other) => other.message === message && other.path?.endsWith(`/defaultValue${place}`))
  );
}

/** What a datafile of all there is depends on */
const BUILT: EntityType[] = ["feature", "segment", "attribute", "variable", "schema"];

/** What a change means that is what it was made for: a rule goes before those below it */
export const PLAIN_HINTS = ["rule_added_above"];

/** What becomes of a file as it is changed that nobody asked for, such as of its comments */
const FILE_WARNINGS = ["file_rewritten", "alias_written_out"];

/** How long after the last change it is looked at */
const CHECK_DELAY = 250;
/** Changes of one step that come this close are taken back together */
const STEP_TIME = 1200;
/** Other drafts that are tried one by one with a draft that is wrong by itself, the last ones first */
const MOST_TRIED = 5;
/** Steps kept to go back to */
const MOST_STEPS = 200;

/**
 * Everything the reader changed and has not saved, one draft for a definition. A draft is a value
 * rather than a log: what changed is worked out by comparing it with its file, so that changing
 * something back leaves nothing to save, and a file that changed in the meantime takes the same
 * changes on top.
 */
export function createDrafts(options: {
  execute?: Execute;
  storage?: DraftStorage;
  /** Tells the drafts of one project from another's in the same browser */
  project?: string;
}) {
  const { execute = executeOnServer, storage } = options;
  const storageKey = `featurevisor-catalog:drafts:${options.project || ""}`;
  const entries = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** What is being checked, each with what to check next */
  const checking = new Map<string, Definition | undefined>();
  /** How many pages show each definition, as only those and drafts are kept up to date */
  const watched = new Map<string, number>();
  let lastStep: { id: string; step: string; at: number } | undefined;
  /** How often something in the project changed, which a file that is being read can be older than */
  let refreshes = 0;
  /** How many changes were made, which are taken back in their order whatever they were made to */
  let steps = 0;
  let notice: Notice | undefined;
  /** What was done at once last, which can be taken back for longer than it is said */
  let done: { notice: Notice; at: number } | undefined;
  /** The same list for as long as nothing in it changed, as React asks for it over and over */
  let drafted: Entry[] = [];

  function emit() {
    const next = [...entries.values()].filter(isDrafted);
    if (next.length !== drafted.length || next.some((entry, index) => entry !== drafted[index])) {
      drafted = next;
    }
    listeners.forEach((listener) => listener());
  }

  function put(definition: Definition, change: Partial<Entry>) {
    const id = idOf(definition);
    const entry: Entry = entries.get(id) || { definition, past: [], future: [] };
    entries.set(id, { ...entry, ...change });
    emit();
  }

  function setNotice(next: Notice | undefined) {
    notice = next;
    if (next?.isApart && next.undo) {
      const { undo } = next;
      const kept: Notice = {
        ...next,
        undo() {
          if (done?.notice === kept) done = undefined;
          return undo();
        },
      };
      notice = kept;
      done = { notice: kept, at: steps };
    }
    emit();
  }

  /** Puts a draft in place, or takes it away when it says what the file does */
  function setDraft(definition: Definition, draft: Draft | undefined, change: Partial<Entry> = {}) {
    const changed =
      draft && (!equal(draft.value, draft.base.value) || draft.text) ? draft : undefined;
    put(definition, {
      draft: changed,
      check: undefined,
      ...(changed ? {} : { lastCheck: undefined, conflicts: undefined }),
      ...change,
    });
    keep();
    // With nothing of its own left, those it was looked at with are looked at without it
    const next = changed ? definition : getGroup(definition)[0]?.definition;
    if (next) checkSoon(next);
    // What is wrong with another one may be right with this one as it is now, or the other way
    for (const { definition: other, lastCheck } of drafted) {
      if (idOf(other) === idOf(definition) || other.set !== definition.set || !lastCheck) continue;
      const { problems, elsewhere, needs = [] } = lastCheck;
      if (problems.length + elsewhere.length + needs.length > 0) checkSoon(other);
    }
  }

  function checkSoon(definition: Definition) {
    const id = idOf(getSubject(definition));
    clearTimeout(timers.get(id));
    timers.set(
      id,
      setTimeout(() => void checkNext(id, definition), CHECK_DELAY),
    );
  }

  /**
   * Checks one after another, and of those that came meanwhile only the last. Where they take longer
   * than the pauses in someone's typing, saving would otherwise have to wait for all of them.
   */
  async function checkNext(id: string, definition: Definition): Promise<void> {
    if (checking.has(id)) return void checking.set(id, definition);
    checking.set(id, undefined);
    let next: Definition | undefined;
    try {
      await check(definition);
    } finally {
      next = checking.get(id);
      checking.delete(id);
    }
    if (next) return checkNext(id, next);
  }

  const valueOf = (entry: Entry | undefined) => entry?.draft?.value ?? entry?.file?.value;
  const getSubject = (definition: Definition) =>
    subjectOf(definition, valueOf(entries.get(idOf(definition))));

  /**
   * Drafts that are only right together: of a definition and of its own specs, as what one of them
   * changes is what the other expects
   */
  function getGroup(definition: Definition): Entry[] {
    const id = idOf(getSubject(definition));
    return drafted.filter(
      (entry) => !entry.conflicts && idOf(subjectOf(entry.definition, entry.draft!.value)) === id,
    );
  }

  /** What a definition is now, with or without a draft */
  function getNow({ draft, file }: Entry): Draft {
    return draft || { base: file!, value: file!.value };
  }

  /** What is remembered of a definition when it changes, after which there is nothing to redo */
  function remember(entry: Entry, step?: string, order = ++steps): Partial<Entry> {
    if (notice?.isApart) notice = undefined;
    const id = idOf(entry.definition);
    const now = Date.now();
    const isSame =
      step &&
      entry.past.length > 0 &&
      lastStep?.id === id &&
      lastStep.step === step &&
      now - lastStep.at < STEP_TIME;
    lastStep = step ? { id, step, at: now } : undefined;
    for (const [id, each] of entries) {
      if (each.future.length > 0) entries.set(id, { ...each, future: [] });
    }
    return isSame ? {} : { past: [...entry.past, { ...getNow(entry), order }].slice(-MOST_STEPS) };
  }

  /** Everything on a page: its definitions, and the specs of them that were changed as well */
  function getRelated(definitions: Definition[]) {
    const subjects = definitions.map((definition) => idOf(getSubject(definition)));
    return [...entries.values()].filter(({ definition }) =>
      subjects.includes(idOf(getSubject(definition))),
    );
  }

  /** Whether what is kept is older than what is here, as there is no room or no leave to keep it */
  let isBehind = false;

  function keep() {
    const kept = [...entries.values()]
      .filter(isDrafted)
      .map(({ definition, draft }) => ({ definition, draft }));
    const wasBehind = isBehind;
    try {
      if (kept.length > 0) storage!.setItem(storageKey, JSON.stringify(kept));
      else storage?.removeItem(storageKey);
      isBehind = false;
    } catch {
      isBehind = true;
    }
    if (isBehind !== wasBehind) emit();
  }

  /** Takes up what was left unsaved, by an earlier visit or in another window */
  function restore() {
    if (isBehind) return;
    let kept: Array<{ definition: Definition; draft: Draft }> = [];
    try {
      kept = JSON.parse(storage?.getItem(storageKey) || "[]");
    } catch {
      return;
    }
    const ids = new Set(kept.map(({ definition }) => idOf(definition)));
    for (const [id, entry] of entries) {
      if (entry.draft && !ids.has(id)) {
        put(entry.definition, { draft: undefined, check: undefined, past: [], future: [] });
      }
    }
    for (const { definition, draft } of kept) {
      const entry = entries.get(idOf(definition));
      if (equal(entry?.draft, draft)) continue;
      put(definition, { draft, check: undefined, past: [], future: [] });
      read(definition)
        .then(() => check(definition))
        .catch(() => undefined);
    }
  }

  /** Of one that cannot be read, as while someone is typing in it, only the text is as it is now */
  function toFile(result: ReadResult, before?: DefinitionFile): DefinitionFile {
    return {
      value: (result.value as Value | undefined) || before?.value || {},
      source: result.source || "",
      hash: result.hash,
      path: result.file,
    };
  }

  const readOf = (definition: Definition) =>
    ({ op: "read", ...refer(definition), source: true }) as Instruction;

  /** What is asked for at once is read in one request, as all that a page needs is */
  let asked = new Map<string, Asked>();

  function fetchFile(definition: Definition): Promise<ReadResult | undefined> {
    const id = idOf(definition);
    const same = asked.get(id);
    if (same) return same.file;
    if (asked.size === 0) {
      void Promise.resolve().then(() => {
        const all = [...asked.values()];
        asked = new Map();
        for (const set of new Set(all.map((each) => each.definition.set))) {
          void fetchFiles(all.filter((each) => each.definition.set === set));
        }
      });
    }
    let done!: Asked["done"];
    const file = new Promise<ReadResult | undefined>((resolve, reject) => {
      done = (fetched) => (fetched instanceof Error ? reject(fetched) : resolve(fetched));
    });
    asked.set(id, { definition, file, done });
    return file;
  }

  async function fetchFiles(wanted: Asked[]) {
    try {
      const { set } = wanted[0].definition;
      const instructions = wanted.map(({ definition }) => readOf(definition));
      const { results, errors } = await execute({ set, instructions });
      const [issue] = errors;
      // One that cannot be read for another reason, such as whose file it is, is not gone
      const failed = issue && issue.code !== "not_found" ? new Error(issue.message) : undefined;
      // It goes as far as the first that is not there, and those after it are asked for again
      wanted
        .slice(0, results.length + 1)
        .forEach(({ done }, index) => done((results[index] as ReadResult | undefined) ?? failed));
      const rest = wanted.slice(results.length + 1);
      if (rest.length > 0) await fetchFiles(rest);
    } catch (error) {
      wanted.forEach(({ done }) => done(error as Error));
    }
  }

  /** Reads a definition's file, and puts what was changed on top when it is another one by now */
  async function read(definition: Definition): Promise<void> {
    const id = idOf(definition);
    const before = { file: entries.get(id)?.file, refreshes };
    const result = await fetchFile(definition);
    const entry = entries.get(id);
    // Saved, read again or changed meanwhile, so this may be how it was before that
    const isLate = entry ? entry.file !== before.file : refreshes !== before.refreshes;
    if (isLate && entry?.file?.hash !== result?.hash) return read(definition);
    if (!result) {
      // It may come back, as when branches are switched back and forth. Until then it is asked
      // what is to become of a draft, which has nothing to be saved to.
      const mine = entry?.draft?.value;
      const conflicts = mine && [{ path: [], mine, theirs: undefined }];
      put(definition, { file: undefined, missing: true, conflicts, check: undefined });
      return;
    }
    if (entry?.file?.hash !== result.hash || entry.missing) {
      put(definition, {
        file: toFile(result, entry?.file ?? entry?.draft?.base),
        missing: false,
      });
    }
    rebase(definition);
  }

  /**
   * Puts what the reader changed, and what can be taken back of it, on the file as it is now. What
   * others changed elsewhere in it stays. Where both changed the same, it is asked which it is to
   * be, unless `prefer` says so.
   */
  function rebase(definition: Definition, prefer?: Side) {
    const entry = entries.get(idOf(definition));
    if (!entry?.file) return;
    const { file, draft, conflicts } = entry;
    const isOld = (each: Draft) => each.base.hash !== file.hash;
    let next = draft;
    if (draft && isOld(draft)) {
      const merged = putOnto(draft, file, prefer);
      if (merged.conflicts.length > 0 && !prefer) {
        if (!equal(merged.conflicts, conflicts)) put(definition, { conflicts: merged.conflicts });
        return;
      }
      next = merged.draft;
    }
    // A step back to where the file says something else by now stays as it is, so that it is asked
    // about in its turn rather than written over what others changed. After the reader said which
    // of them it is to be, the way back is to what it was here.
    const onto = (step: Step): Step => {
      if (!isOld(step)) return step;
      const merged = putOnto(step, file, prefer ? "mine" : undefined);
      return merged.conflicts.length > 0 && !prefer ? step : { ...merged.draft, order: step.order };
    };
    const [past, future] = [entry.past.map(onto), entry.future.map(onto)];
    const isSame = [...past, ...future].every((step, index) =>
      index < past.length ? step === entry.past[index] : step === entry.future[index - past.length],
    );
    if (next === draft && !conflicts && isSame) return;
    setDraft(definition, next, { conflicts: undefined, past, future });
  }

  /** A draft as a change of another file than the one it began from */
  function putOnto({ base, value, text }: Draft, file: DefinitionFile, prefer?: Side) {
    if (!text) {
      const { value: merged, conflicts } = merge(base.value, value, file.value, prefer);
      return { draft: { base: file, value: merged as Value }, conflicts };
    }
    // What was typed is a file as a whole, comments and all, so it is merged by its lines. What
    // they say is only known for sure once they are looked at.
    const { text: source, conflicts } = mergeLines(base.source, text.source, file.source, prefer);
    const isFile = source === file.source;
    const read = isFile ? file.value : merge(base.value, text.value, file.value, prefer).value;
    const draft: Draft = { base: file, value: merge(text.value, value, read).value as Value };
    if (!isFile) draft.text = { source, value: read as Value };
    return { draft, conflicts };
  }

  /** What saving a draft asks for */
  function toInstructions(definition: Definition, draft: Draft, ifMatch?: string): Instruction[] {
    const patch = createPatch(draft.text?.value ?? draft.base.value, draft.value);
    const instructions: Record<string, unknown>[] = [];
    if (draft.text) {
      instructions.push({ op: "replace", ...refer(definition), source: draft.text.source });
    }
    if (patch.length > 0) instructions.push({ op: "update", ...refer(definition), patch });
    if (ifMatch && instructions[0]) instructions[0].ifMatch = ifMatch;
    return instructions as unknown as Instruction[];
  }

  /** Looks at a draft as if it were saved, with those that belong to it */
  async function check(definition: Definition): Promise<void> {
    const group = getGroup(definition);
    if (group.length === 0) return;
    const { set } = definition;
    const toChanges = (entries: Entry[]) =>
      entries.flatMap((entry) => toInstructions(entry.definition, entry.draft!));
    // The specs of what is drafted are run anyway, and those of the group are among them
    const subject = getSubject(definition);
    const isWhole = group.some((entry) => idOf(entry.definition) === idOf(subject));
    const tested = (isWhole ? [subject] : group.map((entry) => entry.definition)).flatMap(testOf);
    const lookAt = (needs: Entry[]) =>
      execute({
        dryRun: true,
        set,
        instructions: [
          ...toChanges([...needs, ...group]),
          ...group.map((entry) => readOf(entry.definition)),
          ...tested,
          ...needs.flatMap((entry) => testOf(entry.definition)),
        ],
      });
    const isOld = ({ definition, draft }: Entry) => entries.get(idOf(definition))?.draft !== draft;
    let needs: Entry[] = [];
    let response: InstructionsResponse;
    try {
      response = await lookAt(needs);
      const wrong = new Set(getErrors(response).map(sayIssue));
      const others = drafted.filter(
        (entry) => entry.definition.set === set && !entry.conflicts && !group.includes(entry),
      );
      const followers = others.filter((other) => group.some((entry) => isFollowed(entry, other)));
      if (wrong.size > 0 && followers.length > 0 && !group.some(isOld)) {
        const withThem = await lookAt(followers);
        if (getErrors(withThem).length === 0) [needs, response] = [followers, withThem];
      }
      if (wrong.size > 0 && needs.length === 0 && others.length > 0 && !group.some(isOld)) {
        // It may go by what is unsaved elsewhere. If so, it takes one of them, or else all.
        const together = await lookAt(others);
        const isRight = getErrors(together).length === 0;
        if (!getErrors(together).some((issue) => wrong.has(sayIssue(issue)))) {
          if (isRight) [needs, response] = [others, together];
          for (const other of others.length > 1 ? others.slice(-MOST_TRIED).reverse() : []) {
            if (group.some(isOld)) return;
            const withOne = await lookAt([other]);
            if (getErrors(withOne).length > 0) continue;
            [needs, response] = [[other], withOne];
            break;
          }
        }
      }
    } catch {
      return;
    }
    const errors = markOld(getErrors(response), await askOld(group, getErrors(response)));
    // Something else is there by now, which is looked at in its turn
    if (group.some(isOld)) return;
    if (needs.some(isOld)) return checkSoon(definition);

    const changes = toChanges([...needs, ...group]);
    // While something is wrong with a definition, its specs only say so once more
    const failures =
      errors.length > 0
        ? []
        : response.results
            .slice(changes.length + group.length)
            .flatMap((result) => (result as TestInstructionResult).failures || []);
    for (const [index, entry] of group.entries()) {
      const { definition } = entry;
      const draft = entry.draft!;
      const result = response.results[changes.length + index] as ReadResult | undefined;
      const change = response.changes.find((each) => isAbout(each, definition));
      const checked: Check = {
        ...sortIssues(errors, definition, group),
        // Told once, with the first of them
        failures: index === 0 ? failures : [],
        ...(index === 0 && needs.length > 0 && { needs: needs.map((need) => need.definition) }),
        hints: [
          ...(change?.hints || []).filter(({ code }) => !PLAIN_HINTS.includes(code)),
          ...response.warnings.filter(
            (issue) => FILE_WARNINGS.includes(issue.code) && isAbout(issue, definition),
          ),
          // Its path is right above, wherever this is read
        ].map(({ message, file }: Pick<InstructionIssue, "message" | "file">) =>
          file && message.startsWith(file) ? `This file${message.slice(file.length)}` : message,
        ),
        diff: change?.diff || "",
        ...(result?.source !== undefined && {
          text: { source: result.source, value: result.value as Value },
        }),
      };
      // What was typed is only now known to say something, and what was changed on the page since
      // is only now part of the text
      const value = result?.value as Value | undefined;
      const typed =
        draft.text && value && !(equal(value, draft.value) && equal(value, draft.text.value));
      put(definition, {
        check: checked,
        lastCheck: checked,
        ...(typed
          ? { draft: { ...draft, value, text: { source: result!.source!, value } } }
          : undefined),
      });
      if (typed) keep();
      if (change?.previousHash && change.previousHash !== draft.base.hash) await read(definition);
    }
  }

  // What is wrong with files as they are, asked once for each of their texts
  const askedOld = new Map<string, Promise<string[]>>();

  /** Which problems the files of a group have by themselves, asked only once there are any */
  async function askOld(group: Entry[], errors: InstructionIssue[]): Promise<Set<string>> {
    if (errors.length === 0) return new Set();
    const asked = group.flatMap(({ definition, draft }) => {
      const hash = draft?.base.hash;
      if (!hash) return [];
      const name = `${idOf(definition)} ${hash}`;
      const found =
        askedOld.get(name) ??
        execute({ set: definition.set, instructions: [{ op: "lint", ...refer(definition) }] }).then(
          ({ results }) => ((results[0] as LintInstructionResult)?.errors || []).map(sayIssue),
          () => (askedOld.delete(name), []),
        );
      askedOld.set(name, found);
      return [found];
    });
    return new Set((await Promise.all(asked)).flat());
  }

  const markOld = (issues: InstructionIssue[], old: Set<string>): Problem[] =>
    issues.map((issue) => (old.has(sayIssue(issue)) ? { ...issue, isOld: true } : issue));

  /** What is wrong with one of a group. The first has what is about none of them besides. */
  function sortIssues(all: Problem[], definition: Definition, group: Entry[]) {
    const issues = all.filter((issue) => !isTakenOver(issue, all));
    const isFirst = group[0].definition === definition;
    const ids = group.map((entry) => ownId(entry.definition));
    const idAbout = (issue: InstructionIssue) => {
      const about = definitionOf(issue);
      return about && idOf(about);
    };
    return {
      problems: issues.filter((issue) => (idAbout(issue) ?? ids[0]) === ownId(definition)),
      elsewhere: isFirst ? issues.filter((issue) => !ids.includes(idAbout(issue) ?? ids[0])) : [],
    };
  }

  function changeOne(
    definition: Definition,
    change: (value: Value) => Value,
    step?: string,
    order?: number,
  ) {
    const entry = entries.get(idOf(definition));
    if (!entry?.file && !entry?.draft) return;
    const from = getNow(entry);
    const value = change(from.value);
    if (equal(value, from.value)) return;
    setDraft(definition, { ...from, value }, remember(entry, step, order));
    rebase(definition);
  }

  /** As a response names it, which leaves the set to the request */
  const ownId = ({ kind, key }: Definition) => idOf({ kind, key });

  function isAbout(told: Parameters<typeof definitionOf>[0], definition: Definition) {
    const about = definitionOf(told);
    return about !== undefined && idOf(about) === ownId(definition);
  }

  const store = {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Has everyone look again, after something that is not kept here changed */
    touch: emit,
    get: (definition: Definition) => entries.get(idOf(definition)),
    /** Every definition with something to save */
    getDrafted: () => drafted,
    /** Whether leaving the page would lose what is unsaved, as the browser could not keep it */
    isFragile: () => isBehind && drafted.length > 0,
    /** What is unsaved of a definition and its specs, or of a spec and what it is for */
    getGroup: (definition: Definition) => getGroup(definition).map((entry) => entry.definition),
    /** Of others, what is saved along with these, as they would be wrong without it */
    getNeeded(definitions: Definition[]): Definition[] {
      const ids = new Set(definitions.map(idOf));
      const needs = definitions.flatMap(
        (definition) => entries.get(idOf(definition))?.lastCheck?.needs || [],
      );
      return needs.filter((need) => {
        if (ids.has(idOf(need)) || !entries.get(idOf(need))?.draft) return false;
        ids.add(idOf(need));
        return true;
      });
    },
    getNotice: () => notice,
    setNotice,
    /**
     * What was done at once last, such as that a definition was deleted, until it is taken back.
     * It is the last thing that was done at all while nothing was changed since.
     */
    getDone: () => done && { ...done.notice, isLast: done.at === steps },

    /** Keeps a definition up to date for as long as a page shows it */
    watch(definition: Definition) {
      const id = idOf(definition);
      watched.set(id, (watched.get(id) || 0) + 1);
      read(definition).catch(() => undefined);
      return () => {
        watched.set(id, (watched.get(id) || 1) - 1);
      };
    },

    /** Something in the project changed, which may be a file that is open or drafted */
    refresh() {
      refreshes++;
      for (const [id, entry] of entries) {
        if (entry.draft || entry.past.length > 0 || watched.get(id))
          read(entry.definition).catch(() => undefined);
        else entries.delete(id);
      }
    },

    /**
     * Changes a definition's value. Changes that name the same `step` soon after one another, as
     * each letter typed into a field does, are taken back as one.
     */
    change(definition: Definition, change: (value: Value) => Value, step?: string) {
      changeOne(definition, change, step);
    },

    /** Changes several at once, which is taken back as the one thing it was */
    changeAll(changes: Array<[Definition, (value: Value) => Value]>) {
      const order = ++steps;
      for (const [definition, change] of changes) changeOne(definition, change, undefined, order);
    },

    /**
     * Changes others along with a definition, such as the values of a schema that changed, once
     * they are read. It is one step with its last change, so that it is taken back with it.
     */
    async follow(
      definition: Definition,
      followers: Definition[] | Promise<Definition[]>,
      change: (value: Value, other: Definition) => Value,
    ) {
      const getSteps = () => entries.get(idOf(definition))?.past || [];
      const order = getSteps().slice(-1)[0]?.order;
      const others = await Promise.resolve(followers).catch(() => []);
      await Promise.all(
        others.map((other) => entries.get(idOf(other))?.file || read(other).catch(() => undefined)),
      );
      // Taken back by now, so there is nothing to follow
      if (order === undefined || !getSteps().some((step) => step.order === order)) return;
      for (const other of others) {
        const entry = entries.get(idOf(other));
        if (!entry?.file) continue;
        const from = getNow(entry);
        const value = change(from.value, other);
        if (equal(value, from.value)) continue;
        const isSame = entry.past[entry.past.length - 1]?.order === order;
        setDraft(
          other,
          { ...from, value },
          isSame ? {} : { past: [...entry.past, { ...from, order }] },
        );
        rebase(other);
      }
    },

    /** Changes a definition's whole file, as text, and tells whether that is another one */
    type(definition: Definition, typed: string): boolean {
      const entry = entries.get(idOf(definition));
      if (!entry?.file) return false;
      const { base, value } = getNow(entry);
      const source = withBreaksOf(base.source, typed);
      // What was changed on the page and is not in the text yet goes on top of it
      const read = getText(entry)!.value;
      const draft =
        source === base.source
          ? { base, value: merge(read, value, base.value).value as Value }
          : { base, value, text: { source, value: read } };
      const isOther = source !== getText(entry)!.source;
      setDraft(definition, draft, remember(entry, "text"));
      return isOther;
    },

    /** Whether a page has a change to take back, saved or not, and one that was taken back */
    getSteps(definitions: Definition[]) {
      const related = getRelated(definitions).filter(({ file }) => file);
      return {
        back: related.some(({ past }) => past.length > 0),
        forth: related.some(({ future }) => future.length > 0),
      };
    },

    /** Takes back the last change on a page, and what followed it elsewhere: see `follow` */
    undo(definitions: Definition[]) {
      const orderOf = ({ past }: Entry) => past[past.length - 1]?.order ?? 0;
      const order = Math.max(0, ...getRelated(definitions).map(orderOf));
      for (const entry of [...entries.values()]) {
        const step = entry.past[entry.past.length - 1];
        if (!step || !entry.file || step.order !== order) continue;
        setDraft(entry.definition, step, {
          past: entry.past.slice(0, -1),
          future: [{ ...getNow(entry), order }, ...entry.future],
        });
        rebase(entry.definition);
      }
      lastStep = undefined;
    },

    redo(definitions: Definition[]) {
      const orders = getRelated(definitions).flatMap(({ future }) => future[0]?.order ?? []);
      const order = Math.min(...orders);
      for (const entry of [...entries.values()]) {
        const step = entry.future[0];
        if (!step || !entry.file || step.order !== order) continue;
        setDraft(entry.definition, step, {
          past: [...entry.past, { ...getNow(entry), order }],
          future: entry.future.slice(1),
        });
        rebase(entry.definition);
      }
      lastStep = undefined;
    },

    /**
     * After a definition was deleted or renamed, with nothing left to save it to. What was unsaved
     * goes on in the one it is by now, or in the same one once that is back.
     */
    forget(definition: Definition) {
      const { draft, past = [], future = [] } = entries.get(idOf(definition)) || {};
      setDraft(definition, undefined, { past: [], future: [] });
      entries.delete(idOf(definition));
      emit();
      return (now = definition) => {
        if (!draft && past.length + future.length === 0) return;
        setDraft(now, draft, { past, future });
        read(now).catch(() => undefined);
      };
    },

    /**
     * What is unsaved in others goes by the names of what these instructions rename. It is asked
     * before they are run, and gives what to do about it once they were.
     */
    async prepareRename(instructions: Instruction[], set?: string): Promise<() => void> {
      const renamed = instructions.map((each) =>
        idOf(definitionOf(each as Partial<Record<EntityType, string>>)!),
      );
      const others = drafted.filter(
        ({ definition }) => definition.set === set && !renamed.includes(ownId(definition)),
      );
      if (others.length === 0) return () => undefined;
      const changes = others.flatMap(({ definition, draft }) => toInstructions(definition, draft!));
      const reads = others.map(({ definition }) => readOf(definition));
      const response = await execute({
        dryRun: true,
        set,
        instructions: [...changes, ...instructions, ...reads],
      }).catch(() => undefined);
      const results = (response?.results || []).slice(changes.length + instructions.length);
      return () =>
        others.forEach(({ definition, draft }, index) => {
          const { value, source } = (results[index] || {}) as ReadResult;
          const now = entries.get(idOf(definition))?.draft;
          if (!value || !now) return;
          // Its own file may have been read again by now, or something else was changed
          const next = { ...now, value: merge(draft!.value, value, now.value).value as Value };
          if (now.text && draft!.text && source !== undefined) {
            const { text } = mergeLines(draft!.text.source, source, now.text.source);
            next.text = { source: text, value: next.value };
          }
          setDraft(definition, next);
        });
    },

    /** Leaves definitions as their files have them, which can be taken back as any change can */
    cancel(definitions: Definition[]) {
      const own = definitions.filter((definition) => entries.get(idOf(definition))?.draft);
      // What changed only as it followed one of these goes with it
      const orders = own.flatMap((definition) =>
        entries.get(idOf(definition))!.past.map(({ order }) => order),
      );
      const followed = drafted.filter(
        ({ definition, past }) =>
          !own.some((each) => idOf(each) === idOf(definition)) &&
          past.length > 0 &&
          past.every(({ order }) => orders.includes(order)),
      );
      const left = [...own, ...followed.map(({ definition }) => definition)];
      for (const definition of left) {
        setDraft(definition, undefined, remember(entries.get(idOf(definition))!));
        rebase(definition);
      }
      setNotice({
        text: "Changes discarded",
        undo: () => left.forEach(() => store.undo(left)),
      });
    },

    /**
     * After both changed the same place: what the file says now, or what the draft does. Whatever
     * else either of them changed stays. A file that is gone is written again to keep the draft.
     */
    async resolve(definition: Definition, keepMine: boolean) {
      const entry = entries.get(idOf(definition));
      if (!entry?.draft) return;
      if (entry.missing) {
        const { draft, past, future } = entry;
        if (!keepMine) {
          setDraft(definition, undefined, { past: [], future: [] });
          return setNotice({
            text: "Changes discarded",
            undo: () => {
              setDraft(definition, draft, { past, future });
              return read(definition);
            },
          });
        }
        const { source } = draft.base;
        const create = { op: "create", ...refer(definition), source } as Instruction;
        const instructions = [create, ...toInstructions(definition, draft)];
        const { ok } = await store.run(instructions, { set: definition.set });
        if (ok) await read(definition);
        return;
      }
      if (!keepMine) put(definition, remember(entry));
      rebase(definition, keepMine ? "mine" : "theirs");
    },

    /** Saves drafts, all of a set or none of it. Whether everything could be saved. */
    async save(definitions: Definition[]): Promise<boolean> {
      const wanted = [...store.getNeeded(definitions), ...definitions];
      const drafts = wanted
        .map((definition) => entries.get(idOf(definition))!)
        .filter((entry) => entry?.draft && !entry.conflicts && !entry.saving);
      if (drafts.length === 0) return false;
      const sets = [...new Set(drafts.map(({ definition }) => definition.set))];
      const saved: Saved[] = [];
      let problem: string | undefined;

      // Known already where each was looked at as it is now, and otherwise asked once it is saved
      const failures = drafts.every(({ check }) => check)
        ? drafts.flatMap(({ check, definition: { set } }) =>
            check!.failures.map((issue) => ({ issue, set })),
          )
        : undefined;

      drafts.forEach(({ definition }) => put(definition, { saving: true }));
      try {
        for (const set of sets) {
          const ofSet = drafts.filter(({ definition }) => definition.set === set);
          const result = await saveSet(ofSet.map(({ definition }) => definition));
          if (result) saved.push(result);
        }
      } catch (error) {
        problem = (error as Error).message;
      } finally {
        drafts.forEach(({ definition }) => put(definition, { saving: false }));
      }

      const paths = saved.flatMap((each) => each.paths);
      const text = paths.length === 1 ? `Saved ${paths[0]}` : `Saved ${paths.length} files`;
      if (paths.length === 0) {
        if (problem) setNotice({ text: problem, tone: "danger" });
      } else {
        const said: Notice = {
          ...(problem ? { text: `${text}. ${problem}`, tone: "danger" } : { text }),
          failures,
          undo: async () => {
            let isBack = true;
            for (const { set, undo } of saved)
              isBack = (await store.run(undo, { set })).ok && isBack;
            if (isBack)
              drafts.forEach(({ definition }) => put(definition, { past: [], future: [] }));
            store.refresh();
          },
        };
        setNotice(said);
        if (!failures) void tellFailing(said, drafts);
      }
      return saved.length === sets.length;
    },

    /**
     * The datafiles of a set for some environments as they would be with all that is unsaved in it,
     * by which who gets what is known before it is. Nothing where they cannot be built like that.
     */
    async build(set: string | undefined, environments: Array<string | null>) {
      const changes = store
        .getBuilt(set)
        .flatMap(({ definition, draft }) => toInstructions(definition, draft!));
      const datafiles = environments.map(
        (environment) => ({ op: "datafile", ...(environment && { environment }) }) as Instruction,
      );
      const response = await execute({
        dryRun: true,
        set,
        instructions: [...changes, ...datafiles],
      }).catch(() => undefined);
      const built = (response?.results || []).slice(changes.length) as DatafileResult[];
      return built.length < environments.length
        ? undefined
        : new Map(environments.map((environment, index) => [environment, built[index].datafile]));
    },

    /** What is unsaved of a set that its datafiles are built from */
    getBuilt: (set: string | undefined) =>
      drafted.filter(
        ({ definition, conflicts }) =>
          definition.set === set && !conflicts && BUILT.includes(definition.kind),
      ),

    /**
     * Runs instructions that are not about a draft, such as those that create or rename. What went
     * wrong is told, unless nothing was to be written or whoever asked tells it. That nobody
     * answered is as much of an answer.
     */
    async run(
      instructions: Instruction[],
      request: { set?: string; dryRun?: boolean; isTold?: boolean } = {},
    ): Promise<InstructionsResponse> {
      const { isTold, ...rest } = request;
      const response = await execute({ ...rest, instructions }).catch(
        ({ message }: Error): InstructionsResponse => ({
          version: 1,
          ok: false,
          dryRun: request.dryRun === true,
          written: false,
          results: [],
          changes: [],
          errors: [{ code: "no_answer", message }],
          warnings: [],
        }),
      );
      if (!response.ok && !request.dryRun && !isTold) {
        setNotice({ text: response.errors[0]?.message || "It could not be done", tone: "danger" });
      }
      return response;
    },
    restore,
  };

  /** Writes the drafts of one set, and says how to put its files back as they were */
  async function saveSet(definitions: Definition[], retry = true): Promise<Saved | undefined> {
    const { set } = definitions[0];
    const drafts = definitions
      .map((definition) => entries.get(idOf(definition))!)
      .filter(isDrafted);
    // By now the file may say the same without it, or something else in the same place
    if (drafts.some(({ conflicts }) => conflicts)) return undefined;
    if (drafts.length === 0) return { set, paths: [], undo: [] };
    const instructions = drafts.flatMap(({ definition, draft }) => [
      ...toInstructions(definition, draft!, draft!.base.hash),
      readOf(definition),
    ]);
    const response = await execute({ set, instructions });
    if (!response.ok) {
      if (retry && response.errors.some((issue) => issue.code === "conflict")) {
        // Someone else was faster. Their change goes first, and this one on top.
        await Promise.all(definitions.map(read));
        return saveSet(definitions, false);
      }
      tell(drafts, response);
      return undefined;
    }
    const files = response.results
      .filter((_, index) => instructions[index].op === "read")
      .map((result) => toFile(result as ReadResult));
    drafts.forEach(({ definition, draft }, index) => {
      const file = files[index];
      const { draft: now, past } = entries.get(idOf(definition))!;
      const savedAt = Date.now();
      // Going further back than what was saved is a change of what is now the file
      const isOfDraft = ({ base }: Step) => base.hash === draft!.base.hash;
      put(definition, {
        file,
        past: past.map((step) => (isOfDraft(step) ? { ...step, base: file } : step)),
      });
      // What was typed while it was on its way is one as well
      const typed = now?.text?.source === draft!.text?.source ? undefined : now?.text;
      if (now && (typed || !equal(now.value, draft!.value))) {
        const next = { base: file, value: now.value, ...(typed && { text: typed }) };
        setDraft(definition, next, { savedAt });
      } else setDraft(definition, undefined, { savedAt });
    });
    return {
      set,
      paths: files.map(({ path }, index) => path || drafts[index].definition.key),
      undo: drafts.map(
        ({ definition, draft }, index) =>
          ({
            op: "replace",
            ...refer(definition),
            source: draft!.base.source,
            ifMatch: files[index].hash,
          }) as Instruction,
      ),
    };
  }

  /** Says of what was saved before it was looked at which of its tests fail, while that is news */
  async function tellFailing(said: Notice, saved: Entry[]) {
    const failures: Notice["failures"] = [];
    for (const set of new Set(saved.map(({ definition }) => definition.set))) {
      const ofSet = saved.filter(({ definition }) => definition.set === set);
      const instructions = ofSet.flatMap(({ definition }) => testOf(definition));
      if (instructions.length === 0) continue;
      const response = await execute({ set, instructions }).catch(() => undefined);
      for (const result of response?.results ?? []) {
        const found = (result as TestInstructionResult).failures ?? [];
        failures.push(...found.map((issue) => ({ issue, set })));
      }
    }
    if (notice === said && failures.length > 0) setNotice({ ...said, failures });
  }

  /** Puts each problem with the definition it is about */
  function tell(saved: Entry[], { errors }: InstructionsResponse) {
    const old = saved.flatMap(({ lastCheck }) => lastCheck?.problems.filter((one) => one.isOld));
    const told = markOld(errors, new Set(old.flatMap((one) => (one ? [sayIssue(one)] : []))));
    for (const { definition } of saved) {
      const sorted = sortIssues(told, definition, saved);
      if (sorted.problems.length + sorted.elsewhere.length === 0) continue;
      const checked: Check = {
        failures: [],
        hints: [],
        diff: "",
        ...entries.get(idOf(definition))?.lastCheck,
        ...sorted,
      };
      put(definition, { check: checked, lastCheck: checked });
    }
  }

  restore();
  return store;
}

export type Drafts = ReturnType<typeof createDrafts>;
