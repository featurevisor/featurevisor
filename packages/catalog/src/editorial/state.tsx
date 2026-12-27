import * as React from "react";
import type {
  DescribedConfig,
  DescribeResult,
  InstructionIssue,
  ListResult,
} from "@featurevisor/types";

import { useOptionalCatalog, useRevision } from "../context/CatalogContext";
import { EditableWhen, type Editorial } from "../editable";
import { ENVIRONMENT_FIELDS } from "../environmentSets";
import type { CatalogEntityType, CatalogManifest, EntityDetail } from "../types";
import { execute, getProject, idOf, type Definition } from "./client";
import { createDrafts, type Drafts, type Entry } from "./drafts";
import { followNames } from "./follow";
import { getCounterpart } from "./lists";
import { merge } from "./merge";
import { fromPointer } from "./patch";
import type { Read } from "./schemas";
import { getFormat } from "./outline";
import { SELECTOR_POINTERS, toSelection, type Selection } from "./targets";
import {
  changeAt,
  equal,
  expand,
  getAt,
  identityOf,
  withOwnEntry,
  type Path,
  type Value,
} from "./values";

/** Where drafts are kept, unless the browser is told to keep nothing, which it says by throwing */
function getStorage() {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

export const drafts: Drafts = createDrafts({ storage: getStorage(), project: getProject() });

/** The project's settings that say what a valid definition is, once they are here */
const ConfigContext = React.createContext<DescribedConfig | undefined>(undefined);

export function ConfigProvider(props: { children: React.ReactNode }) {
  const revision = useRevision();
  const [config, setConfig] = React.useState<DescribedConfig>();

  React.useEffect(() => {
    let active = true;
    execute({ instructions: [{ op: "describe" }] })
      .then(({ results }) => {
        const result = results[0] as DescribeResult | undefined;
        if (active && result) setConfig((now) => (equal(now, result.config) ? now : result.config));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [revision]);

  return <ConfigContext.Provider value={config}>{props.children}</ConfigContext.Provider>;
}

export function useConfig() {
  return React.useContext(ConfigContext);
}

/** What each target of a set selects by, once that is here */
export function useTargets(set: string | undefined): Selection[] | undefined {
  const revision = useRevision();
  const [targets, setTargets] = React.useState<Selection[]>();

  React.useEffect(() => {
    let active = true;
    execute({ set, instructions: [{ op: "list", type: "target", values: SELECTOR_POINTERS }] })
      .then(({ results }) => {
        const result = results[0] as ListResult | undefined;
        if (!active || !result) return;
        const next = result.items.map((item) =>
          toSelection((item as { target: string }).target, item.values),
        );
        setTargets((now) => (equal(now, next) ? now : next));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [revision, set]);

  return targets;
}

export function useEntry(definition: Definition): Entry | undefined {
  return React.useSyncExternalStore(drafts.subscribe, () => drafts.get(definition));
}

/** The same for several, in one list that stays the same one until something in it changes */
export function useEntries(definitions: Definition[]): Array<Entry | undefined> {
  const last = React.useRef<Array<Entry | undefined>>([]);
  return React.useSyncExternalStore(drafts.subscribe, () => {
    const next = definitions.map((definition) => drafts.get(definition));
    const isSame =
      next.length === last.current.length &&
      next.every((entry, index) => entry === last.current[index]);
    if (!isSame) last.current = next;
    return last.current;
  });
}

export function useDrafted() {
  return React.useSyncExternalStore(drafts.subscribe, drafts.getDrafted);
}

export function useNotice() {
  return React.useSyncExternalStore(drafts.subscribe, drafts.getNotice);
}

/** What is known of a definition. Nothing is, where its file could not be read to begin with. */
export function valueOf(entry: Entry | undefined): Value | undefined {
  const value = entry?.draft?.value ?? entry?.file?.value;
  return value && Object.keys(value).length > 0 ? value : undefined;
}

export function useWatched(definitions: Definition[]) {
  const ids = JSON.stringify(definitions);
  const watched = React.useRef(new Map<string, () => void>());
  React.useEffect(() => {
    // Only what was not there before, as each is read again when it is watched
    const next = new Map((JSON.parse(ids) as Definition[]).map((each) => [idOf(each), each]));
    for (const [id, stop] of watched.current) {
      if (next.has(id)) continue;
      stop();
      watched.current.delete(id);
    }
    for (const [id, each] of next) {
      if (!watched.current.has(id)) watched.current.set(id, drafts.watch(each));
    }
  }, [ids]);
  React.useEffect(() => {
    const all = watched.current;
    return () => {
      all.forEach((stop) => stop());
      all.clear();
    };
  }, []);
  return useEntries(definitions);
}

/**
 * Reads other definitions, such as the attribute a condition compares, with what is unsaved in
 * them. Each is fetched once something asks for it, and is undefined until it is here.
 */
export function useReader(set: string | undefined): Read {
  const [wanted, setWanted] = React.useState<Definition[]>([]);
  const asked = React.useRef(new Map<string, Definition>());
  useWatched(wanted);

  React.useEffect(() => {
    const more = [...asked.current.values()];
    asked.current.clear();
    if (more.length > 0) setWanted((now) => [...now, ...more]);
  });

  return (kind, key) => {
    const definition = { kind, key, set };
    const id = idOf(definition);
    if (!wanted.some((each) => idOf(each) === id)) asked.current.set(id, definition);
    return valueOf(drafts.get(definition));
  };
}

/** The definition a page is about */
export interface Shown {
  detail: EntityDetail;
  setKey?: string;
}

const ShownContext = React.createContext<Shown | undefined>(undefined);

/**
 * The files of the page that is open, for what is drawn around it, such as the bar that saves:
 * those of the definition, and those of its specs where they are on the page as well
 */
const opened = new Map<object, Definition[]>();
let current: Definition[] = [];

function putOpened(owner: object, files: Definition[] | undefined) {
  if (files) opened.set(owner, files);
  else opened.delete(owner);
  current = [...opened.values()].flat();
  drafts.touch();
}

/**
 * Around the page of a definition, so that everything on it knows what it is a part of, and around
 * each spec on that page, which is a definition too
 */
export function ShownDefinition(props: Shown & { children?: React.ReactNode }) {
  const { detail, setKey } = props;
  const manifest = useOptionalCatalog()?.manifest;
  const value = React.useMemo(() => ({ detail, setKey }), [detail, setKey]);
  const definitions = getFiles(value, manifest);
  const files = JSON.stringify(definitions);
  // What is typed before its file is here, or when it is gone, would have nothing to go on top of
  const entries = useEntries(definitions);
  const isRead =
    entries.every((entry) => valueOf(entry) || entry?.missing) &&
    !entries.every((entry) => entry?.missing);

  React.useEffect(() => {
    const owner = {};
    putOpened(owner, JSON.parse(files));
    return () => putOpened(owner, undefined);
  }, [files]);

  return (
    <ShownContext.Provider value={value}>
      <EditableWhen ready={isRead}>{props.children}</EditableWhen>
    </ShownContext.Provider>
  );
}

/** The definitions on the page that is open, changed or not */
export const getOpened = () => current;

/** What is unsaved on the page that is open, along with what is to be saved with it */
export function useCurrent(): Entry[] {
  const entries = useDrafted();
  const definitions = React.useSyncExternalStore(drafts.subscribe, () => current);
  const ids = definitions.flatMap((each) => [idOf(each), ...drafts.getGroup(each).map(idOf)]);
  return entries.filter(({ definition }) => ids.includes(idOf(definition)));
}

export function useShown() {
  const shown = React.useContext(ShownContext);
  if (!shown) throw new Error("Only a definition’s page has something to edit.");
  return shown;
}

/** Environments that are sets of their own in the project, where the Catalog shows them as one */
export function getLanes(manifest: CatalogManifest | undefined) {
  const config = manifest?.projectConfig;
  return config?.environmentSets ? config.environments || [] : undefined;
}

function getKind(type: CatalogEntityType, entity?: Value): Definition["kind"] {
  return type === "test" && entity && "scenario" in entity ? "scenario" : type;
}

/**
 * The files a page is made of. It is one, except where each environment has a set of its own: the
 * rules of an environment are then in its set, and the rest is as the environment shown has it.
 */
function getFiles(shown: Shown, manifest: CatalogManifest | undefined): Definition[] {
  const { detail, setKey } = shown;
  const kind = getKind(detail.type, detail.entity);
  const lanes = getLanes(manifest);
  if (!lanes) return [{ kind, key: detail.key, set: setKey }];
  const { perEnvironment } = detail;
  return lanes
    .filter((_, index) => !perEnvironment || perEnvironment.versions[index] > 0)
    .map((set) => ({ kind, key: detail.key, set }));
}

/** Where something on the page is written: in which file, and where in it */
export function locate(
  shown: Shown,
  at: Path,
  manifest: CatalogManifest | undefined,
): { definition: Definition; path: Path } {
  const { detail, setKey } = shown;
  const kind = getKind(detail.type, detail.entity);
  const lanes = getLanes(manifest);
  if (!lanes) return { definition: { kind, key: detail.key, set: setKey }, path: at };
  const ofLane = ENVIRONMENT_FIELDS[detail.type]?.includes(String(at[0])) && at.length > 1;
  return ofLane
    ? {
        definition: { kind, key: detail.key, set: String(at[1]) },
        path: [at[0], ...at.slice(2)],
      }
    : {
        definition: {
          kind,
          key: detail.key,
          set: detail.perEnvironment?.shown ?? lanes[lanes.length - 1],
        },
        path: at,
      };
}

export function useLocate() {
  const shown = useShown();
  const manifest = useOptionalCatalog()?.manifest;
  return (at: Path) => locate(shown, at, manifest);
}

/** What the file a page is about is written in, asked once that matters. A dialog is about none. */
export function useFormat() {
  const shown = React.useContext(ShownContext);
  const manifest = useOptionalCatalog()?.manifest;
  return () => {
    if (!shown) return undefined;
    return getFormat(drafts.get(locate(shown, [], manifest).definition)?.file?.path);
  };
}

/** The definition a page shows, as its files have it now and with what is unsaved on top */
export const useDraft: Editorial["useDraft"] = (detail, { type, key, setKey }) => {
  const manifest = useOptionalCatalog()?.manifest;
  const config = useConfig();
  const lanes = getLanes(manifest);
  // Before its page data is here, as for one that was only just created
  const shown =
    detail && detail.key === key
      ? detail
      : type && key && type !== "test"
        ? ({ type, key, entity: {} } as EntityDetail)
        : undefined;
  const files = shown ? getFiles({ detail: shown, setKey }, manifest) : [];
  const entries = useWatched(files);

  return React.useMemo(() => {
    const shownIn = shown?.perEnvironment?.shown ?? lanes?.[lanes.length - 1];
    const values = files.map((file, index) => ({
      set: file.set,
      value: valueOf(entries[index]),
      isRead: Boolean(entries[index]?.file || entries[index]?.missing),
    }));
    const own = lanes ? values.find(({ set }) => set === shownIn)?.value : values[0]?.value;
    if (!shown || !own) return detail;
    const settings = { namespaceCharacter: config?.namespaceCharacter };
    const { kind } = files[0];
    let entity = expand(kind, own, settings);
    for (const field of (lanes && ENVIRONMENT_FIELDS[shown.type]) || []) {
      const byEnvironment = Object.fromEntries(
        values.flatMap(({ set, value, isRead }) => {
          // One that is still being read is as the page has it, not without what it is there for
          const saved = (shown.entity[field] as Value | undefined)?.[set!];
          const now = isRead || value ? value && expand(kind, value, settings)[field] : saved;
          return now === undefined ? [] : [[set, now]];
        }),
      );
      entity = {
        ...entity,
        [field]: Object.keys(byEnvironment).length > 0 ? byEnvironment : undefined,
      };
    }
    if (shown.type === "test") {
      const scenario = kind === "scenario" ? { scenario: shown.key } : {};
      entity = { ...entity, ...scenario, key: shown.key };
    }
    if (detail && equal(entity, detail.entity)) return detail;
    return {
      environments: manifest?.projectConfig.environments,
      ...shown,
      entity,
      saved: shown.entity,
    };
    // The rest follows from these, and is made anew every time
  }, [detail, type, key, entries, config, manifest]);
};

export interface Field<Type = unknown> {
  /** What is there, as its author would write it */
  value: Type | undefined;
  /** What the file has in its place */
  original: Type | undefined;
  changed: boolean;
  /** Not in the file yet, such as a rule that was added */
  added: boolean;
  problems: InstructionIssue[];
  definition: Definition;
  /** When the definition was saved last, if it was */
  savedAt?: number;
  /** Puts what the file has back in its place */
  putBack: () => void;
  /** Puts another value there, or takes it out when it is undefined */
  set: (value: Type | undefined, step?: string) => void;
  /** Changes what is there, or something elsewhere in the definition along with it */
  update: (change: (value: Type | undefined) => Type | undefined, step?: string) => void;
}

/** The file a page is about, or the one of the environment it shows where each has its own */
export function useCurrentFile() {
  const { definition } = useLocate()([]);
  return { definition, entry: useEntry(definition) };
}

/** Every file of the definition a page is about, which may not have one in each environment */
export function useFiles(): Definition[] {
  const shown = useShown();
  const manifest = useOptionalCatalog()?.manifest;
  const files = getFiles(shown, manifest);
  const entries = useEntries(files);
  return files.filter((_, index) => files.length === 1 || entries[index]?.file);
}

/** Changes whatever is at a place of the definition a page shows */
type ChangeAt = (at: Path, change: (value: unknown) => unknown, step?: string) => void;

export function useChange(): ChangeAt {
  const locateAt = useLocate();
  const inherit = useOptionalCatalog()?.manifest.projectConfig.inheritEnvironments;
  return (at, change, step) => {
    const { definition, path } = locateAt(at);
    drafts.change(
      definition,
      (whole) =>
        followNames(
          whole,
          changeAt(withOwnEntry(whole, path, inherit), path, change, true) as Value,
        ),
      step && `${path.join("/")} ${step}`,
    );
  };
}

/**
 * Puts back a part of what the file has and the page has not, whatever else was changed. It is
 * told by the file without that part, which `without` makes of it.
 */
export function usePutBack() {
  const locateAt = useLocate();
  const inherit = useOptionalCatalog()?.manifest.projectConfig.inheritEnvironments;
  return (at: Path, without: (file: Value, path: Path, now: Value) => Value) => {
    const { definition, path } = locateAt(at);
    const base = drafts.get(definition)?.draft?.base.value;
    if (!base) return;
    const file = withOwnEntry(base, path, inherit);
    drafts.change(definition, (whole) => {
      const now = withOwnEntry(whole, path, inherit);
      return merge(without(file, path, now), now, file).value as Value;
    });
  };
}

/** What a page has at a place now, where it is needed outside of drawing it */
export function useRead() {
  const locateAt = useLocate();
  const inherit = useOptionalCatalog()?.manifest.projectConfig.inheritEnvironments;
  return (at: Path): unknown => {
    const { definition, path } = locateAt(at);
    const value = valueOf(drafts.get(definition));
    return value && getAt(withOwnEntry(value, path, inherit), path);
  };
}

/** The lists that each environment has one of */
const BY_ENVIRONMENT = ["rules", "force", "overrides"];

/**
 * What a place is of, as in "of germany in production", for whoever goes by the names of controls
 * alone. There is one for each row on a page, and they look alike to anyone who cannot see it.
 */
export function useWhose(at: Path): string {
  const read = useRead();
  const [list, environment] = at;
  const depth = at.map((part) => typeof part).lastIndexOf("number") + 1;
  const row = depth > 0 ? (read(at.slice(0, depth)) as Value | undefined) : undefined;
  const name = row?.key ?? row?.value;
  const isIn = BY_ENVIRONMENT.includes(String(list)) && typeof environment === "string";
  return [
    depth > 0 && ` of ${typeof name === "string" ? name : `number ${Number(at[depth - 1]) + 1}`}`,
    isIn && ` in ${environment}`,
  ]
    .filter(Boolean)
    .join("");
}

/** What somebody is typing over, and what was there before they began to */
let typedOver: { id: string; before: unknown } | undefined;
const typists = new Set<() => void>();

function putTypedOver(next: typeof typedOver) {
  typedOver = next;
  typists.forEach((listener) => listener());
}

const useTextId = () => {
  const locateAt = useLocate();
  return (at: Path) => {
    const { definition, path } = locateAt(at);
    return `${idOf(definition)} ${toId(path)}`;
  };
};

/** Has the page keep in place what somebody is typing over */
export function useTypingOver(at: Path, isOpen: boolean) {
  const [id, read] = [useTextId()(at), useRead()];
  React.useLayoutEffect(() => {
    if (!isOpen) return;
    putTypedOver({ id, before: read(at) });
    return () => putTypedOver(undefined);
  }, [isOpen, id]);
}

export const useSettled: Editorial["useSettled"] = () => {
  const getId = useTextId();
  const now = React.useSyncExternalStore(
    (listener) => {
      typists.add(listener);
      return () => typists.delete(listener);
    },
    () => typedOver,
  );
  return <Value,>(at: Path, value: Value) =>
    now && now.id === getId(at) ? (now.before as Value) : value;
};

/** How many places are being written in with something half said there */
let writing = 0;
const writers = new Set<() => void>();

/** Something is still being written, so what is wrong in the meantime is not worth a word yet */
export function useWriting(active: boolean) {
  React.useEffect(() => {
    if (!active) return;
    const count = (by: number) => {
      writing += by;
      writers.forEach((listener) => listener());
    };
    count(1);
    return () => count(-1);
  }, [active]);
}

export function useIsWriting() {
  return React.useSyncExternalStore(
    (listener) => {
      writers.add(listener);
      return () => writers.delete(listener);
    },
    () => writing > 0,
  );
}

type Opener = (hint?: string) => void;
/**
 * Places that can be opened from elsewhere, and one that is to open once it is on the page. What is
 * shown more than once, as in every case of a matrix, is opened where it comes first.
 */
const openers = new Map<string, Opener[]>();
let awaited: { id: string; hint?: string } | undefined;
const toId = (at: Path) => at.join("\u0000");

/** What is about to be saved, as the bar shows it */
export const REVIEW: Path = ["what changes"];

/** Opens a place for changing it, such as the name of a rule that was only just added */
export function openAt(at: Path, hint?: string) {
  const id = toId(at);
  const wanted = (awaited = { id, hint });
  // Whoever is there once what was just changed is drawn, as a row may only then have its place.
  // One that is still to come, as after leaving for another page, finds it waiting.
  window.setTimeout(() => {
    const [open] = openers.get(id) || [];
    if (!open || awaited !== wanted) return;
    awaited = undefined;
    open(hint);
  });
}

export function useOpened(at: Path, open: Opener) {
  const id = toId(at);
  const latest = React.useRef(open);
  React.useEffect(() => {
    latest.current = open;
  });
  React.useEffect(() => {
    const opener = (hint?: string) => latest.current(hint);
    openers.set(id, [...(openers.get(id) || []), opener]);
    if (awaited?.id === id) {
      const { hint } = awaited;
      awaited = undefined;
      opener(hint);
    }
    return () => {
      const others = openers.get(id)!.filter((each) => each !== opener);
      if (others.length > 0) openers.set(id, others);
      else openers.delete(id);
    };
  }, [id]);
}

/** The same for what is on the page already, where it is enough to go to a control in it */
export function useReached<Element extends HTMLElement>(at: Path, getSelector: () => string) {
  const ref = React.useRef<Element | null>(null);
  useOpened(at, () => ref.current?.querySelector<HTMLElement>(getSelector())?.focus());
  return ref;
}

/** What is said next of a row that was added, once it is said who it is for */
export function openNext(at: Path, row: Value) {
  const next = ["percentage", "enabled", "mutate", "value", "message"].find((name) => name in row);
  if (next) openAt([...at, next]);
}

/** One place in the definition a page shows: what is there, and how to change it */
export function useField<Type = unknown>(at: Path): Field<Type> {
  const locateAt = useLocate();
  const inherit = useOptionalCatalog()?.manifest.projectConfig.inheritEnvironments;
  const { definition, path } = locateAt(at);
  const entry = useEntry(definition);
  const changeAtPath = useChange();
  const update: Field<Type>["update"] = (change, step) =>
    changeAtPath(at, change as (value: unknown) => unknown, step);

  const current = valueOf(entry);
  const value = current && (getAt(withOwnEntry(current, path, inherit), path) as Type | undefined);
  const base = entry?.draft?.base.value ?? entry?.file?.value;
  const original =
    current &&
    (getCounterpart(
      withOwnEntry(current, path, inherit),
      base && withOwnEntry(base, path, inherit),
      path,
    ) as Type | undefined);
  const changed = Boolean(entry?.draft) && !equal(value, original);

  return {
    value,
    original,
    changed,
    added: changed && original === undefined,
    problems: getProblemsAt(entry, path),
    definition,
    savedAt: entry?.savedAt,
    putBack: () => update(() => original),
    update,
    set: (next, step) => update(() => next, step),
  };
}

const NO_PROBLEMS: InstructionIssue[] = [];

/** The problems at a place or anywhere in it, by where the response says they are */
function getProblemsAt(entry: Entry | undefined, path: Path): InstructionIssue[] {
  const problems = entry?.lastCheck?.problems;
  if (!entry?.draft || !problems?.length) return NO_PROBLEMS;
  const parts = getPointerParts(entry.draft.value, path);
  return problems.filter((issue) => {
    if (!issue.path) return false;
    const tokens = fromPointer(issue.path);
    return parts.every((candidates, index) => candidates.includes(tokens[index]));
  });
}

/** What each part of a path may be called in a pointer: its position, and its name if it has one */
function getPointerParts(value: Value, path: Path): string[][] {
  return path.map((part, index) => {
    const list = getAt(value, path.slice(0, index));
    if (!Array.isArray(list)) return [String(part)];
    const name = identityOf(list[Number(part)], path[index - 1]);
    return name === undefined ? [String(part)] : [String(part), `@${name}`];
  });
}
