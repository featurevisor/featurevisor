import * as React from "react";

import { getLastKey } from "../platform";

/**
 * Keeps something drawn for as long as it takes to leave. Closed with the keyboard it goes at
 * once, as it came. The exit itself is the stylesheet's, and `leave` is how long it takes.
 */
export function usePresence(open: boolean, leave: number) {
  const [present, setPresent] = React.useState(open);
  if (open && !present) setPresent(true);

  React.useLayoutEffect(() => {
    if (open || !present) return;
    if (getLastKey()) {
      setPresent(false);
      return;
    }
    const timer = window.setTimeout(() => setPresent(false), leave);
    return () => window.clearTimeout(timer);
  }, [open, present, leave]);

  return { present: open || present, leaving: present && !open };
}
