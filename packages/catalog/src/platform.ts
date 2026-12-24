/** Apple's keyboards have ⌘ where every other has Ctrl */
export function isMac() {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
}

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
