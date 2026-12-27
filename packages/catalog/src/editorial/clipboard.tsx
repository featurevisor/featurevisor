import * as React from "react";
import { createPortal } from "react-dom";

import { copyText } from "../components/copyButton";
import type { Listed, Path } from "../editable";
import { getLastKey, isMac } from "../platform";
import { getFreeName, getNames } from "./names";
import { canHaveOverrides } from "./ownSettings";
import { bringIntoView, type Action, type Option } from "./parts";
import {
  findRows,
  findSettings,
  findVariables,
  joinNames,
  nameRows,
  readPiece,
  tellWhere,
  withRows,
  withSettings,
  writePiece,
} from "./pieces";
import { getValueKind, resolveSchema, type Read, type Schema } from "./schemas";
import { drafts, useChange, useFormat, useRead } from "./state";
import { isObject, type Value } from "./values";

/*
 * Copying and pasting whatever is pointed at, or has the keyboard. There is nothing to select and
 * no mode to be in: a rule under the pointer is copied by the keys that copy, as the text that its
 * file has for it, and goes after the one that is pointed at next, on this page or on another.
 */

/** What becomes of something that is pasted, where it has a place */
export interface Taken {
  /** What it is called, after “Paste” */
  label: string;
  detail?: string;
  run: () => Outcome;
}

interface Outcome {
  /** Where it is now, by its place in the file or on the page, and how many there are of it */
  at?: Path;
  find?: () => Element | null | undefined;
  count?: number;
  /** What was left out, as there is nothing of that name here */
  missing?: string[];
}

interface Clip {
  /** Where it is in the file, where it is not an item of a value that is open */
  at?: Path;
  /** What it is called, after “Copied” */
  label: string;
  /** What there is to copy, where that is anything */
  read?: () => unknown;
  /** Without it, where it can be taken away */
  remove?: () => void;
  /** What it makes of something, which may have been copied as one or more items of a list */
  take?: (piece: unknown, isItem: boolean) => Taken | undefined;
  /** Whether one more of it can stand after it, which a setting cannot */
  canRepeat?: boolean;
  /** At the end of a list, which something goes into wherever on the page it is pasted */
  isList?: boolean;
  format: () => "yml" | "json" | undefined;
}

const clips = new Map<string, Clip>();
const toId = (at: Path) => at.join("\u0000");

/** What was copied last, for menus and lists to offer it by name */
interface Copied {
  label: string;
  piece: unknown;
  text: string;
  isItem: boolean;
}

/** What is said beside the pointer or the keyboard, and what it is about */
interface Said {
  text?: string;
  x: number;
  y: number;
  around?: DOMRect;
}

function createStore<State>() {
  let state: State | undefined;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set(next: State | undefined) {
      state = next;
      listeners.forEach((listener) => listener());
    },
    use: () =>
      React.useSyncExternalStore(
        (listener) => {
          listeners.add(listener);
          return () => void listeners.delete(listener);
        },
        () => state,
      ),
  };
}

const copied = createStore<Copied>();
const said = createStore<Said>();

/** Where the pointer is, which is where whoever uses it looks */
let pointer = { x: 0, y: 0 };

/** Just below whatever has the keyboard, or beside the pointer */
function getOrigin(isByKeyboard: boolean) {
  const box = isByKeyboard && document.activeElement?.getBoundingClientRect();
  return box ? { x: box.left, y: box.bottom + 6 } : { x: pointer.x + 12, y: pointer.y + 18 };
}

const findElement = (id: string) =>
  document.querySelector<HTMLElement>(`[data-clip=${JSON.stringify(id)}]`);

/**
 * Around some elements, however far the page is scrolled. A row that goes from edge to edge of its
 * card keeps it within its own lines, and anything else has a little room.
 */
function getArea(first: Element, last = first) {
  const { left, top, width } = first.getBoundingClientRect();
  const { bottom } = last.getBoundingClientRect();
  const card = first.parentElement?.closest(".card")?.getBoundingClientRect();
  const isRow = card && width > card.width - 16;
  const [x, y] = isRow ? [-4, -4] : [8, 6];
  return new DOMRect(
    left + window.scrollX - x,
    top + window.scrollY - y,
    width + 2 * x,
    bottom - top + 2 * y,
  );
}

function copy(id: string, clip: Clip, isByKeyboard: boolean, isCut = false) {
  const piece = clip.read?.();
  if (piece === undefined) return;
  const text = writePiece(piece, clip.format());
  const onCopied = () => {
    copied.set({ label: clip.label, piece, text, isItem: !clip.at });
    const element = findElement(id);
    said.set({
      ...getOrigin(isByKeyboard),
      text: `${isCut ? "Cut" : "Copied"} ${clip.label}`,
      // Of what is cut there is nothing left to be around
      around: isCut ? undefined : element && getArea(element),
    });
    if (isCut) clip.remove?.();
  };
  void copyText(text).then(onCopied, () =>
    drafts.setNotice({ text: `The browser did not copy ${clip.label}`, tone: "danger" }),
  );
}

/** What was pasted and is still to be drawn, which is shown where it came to once it is */
let arriving: (Required<Pick<Outcome, "find" | "count">> & { isByKeyboard: boolean }) | undefined;

function paste(taken: Taken, isByKeyboard: boolean) {
  const { at, find = at && (() => findAt(at)), count = 1, missing = [] } = taken.run();
  if (missing.length > 0) {
    drafts.setNotice({
      text: find
        ? `Pasted without ${joinNames(missing)}, which this feature does not have`
        : `This feature has no ${joinNames(missing, "or")}`,
      tone: "danger",
    });
  }
  if (find) show(find, count, isByKeyboard);
}

function show(find: NonNullable<Outcome["find"]>, count: number, isByKeyboard: boolean) {
  arriving = { find, count, isByKeyboard };
  // It may be there already, where it took the place of another
  setTimeout(arrive);
}

/** Shows what came all at once, and how far it goes, from where whoever has no pointer goes on */
export function showArrived(at: Path, count = 1) {
  show(() => findAt(at), count, getLastKey() !== undefined);
}

function findAt(at: Path) {
  const isThere = (clip: Clip) => !clip.isList && clip.at && toId(clip.at) === toId(at);
  const [id] = [...clips].find(([, clip]) => isThere(clip)) ?? [];
  return id && findElement(id);
}

function arrive() {
  const element = arriving?.find();
  if (!arriving || !element) return;
  const { count, isByKeyboard } = arriving;
  arriving = undefined;
  let last: Element = element;
  for (let index = 1; index < count && last.nextElementSibling; index++) {
    last = last.nextElementSibling;
  }
  bringIntoView(element, last);
  said.set({ x: 0, y: 0, around: getArea(element, last) });
  // One that is open has the keyboard in it by itself
  if (!isByKeyboard || element.contains(document.activeElement)) return;
  // Its own menu, rather than that of something in it
  [...element.querySelectorAll<HTMLElement>("[aria-haspopup=menu]")]
    .find((button) => button.closest("[data-clip]") === element)
    ?.focus({ preventScroll: true });
}

/** One more of what is pointed at, after it, whatever was copied before */
function repeat(clip: Clip, isByKeyboard: boolean) {
  const taken = clip.take?.(clip.read?.(), !clip.at);
  if (taken) paste(taken, isByKeyboard);
}

export const DUPLICATE_KEYS = isMac() ? "⇧⌥↓" : "Shift Alt ↓";
const COPY_KEYS = isMac() ? "⌘C" : "Ctrl C";
const PASTE_KEYS = isMac() ? "⌘V" : "Ctrl V";

/**
 * Something that can be copied, or that something can be pasted at. `place` goes on its element,
 * and `actions` in its menu.
 */
export function useClip(props: Omit<Clip, "format">) {
  const id = React.useId();
  const format = useFormat();
  const held = copied.use();
  const clip: Clip = { ...props, format };
  const latest = React.useRef(clip);
  React.useEffect(() => {
    latest.current = clip;
    clips.set(id, clip);
    // Once every other row knows where it has moved to
    if (arriving) setTimeout(arrive);
  });
  React.useEffect(() => () => void clips.delete(id), [id]);

  const taken = held && props.take?.(held.piece, held.isItem);
  const isByKeyboard = () => getLastKey() !== undefined;
  const actions: Action[] = [
    ...(props.read
      ? [{ label: "Copy", keys: COPY_KEYS, run: () => copy(id, latest.current, isByKeyboard()) }]
      : []),
    ...(taken
      ? [
          {
            label: `Paste ${taken.label}`,
            detail: taken.detail,
            keys: PASTE_KEYS,
            run: () => paste(taken, isByKeyboard()),
          },
        ]
      : []),
  ];
  return { place: { "data-clip": id }, actions };
}

/**
 * An item of a list that is open to be changed: a row of a table, or whatever else stands there.
 * It is copied as its list has it, so that it is one more of any other list of its kind.
 */
export function useItemClip(props: {
  label: string;
  read: () => unknown;
  remove?: () => void;
  /** Puts something after it, where that is of its kind */
  insert: (piece: unknown) => { count: number; run: () => void } | undefined;
}) {
  const { insert, ...clip } = props;
  const { place } = useClip({
    ...clip,
    canRepeat: true,
    take: (piece) => {
      const found = insert(piece);
      if (!found) return undefined;
      return {
        label: found.count === 1 ? "an item" : `${found.count} items`,
        run: () => {
          found.run();
          const find = () => findElement(place["data-clip"])?.nextElementSibling;
          return { find, count: found.count };
        },
      };
    },
  });
  return place;
}

/** The items there are in what is pasted, where all of them are of the kind that a list has */
export function toItems(piece: unknown, schema: Schema | undefined, read: Read, like: unknown) {
  const isLike = (each: unknown) =>
    schema ? isValueOf(schema, each, read) : isObject(each) === isObject(like);
  const items = Array.isArray(piece) ? (piece as unknown[]) : [piece];
  return items.length > 0 && items.every(isLike) ? items : undefined;
}

/** What a value as a whole makes of what is pasted: it is that from now on, or has it as well */
export function takeValue(
  value: unknown,
  schema: Schema | undefined,
  read: Read,
  label: string,
  say: (next: unknown) => void,
) {
  return (
    piece: unknown,
    isItem: boolean,
  ): (Omit<Taken, "run"> & { run: () => void }) | undefined => {
    const list = resolveSchema(schema, read);
    if (Array.isArray(value) && (isItem || !Array.isArray(piece))) {
      const items = toItems(piece, list?.items as Schema | undefined, read, value[0]);
      return (
        items && {
          label: items.length === 1 ? "an item" : `${items.length} items`,
          detail: `At the end of ${label}`,
          run: () => say([...(value as unknown[]), ...items]),
        }
      );
    }
    return !isItem && isValueOf(schema, piece, read)
      ? { label: `as the ${label}`, run: () => say(piece) }
      : undefined;
  };
}

const PASTE = "\u0000paste";

/** The same for a list to choose from, which has it first and takes it as text as well */
export function usePasting(take: (piece: unknown) => Taken | undefined, onDone?: () => void) {
  const held = copied.use();
  const taken = held && take(held.piece);
  const finish = (next: Taken) => {
    onDone?.();
    paste(next, true);
  };
  return {
    options: taken
      ? [{ value: PASTE, label: `Paste ${taken.label}`, icon: "paste" } as Option]
      : [],
    /** Whether that is what was chosen, and is done */
    choose: (chosen: string) => {
      if (chosen !== PASTE || !taken) return false;
      finish(taken);
      return true;
    },
    /** Whether a text that is pasted is one, rather than something to look for */
    onPaste: (text: string) => {
      const piece = readPiece(text);
      const next = piece !== undefined && take(piece);
      if (next) finish(next);
      return Boolean(next);
    },
  };
}

/** What a list of the page makes of something that is pasted, after one of its rows or at its end */
export function useTake(at: Path, what: Listed) {
  const read = useRead();
  const change = useChange();
  return (piece: unknown, after?: number): Taken | undefined => {
    if (what === "variable") {
      const found = findVariables(piece);
      if (!found) return undefined;
      const names = Object.keys(found);
      return {
        label: names.length === 1 ? `variable ${names[0]}` : `${names.length} variables`,
        run: () => {
          const taken = getNames(read(at));
          const added = names.map((name) => {
            const free = getFreeName(name, taken);
            taken.push(free);
            return [free, found[name]] as const;
          });
          change(at, (now) => ({ ...((now as Value) || {}), ...Object.fromEntries(added) }));
          return { at: [...at, added[0][0]] };
        },
      };
    }
    const rows = findRows(piece, what);
    if (!rows) return undefined;
    return {
      label: nameRows(what, rows),
      detail: after === undefined ? undefined : "After this one",
      run: () => {
        const list = read(at);
        const next = withRows(
          (read([]) as Value) || {},
          what,
          Array.isArray(list) ? list : [],
          rows,
          after,
        );
        change(at, () => next.list);
        return { at: [...at, next.index], count: rows.length, missing: next.missing };
      },
    };
  };
}

/** What a rule, a force entry or a variation makes of variables that another one sets */
export function useTakeSettings(at: Path) {
  const read = useRead();
  const change = useChange();
  return (piece: unknown): Taken | undefined => {
    const feature = (read([]) as Value) || {};
    const found = findSettings(feature, piece);
    const row = found && (read(at) as Value | undefined);
    if (!row) return undefined;
    const next = withSettings(feature, row, found, canHaveOverrides(at));
    const { names, missing } = next;
    if (names.length + missing.length === 0) return undefined;
    return {
      label: joinNames(names.length > 0 ? names : missing),
      run: () => {
        if (names.length === 0) return { missing };
        change(at, () => next.row);
        return { at: [...at, "variables", names[0]], count: names.length, missing };
      },
    };
  };
}

/** Whether something that is pasted is a value of a schema, going by its outside */
export function isValueOf(schema: Schema | undefined, piece: unknown, read: Read) {
  const resolved = resolveSchema(schema, read);
  const kind = getValueKind(resolved);
  const properties = isObject(resolved?.properties) ? Object.keys(resolved.properties) : [];
  if (kind === "object" && isObject(piece) && properties.length > 0) {
    return Object.keys(piece).every((name) => properties.includes(name));
  }
  // Where anything goes, a rule is still a rule
  if (tellWhere(piece)) return false;
  if (kind === "array") return Array.isArray(piece);
  return kind === "json" || kind === "any" || (kind === "object" && isObject(piece));
}

const isInField = (target: EventTarget | null) =>
  target instanceof Element &&
  Boolean(target.closest("input, textarea, select, [contenteditable]"));

/**
 * Whether a field is one of an item's, with nothing selected in it. The keys then have no text to
 * act on, and are for the whole item, as they are for a whole line in an editor of code.
 */
const isForItem = (target: EventTarget | null, [clip]: Clip[]) =>
  (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) &&
  !target.closest("[data-code]") &&
  target.selectionStart === target.selectionEnd &&
  clip !== undefined &&
  !clip.at;

/** What has the keyboard where that can be seen, or else what the pointer is on */
function findPointedAt() {
  const { activeElement } = document;
  const isByKeyboard = Boolean(
    activeElement?.matches(":focus-visible") && activeElement.closest("[data-clip]"),
  );
  const hovered = document.querySelectorAll(":hover");
  return { isByKeyboard, element: isByKeyboard ? activeElement : hovered[hovered.length - 1] };
}

/** Everything it is in that is one, from the inside out */
function listClips(element: Element | null | undefined): Array<[string, Clip]> {
  const place = element?.closest("[data-clip]");
  if (!place) return [];
  const id = place.getAttribute("data-clip")!;
  const clip = clips.get(id);
  return [...(clip ? [[id, clip] as [string, Clip]] : []), ...listClips(place.parentElement)];
}

/** Whether something is open over the page that it is not a part of */
const isCovered = (element: Element | null | undefined) =>
  [...document.querySelectorAll("[role=dialog], [role=menu]")].some(
    (layer) => !element || !layer.contains(element),
  );

/** Moves what is pointed at, as its own keys do where it has the keyboard, or adds one more of it */
function onLineKey(event: KeyboardEvent) {
  const { element, isByKeyboard } = findPointedAt();
  if (event.defaultPrevented || isCovered(element)) return;
  if (event.shiftKey) {
    const found = listClips(element).find(([, clip]) => clip.canRepeat);
    if (event.key !== "ArrowDown" || !found) return;
    event.preventDefault();
    return repeat(found[1], isByKeyboard);
  }
  if (isByKeyboard || isInField(event.target)) return;
  const grip = element?.closest("[data-sort]")?.querySelector(":scope > [data-grip]");
  if (!grip) return;
  event.preventDefault();
  grip.dispatchEvent(new KeyboardEvent("keydown", { key: event.key, bubbles: true }));
}

function onKeyDown(event: KeyboardEvent) {
  if (event.altKey && !event.metaKey && !event.ctrlKey && /^Arrow(Up|Down)$/.test(event.key)) {
    return onLineKey(event);
  }
  const isCommand = isMac() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  const key = event.key.toLowerCase();
  if (!isCommand || event.shiftKey || event.altKey || !["c", "x"].includes(key)) return;
  const { element, isByKeyboard } = findPointedAt();
  const around = listClips(element);
  if (isCovered(element)) return;
  // Words that are selected are what is to be copied, here as anywhere
  if (isInField(event.target)) {
    if (
      !isForItem(
        event.target,
        around.map(([, clip]) => clip),
      )
    )
      return;
  } else if (window.getSelection()?.isCollapsed === false) return;
  const isCut = key === "x";
  const found = around.find(([, clip]) => clip.read && (!isCut || clip.remove));
  if (!found) return;
  event.preventDefault();
  copy(...found, isByKeyboard, isCut);
}

function onPaste(event: ClipboardEvent) {
  const { element, isByKeyboard } = findPointedAt();
  const around = listClips(element).map(([, clip]) => clip);
  if (isCovered(element)) return;
  const text = event.clipboardData?.getData("text/plain") || "";
  // The same as was copied here, whatever else has the clipboard now
  const held = copied.get()?.text === text ? copied.get() : undefined;
  const isItem = Boolean(held?.isItem);
  // In a field text is text, unless it was an item that was copied and is wanted after this one
  if (isInField(event.target) && !(isItem && isForItem(event.target, around))) return;
  const piece = held ? held.piece : readPiece(text);
  if (piece === undefined) return;
  const lists = [...clips.values()].filter((clip) => clip.isList);
  const takes = (all: Clip[]) => all.flatMap((clip) => clip.take?.(piece, isItem) ?? []);
  const [pointedAt] = takes(around);
  const others = pointedAt ? [] : takes(lists);
  const taken = pointedAt ?? (others.length === 1 ? others[0] : undefined);
  if (taken) {
    event.preventDefault();
    return paste(taken, isByKeyboard);
  }
  const where =
    others.length > 1
      ? "Point at the one it goes after"
      : (tellWhere(piece) ??
        (around.length > 0 ? "What was copied is none of the kind that goes here" : undefined));
  if (where) drafts.setNotice({ text: where, tone: "danger" });
}

/** How long it is read, and gone by itself */
const SAID_TIME = 1600;

/** Listens for the keys on every page, and says what came of them where they were pressed */
export function ClipboardLayer() {
  const now = said.use();
  React.useEffect(() => {
    const onPointerMove = ({ clientX: x, clientY: y }: PointerEvent) => (pointer = { x, y });
    document.addEventListener("pointermove", onPointerMove, { passive: true });
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("paste", onPaste);
    return () => {
      document.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("paste", onPaste);
    };
  }, []);
  React.useEffect(() => {
    if (!now) return;
    const timer = window.setTimeout(() => said.set(undefined), SAID_TIME);
    return () => window.clearTimeout(timer);
  }, [now]);

  const { around, text } = now ?? {};
  return (
    <>
      {around &&
        createPortal(
          <div
            key={`${around.top} ${now!.x} ${now!.y}`}
            aria-hidden="true"
            className="copied-around pointer-events-none absolute z-20 rounded-lg ring-1 ring-accent"
            style={{
              left: around.left,
              top: around.top,
              width: around.width,
              height: around.height,
            }}
          />,
          document.body,
        )}
      <div role="status">
        {text && (
          <span
            key={`${now!.x} ${now!.y}`}
            className="pop-in pointer-events-none fixed z-[70] max-w-[min(22rem,calc(100vw-1rem))] truncate rounded-md bg-slate-900 px-2 py-1 text-xs font-medium text-white shadow-tip dark:bg-slate-200"
            style={{
              left: Math.max(8, Math.min(now!.x, window.innerWidth - 180)),
              top: Math.min(now!.y, window.innerHeight - 36),
            }}
          >
            {text}
          </span>
        )}
      </div>
    </>
  );
}
