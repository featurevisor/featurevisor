import type {
  Instruction,
  InstructionIssue,
  InstructionsResponse,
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
  /** The file as typed, when it was, with the value it was last read as */
  text?: { source: string; value: Value };
}

/** What the project makes of a draft, as if it were saved */
export interface Check {
  problems: InstructionIssue[];
  /** Expectations of its specs that it would break, which does not keep it from being saved */
  failures: InstructionIssue[];
  /** The file's change, as Git would show it */
  diff: string;
  /** The file it would leave */
  source?: string;
}

export interface Entry {
  definition: Definition;
  file?: DefinitionFile;
  /** Asked for, and there is no such definition */
  missing?: boolean;
  draft?: Draft;
  /** Of a file that is gone, in case it comes back, as when branches are switched back and forth */
  lost?: Draft;
  /** Of this very draft, so it is gone while the next one is looked at */
  check?: Check;
  /** The last check, which stays in view until the next one is here */
  lastCheck?: Check;
  /** The file changed so that the draft no longer fits it */
  conflict?: boolean;
  saving?: boolean;
  past: Draft[];
  future: Draft[];
}

/** Something that was done, and how to take it back */
export interface Notice {
  text: string;
  tone?: "danger";
  undo?: () => Promise<unknown> | void;
}

/** Of `localStorage`, what drafts are kept with */
export type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** How long after the last change it is looked at */
const CHECK_DELAY = 250;
/** Changes of one step that come this close are taken back together */
const STEP_TIME = 1200;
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
  /** How many pages show each definition, as only those and drafts are kept up to date */
  const watched = new Map<string, number>();
  let lastStep: { id: string; step: string; at: number } | undefined;
  let notice: Notice | undefined;
  /** The same list for as long as nothing in it changed, as React asks for it over and over */
  let drafted: Entry[] = [];

  function emit() {
    const next = [...entries.values()].filter((entry) => entry.draft);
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
    emit();
  }

  /** Puts a draft in place, or takes it away when it says what the file does */
  function setDraft(definition: Definition, draft: Draft | undefined, change: Partial<Entry> = {}) {
    const changed =
      draft && (!equal(draft.value, draft.base.value) || draft.text) ? draft : undefined;
    put(definition, {
      draft: changed,
      check: undefined,
      ...(changed ? {} : { lastCheck: undefined, conflict: false }),
      ...change,
    });
    keep();
    // With nothing of its own left, those it was looked at with are looked at without it
    const next = changed ? definition : getGroup(definition)[0]?.definition;
    if (!next) return;
    const id = idOf(getSubject(next));
    clearTimeout(timers.get(id));
    timers.set(
      id,
      setTimeout(() => void check(next), CHECK_DELAY),
    );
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
      (entry) => !entry.conflict && idOf(subjectOf(entry.definition, entry.draft!.value)) === id,
    );
  }

  function keep() {
    if (!storage) return;
    const kept = [...entries.values()]
      .filter((entry) => entry.draft)
      .map(({ definition, draft }) => ({ definition, draft }));
    try {
      if (kept.length > 0) storage.setItem(storageKey, JSON.stringify(kept));
      else storage.removeItem(storageKey);
    } catch {
      // Full or not allowed. The drafts are still here for as long as the page is.
    }
  }

  /** Takes up what was left unsaved, by an earlier visit or in another window */
  function restore() {
    let kept: Array<{ definition: Definition; draft: Draft }> = [];
    try {
      kept = JSON.parse(storage?.getItem(storageKey) || "[]");
    } catch {
      return;
    }
    const ids = new Set(kept.map(({ definition }) => idOf(definition)));
    for (const [id, entry] of entries) {
      if (entry.draft && !ids.has(id))
        put(entry.definition, { draft: undefined, check: undefined });
    }
    for (const { definition, draft } of kept) {
      if (equal(entries.get(idOf(definition))?.draft, draft)) continue;
      put(definition, { draft, check: undefined });
      read(definition)
        .then(() => check(definition))
        .catch(() => undefined);
    }
  }

  function toFile(result: ReadResult): DefinitionFile {
    return {
      value: (result.value || {}) as Value,
      source: result.source || "",
      hash: result.hash,
      path: result.file,
    };
  }

  const readOf = (definition: Definition) =>
    ({ op: "read", ...refer(definition), source: true }) as Instruction;

  /** Reads a definition's file, and puts its draft on top when the file changed since */
  async function read(definition: Definition): Promise<void> {
    const response = await execute({ set: definition.set, instructions: [readOf(definition)] });
    const result = response.results[0] as ReadResult | undefined;
    const entry = entries.get(idOf(definition));
    if (!result) {
      // A draft of a definition that is gone has nothing to be saved to
      const lost = entry?.draft ?? entry?.lost;
      put(definition, { file: undefined, missing: true, draft: undefined, lost, check: undefined });
      keep();
      return;
    }
    if (entry?.file?.hash === result.hash && !entry.missing) return;
    const file = toFile(result);
    const draft = entry?.draft ?? entry?.lost;
    put(definition, { file, missing: false, lost: undefined });
    if (entry?.lost) setDraft(definition, draft);
    if (draft && draft.base.hash !== file.hash) await rebase(definition, file);
  }

  /**
   * The same changes on the file as it is now. Core applies them, as it will when they are saved,
   * so what others changed elsewhere in the file stays.
   */
  async function rebase(definition: Definition, file: DefinitionFile) {
    const draft = entries.get(idOf(definition))?.draft;
    if (!draft) return;
    const patch = createPatch(draft.base.value, draft.value);
    if (patch.length === 0 || draft.text) {
      // What was typed is a file as a whole, comments and all, which cannot be put on another one
      const conflict = draft.text !== undefined && draft.text.source !== file.source;
      setDraft(definition, conflict ? draft : undefined, { conflict, past: [], future: [] });
      return;
    }
    const response = await execute({
      dryRun: true,
      set: definition.set,
      instructions: [
        { op: "update", ...refer(definition), patch } as Instruction,
        readOf(definition),
      ],
    });
    if (entries.get(idOf(definition))?.draft !== draft) return read(definition);
    const merged = response.results[1] as ReadResult | undefined;
    if (merged) {
      const value = merged.value as Value;
      setDraft(definition, { base: file, value }, { conflict: false, past: [], future: [] });
    } else {
      put(definition, { conflict: true });
    }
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
    const changes = group.flatMap((entry) => toInstructions(entry.definition, entry.draft!));
    // The specs of what is drafted are run anyway, and those of the group are among them
    const subject = getSubject(definition);
    const isWhole = group.some((entry) => idOf(entry.definition) === idOf(subject));
    const tested = (isWhole ? [subject] : group.map((entry) => entry.definition)).flatMap(testOf);
    let response: InstructionsResponse;
    try {
      response = await execute({
        dryRun: true,
        set,
        instructions: [...changes, ...group.map((entry) => readOf(entry.definition)), ...tested],
      });
    } catch {
      return;
    }
    // Something else is there by now, which is looked at in its turn
    if (group.some(({ definition, draft }) => entries.get(idOf(definition))?.draft !== draft)) {
      return;
    }

    const failures = response.results
      .slice(changes.length + group.length)
      .flatMap((result) => (result as TestInstructionResult).failures || []);
    for (const [index, entry] of group.entries()) {
      const { definition } = entry;
      const draft = entry.draft!;
      const result = response.results[changes.length + index] as ReadResult | undefined;
      const change = response.changes.find(
        (each) => idOf(definitionOf(each)!) === ownId(definition),
      );
      const checked: Check = {
        problems: response.errors.filter(
          (issue) => issue.code !== "tests_failed" && isAbout(issue, definition, group),
        ),
        // Told once, with the first of them
        failures: index === 0 ? failures : [],
        diff: change?.diff || "",
        source: result?.source,
      };
      // What was typed is only now known to say something
      const value = result?.value as Value | undefined;
      const typed = draft.text && value && !equal(value, draft.value);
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

  /** Whether a problem is to be shown with a definition, as it is with the first when it is about none */
  function isAbout(issue: InstructionIssue, definition: Definition, group: Entry[]) {
    const about = definitionOf(issue);
    const isOf = (entry: Entry) => about && idOf(about) === ownId(entry.definition);
    return group.some(isOf)
      ? idOf(about!) === ownId(definition)
      : group[0].definition === definition;
  }

  /** As a response names it, which leaves the set to the request */
  const ownId = ({ kind, key }: Definition) => idOf({ kind, key });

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
    /** What is unsaved of a definition and its specs, or of a spec and what it is for */
    getGroup: (definition: Definition) => getGroup(definition).map((entry) => entry.definition),
    getNotice: () => notice,
    setNotice,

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
      for (const [id, entry] of entries) {
        if (entry.draft || entry.lost || watched.get(id))
          read(entry.definition).catch(() => undefined);
        else entries.delete(id);
      }
    },

    /**
     * Changes a definition's value. Changes that name the same `step` soon after one another, as
     * each letter typed into a field does, are taken back as one.
     */
    change(definition: Definition, change: (value: Value) => Value, step?: string) {
      const id = idOf(definition);
      const entry = entries.get(id);
      const from = entry?.draft || (entry?.file && { base: entry.file, value: entry.file.value });
      if (!entry || !from) return;
      const value = change(from.value);
      if (equal(value, from.value)) return;
      const now = Date.now();
      const same =
        step && lastStep?.id === id && lastStep.step === step && now - lastStep.at < STEP_TIME;
      lastStep = step ? { id, step, at: now } : undefined;
      setDraft(
        definition,
        { ...from, value },
        same ? {} : { past: [...entry.past, from].slice(-MOST_STEPS), future: [] },
      );
    },

    /** Changes a definition's whole file, as text */
    type(definition: Definition, source: string) {
      const entry = entries.get(idOf(definition));
      const from = entry?.draft || (entry?.file && { base: entry.file, value: entry.file.value });
      if (!entry || !from) return;
      const now = Date.now();
      const id = idOf(definition);
      const same = lastStep?.id === id && lastStep.step === "text" && now - lastStep.at < STEP_TIME;
      lastStep = { id, step: "text", at: now };
      const text = source === from.base.source ? undefined : { source, value: from.value };
      setDraft(
        definition,
        text ? { ...from, text } : { base: from.base, value: from.base.value },
        same ? {} : { past: [...entry.past, from].slice(-MOST_STEPS), future: [] },
      );
    },

    undo(definition: Definition) {
      const entry = entries.get(idOf(definition));
      const previous = entry?.past[entry.past.length - 1];
      if (!entry || !previous) return;
      const now = entry.draft || { base: previous.base, value: previous.base.value };
      setDraft(definition, previous, {
        past: entry.past.slice(0, -1),
        future: [now, ...entry.future],
      });
      lastStep = undefined;
    },

    redo(definition: Definition) {
      const entry = entries.get(idOf(definition));
      const next = entry?.future[0];
      if (!entry || !next) return;
      const now = entry.draft || { base: next.base, value: next.base.value };
      setDraft(definition, next, { past: [...entry.past, now], future: entry.future.slice(1) });
      lastStep = undefined;
    },

    /** After a definition was deleted, with nothing left to save it to */
    forget: (definition: Definition) => {
      setDraft(definition, undefined, { past: [], future: [] });
      entries.delete(idOf(definition));
      emit();
    },

    /** Leaves definitions as their files have them, which can be taken back for a while */
    cancel(definitions: Definition[]) {
      const left = definitions.map((definition) => entries.get(idOf(definition))!).filter(Boolean);
      for (const { definition } of left) setDraft(definition, undefined, { past: [], future: [] });
      setNotice({
        text: "Changes discarded",
        undo: () =>
          left.forEach(({ definition, draft, past }) => setDraft(definition, draft, { past })),
      });
    },

    /** After the file changed in the same place: what the file says now, or what the draft does */
    resolve(definition: Definition, keepMine: boolean) {
      const entry = entries.get(idOf(definition));
      if (!entry?.draft || !entry.file) return;
      const mine = { ...entry.draft, base: entry.file };
      setDraft(definition, keepMine ? mine : undefined, { conflict: false, past: [], future: [] });
    },

    /** Saves drafts, all of a set or none of it. Whether everything could be saved. */
    async save(definitions: Definition[], retry = true): Promise<boolean> {
      const drafts = definitions
        .map((definition) => entries.get(idOf(definition))!)
        .filter((entry) => entry?.draft && !entry.conflict);
      if (drafts.length === 0) return false;
      const sets = [...new Set(drafts.map(({ definition }) => definition.set))];
      const undo: Array<{ set?: string; instructions: Instruction[] }> = [];
      const paths: string[] = [];
      let ok = true;

      drafts.forEach(({ definition }) => put(definition, { saving: true }));
      try {
        for (const set of sets) {
          const ofSet = drafts.filter(({ definition }) => definition.set === set);
          const instructions = ofSet.flatMap(({ definition, draft }) => [
            ...toInstructions(definition, draft!, draft!.base.hash),
            readOf(definition),
          ]);
          const response = await execute({ set, instructions });
          if (!response.ok) {
            if (retry && response.errors.some((issue) => issue.code === "conflict")) {
              // Someone else was faster. Their change goes first, and this one on top.
              await Promise.all(ofSet.map(({ definition }) => read(definition)));
              return store.save(definitions, false);
            }
            ok = false;
            tell(ofSet, response);
            continue;
          }
          const files = response.results
            .filter((_, index) => instructions[index].op === "read")
            .map((result) => toFile(result as ReadResult));
          undo.push({
            set,
            instructions: ofSet.map(
              ({ definition, draft }, index) =>
                ({
                  op: "replace",
                  ...refer(definition),
                  source: draft!.base.source,
                  ifMatch: files[index].hash,
                }) as Instruction,
            ),
          });
          ofSet.forEach(({ definition, draft }, index) => {
            const file = files[index];
            paths.push(file.path || definition.key);
            // What was typed while it was on its way is a change of what is now the file
            const now = entries.get(idOf(definition))?.draft;
            put(definition, { file, past: [], future: [] });
            const typed = now?.text?.source === draft!.text?.source ? undefined : now?.text;
            if (now && (typed || !equal(now.value, draft!.value))) {
              setDraft(definition, { base: file, value: now.value, ...(typed && { text: typed }) });
            } else setDraft(definition, undefined);
          });
        }
      } catch (error) {
        ok = false;
        setNotice({ text: (error as Error).message, tone: "danger" });
      } finally {
        drafts.forEach(({ definition }) => put(definition, { saving: false }));
      }

      if (paths.length > 0) {
        setNotice({
          text: paths.length === 1 ? `Saved ${paths[0]}` : `Saved ${paths.length} files`,
          undo: async () => {
            for (const { set, instructions } of undo) await store.run(instructions, { set });
            store.refresh();
          },
        });
      }
      return ok;
    },

    /**
     * Runs instructions that are not about a draft, such as those that create or rename. What went
     * wrong is told, unless nothing was to be written or whoever asked tells it.
     */
    async run(
      instructions: Instruction[],
      request: { set?: string; dryRun?: boolean; isTold?: boolean } = {},
    ): Promise<InstructionsResponse> {
      const { isTold, ...rest } = request;
      const response = await execute({ ...rest, instructions });
      if (!response.ok && !request.dryRun && !isTold) {
        setNotice({ text: response.errors[0]?.message || "It could not be done", tone: "danger" });
      }
      return response;
    },
    restore,
  };

  /** Puts each problem with the definition it is about */
  function tell(saved: Entry[], { errors }: InstructionsResponse) {
    for (const { definition } of saved) {
      const problems = errors.filter((issue) => isAbout(issue, definition, saved));
      if (problems.length === 0) continue;
      const checked: Check = {
        failures: [],
        diff: "",
        ...entries.get(idOf(definition))?.lastCheck,
        problems,
      };
      put(definition, { check: checked, lastCheck: checked });
    }
  }

  restore();
  return store;
}

export type Drafts = ReturnType<typeof createDrafts>;
