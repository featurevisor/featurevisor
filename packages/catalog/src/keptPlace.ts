import * as React from "react";

import { TAB_STOPS } from "./components/tabOrder";

/**
 * What took the place of one that is gone from a list: whatever is after the one that was before
 * it, or else that one.
 */
export function getPlace<Item>(before: Item[], gone: Item, now: Item[]): Item | undefined {
  const last = before
    .slice(0, before.indexOf(gone))
    .reverse()
    .find((item) => now.includes(item));
  return now[last === undefined ? 0 : now.indexOf(last) + 1] ?? last;
}

/**
 * The same for the next in a list as what is gone was for its own, so that the same key goes on, or
 * else for the one before it, unless there is more on the page between that one and what is gone.
 */
export function getNext<Item>(before: Item[], gone: Item, now: Item[], alike: Item[]) {
  const those = before.filter((item) => item === gone || alike.includes(item));
  const next = getPlace(those, gone, alike);
  const index = next === undefined ? -1 : before.indexOf(next);
  const isPast = index >= 0 && index < before.indexOf(gone);
  return isPast && now.includes(before[index + 1]) ? undefined : next;
}

/**
 * What has the keyboard in turn. No place to go on from is what only moves a row, or what comes and
 * goes over the page by itself.
 */
const CONTROLS = `${TAB_STOPS}:not([data-grip], [data-apart] *)`;

const listControls = (page: HTMLElement) =>
  [...page.querySelectorAll<HTMLElement>(`${CONTROLS}, :focus:not([data-apart] *)`)].filter(
    (control) => control === document.activeElement || control.checkVisibility(),
  );

/** What a field is left with, and what a button is pressed with */
const PRESSES = ["Enter", "Escape", " "];

/** What deletes the one that a button is of, where in a field it is only for a character */
const DELETES = ["Backspace", "Delete"];

/** For how long what was pressed may still be about to go, which is half a second */
const MOST_FRAMES = 30;

/** What has the keyboard, or the button on the page whose menu has it for now */
function getHolder(page: HTMLElement): HTMLElement | null {
  const focused = document.activeElement as HTMLElement | null;
  if (page.contains(focused)) return focused;
  return page.querySelector<HTMLElement>("[aria-haspopup][aria-expanded=true]");
}

/** The first word of what it is called says what it is for, as in "More for title" */
const getUse = (control: Element) => control.getAttribute("aria-label")?.split(" ")[0];

function listAround(control: Element): Element[] {
  const around: Element[] = [];
  for (let each = control.parentElement; each; each = each.parentElement) around.push(each);
  return around;
}

/** The control of each in a list, and none of what is within one, which has more around it */
function listOwn(controls: HTMLElement[], list: Element): HTMLElement[] {
  const byRow = new Map<Element, { control: HTMLElement; depth: number }>();
  for (const control of controls) {
    if (!list.contains(control)) continue;
    const around = [control, ...listAround(control)];
    const depth = around.indexOf(list);
    const row = around[depth - 1];
    if (depth < (byRow.get(row)?.depth ?? Infinity)) byRow.set(row, { control, depth });
  }
  return [...byRow.values()].map(({ control }) => control);
}

/**
 * A field that closes and a button that has done all it is for are gone while they have the
 * keyboard, which nothing on the page has from then on. What took their place gets it instead. After
 * one of several alike is deleted by its menu that is the menu of the next, so the same key goes on.
 */
export function useKeptPlace() {
  React.useEffect(() => {
    let presses = 0;
    function keep({ key }: KeyboardEvent) {
      const page = document.getElementById("main-content");
      // The keys on a screen would only come back up
      const isOnScreen = window.matchMedia("(pointer: coarse)").matches;
      const isDeleting = DELETES.includes(key);
      if (isOnScreen || !page || !(isDeleting || PRESSES.includes(key))) return;
      const from = getHolder(page);
      if (!from || (isDeleting && !from.matches("button"))) return;
      const press = ++presses;
      const before = listControls(page);
      const isMenu = from.getAttribute("aria-haspopup") === "menu";
      const around = isMenu ? listAround(from) : [];
      const dialog = from.closest("[aria-modal]");
      const { pathname } = window.location;
      const goOn = () => {
        const now = listControls(page);
        const list = around.find((each) => each.isConnected);
        const isAlike = (control: HTMLElement) => getUse(control) === getUse(from);
        const alike = list ? listOwn(now.filter(isAlike), list) : [];
        // Nothing on the page is beside what was in a dialog that closed
        const isClosed = dialog && !dialog.isConnected;
        const place =
          !isClosed &&
          before.includes(from) &&
          (getNext(before, from, now, alike) ?? getPlace(before, from, now));
        (place || page).focus();
      };
      // What a key does can take a while on a busy computer, though no longer than until the next
      // one. For a frame it is left to whatever else gives the keyboard to something.
      let [frames, wasLost] = [MOST_FRAMES, false];
      const look = () => {
        if (press !== presses || frames-- === 0 || window.location.pathname !== pathname) return;
        const isLost = !from.isConnected && document.activeElement === document.body;
        if (isLost && wasLost) return goOn();
        wasLost = isLost;
        window.requestAnimationFrame(look);
      };
      window.requestAnimationFrame(look);
    }
    document.addEventListener("keydown", keep, { capture: true });
    // Space does what a button is for as it is let go
    document.addEventListener("keyup", keep, { capture: true });
    return () => {
      document.removeEventListener("keydown", keep, { capture: true });
      document.removeEventListener("keyup", keep, { capture: true });
    };
  }, []);
}
