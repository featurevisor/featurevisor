import * as React from "react";
import type { InstructionIssue } from "@featurevisor/types";
import { Link } from "react-router-dom";
import { Icon } from "../components/icons";
import { usePresence } from "../components/presence";
import { BUTTON_CLASS } from "../components/ui";
import { useCatalog } from "../context/CatalogContext";
import { isMac } from "../platform";
import { definitionOf, idOf, type Definition } from "./client";
import { useOffer } from "./commands";
import { Diff } from "./diff";
import type { Entry, Notice } from "./drafts";
import type { Conflict } from "./merge";
import { usePressElsewhere } from "./parts";
import { createPatch } from "./patch";
import { getRoute } from "./routes";
import { drafts, getOpened, useCurrent, useDrafted, useIsWriting, useNotice } from "./state";

/** How long it says what was done, which is how long it can be taken back from there */
const NOTICE_TIME = 7000;
/** and how much longer each time that it is held */
const HELD_TIME = 1500;
const LEAVE = 160;
/** Saving that is over before this is not worth a word */
const SLOW = 250;

/** Changes as a reader counts them. A text that was typed is one. */
export function countChanges({ draft }: Entry) {
  if (!draft) return 0;
  const patch = createPatch(draft.text?.value ?? draft.base.value, draft.value);
  return patch.length + (draft.text ? 1 : 0);
}

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/** Puts whatever is being typed where it belongs, before it is saved or taken back */
function finishTyping() {
  const active = document.activeElement;
  if (active instanceof HTMLElement && active.matches("input, textarea")) active.blur();
}

/** Whether something has been so for long enough to say it */
function useIsSlow(active: boolean) {
  const [isSlow, setSlow] = React.useState(false);
  React.useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(() => setSlow(true), SLOW);
    return () => {
      window.clearTimeout(timer);
      setSlow(false);
    };
  }, [active]);
  return isSlow;
}

/** Whether a notice is about to be read or pressed, or nobody is there to have read it yet */
const isHeld = (bar: HTMLElement | null) =>
  document.hidden ||
  Boolean(
    bar?.matches(":focus-within") ||
    (window.matchMedia("(hover: hover)").matches && bar?.matches(":hover")),
  );

/** Brings the first problem on the page into view, and to whoever cannot see it */
function goToProblem() {
  const mark = document.querySelector<HTMLElement>("main [data-problem]");
  mark?.scrollIntoView({ block: "center", behavior: "smooth" });
  mark?.parentElement?.querySelector<HTMLElement>("button, input, textarea, [tabindex]")?.focus({
    preventScroll: true,
  });
  return Boolean(mark);
}

/**
 * What is left to do about the definition on the page: nothing, or to save or leave what was
 * changed. It floats at the bottom, where it is in the way of nothing, and says what was done.
 */
export function SaveBar() {
  const entries = useCurrent();
  const notice = useNotice();
  const drafted = useDrafted();
  const [open, setOpen] = React.useState(false);
  const definitions = entries.map(({ definition }) => definition);
  const others = drafted.filter((entry) => !entries.includes(entry));
  const isShown = entries.length > 0 || Boolean(notice);
  const { present, leaving } = usePresence(isShown, LEAVE);
  const noteInside = usePressElsewhere(open, () => setOpen(false));
  const saving = entries.some((entry) => entry.saving);
  const isSlow = useIsSlow(saving);
  const barRef = React.useRef<HTMLElement | null>(null);
  const isWriting = useIsWriting();
  const problems = isWriting ? [] : entries.flatMap((entry) => entry.lastCheck?.problems || []);
  const elsewhere = isWriting ? [] : entries.flatMap((entry) => entry.lastCheck?.elsewhere || []);
  const firstProblem = problems[0] || elsewhere[0];
  const failures = entries.flatMap((entry) => entry.lastCheck?.failures || []);
  const conflicting = entries.find((entry) => entry.conflicts);
  const changes = entries.reduce((total, entry) => total + countChanges(entry), 0);

  React.useEffect(() => {
    if (entries.length === 0) setOpen(false);
  }, [entries.length]);

  React.useEffect(() => {
    if (!notice) return;
    let timer = window.setTimeout(function leave() {
      if (isHeld(barRef.current)) timer = window.setTimeout(leave, HELD_TIME);
      else drafts.setNotice(undefined);
    }, NOTICE_TIME);
    return () => window.clearTimeout(timer);
  }, [notice]);
  // Something else changed since, so what was done is not what the bar is about any more
  React.useEffect(() => {
    if (changes > 0 && notice && !isPressing(notice)) drafts.setNotice(undefined);
  }, [changes]);

  const save = React.useCallback(async (which: Definition[]) => {
    finishTyping();
    const saved = await drafts.save(which);
    if (saved) setOpen(false);
    else if (!goToProblem()) setOpen(true);
  }, []);

  const latest = React.useRef({ definitions, save });
  latest.current = { definitions, save };
  React.useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!(isMac() ? event.metaKey : event.ctrlKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      const now = latest.current;
      if (key === "s") {
        // The browser would save the page, which is never what is meant here
        event.preventDefault();
        if (now.definitions.length > 0) void now.save(now.definitions);
      } else if (key === "z") {
        // A field takes back its own letters
        if ((event.target as Element).closest?.("input, textarea")) return;
        event.preventDefault();
        // Also with nothing unsaved, as what was saved or discarded can be gone back from
        if (event.shiftKey) drafts.redo(getOpened());
        else drafts.undo(getOpened());
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  const group = "Unsaved changes";
  useOffer(
    "changes",
    entries.length === 0
      ? []
      : [
          {
            label: "Save",
            icon: "check",
            keys: isMac() ? ["⌘", "S"] : ["Ctrl", "S"],
            group,
            run: () => void save(definitions),
          },
          {
            label: "Discard",
            icon: "close",
            group,
            tone: "danger",
            run: () => drafts.cancel(definitions),
          },
        ],
  );

  if (!present) return null;

  return (
    <div className="pointer-events-none sticky bottom-0 z-30 -mb-16 flex justify-center px-3 pb-[max(1rem,env(safe-area-inset-bottom))] pt-6">
      <section
        ref={barRef}
        aria-label="Unsaved changes"
        data-open={!leaving}
        onPointerDownCapture={noteInside}
        onKeyDown={(event) => {
          if (event.key === "Escape" && open) {
            event.stopPropagation();
            setOpen(false);
          }
        }}
        className="save-bar pointer-events-auto flex max-h-[70vh] w-max max-w-full flex-col sm:min-w-[26rem] overflow-hidden rounded-xl bg-elevated shadow-pop"
      >
        {open && entries.length > 0 && (
          <Review
            entries={entries}
            others={others}
            onSaveAll={() => save(drafted.map(({ definition }) => definition))}
          />
        )}
        <div className="flex min-h-12 shrink-0 items-center gap-2 py-2 pl-3 pr-2">
          {entries.length === 0 || (notice && isPressing(notice)) ? (
            <Said onDismiss={() => drafts.setNotice(undefined)} />
          ) : conflicting ? (
            <Conflicting entry={conflicting} />
          ) : (
            <>
              <button
                type="button"
                aria-expanded={open}
                onClick={() => setOpen(!open)}
                className="flex h-8 min-w-0 cursor-pointer items-center gap-2 rounded-md px-1.5 text-ui text-text outline-none hover:bg-raised focus-visible:ring-2 focus-visible:ring-accent"
              >
                <Icon
                  name="chevronRight"
                  className={`h-3.5 w-3.5 text-faint transition-transform ${open ? "rotate-90" : "-rotate-90"}`}
                />
                <span className="whitespace-nowrap tabular-nums">{plural(changes, "change")}</span>
              </button>
              {firstProblem ? (
                <button
                  type="button"
                  data-tip={firstProblem.message}
                  onClick={() => goToProblem() || setOpen(true)}
                  className="flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-ui text-danger outline-none hover:bg-raised focus-visible:ring-2 focus-visible:ring-accent"
                >
                  <Icon name="warning" className="h-3.5 w-3.5" />
                  <Count count={problems.length + getUsers(elsewhere).length} one="problem" />
                </button>
              ) : (
                failures.length > 0 && (
                  <button
                    type="button"
                    data-tip="They would fail once this is saved"
                    onClick={() => setOpen(true)}
                    className="flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-ui text-warning outline-none hover:bg-raised focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <Icon name="warning" className="h-3.5 w-3.5" />
                    <Count count={countSpecs(failures)} one="test" rest="would fail" />
                  </button>
                )
              )}
              <span className="ml-auto flex items-center gap-1.5 pl-4">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => drafts.cancel(definitions)}
                  className="h-8 cursor-pointer rounded-md px-3 text-ui font-medium text-muted outline-none transition-colors hover:bg-raised hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  aria-busy={saving}
                  data-tip={
                    firstProblem ? "Nothing is written while there is a problem" : undefined
                  }
                  onClick={() => void save(definitions)}
                  className="pressable inline-flex h-8 cursor-pointer items-center gap-2 rounded-md bg-accent px-3 text-ui font-medium text-white outline-none hover:brightness-110 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-elevated dark:text-slate-950"
                >
                  {isSlow ? "Saving" : "Save"}
                  <kbd
                    aria-hidden="true"
                    className="font-sans text-xs font-normal opacity-70 pointer-coarse:hidden"
                  >
                    {isMac() ? "⌘S" : "Ctrl S"}
                  </kbd>
                </button>
              </span>
            </>
          )}
        </div>
      </section>
    </div>
  );
}

/** Said even while something is unsaved, as it may well be why it still is */
const isPressing = ({ tone, undo, isApart }: Notice) => tone === "danger" || !undo || isApart;

/** How many there are, which is all there is room for on a phone */
function Count(props: { count: number; one: string; rest?: string }) {
  const { count, one, rest } = props;
  return (
    <span className="whitespace-nowrap tabular-nums">
      {count}
      <span className="max-sm:sr-only">
        {" "}
        {one}
        {count === 1 ? "" : "s"}
        {rest && ` ${rest}`}
      </span>
    </span>
  );
}

/** The definitions that problems are about, each once */
function getUsers(issues: InstructionIssue[]): Definition[] {
  const users = issues.flatMap((issue) => definitionOf(issue) || []);
  return [...new Map(users.map((user) => [idOf(user), user])).values()];
}

/** Assertions rather than expectations, as one assertion may expect several things */
function countSpecs(failures: InstructionIssue[]) {
  return new Set(
    failures.map((issue) =>
      [idOf(definitionOf(issue)!), ...(issue.path || "").split("/").slice(0, 3)].join("/"),
    ),
  ).size;
}

/** What was just done, with a way back */
function Said(props: { onDismiss: () => void }) {
  const notice = useNotice();
  // What it said stays while it leaves
  const last = React.useRef(notice);
  if (notice) last.current = notice;
  const said = last.current;
  if (!said) return null;
  return (
    <div role="status" className="flex min-w-0 flex-1 items-center gap-2.5 pl-1 text-ui text-text">
      <Icon
        name={said.tone === "danger" ? "warning" : "check"}
        className={`h-4 w-4 ${said.tone === "danger" ? "text-danger" : "text-success"}`}
      />
      <span className="min-w-0 [overflow-wrap:anywhere]">{said.text}</span>
      {said.undo ? (
        <button
          type="button"
          onClick={(event) => {
            // Where Save was a moment ago, which some press twice
            if (event.detail > 1) return;
            props.onDismiss();
            void said.undo?.();
          }}
          className={`${BUTTON_CLASS} ml-auto`}
        >
          Undo
        </button>
      ) : (
        <button
          type="button"
          aria-label="Dismiss"
          onClick={props.onDismiss}
          className="ml-auto flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-faint outline-none hover:bg-raised hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
        >
          <Icon name="close" className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

/** What is different where both changed the same, as far as there is room to say */
function tellConflict({ path, mine, theirs }: Conflict): string {
  const isShort = (value: unknown) =>
    ["string", "number", "boolean"].includes(typeof value) && String(value).length <= 20;
  const name = path[path.length - 1];
  if (name === undefined) return "The file was changed as well";
  if (theirs === undefined) return `${name} was changed here, and is gone from the file`;
  if (mine === undefined) return `${name} is gone here, and was changed in the file`;
  return isShort(mine) && isShort(theirs)
    ? `${name} is ${theirs} in the file by now, and ${mine} here`
    : `${name} was changed in the file as well`;
}

function Conflicting(props: { entry: Entry }) {
  const { definition, conflicts = [] } = props.entry;
  const [first, ...others] = conflicts;
  return (
    <div role="alert" className="flex flex-1 flex-wrap items-center gap-2 pl-1 text-ui text-text">
      <Icon name="warning" className="h-4 w-4 text-warning" />
      <span
        data-tip={
          first.path.length > 1 || others.length > 0
            ? conflicts.map(({ path }) => path.join(" › ")).join("\n")
            : undefined
        }
        className="mr-auto min-w-0 pr-2 [overflow-wrap:anywhere]"
      >
        {tellConflict(first)}
        {others.length > 0 && `, and ${others.length} more`}
      </span>
      <button
        type="button"
        data-tip="What else you changed stays"
        onClick={() => drafts.resolve(definition, false)}
        className={BUTTON_CLASS}
      >
        Use the file
      </button>
      <button
        type="button"
        data-tip="What else changed in the file stays"
        onClick={() => drafts.resolve(definition, true)}
        className={BUTTON_CLASS}
      >
        Keep mine
      </button>
    </div>
  );
}

/** What saving would write, as Git will show it, and what is wrong with it */
function Review(props: { entries: Entry[]; others: Entry[]; onSaveAll: () => void }) {
  return (
    <div className="w-[min(44rem,calc(100vw-1.5rem))] overflow-y-auto overscroll-contain border-b border-border">
      {props.entries.map((entry) => {
        const { definition, file, lastCheck } = entry;
        return (
          <div key={`${definition.set}/${definition.key}`} className="pb-3">
            <h2 className="sticky top-0 z-10 bg-elevated px-4 pb-2 pt-3 font-mono text-xs text-muted">
              {file?.path || definition.key}
            </h2>
            {(lastCheck?.problems || []).map((issue, index) => (
              <Told key={index} tone="text-danger" path={issue.path}>
                {issue.message}
              </Told>
            ))}
            <Elsewhere issues={lastCheck?.elsewhere || []} set={definition.set} />
            {(lastCheck?.failures || []).map((issue, index) => (
              <Told
                key={index}
                tone="text-warning"
                path={String(issue.details?.assertion || "") || undefined}
              >
                {issue.message}
              </Told>
            ))}
            {lastCheck?.diff && <Diff diff={lastCheck.diff} />}
          </div>
        );
      })}
      {props.others.length > 0 && (
        <div className="flex items-center gap-3 border-t border-border px-4 py-2.5 text-ui text-muted">
          <span className="min-w-0 flex-1">
            {plural(props.others.length, "other definition has", "other definitions have")} unsaved
            changes.
          </span>
          <button type="button" onClick={props.onSaveAll} className={BUTTON_CLASS}>
            Save all {props.others.length + props.entries.length}
          </button>
        </div>
      )}
    </div>
  );
}

/** How many definitions are named for one thing that is wrong with them */
const MOST_USERS = 12;

/** What would be wrong with other definitions, said once for all that it is said of */
function Elsewhere(props: { issues: InstructionIssue[]; set?: string }) {
  const { manifest } = useCatalog();
  const setKey = manifest.sets ? props.set : undefined;
  const messages = [...new Set(props.issues.map(({ message }) => message))];
  return messages.map((message) => {
    const users = getUsers(props.issues.filter((issue) => issue.message === message));
    return (
      <Told key={message} tone="text-danger">
        {message}
        <span className="mt-0.5 flex flex-wrap gap-x-3 text-xs leading-5">
          {users.slice(0, MOST_USERS).map(({ kind, key }) => (
            <Link
              key={idOf({ kind, key })}
              to={getRoute(kind, key, setKey)}
              className="min-w-0 rounded-sm font-mono text-muted underline decoration-line underline-offset-2 outline-none hover:text-text hover:decoration-current focus-visible:ring-2 focus-visible:ring-accent"
            >
              {key}
            </Link>
          ))}
          {users.length > MOST_USERS && (
            <span className="text-faint">and {users.length - MOST_USERS} more</span>
          )}
        </span>
      </Told>
    );
  });
}

function Told(props: { tone: string; path?: string; children: React.ReactNode }) {
  return (
    <p className="flex gap-2.5 px-4 pb-2.5 text-ui leading-5">
      <Icon name="warning" className={`mt-0.5 h-4 w-4 ${props.tone}`} />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {props.children}
        {props.path && <span className="block font-mono text-xs text-faint">{props.path}</span>}
      </span>
    </p>
  );
}
