import * as React from "react";

import type { Places } from "../editable";
import { isMac } from "../platform";
import { readVersion } from "./client";
import { EditIcon } from "./icons";
import { WITH_ROW_CLASS } from "./parts";
import { useCommitting } from "./repository";
import { drafts, openAt, REVIEW, useCurrentFile } from "./state";

/**
 * Has a definition as a commit of its history left it, in place of what it says now. That is a
 * change like any other: it is shown with all that follows from it, and saved or left.
 */
export function VersionControl({ commit }: Places["version"]) {
  const { definition, entry } = useCurrentFile();
  const { state } = useCommitting();
  const [isAsked, setAsked] = React.useState(false);
  const file = entry?.file;
  if (!state || !file?.path) return null;

  async function goBack() {
    const isUnsaved = Boolean(entry?.draft);
    setAsked(true);
    const { version, error } = await readVersion(commit, file!.path!).catch((reason) => ({
      version: undefined,
      error: { message: String(reason.message) },
    }));
    setAsked(false);
    if (version === undefined) {
      drafts.setNotice({ text: error?.message || "It could not be read", tone: "danger" });
    } else if (!drafts.type(definition, version)) {
      drafts.setNotice({ text: "It says the same already" });
    } else {
      openAt(REVIEW);
      if (!isUnsaved) return;
      drafts.setNotice({
        text: `This took the place of what was not saved. ${isMac() ? "⌘Z" : "Ctrl Z"} brings that back.`,
      });
    }
  }

  return (
    <button
      type="button"
      aria-busy={isAsked}
      data-tip="As it was right after this. What came later goes, whoever did it."
      onClick={() => void goBack()}
      // Beside the time where there is little room, and before who did it where these line up
      className={`relative -order-1 -mx-1.5 inline-flex h-6 shrink-0 cursor-pointer items-baseline gap-1.5 rounded px-1.5 leading-6 text-muted outline-none transition-colors hover:bg-raised hover:text-text focus-visible:ring-2 focus-visible:ring-accent @max-xl:order-none pointer-coarse:before:absolute pointer-coarse:before:-inset-y-2 pointer-coarse:before:inset-x-0 ${WITH_ROW_CLASS}`}
    >
      <EditIcon name="undo" className="h-3.5 w-3.5 self-center" />
      Go back to this
    </button>
  );
}
