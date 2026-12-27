import * as React from "react";
import { flushSync } from "react-dom";

/**
 * Switching changes the height of everything on the page that is shown one way or another, so the
 * control the reader used would move with what is above it. It stays where it was on screen.
 */
export function keepInPlace(anchor: Element | null | undefined, change: () => void) {
  if (!anchor) return change();
  const before = anchor.getBoundingClientRect().top;
  change();
  window.scrollBy({ top: anchor.getBoundingClientRect().top - before, behavior: "instant" });
}

/**
 * One of a few ways to show something, chosen once for every page and remembered by this browser.
 * The settings are read each time, as they may be others by the time a page asks.
 */
export function createViewChoice<View extends string>(
  views: readonly View[],
  getSettings: () => { storageKey: string; first: View },
) {
  const listeners = new Set<() => void>();
  // the choice for this page view, when storage is unavailable
  let chosen: View | undefined;

  function read(): View {
    if (chosen) return chosen;
    const { storageKey, first } = getSettings();
    try {
      const stored = window.localStorage.getItem(storageKey);
      return views.find((view) => view === stored) ?? first;
    } catch {
      return first;
    }
  }

  function subscribe(listener: () => void) {
    listeners.add(listener);
    const onStorage = (event: StorageEvent) => {
      if (event.key !== getSettings().storageKey) return;
      chosen = undefined;
      listener();
    };
    window.addEventListener("storage", onStorage);
    return () => {
      listeners.delete(listener);
      window.removeEventListener("storage", onStorage);
    };
  }

  function choose(next: View, anchor?: Element) {
    chosen = next;
    try {
      window.localStorage.setItem(getSettings().storageKey, next);
    } catch {
      // Keep the choice for this page view even when it cannot be stored.
    }
    // rendered at once, so the anchor's new place can be measured
    keepInPlace(anchor, () => flushSync(() => listeners.forEach((listener) => listener())));
  }

  return function useViewChoice(): [View, typeof choose] {
    return [React.useSyncExternalStore(subscribe, read, () => views[0]), choose];
  };
}
