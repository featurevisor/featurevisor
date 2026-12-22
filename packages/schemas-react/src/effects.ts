import * as React from "react";

/**
 * Runs an effect in the commit, before layout effects and any effect of the
 * components below, so what they read is what React committed.
 */
export const useCommitEffect: typeof React.useEffect =
  (React as Partial<typeof React>).useInsertionEffect ||
  (typeof document === "undefined" ? React.useEffect : React.useLayoutEffect);

/** Runs an effect once the DOM is committed, before the browser paints. */
export const useLayoutEffect: typeof React.useEffect =
  typeof document === "undefined" ? React.useEffect : React.useLayoutEffect;
