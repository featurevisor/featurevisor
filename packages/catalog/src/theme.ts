export type ThemePreference = "system" | "light" | "dark";

const STORAGE_KEY = "featurevisor-catalog:theme";
const media =
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-color-scheme: dark)")
    : undefined;

/** The reader's choice, dark until they make one. index.html reads it the same way. */
export function getThemePreference(): ThemePreference {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    if (value === "light" || value === "dark" || value === "system") return value;
  } catch {
    // Storage can be unavailable in private windows, which keeps the default.
  }

  return "dark";
}

function resolveTheme(preference: ThemePreference) {
  return preference === "dark" || (preference === "system" && media?.matches) ? "dark" : "light";
}

/** Resolve a preference to the concrete theme set on `<html data-theme>`. */
export function applyTheme(preference: ThemePreference = getThemePreference()) {
  document.documentElement.dataset.theme = resolveTheme(preference);
}

/**
 * The same while someone is looking: one picture fades into the other, where the browser can.
 * Everything that fades its own colours holds still meanwhile, or it would trail behind the page.
 */
function changeTheme(preference: ThemePreference) {
  const root = document.documentElement;
  if (root.dataset.theme === resolveTheme(preference)) return;
  const settle = () => delete root.dataset.themeChanging;
  root.dataset.themeChanging = "";

  if (typeof document.startViewTransition === "function") {
    const transition = document.startViewTransition(() => applyTheme(preference));
    // A hidden page has nothing to fade, which is no failure
    transition.ready.catch(() => {});
    transition.finished.then(settle, settle);
    return;
  }
  applyTheme(preference);
  // Asking for a colour settles them all before anything may fade again
  void getComputedStyle(root).color;
  settle();
}

export function setThemePreference(preference: ThemePreference) {
  try {
    window.localStorage.setItem(STORAGE_KEY, preference);
  } catch {
    // Keep the choice for this page view even when it cannot be stored.
  }

  changeTheme(preference);
}

/** Follow system changes while the preference is "system". */
export function watchSystemTheme() {
  media?.addEventListener?.("change", () => {
    if (getThemePreference() === "system") changeTheme("system");
  });
}
