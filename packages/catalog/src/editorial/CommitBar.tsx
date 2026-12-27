import * as React from "react";

import { Icon } from "../components/icons";
import { usePresence } from "../components/presence";
import { isMac } from "../platform";
import { BranchPicker, NextStep, StopButton } from "./branch";
import { PRIMARY_CLASS } from "./create";
import { keepSelected } from "./parts";
import { committing, useCommitting } from "./repository";
import { Aloud, LEAVE, Said, tellNotice, useIsSlow, useNoticeTime } from "./SaveBar";
import { drafts, useNotice } from "./state";
import { MOST_LETTERS } from "./suggest";
import { plural } from "./values";

/** Takes typing, and is as tall as what is in it */
const MessageField = React.forwardRef<
  HTMLTextAreaElement,
  React.ComponentProps<"textarea"> & { value: string }
>(function MessageField({ className = "", ...props }, ref) {
  const text = `${className} whitespace-pre-wrap [overflow-wrap:anywhere]`;
  return (
    <span className="grid min-w-0 [&>*]:[grid-area:1/1]">
      <span aria-hidden="true" className={`invisible ${text}`}>
        {`${props.value || props.placeholder}\u200b`}
      </span>
      <textarea
        ref={ref}
        rows={1}
        className={`block w-full resize-none overflow-hidden bg-transparent outline-none placeholder:text-faint ${text}`}
        {...props}
      />
    </span>
  );
});

const NO_BRANCH = "No branch is checked out, so a commit could get lost.";

/**
 * What a commit says, and what makes it. It is where saving is on other pages, and as far as it is
 * known already it is filled in, so that one press is enough.
 */
export function CommitBar() {
  const { state, subject: typed, body, busy, error } = useCommitting();
  const isCommitting = busy === "commit";
  const notice = useNotice();
  const chosen = committing.getChosen();
  const subject = committing.getSubject();
  const { blocked, branch, files = [] } = state ?? {};
  const isShown = files.length > 0 || Boolean(notice || error);
  const { present, leaving } = usePresence(isShown, LEAVE);
  const isSlow = useIsSlow(isCommitting);
  const barRef = React.useRef<HTMLElement | null>(null);
  const bodyRef = React.useRef<HTMLTextAreaElement | null>(null);
  useNoticeTime(barRef);

  React.useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Enter" || !(isMac() ? event.metaKey : event.ctrlKey)) return;
      if ((event.target as Element).closest?.("dialog, [aria-modal]")) return;
      event.preventDefault();
      void committing.commit();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  const why = blocked ?? (branch === undefined ? NO_BRANCH : undefined);
  const isLong = subject.trim().length > MOST_LETTERS;
  return (
    <>
      <Aloud text={tellNotice(notice)} />
      {present && (
        <div className="pointer-events-none sticky bottom-0 z-30 -mb-16 flex justify-center px-3 pb-[max(1rem,env(safe-area-inset-bottom))] pt-6">
          <section
            ref={barRef}
            aria-label="Commit"
            data-commits=""
            data-apart=""
            data-open={!leaving}
            className={`save-bar pointer-events-auto flex max-h-[70vh] max-w-full flex-col overflow-hidden rounded-xl bg-elevated shadow-pop ${
              files.length > 0 || error ? "w-[44rem]" : "sm:min-w-[26rem]"
            }`}
          >
            {(notice || (files.length === 0 && !error)) && (
              <div className="flex min-h-12 shrink-0 items-center border-b border-border py-2 pl-3 pr-2 last:border-b-0">
                <Said onDismiss={() => drafts.setNotice(undefined)} />
              </div>
            )}
            {error && (
              <div
                role="alert"
                className="min-h-0 overflow-y-auto border-b border-border px-4 py-3 last:border-b-0"
              >
                <div className="flex gap-2.5 text-ui leading-5 text-text">
                  <Icon name="warning" className="mt-0.5 h-4 w-4 text-danger" />
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{error.message}</span>
                  <button
                    type="button"
                    aria-label="Dismiss"
                    onClick={committing.forgetError}
                    className="-my-1.5 -mr-2 flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-faint outline-none transition-colors hover:bg-raised hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <Icon name="close" className="h-3.5 w-3.5" />
                  </button>
                </div>
                {error.output && (
                  <pre className="mt-2 max-h-60 overflow-y-auto whitespace-pre-wrap pl-[1.625rem] font-mono text-xs leading-5 text-muted [overflow-wrap:anywhere]">
                    {error.output}
                  </pre>
                )}
              </div>
            )}
            {files.length > 0 && why && (
              <div
                role="status"
                className="flex min-h-12 flex-wrap items-center gap-x-4 gap-y-2 py-2 pl-4 pr-2 text-ui leading-5 text-text"
              >
                <span className="flex min-w-0 flex-1 basis-60 gap-2.5">
                  <Icon name="warning" className="mt-0.5 h-4 w-4 text-warning" />
                  <span className="min-w-0 [overflow-wrap:anywhere]">{why}</span>
                </span>
                {!blocked && <BranchPicker />}
              </div>
            )}
            {files.length > 0 && !why && (
              <>
                <div className="min-h-0 overflow-y-auto px-4 pb-1 pt-3">
                  <div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-3">
                    <MessageField
                      aria-label="Message"
                      value={subject}
                      placeholder={chosen.length > 0 ? "What changed" : "Choose what to commit"}
                      readOnly={isCommitting}
                      onChange={({ target }) =>
                        committing.type({ subject: target.value.replace(/\s*\n\s*/g, " ") })
                      }
                      onPointerDown={keepSelected}
                      // What is suggested is typed over, and what somebody wrote is gone on with
                      onFocus={({ target }) => typed === undefined && target.select()}
                      onBlur={() => !subject.trim() && committing.type({ subject: undefined })}
                      onKeyDown={(event) => {
                        if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                        if (event.metaKey || event.ctrlKey) return;
                        event.preventDefault();
                        bodyRef.current?.focus();
                      }}
                      className="text-ui font-medium leading-6 text-text max-sm:text-base"
                    />
                    {isLong && (
                      <span
                        data-tip={`Most places cut the first line after ${MOST_LETTERS} letters`}
                        className="whitespace-nowrap text-xs tabular-nums text-warning"
                      >
                        {subject.trim().length} letters
                      </span>
                    )}
                  </div>
                  <MessageField
                    ref={bodyRef}
                    aria-label="Description"
                    value={body}
                    placeholder="Why, if it helps"
                    readOnly={isCommitting}
                    onChange={({ target }) => committing.type({ body: target.value })}
                    className="text-ui leading-6 text-text max-sm:text-base"
                  />
                </div>
                <div className="flex min-h-12 shrink-0 items-center gap-2 p-2">
                  <BranchPicker />
                  <NextStep />
                  <span className="ml-auto" />
                  <StopButton />
                  <button
                    type="button"
                    aria-busy={isCommitting}
                    disabled={chosen.length === 0 || !subject.trim()}
                    onClick={() => void committing.commit()}
                    className={`${PRIMARY_CLASS} shrink-0 pointer-coarse:h-10`}
                  >
                    {isSlow
                      ? "Committing"
                      : chosen.length > 0
                        ? `Commit ${plural(chosen.length, "file")}`
                        : "Commit"}
                    <kbd
                      aria-hidden="true"
                      className="font-sans text-xs font-normal opacity-85 pointer-coarse:hidden"
                    >
                      {isMac() ? "⌘↵" : "Ctrl ↵"}
                    </kbd>
                  </button>
                </div>
              </>
            )}
          </section>
        </div>
      )}
    </>
  );
}
