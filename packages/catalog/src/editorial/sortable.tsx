import * as React from "react";
import { flushSync } from "react-dom";

import { arrange, findNearest, moveItem, type Layout, type Place } from "./arrange";
import { EditIcon } from "./icons";

/** How far the pointer goes before what it holds is taken along, so that a press stays one */
const SLACK = 3;
/** How near the top or the bottom of the window a drag scrolls it, and how far each time */
const EDGE = 80;
const MOST_SCROLL = 16;
/** How long the others take to make room, and what is let go to settle there */
const GLIDE = 200;
const EASE = "cubic-bezier(0.23, 1, 0.32, 1)";

const isStill = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** How far to the side a row is taken before it goes in the one above it, or out of what it is in */
const ASIDE = 24;
/** How far in that is */
const STEP = 14;

/** Into the one before it once it is at `to`, with 1, or out of what it is in, with -1 */
export interface Shift {
  can: (from: number, to: number, by: number) => boolean;
  run: (from: number, to: number, by: number) => void;
}

/** How items look when they are lifted: rows of one card, cards themselves, or what has no ground */
type Look = "rows" | "cards" | "loose";

/** What of an item can have the keyboard, in the order it is in, but for the marks that come and go */
const FOCUSABLE = "button:not([data-put-back]), textarea, input, [tabindex='0']";

/** The items of a list, which its parent has as its own children */
const getRows = (parent: Element) => [
  ...parent.querySelectorAll<HTMLElement>(":scope > [data-sort]"),
];

/** Says something to whoever cannot see it move */
function announce(text: string) {
  let region = document.getElementById("sort-announcement");
  if (!region) {
    region = document.createElement("div");
    region.id = "sort-announcement";
    region.className = "sr-only";
    region.setAttribute("aria-live", "assertive");
    document.body.append(region);
  }
  region.textContent = text;
}

/**
 * Puts the items in another order, and has each glide there from where it was seen last. The page
 * draws them anew in between, so what glides is whatever stands at an item's new place.
 */
function glide(parent: Element, order: number[], change: () => void, lifted?: number) {
  const seen = getRows(parent).map((row) => row.getBoundingClientRect());
  (parent as HTMLElement).style.setProperty("--sort-ground", getGround(parent));
  settle(parent);
  flushSync(change);
  getRows(parent).forEach((row, position) => {
    const from = seen[order[position]];
    const { left, top } = row.getBoundingClientRect();
    const [x, y] = [from?.left - left, from?.top - top];
    if (!from || isStill() || !row.animate || (Math.abs(x) < 0.5 && Math.abs(y) < 0.5)) return;
    const isLifted = order[position] === lifted;
    if (isLifted) row.dataset.sort = "settling";
    const gliding = row.animate(
      [{ transform: `translate(${x}px, ${y}px)` }, { transform: "none" }],
      { duration: GLIDE, easing: EASE },
    );
    if (isLifted) gliding.onfinish = gliding.oncancel = () => (row.dataset.sort = "");
  });
}

/** Leaves every item where the page has it */
function settle(parent: Element) {
  delete (parent as HTMLElement).dataset.sorting;
  for (const row of getRows(parent)) {
    row.style.transform = "";
    row.dataset.sort = "";
  }
}

/** The first colour behind an element, as an item that is lifted needs one of its own */
function getGround(element: Element | null): string {
  for (let each = element; each; each = each.parentElement) {
    const { backgroundColor } = getComputedStyle(each);
    if (backgroundColor && !/^(transparent|rgba\(.*, 0\))$/.test(backgroundColor)) {
      return backgroundColor;
    }
  }
  return "";
}

const swallow = (event: Event) => {
  event.preventDefault();
  event.stopPropagation();
};

function startDrag(
  event: React.PointerEvent<HTMLElement>,
  options: {
    row: HTMLElement;
    layout: Layout;
    look: Look;
    onMove: (from: number, to: number) => void;
    getShift: () => Shift | undefined;
  },
) {
  const { row, layout, look, onMove, getShift } = options;
  const parent = row.parentElement!;
  const handle = event.currentTarget;
  const rows = getRows(parent);
  const index = rows.indexOf(row);
  // One that is still settling is measured where it will be
  for (const each of rows) for (const gliding of each.getAnimations?.() || []) gliding.finish();
  const box = parent.getBoundingClientRect();
  const places = rows.map((each): Place => {
    const { left, top, width, height } = each.getBoundingClientRect();
    return { left: left - box.left, top: top - box.top, width, height };
  });
  const own = places[index];
  const last = places[places.length - 1];
  const style = getComputedStyle(parent);
  const next = places[1];
  const spacing =
    layout === "rows"
      ? { x: 0, y: next ? next.top - places[0].top - places[0].height : 0 }
      : { x: parseFloat(style.columnGap) || 0, y: parseFloat(style.rowGap) || 0 };
  const order = rows.map((_, position) => position);
  const start = { x: event.clientX - box.left, y: event.clientY - box.top };
  let pointer = { x: event.clientX, y: event.clientY };
  let isLifted = false;
  let to = index;
  let aside = 0;
  let holder: HTMLElement | undefined;
  let frame = 0;

  function lift() {
    isLifted = true;
    // Only now, as a press that stays one is for what was pressed
    handle.setPointerCapture?.(event.pointerId);
    if (document.activeElement !== handle) (document.activeElement as HTMLElement | null)?.blur();
    getSelection()?.removeAllRanges();
    parent.style.setProperty("--sort-ground", getGround(parent));
    parent.dataset.sorting = look;
    row.dataset.sort = "lifted";
  }

  function draw() {
    const now = parent.getBoundingClientRect();
    const by = { x: pointer.x - now.left - start.x, y: pointer.y - now.top - start.y };
    if (!isLifted) {
      if (Math.hypot(by.x, by.y) < SLACK) return;
      lift();
    }
    // A row stays in its list, where a word may leave its line to get to another
    const at =
      layout === "rows"
        ? {
            left: own.left,
            top: Math.min(
              Math.max(own.top + by.y, places[0].top),
              last.top + last.height - own.height,
            ),
          }
        : { left: own.left + by.x, top: own.top + by.y };
    to = findNearest(places, index, at, layout, spacing, box.width);
    aside = Math.abs(by.x) < ASIDE ? 0 : Math.sign(by.x);
    if (!getShift()?.can(index, to, aside)) aside = 0;
    markHolder();
    if (aside) at.left = own.left + aside * STEP;
    const slots = arrange(places, moveItem(order, index, to), layout, spacing, box.width);
    rows.forEach((each, position) => {
      const { left, top } = position === index ? at : slots[position];
      const [x, y] = [left - places[position].left, top - places[position].top];
      each.style.transform = x || y ? `translate(${x}px, ${y}px)` : "";
    });
  }

  /** What it would be in, or come out of, once it is let go here */
  function markHolder() {
    const next =
      aside > 0
        ? moveItem(rows, index, to)[to - 1]
        : aside < 0
          ? parent.closest<HTMLElement>("[data-sort]")
          : undefined;
    if (next === holder) return;
    delete holder?.dataset.holds;
    holder = next ?? undefined;
    if (holder) holder.dataset.holds = aside > 0 ? "in" : "out";
  }

  /** Near an edge of the window, the page comes along for as long as the pointer stays there */
  function scroll() {
    const below = pointer.y - (window.innerHeight - EDGE);
    const above = EDGE - pointer.y;
    const near = Math.max(below, above);
    if (isLifted && near > 0) {
      const step = Math.ceil(Math.min(near / EDGE, 1) * MOST_SCROLL) * (below > above ? 1 : -1);
      const { scrollY } = window;
      window.scrollBy({ top: step, behavior: "instant" });
      if (window.scrollY !== scrollY) draw();
    }
    frame = requestAnimationFrame(scroll);
  }

  function end(isKept: boolean) {
    cancelAnimationFrame(frame);
    document.removeEventListener("pointermove", move);
    document.removeEventListener("pointerup", drop);
    document.removeEventListener("pointercancel", cancel);
    document.removeEventListener("keydown", press, { capture: true });
    if (!isLifted) return;
    delete holder?.dataset.holds;
    // Let go of over a button, it is no press of that button
    addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => removeEventListener("click", swallow, { capture: true }));
    // Leaving a field to take this one along may have taken an item out, and moved all after it
    const isThere = isKept && getRows(parent).length >= rows.length;
    if (isThere && aside) {
      settle(parent);
      flushSync(() => getShift()?.run(index, to, aside));
      return;
    }
    const isMoved = isThere && to !== index;
    glide(
      parent,
      isMoved ? moveItem(order, index, to) : order,
      () => isMoved && onMove(index, to),
      index,
    );
  }
  function move(each: PointerEvent) {
    pointer = { x: each.clientX, y: each.clientY };
    draw();
  }
  const drop = () => end(true);
  const cancel = () => end(false);
  function press(each: KeyboardEvent) {
    if (each.key !== "Escape") return;
    // It is the drag that ends, and nothing it goes on in
    each.preventDefault();
    each.stopPropagation();
    cancel();
  }

  document.addEventListener("pointermove", move);
  document.addEventListener("pointerup", drop);
  document.addEventListener("pointercancel", cancel);
  document.addEventListener("keydown", press, { capture: true });
  frame = requestAnimationFrame(scroll);
}

/**
 * An item that can be put elsewhere in its list, by its grip or with the arrow keys. The items are
 * children of one parent, each with what `item` gives on it, and `onMove` is told both places.
 */
export function useSortable(options: {
  /** What is moved, in a word or by its name */
  label: string;
  onMove: (from: number, to: number) => void;
  /** Where items hold others like themselves */
  shift?: Shift;
  layout?: Layout;
  look?: Look;
}) {
  const { label, shift, layout = "rows", look = layout === "words" ? "loose" : "rows" } = options;
  const ref = React.useRef<HTMLElement | null>(null);
  // By the time an item is let go, the list may have more in it than when it was taken
  const latest = React.useRef(options);
  React.useEffect(() => {
    latest.current = options;
  });

  /** Has the keyboard stay in what it moved, on the same part of it where that is one */
  function follow(moved: Element | null | undefined, from: number) {
    const next = moved?.querySelectorAll<HTMLElement>(FOCUSABLE)[from];
    (next ?? moved?.querySelector<HTMLElement>("[data-grip]"))?.focus({ preventScroll: true });
    if (next instanceof HTMLTextAreaElement) next.select();
    moved?.scrollIntoView({ block: "nearest" });
  }
  const getFocused = (row: Element) =>
    [...row.querySelectorAll(FOCUSABLE)].indexOf(document.activeElement!);

  function step(by: number) {
    const row = ref.current;
    const parent = row?.parentElement;
    if (!row || !parent) return;
    const rows = getRows(parent);
    const from = rows.indexOf(row);
    const to = from + by;
    if (to < 0 || to >= rows.length) return;
    const order = moveItem(
      rows.map((_, position) => position),
      from,
      to,
    );
    const focused = getFocused(row);
    glide(parent, order, () => options.onMove(from, to), from);
    follow(getRows(parent)[to], focused);
    announce(`${label}, ${to + 1} of ${rows.length}`);
  }

  function stepAside(by: number) {
    const row = ref.current;
    const parent = row?.parentElement;
    if (!row || !parent || !shift) return;
    const rows = getRows(parent);
    const from = rows.indexOf(row);
    if (!shift.can(from, from, by)) return;
    const holder = by > 0 ? rows[from - 1] : parent.closest("[data-sort]");
    const focused = getFocused(row);
    flushSync(() => shift.run(from, from, by));
    const isWithin = (each: Element) =>
      each.parentElement?.closest("[data-sort]") === holder &&
      each.matches("[data-row]") === row.matches("[data-row]");
    const moved =
      by > 0
        ? [...(holder?.querySelectorAll("[data-sort]") || [])].filter(isWithin).pop()
        : holder?.nextElementSibling;
    follow(moved, focused);
    announce(`${label}, ${by > 0 ? "now inside the one before it" : "now after what it was in"}`);
  }

  function onKeyDown(event: React.KeyboardEvent) {
    const by = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[event.key];
    const target = event.target as Element;
    // Anywhere in it with Alt, and by its grip without
    // With Shift as well it is one more of it that is wanted: see the clipboard
    if (!by || event.shiftKey || !(event.altKey || target.closest("[data-grip]"))) return;
    const isAside = layout === "rows" && /Left|Right/.test(event.key);
    if (isAside && !shift) return;
    // Within a text they are the caret's, which on one line has nowhere to go up or down
    if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) {
      if (/Left|Right/.test(event.key) || target.value.includes("\n")) return;
      if (target.closest("[data-code]")) return;
    }
    // By itself it has no other place, so what it is a part of is what is meant
    const parent = ref.current?.parentElement;
    if (!isAside && parent && getRows(parent).length < 2) return;
    event.preventDefault();
    event.stopPropagation();
    if (isAside) stepAside(by);
    else step(by);
  }

  function onPointerDown(event: React.PointerEvent<HTMLElement>) {
    const row = ref.current;
    if (event.button !== 0 || !row?.parentElement) return;
    startDrag(event, {
      row,
      layout,
      look,
      onMove: (from, to) => latest.current.onMove(from, to),
      getShift: () => latest.current.shift,
    });
  }

  return {
    item: { ref: ref as React.RefObject<never>, "data-sort": "", onKeyDown },
    grip: { label: `Move ${label}`, keys: shift ? "↑ ↓ ← →" : "↑ ↓", onPointerDown },
    /** Into the one before it, with 1, or out of what it is in, with -1 */
    stepAside,
  };
}

/** A part of something that is edited as a whole, such as a property or an item of a list */
export function SortableRow(
  props: Parameters<typeof useSortable>[0] & {
    /** Whether there is another place to move it to */
    canMove: boolean;
    /** What it is among the parts of a value: see `with-part` */
    part?: string;
    className?: string;
    children: React.ReactNode;
  },
) {
  const { item, grip } = useSortable({ look: "loose", ...props });
  return (
    <div {...item} data-part={props.part} className={`relative ${props.className || ""}`}>
      {props.canMove && <Grip {...grip} className="-left-4" />}
      {props.children}
    </div>
  );
}

/**
 * A word among others, taken by any part of it that is not being typed in, as there is no room
 * beside it for anything to take it by
 */
export function SortableWord(
  props: Omit<Parameters<typeof useSortable>[0], "layout" | "look"> & {
    canMove: boolean;
    /** Whether it is there without this list as well: see `Base` */
    isSame?: boolean;
    className?: string;
    children: React.ReactNode;
  },
) {
  const { item, grip } = useSortable({ ...props, layout: "words" });
  return (
    <span
      {...item}
      data-same={props.isSame || undefined}
      onPointerDown={(event) => {
        const { target } = event;
        if (props.canMove && target !== document.activeElement) grip.onPointerDown(event);
      }}
      className={`${props.canMove ? "cursor-grab touch-pan-y" : ""} ${props.className || ""}`}
    >
      {props.children}
    </span>
  );
}

type GripProps = ReturnType<typeof useSortable>["grip"];

/**
 * What an item is taken by: a strip along its edge, as tall as the item is, with dots that say so
 * beside its first line. It is there once its row is pointed at.
 */
export function Grip(props: GripProps & { className?: string; dotsClassName?: string }) {
  const { label, keys, onPointerDown, className = "left-0", dotsClassName = "" } = props;
  return (
    <button
      type="button"
      data-grip=""
      aria-label={label}
      aria-description="Drag it, or press the arrow keys"
      data-tip="Drag to move"
      data-tip-keys={keys}
      onPointerDown={onPointerDown}
      className={`group/grip absolute inset-y-0 flex w-4 cursor-grab touch-none select-none text-faint outline-none transition-[opacity,color] hover:text-text focus-visible:text-text active:cursor-grabbing ${className}`}
    >
      <span
        className={`flex h-6 items-center rounded transition-colors group-hover/grip:bg-raised group-focus-visible/grip:ring-2 group-focus-visible/grip:ring-inset group-focus-visible/grip:ring-accent ${dotsClassName}`}
      >
        <EditIcon name="grip" className="h-3.5 w-3.5" />
      </span>
    </button>
  );
}
