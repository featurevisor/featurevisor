import * as React from "react";
import { createPortal } from "react-dom";

import { copyText } from "../components/copyButton";
import type { Listed, Path } from "../editable";
import { getLastKey, isMac } from "../platform";
import { getFreeName, getNames } from "./names";
import { getFormat } from "./outline";
import { canHaveOverrides } from "./ownSettings";
import type { Action, Option } from "./parts";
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
import { drafts, useChange, useLocate, useRead } from "./state";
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
  /** Where it is now, and how many there are of it */
  at?: Path;
  count?: number;
  /** What was left out, as there is nothing of that name here */
  missing?: string[];
}

interface Clip {
  at: Path;
  /** What it is called, after “Copied” */
  label: string;
  /** What there is to copy, where that is anything */
  read?: () => unknown;
  /** Without it, where it can be taken away */
  remove?: () => void;
  take?: (piece: unknown) => Taken | undefined;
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

/** Where some elements are on the page, however far that is scrolled */
function getArea(first: Element, last = first) {
  const { left, top, width } = first.getBoundingClientRect();
  const { bottom } = last.getBoundingClientRect();
  return new DOMRect(left + window.scrollX, top + window.scrollY, width, bottom - top);
}

function copy(id: string, clip: Clip, isByKeyboard: boolean, isCut = false) {
  const piece = clip.read?.();
  if (piece === undefined) return;
  const onCopied = () => {
    copied.set({ label: clip.label, piece });
    const element = findElement(id);
    said.set({
      ...getOrigin(isByKeyboard),
      text: `${isCut ? "Cut" : "Copied"} ${clip.label}`,
      // Of what is cut there is nothing left to be around
      around: isCut ? undefined : element && getArea(element),
    });
    if (isCut) clip.remove?.();
  };
  void copyText(writePiece(piece, clip.format())).then(onCopied, () =>
    drafts.setNotice({ text: `The browser did not copy ${clip.label}`, tone: "danger" }),
  );
}

/** What was pasted and is still to be drawn, which is shown where it came to once it is */
let arriving: { id: string; count: number; isByKeyboard: boolean } | undefined;

function paste(taken: Taken, isByKeyboard: boolean) {
  const { at, count = 1, missing = [] } = taken.run();
  if (missing.length > 0) {
    drafts.setNotice({
      text: at
        ? `Pasted without ${joinNames(missing)}, which this feature does not have`
        : `This feature has no ${joinNames(missing, "or")}`,
      tone: "danger",
    });
  }
  if (!at) return;
  arriving = { id: toId(at), count, isByKeyboard };
  // It may be there already, where it took the place of another
  setTimeout(arrive);
}

function arrive() {
  if (!arriving) return;
  const { id, count, isByKeyboard } = arriving;
  const [key] = [...clips].find(([, clip]) => toId(clip.at) === id && !clip.isList) ?? [];
  const element = key && findElement(key);
  if (!element) return;
  arriving = undefined;
  const isOutOfView = (y: number) => y < 0 || y > window.innerHeight;
  const { top: above, bottom: below } = element.getBoundingClientRect();
  // Where it starts is what says what it is, so that is what is seen of a tall one
  if (isOutOfView(above) || isOutOfView(below)) element.scrollIntoView({ block: "start" });
  let last: Element = element;
  for (let index = 1; index < count && last.nextElementSibling; index++) {
    last = last.nextElementSibling;
  }
  said.set({ x: 0, y: 0, around: getArea(element, last) });
  if (!isByKeyboard) return;
  // Its own menu, rather than that of something in it
  [...element.querySelectorAll<HTMLElement>("[aria-haspopup=menu]")]
    .find((button) => button.closest("[data-clip]") === element)
    ?.focus({ preventScroll: true });
}

const COPY_KEYS = isMac() ? "⌘C" : "Ctrl C";
const PASTE_KEYS = isMac() ? "⌘V" : "Ctrl V";

/**
 * Something that can be copied, or that something can be pasted at. `place` goes on its element,
 * and `actions` in its menu.
 */
export function useClip(props: Omit<Clip, "format">) {
  const id = React.useId();
  const locate = useLocate();
  const held = copied.use();
  const clip: Clip = {
    ...props,
    format: () => getFormat(drafts.get(locate(props.at).definition)?.file?.path),
  };
  const latest = React.useRef(clip);
  React.useEffect(() => {
    latest.current = clip;
    clips.set(id, clip);
    // Once every other row knows where it has moved to
    if (arriving?.id === toId(props.at)) setTimeout(arrive);
  });
  React.useEffect(() => () => void clips.delete(id), [id]);

  const taken = held && props.take?.(held.piece);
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

const isBusy = () => Boolean(document.querySelector("[role=dialog], [role=menu]"));

function onKeyDown(event: KeyboardEvent) {
  const isCommand = isMac() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  const key = event.key.toLowerCase();
  if (!isCommand || event.shiftKey || event.altKey || !["c", "x"].includes(key)) return;
  // Words that are selected are what is to be copied, here as anywhere
  if (isInField(event.target) || isBusy() || window.getSelection()?.isCollapsed === false) return;
  const { element, isByKeyboard } = findPointedAt();
  const isCut = key === "x";
  const found = listClips(element).find(([, clip]) => clip.read && (!isCut || clip.remove));
  if (!found) return;
  event.preventDefault();
  copy(...found, isByKeyboard, isCut);
}

function onPaste(event: ClipboardEvent) {
  if (isInField(event.target) || isBusy()) return;
  const piece = readPiece(event.clipboardData?.getData("text/plain") || "");
  if (piece === undefined) return;
  const { element, isByKeyboard } = findPointedAt();
  const lists = [...clips.values()].filter((clip) => clip.isList);
  const takes = (all: Clip[]) => all.flatMap((clip) => clip.take?.(piece) ?? []);
  const [pointedAt] = takes(listClips(element).map(([, clip]) => clip));
  const others = pointedAt ? [] : takes(lists);
  const taken = pointedAt ?? (others.length === 1 ? others[0] : undefined);
  if (taken) {
    event.preventDefault();
    return paste(taken, isByKeyboard);
  }
  const where = others.length > 1 ? "Point at the one it goes after" : tellWhere(piece);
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
              left: around.left - 8,
              top: around.top - 6,
              width: around.width + 16,
              height: around.height + 12,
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
