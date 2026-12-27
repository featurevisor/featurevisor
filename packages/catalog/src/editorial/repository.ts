import * as React from "react";

import { askRepository, onWritten } from "./client";
import { createCommitting } from "./committing";
import { drafts } from "./state";

export const committing = createCommitting(askRepository, drafts.setNotice);

export const useCommitting = () => React.useSyncExternalStore(committing.subscribe, committing.get);

/** How long after it was asked for it is not asked for again, only for coming back to the window */
const RECENT = 1000;

/** Keeps it as the repository is: after each save, each change to the project, and a look elsewhere */
export function useRepository(revision: unknown) {
  React.useEffect(() => void committing.refresh(), [revision]);
  React.useEffect(() => {
    let last = 0;
    // A commit may as well be made in a terminal
    const onBack = () => {
      if (document.hidden || Date.now() - last < RECENT) return;
      last = Date.now();
      void committing.refresh();
    };
    const stop = onWritten(() => void committing.refresh());
    window.addEventListener("focus", onBack);
    document.addEventListener("visibilitychange", onBack);
    return () => {
      stop();
      window.removeEventListener("focus", onBack);
      document.removeEventListener("visibilitychange", onBack);
    };
  }, []);
}
