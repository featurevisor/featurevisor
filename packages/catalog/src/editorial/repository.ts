import * as React from "react";

import type { RepositoryBranch } from "../repository";
import { askRepository, onWritten, readBranches } from "./client";
import { createCommitting } from "./committing";
import { drafts } from "./state";

export const committing = createCommitting(
  askRepository,
  drafts.setNotice,
  () => drafts.getDrafted().length > 0,
);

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
    const stop = onWritten((files) => {
      committing.expect(files);
      void committing.refresh();
    });
    window.addEventListener("focus", onBack);
    document.addEventListener("visibilitychange", onBack);
    return () => {
      stop();
      window.removeEventListener("focus", onBack);
      document.removeEventListener("visibilitychange", onBack);
    };
  }, []);
}

/** As they were the last time, which most of them still are */
let lastBranches: RepositoryBranch[] = [];

/**
 * All the branches there are, looked at again whenever the repository is. Until the first time they
 * are the last ones, which may be without one that was made in a terminal since.
 */
export function useBranches() {
  const { state } = useCommitting();
  const [{ branches, isKnown }, setBranches] = React.useState({
    branches: lastBranches,
    isKnown: false,
  });
  React.useEffect(() => {
    let isActive = true;
    readBranches().then(
      (found) => {
        lastBranches = found;
        if (isActive) setBranches({ branches: found, isKnown: true });
      },
      () => undefined,
    );
    return () => {
      isActive = false;
    };
  }, [state]);
  return { branches, isKnown };
}
