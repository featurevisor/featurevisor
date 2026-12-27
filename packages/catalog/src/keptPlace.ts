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
 * What has the keyboard in turn. No place to go on from is what only moves a row, or what comes and
 * goes over the page by itself.
 */
const CONTROLS = `${TAB_STOPS}:not([data-grip], [data-apart] *)`;

const listControls = (page: HTMLElement) =>
  [...page.querySelectorAll<HTMLElement>(`${CONTROLS}, :focus:not([data-apart] *)`)].filter(
    (control) => control === document.activeElement || control.checkVisibility(),
  );

/** What a field is left with, and what a button is pressed with */
const KEYS = ["Enter", "Escape", " "];

/**
 * A field that closes and a button that has done all it is for are gone while they have the
 * keyboard, which nothing on the page has from then on. What took their place gets it instead.
 */
export function useKeptPlace() {
  React.useEffect(() => {
    function keep({ key }: KeyboardEvent) {
      const page = document.getElementById("main-content");
      const from = document.activeElement as HTMLElement | null;
      // The keys on a screen would only come back up
      const isOnScreen = window.matchMedia("(pointer: coarse)").matches;
      if (!KEYS.includes(key) || isOnScreen || !page || !from || !page.contains(from)) return;
      const before = listControls(page);
      const { pathname } = window.location;
      const goOn = () => {
        const isLost = !from.isConnected && document.activeElement === document.body;
        if (!isLost || window.location.pathname !== pathname) return;
        const place = before.includes(from) && getPlace(before, from, listControls(page));
        (place || page).focus();
      };
      // Once whatever else gives it to something has done so
      window.requestAnimationFrame(() => window.requestAnimationFrame(goOn));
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
