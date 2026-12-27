/** Apple's keyboards have ⌘ where every other has Ctrl */
export function isMac() {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
}

/** Whether the reader asked for less to move, which holds for what a page scrolls by itself too */
export const prefersStill = () =>
  typeof window !== "undefined" &&
  Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);

/** The keys that open search, as the reader's own keyboard has them */
export function getSearchKeys() {
  return [isMac() ? "⌘" : "Ctrl", "K"];
}

/*
 * What the reader did last. Whoever uses the keyboard is ahead of the page, so what they ask for
 * is there at once, while what a pointer opens can take a moment to grow from where it was.
 */
let lastKey: string | undefined;

if (typeof document !== "undefined") {
  document.addEventListener("keydown", (event) => (lastKey = event.key), true);
  document.addEventListener("pointerdown", () => (lastKey = undefined), true);
}

/** The key pressed last, unless a pointer has been since */
export const getLastKey = () => lastKey;

/** Runs what can wait once the browser has nothing better to do. Gives back what calls it off. */
export function whenIdle(callback: () => void): () => void {
  if (window.requestIdleCallback) {
    const handle = window.requestIdleCallback(callback);
    return () => window.cancelIdleCallback(handle);
  }
  // Safari has no idle callback
  const timer = window.setTimeout(callback, 1);
  return () => window.clearTimeout(timer);
}
