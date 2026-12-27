import * as React from "react";
import type { InstructionIssue } from "@featurevisor/types";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { Icon } from "../components/icons";
import { EditIcon } from "./icons";
import { usePresence } from "../components/presence";
import { BUTTON_CLASS, Message, toPlainMessage } from "../components/ui";
import { useCatalog } from "../context/CatalogContext";
import { getBasePath } from "../entityTypes";
import type { Command } from "../components/search";
import { joinWords } from "../environmentSets";
import { isMac } from "../platform";
import { queryHref } from "../query/link";
import { whoGetsThisQuery } from "../query/report";
import { definitionOf, idOf, type Definition } from "./client";
import { useOffer } from "./commands";
import { PRIMARY_CLASS, QUIET_CLASS } from "./create";
import { Diff, tellPath } from "./diff";
import type { Entry, Notice, Problem } from "./drafts";
import type { Conflict } from "./merge";
import { settle, usePressElsewhere } from "./parts";
import { createPatch, fromPointer } from "./patch";
import { findMark, getTabOf, goToMark, waitForMark } from "./problems";
import { getRoot } from "./references";
import { useCommitting } from "./repository";
import { CHANGES_ROUTE, getRoute } from "./routes";
import { Elsewhere, Failures, getUsers, MOST_USERS, Reach, Told, Way, WAY_CLASS } from "./told";
import {
  drafts,
  getOpened,
  REVIEW,
  useCurrent,
  useDrafted,
  useIsWriting,
  useNotice,
  useOpened,
} from "./state";
import { equal, identityOf, isObject, plural, withoutName, type Value } from "./values";

/** How long it says what was done, which is how long it can be taken back from there */
const NOTICE_TIME = 7000;
/** and how much longer each time that it is held */
const HELD_TIME = 1500;
export const LEAVE = 160;
/** Saving that is over before this is not worth a word */
const SLOW = 250;
/** and what it comes to is only said aloud once that has been looked at */
const SAY_AFTER = 700;

/**
 * Changes as a reader counts them. A text that was typed is one, and so is an expression, however
 * many of its conditions it changed, a value that is told in another way than it was, and an item
 * that went from one list to another. What a matrix fills in is a part of having one.
 */
export function countChanges({ draft }: Entry) {
  if (!draft) return 0;
  const { base, text, value } = draft;
  if (!text) return count(base.value, value);
  // Of one that was typed, or went back to a version, a comment may be all that is another one
  return Math.max(1, count(base.value, text.value)) + count(text.value, value);
}

function count(base: Value, value: Value) {
  const all = createPatch(base, value);
  const varied = all.flatMap(({ path }) => path.match(/^(.*)\/matrix(?=\/|$)/)?.[1] ?? []);
  const isFilledIn = ({ path }: (typeof all)[number]) =>
    varied.some((owner) => path.startsWith(`${owner}/`)) &&
    [value, base].some((each) => String(find(each, path)).includes("${{"));
  const patch = all.filter((each) => !isFilledIn(each));
  const isTold = (one: string, op: string) =>
    patch.some((each) => each.op === op && getTold(each.path) === one);
  // Told by its changes from now on, or whole again, it keeps its place in the file
  const moved = patch.flatMap((each) =>
    each.op === "move" && /\/(value|mutate)$/.test(each.path) && getTold(each.from)
      ? each.path
      : [],
  );
  const places = new Set(
    patch.map(({ op, path }, step) => {
      const within = moved.find((place) => path.startsWith(`${place}/`));
      if (within) return within;
      const told = getTold(path);
      if (told && isTold(told, "add") && isTold(told, "remove")) return told;
      if (/\/conditions\//.test(path)) return path.replace(/^(.*?\/conditions)\/.*$/, "$1");
      // Where one is in a list says nothing of which it is, as the steps before it moved the others
      return op !== "replace" && /\/(\d+|-)$/.test(path) ? `${path} ${step}` : path;
    }),
  );
  const left = patch.flatMap(({ op, path }) => (op === "remove" ? toItems(find(base, path)) : []));
  const arrived = patch.filter((each) => {
    const items = each.op === "add" ? toItems(each.value) : [];
    const from = items.map((item) => left.findIndex((other) => isSameItem(other, item)));
    if (items.length === 0 || from.includes(-1)) return false;
    // Each of those that left is only one of those that arrived
    from.forEach((index) => delete left[index]);
    return true;
  });
  return places.size - arrived.length;
}

const toItems = (value: unknown) => (Array.isArray(value) ? value : [value]).filter(isObject);
const isSameItem = (one: unknown, other: unknown) =>
  isObject(one) && isObject(other) && equal(withoutName(one), withoutName(other));

/** What a pointer that names items leads to */
function find(value: unknown, pointer: string) {
  return fromPointer(pointer).reduce<unknown>((each, token, index, tokens) => {
    if (!Array.isArray(each)) return isObject(each) ? each[token] : undefined;
    return token[0] === "@"
      ? each.find((item) => identityOf(item, tokens[index - 1]) === token.slice(1))
      : each[Number(token)];
  }, value);
}

/** What a value is of that can be told whole or by its changes: a variable of a row, or an override */
function getTold(path: string): string | undefined {
  const [, row, key] = /^(.*)\/variables\/([^/]+)$/.exec(path) ?? [];
  return key ? `${row}/${getRoot(key)}` : /^(.*)\/(?:value|mutate)$/.exec(path)?.[1];
}

/**
 * Puts whatever is being typed where it belongs, before it is saved or taken back. What it gives
 * back is for going on typing there, where there still is something to type in.
 */
function finishTyping() {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement && active.matches("input, textarea"))) return () => false;
  settle(active);
  return () => {
    if (!active.isConnected || document.activeElement !== document.body) return false;
    active.focus({ preventScroll: true });
    return true;
  };
}

/** Whether something has been so for long enough to say it */
export function useIsSlow(active: boolean, after = SLOW) {
  const [isSlow, setSlow] = React.useState(false);
  React.useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(() => setSlow(true), after);
    return () => {
      window.clearTimeout(timer);
      setSlow(false);
    };
  }, [active, after]);
  return isSlow;
}

/** Whether what is unsaved goes with the page */
const useIsFragile = () => React.useSyncExternalStore(drafts.subscribe, drafts.isFragile);

/** Has the browser ask before what is unsaved goes with the page */
export function useAskBefore() {
  const isFragile = useIsFragile();
  React.useEffect(() => {
    if (!isFragile) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [isFragile]);
}

/** Whether a notice is about to be read or pressed, or nobody is there to have read it yet */
const isHeld = (bar: HTMLElement | null) =>
  document.hidden ||
  Boolean(
    bar?.matches(":focus-within") ||
    (window.matchMedia("(hover: hover)").matches && bar?.matches(":hover")),
  );

/** Has what was done be said by a bar for as long as it takes to read it, and to take it back */
export function useNoticeTime(barRef: React.RefObject<HTMLElement | null>) {
  const notice = useNotice();
  React.useEffect(() => {
    if (!notice) return;
    let timer = window.setTimeout(function leave() {
      if (isHeld(barRef.current)) timer = window.setTimeout(leave, HELD_TIME);
      else drafts.setNotice(undefined);
    }, NOTICE_TIME);
    return () => window.clearTimeout(timer);
  }, [notice]);
}

/** Says how high a bar is, for what stands above it to do so whatever is in it */
export function useBarHeight(barRef: React.RefObject<HTMLElement | null>, isPresent: boolean) {
  React.useEffect(() => {
    if (!isPresent || !barRef.current) return;
    const { style } = document.documentElement;
    const observer = new ResizeObserver(([{ target }]) =>
      style.setProperty("--bar-height", `${(target as HTMLElement).offsetHeight}px`),
    );
    observer.observe(barRef.current);
    return () => {
      observer.disconnect();
      style.removeProperty("--bar-height");
    };
  }, [isPresent]);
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
  useOpened(REVIEW, () => setOpen(true));
  const saving = entries.some((entry) => entry.saving);
  const isSlow = useIsSlow(saving);
  const barRef = React.useRef<HTMLElement | null>(null);
  const isWriting = useIsWriting();
  const problems = isWriting
    ? []
    : newFirst(entries.flatMap((entry) => entry.lastCheck?.problems || []));
  const elsewhere = isWriting ? [] : entries.flatMap((entry) => entry.lastCheck?.elsewhere || []);
  const firstProblem = problems[0] || elsewhere[0];
  const failures = entries.flatMap((entry) => entry.lastCheck?.failures || []);
  const hints = isWriting ? [] : entries.flatMap((entry) => entry.lastCheck?.hints || []);
  const lost = entries.reduce((total, entry) => total + (entry.lastCheck?.lost ?? 0), 0);
  const conflicting = entries.find((entry) => entry.conflicts);
  const changes = entries.reduce((total, entry) => total + countChanges(entry), 0);
  const isFragile = useIsFragile();
  const needed = drafts.getNeeded(definitions);
  const saveCount = needed.length + entries.length === 2 ? "both" : needed.length + entries.length;

  React.useEffect(() => {
    if (entries.length === 0) setOpen(false);
  }, [entries.length]);

  useNoticeTime(barRef);
  useBarHeight(barRef, present);
  // Something else changed since, so what was done is not what the bar is about any more
  React.useEffect(() => {
    if (changes > 0 && notice && !isPressing(notice)) drafts.setNotice(undefined);
  }, [changes]);

  const save = React.useCallback(async (which: Definition[]) => {
    const goOnTyping = finishTyping();
    const left = await drafts.save(which);
    const isTyping = goOnTyping();
    if (left.length === 0) return setOpen(false);
    if (!isTyping && goToMark(findMark())) return;
    setOpen(true);
    // It may be about one that is not on the page, which is at the end of the review
    requestAnimationFrame(() =>
      barRef.current?.querySelector("[data-wrong]")?.scrollIntoView({ block: "nearest" }),
    );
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
        // A field takes back its own letters, for as long as there are any
        if (hasOwn(event.target, event.shiftKey)) return;
        event.preventDefault();
        // Also with nothing unsaved, as what was saved or discarded can be gone back from
        if (event.shiftKey) return drafts.redo(getOpened());
        const done = drafts.getDone();
        if (done?.isLast) drafts.takeBack(done);
        else drafts.undo(getOpened());
      }
    }
    // What a field said before anything was typed in it
    let entered: { field: EventTarget | null; text: string } | undefined;
    const getText = (field: EventTarget | null) =>
      field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement
        ? field.value
        : undefined;
    const onFocusIn = () => (entered = undefined);
    const onBeforeInput = ({ target: field }: InputEvent) => {
      const text = getText(field);
      if (entered?.field !== field && text !== undefined) entered = { field, text };
    };
    const hasOwn = (field: EventTarget | null, isRedo: boolean) =>
      getText(field) !== undefined &&
      (Boolean((field as Element).closest("dialog, [aria-modal]")) ||
        (entered?.field === field && (isRedo || entered.text !== getText(field))));
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("beforeinput", onBeforeInput);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("beforeinput", onBeforeInput);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const steps = drafts.getSteps(getOpened());
  const done = drafts.getDone();
  const about = { group: entries.length > 0 ? "Unsaved changes" : "What was changed" };
  const command = isMac() ? ["⌘"] : ["Ctrl"];
  const commands: Array<Command | false> = [
    entries.length > 0 && {
      ...about,
      label: "Save",
      icon: "check",
      keys: [...command, "S"],
      run: () => void save(definitions),
    },
    entries.length > 0 && {
      ...about,
      label: "Discard",
      icon: "close",
      tone: "danger",
      run: () => drafts.cancel(definitions),
    },
    // Also once it is saved, when there is no bar that has them any more
    steps.back && {
      ...about,
      label: "Undo the last change",
      icon: { kind: "history" },
      keys: [...command, "Z"],
      run: () => drafts.undo(getOpened()),
    },
    // Such as that something was deleted, which no page has any more
    done !== undefined && {
      ...about,
      label: `Undo “${done.text}”`,
      icon: { kind: "history" },
      run: () => drafts.takeBack(done),
    },
    steps.forth && {
      ...about,
      label: "Redo it",
      icon: { kind: "history" },
      keys: [...command, isMac() ? "⇧" : "Shift", "Z"],
      run: () => drafts.redo(getOpened()),
    },
  ];
  useOffer(
    "changes",
    commands.filter((each) => each !== false),
  );

  const told = {
    changes: plural(changes, "change"),
    wrong: firstProblem
      ? plural(problems.length + getUsers(elsewhere).length, "problem")
      : failures.length > 0
        ? `${plural(countSpecs(failures), "test")} would fail`
        : lost > 0
          ? `Removes ${plural(lost, "comment")}`
          : hints.length > 0
            ? plural(hints.length, "warning")
            : "",
  };
  const isSaying = entries.length === 0 || Boolean(notice && isPressing(notice));
  const aloud = isSaying
    ? tellNotice(notice)
    : conflicting
      ? ""
      : `${told.changes} not saved yet${told.wrong && `, ${told.wrong}`}`;

  return (
    <>
      <Aloud text={present ? aloud : ""} />
      {present && (
        <div className="pointer-events-none sticky bottom-0 z-30 -mb-16 flex justify-center px-3 pb-[max(1rem,env(safe-area-inset-bottom))] pt-6">
          <section
            ref={barRef}
            aria-label="Unsaved changes"
            data-apart=""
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
            {conflicting && !isToldInALine(conflicting.conflicts!) && (
              <Sides conflicts={conflicting.conflicts!} />
            )}
            {open && entries.length > 0 && !conflicting && (
              <Review
                entries={entries}
                others={others}
                needed={needed}
                onSaveAll={() => save(drafted.map(({ definition }) => definition))}
                // It would stand over what it leads to
                onLeave={() => setOpen(false)}
              />
            )}
            {isFragile && entries.length > 0 && (
              <p className="border-b border-border px-4 py-2 text-xs leading-5 text-warning">
                Your browser has no room to keep these, so save them before you leave
              </p>
            )}
            {/* On a phone, what is wrong takes a line of its own rather than lose its words */}
            <div className="flex min-h-12 shrink-0 flex-wrap items-center gap-2 py-2 pl-3 pr-2">
              {isSaying ? (
                <Said onDismiss={() => drafts.setNotice(undefined)} />
              ) : conflicting ? (
                <Conflicting entry={conflicting} />
              ) : (
                <>
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => setOpen(!open)}
                    className="flex h-8 min-w-0 cursor-pointer items-center gap-2 rounded-md px-1.5 text-ui text-text outline-none transition-colors hover:bg-raised focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <Icon
                      name="chevronRight"
                      className={`h-3.5 w-3.5 text-faint transition-transform ${open ? "rotate-90" : "-rotate-90"}`}
                    />
                    <span className="whitespace-nowrap tabular-nums">{told.changes}</span>
                  </button>
                  {firstProblem ? (
                    <button
                      type="button"
                      data-tip={open ? undefined : toPlainMessage(firstProblem.message)}
                      onClick={() => goToMark(findMark()) || setOpen(true)}
                      className="flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-ui text-danger outline-none transition-colors hover:bg-raised focus-visible:ring-2 focus-visible:ring-accent"
                    >
                      <Icon name="warning" className="h-3.5 w-3.5" />
                      {told.wrong}
                    </button>
                  ) : (
                    failures.length + hints.length > 0 && (
                      <button
                        type="button"
                        data-tip={
                          open
                            ? undefined
                            : failures.length > 0
                              ? "They would fail once this is saved"
                              : hints[0]
                        }
                        onClick={() => setOpen(true)}
                        className="flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-ui text-warning outline-none transition-colors hover:bg-raised focus-visible:ring-2 focus-visible:ring-accent"
                      >
                        <Icon name="warning" className="h-3.5 w-3.5" />
                        {told.wrong}
                      </button>
                    )
                  )}
                  <span className="ml-auto flex items-center gap-1.5 sm:pl-4">
                    {/* With a keyboard it is a key away, and one button less to read */}
                    <button
                      type="button"
                      aria-label="Undo"
                      disabled={saving}
                      onClick={() => drafts.undo(getOpened())}
                      className="flex h-8 w-9 cursor-pointer items-center justify-center rounded-md text-muted outline-none transition-colors hover:bg-raised focus-visible:ring-2 focus-visible:ring-accent pointer-fine:hidden"
                    >
                      <EditIcon name="undo" className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => drafts.cancel(definitions)}
                      className={QUIET_CLASS}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      data-saves=""
                      aria-busy={saving}
                      data-tip={
                        firstProblem
                          ? "Nothing is written while there is a problem"
                          : needed.length > 0
                            ? `Only right along with ${joinWords(needed.map(({ key }) => key))}`
                            : undefined
                      }
                      onClick={() => void save(definitions)}
                      // What is wrong is what to press first, so this does not stand out from it
                      className={firstProblem ? `${BUTTON_CLASS} gap-2` : PRIMARY_CLASS}
                    >
                      {isSlow ? "Saving" : needed.length > 0 ? `Save ${saveCount}` : "Save"}
                      <kbd
                        aria-hidden="true"
                        className="font-sans text-xs font-normal opacity-85 pointer-coarse:hidden"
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
      )}
    </>
  );
}

/** Said even while something is unsaved, as it may well be why it still is */
const isPressing = ({ tone, undo, isApart }: Notice) => tone === "danger" || !undo || isApart;

/** What a bar has come to, for whoever does not see it. It waits until that stays as it is. */
export function Aloud({ text }: { text: string }) {
  const [said, setSaid] = React.useState("");
  React.useEffect(() => {
    const timer = window.setTimeout(() => setSaid(text), text ? SAY_AFTER : 0);
    return () => window.clearTimeout(timer);
  }, [text]);
  // It is there before there is something to say, or most screen readers would miss it
  return (
    <p role="status" className="sr-only">
      {said}
    </p>
  );
}

/** Assertions rather than expectations, as one assertion may expect several things */
function countSpecs(failures: InstructionIssue[]) {
  return new Set(
    failures.map((issue) =>
      [idOf(definitionOf(issue)!), ...(issue.path || "").split("/").slice(0, 3)].join("/"),
    ),
  ).size;
}

/** What is said of something that was done, with the tests that fail since */
export function tellNotice(notice: Notice | undefined) {
  if (!notice) return "";
  const failing = countSpecs((notice.failures || []).map(({ issue }) => issue));
  return failing > 0 ? `${notice.text}, ${plural(failing, "test")} would fail` : notice.text;
}

/** The other half of a press on Save, which was there a moment ago and which some press twice */
const isSecond = (event: React.MouseEvent) => event.detail > 1;

/** What was just done, with a way back, and with the one to where it is committed */
export function Said(props: { onDismiss: () => void }) {
  const notice = useNotice();
  const { state } = useCommitting();
  const isThere = useLocation().pathname === CHANGES_ROUTE;
  // What was changed on another page is easily taken for saved along with this
  const current = useCurrent();
  const others = useDrafted().filter((entry) => !current.includes(entry));
  // What it said stays while it leaves
  const last = React.useRef(notice);
  if (notice) last.current = notice;
  const said = last.current;
  if (!said) return null;
  const { failures = [] } = said;
  const failing = countSpecs(failures.map(({ issue }) => issue));
  const isWarning = said.tone === "danger" || failing > 0;
  // With a test that fails that comes first, and where it is committed there is no way to go
  const canCommit =
    said.isWritten && !isWarning && !isThere && state !== undefined && state.files.length > 0;
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2.5 pl-1 text-ui text-text">
      <Icon
        name={isWarning ? "warning" : "check"}
        className={`h-4 w-4 ${
          said.tone === "danger" ? "text-danger" : isWarning ? "text-warning" : "text-success"
        }`}
      />
      <span className="min-w-0 [overflow-wrap:anywhere]">{said.text}</span>
      {said.isWritten && !isWarning && !isThere && others.length > 0 && (
        <span className="shrink-0 text-xs max-sm:hidden">
          <Way to={others[0].definition} isPlain>
            {others.length === 1
              ? `${others[0].definition.key} is not saved yet`
              : `${others.length} others are not saved yet`}
          </Way>
        </span>
      )}
      {failures.length > 0 && (
        <Way
          to={{ ...definitionOf(failures[0].issue)!, set: failures[0].set }}
          path={failures[0].issue.path}
        >
          <span className="font-sans">
            {plural(failing, "test")} {failing === 1 ? "fails" : "fail"}
          </span>
        </Way>
      )}
      {said.undo ? (
        <span className="ml-auto flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={(event) => {
              if (!isSecond(event)) drafts.takeBack(said);
            }}
            className={canCommit ? QUIET_CLASS : BUTTON_CLASS}
          >
            Undo
          </button>
          {canCommit && (
            <Link
              to={CHANGES_ROUTE}
              onClick={(event) => {
                if (isSecond(event)) event.preventDefault();
                else props.onDismiss();
              }}
              className={BUTTON_CLASS}
            >
              Commit
            </Link>
          )}
        </span>
      ) : (
        <button
          type="button"
          aria-label="Dismiss"
          onClick={props.onDismiss}
          className="ml-auto flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-faint outline-none transition-colors hover:bg-raised hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
        >
          <Icon name="close" className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

/** A value that is told in a sentence, rather than shown beside the other one */
const isShort = (value: unknown) =>
  value === undefined ||
  (["string", "number", "boolean"].includes(typeof value) && String(value).length <= 20);

/** What is different where both changed the same, as far as there is room to say */
function tellConflict({ path, line, mine, theirs, isOrder }: Conflict): string {
  if (isOrder) {
    const [own, other] = [mine, theirs].map((added) => identityOf(added, undefined));
    return `The file got ${other ?? "something new"} where you added ${own ?? "something"}. Which goes first?`;
  }
  if (line !== undefined) return `Line ${line} was changed in the file as well`;
  const name = path[path.length - 1];
  if (name === undefined) return "The file is gone, and what you changed is not saved";
  if (theirs === undefined) return `${name} was changed here, and is gone from the file`;
  if (mine === undefined) return `${name} is gone here, and was changed in the file`;
  return isShort(mine) && isShort(theirs)
    ? `${name} is ${theirs} in the file by now, and ${mine} here`
    : `${name} was changed in the file as well`;
}

/** Lines without the spaces that all of them begin with, and those they are beside */
function withoutIndent(value: unknown, other: unknown) {
  if (typeof value !== "string" || typeof other !== "string") return value;
  const lines = `${value}\n${other}`.split("\n").filter((line) => line.trim());
  const indent = Math.min(...lines.map((line) => line.search(/\S/)));
  return value.replace(new RegExp(`^ {${indent}}`, "gm"), "");
}

/** Both sides of each conflict, for whatever is too long to be said in a line */
function Sides({ conflicts }: { conflicts: Conflict[] }) {
  // Of lines, those that one of them took out are nothing at all
  const tell = (value: unknown) =>
    value === undefined || value === "" ? (
      <span className="font-sans text-faint">Not there</span>
    ) : typeof value === "string" ? (
      value
    ) : (
      JSON.stringify(value, null, 2)
    );
  return (
    <div className="w-[min(44rem,calc(100vw-1.5rem))] space-y-4 overflow-y-auto overscroll-contain border-b border-border px-4 pb-4 pt-3">
      {conflicts.map(({ path, line, mine, theirs }, index) => (
        <div key={index}>
          {/* The bar says which line it is, where there is one */}
          {(line === undefined || conflicts.length > 1) && (
            <h2 className="mb-2 font-mono text-xs leading-5 text-muted">
              {line === undefined ? tellPath(path) : `Line ${line}`}
            </h2>
          )}
          <dl className="grid gap-x-3 gap-y-2 sm:grid-cols-2">
            {[
              ["In the file", withoutIndent(theirs, mine)] as const,
              ["Yours", withoutIndent(mine, theirs)] as const,
            ].map(([label, value]) => (
              <div key={label} className="min-w-0">
                <dt className="caption mb-1">{label}</dt>
                <dd className="well max-h-60 overflow-y-auto whitespace-pre-wrap px-3 py-2 font-mono text-xs leading-5 text-text [overflow-wrap:anywhere]">
                  {tell(value)}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </div>
  );
}

/** Of a file that is gone there is nothing to be seen beside what the page shows */
const isToldInALine = ([{ path, line, mine, theirs }, ...others]: Conflict[]) =>
  line === undefined &&
  (path.length === 0 || (others.length === 0 && isShort(mine) && isShort(theirs)));

function Conflicting(props: { entry: Entry }) {
  const { definition, conflicts = [], missing } = props.entry;
  const [first, ...others] = conflicts;
  // Where that is all there is to say, both of them stay
  const isOrder = conflicts.every((conflict) => conflict.isOrder);
  return (
    <div role="alert" className="flex flex-1 flex-wrap items-center gap-2 pl-1 text-ui text-text">
      <span className="mr-auto flex min-w-0 items-start gap-2 pr-2">
        <Icon name="warning" className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
        <span
          data-tip={!missing && isToldInALine(conflicts) ? tellPath(first.path) : undefined}
          className="min-w-0 leading-5 [overflow-wrap:anywhere]"
        >
          {tellConflict(first)}
          {others.length > 0 && `, and ${others.length} more`}
        </span>
      </span>
      <button
        type="button"
        data-tip={
          missing ? undefined : isOrder ? "Yours goes after it" : "What else you changed stays"
        }
        onClick={() => void drafts.resolve(definition, false)}
        className={BUTTON_CLASS}
      >
        {missing ? "Discard" : isOrder ? "The file’s" : "Use the file"}
      </button>
      <button
        type="button"
        data-tip={
          missing
            ? "Writes the file again, as it is here"
            : isOrder
              ? "What is in the file goes after it"
              : "What else changed in the file stays"
        }
        onClick={() => void drafts.resolve(definition, true)}
        className={BUTTON_CLASS}
      >
        {missing ? "Put it back" : isOrder ? "Mine" : "Keep mine"}
      </button>
    </div>
  );
}

/** What saving would write, as Git will show it, and what is wrong with it */
function Review(props: {
  entries: Entry[];
  others: Entry[];
  needed: Definition[];
  onSaveAll: () => void;
  onLeave: () => void;
}) {
  return (
    <div className="w-[min(44rem,calc(100vw-1.5rem))] overflow-y-auto overscroll-contain border-b border-border">
      {props.entries.map((entry) => {
        const { definition, file, lastCheck } = entry;
        return (
          <div key={`${definition.set}/${definition.key}`} className="pb-3">
            <div className="sticky top-0 z-10 flex items-baseline gap-3 bg-elevated px-4 pb-2 pt-3">
              <h2 className="min-w-0 flex-1 font-mono text-xs text-muted [overflow-wrap:anywhere]">
                {file?.path || definition.key}
              </h2>
              <WhoGets definition={definition} />
            </div>
            {newFirst(lastCheck?.problems || []).map((issue, index) => (
              <Wrong key={index} definition={definition} problem={issue} onLeave={props.onLeave} />
            ))}
            <Elsewhere issues={lastCheck?.elsewhere || []} set={definition.set} />
            <Failures of={definition} issues={lastCheck?.failures || []} />
            {(lastCheck?.hints || []).map((hint) => (
              <Told key={hint} tone="text-warning">
                {hint}
              </Told>
            ))}
            <Reach of={definition} diff={lastCheck?.diff} onLeave={props.onLeave} />
            {lastCheck?.diff && <Diff diff={lastCheck.diff} />}
          </div>
        );
      })}
      {props.others.length > 0 && <Others {...props} />}
    </div>
  );
}

/** What was changed is what somebody has in mind, so what was wrong before that comes after it */
const newFirst = (problems: Problem[]) =>
  [...problems].sort((one, other) => Number(one.isOld || false) - Number(other.isOld || false));

/** What keeps a file from being saved, and the way to where it is, on whichever tab that is */
function Wrong(props: { definition: Definition; problem: Problem; onLeave: () => void }) {
  const { definition, problem, onLeave } = props;
  const { manifest } = useCatalog();
  const navigate = useNavigate();
  const { kind, key, set } = definition;
  const { path, message, isOld } = problem;
  const page = getRoute(kind, key, manifest.sets ? set : undefined);
  const goThere = async () => {
    onLeave();
    if (goToMark(findMark(path))) return;
    navigate(page + getTabOf(kind, path));
    if (goToMark(await waitForMark(() => findMark(path)))) return;
    // Not everything has a control of its own, and the file has it all
    navigate(`${page}/source`);
    goToMark(await waitForMark(findMark));
  };
  return (
    <div className="flex gap-2.5 px-4 pb-2.5 text-ui leading-5">
      <Icon name="warning" className="mt-0.5 h-4 w-4 text-danger" />
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <Message>{message}</Message>
        {path && kind !== "query" && (
          <button
            type="button"
            data-tip="Go to it"
            onClick={() => void goThere()}
            className={`block cursor-pointer text-left text-xs leading-5 ${WAY_CLASS}`}
          >
            {tellPath(fromPointer(path))}
          </button>
        )}
        {isOld && (
          <p className="text-xs leading-5 text-muted">
            It was there before you changed anything, and a file is only written with nothing wrong
            in it.
          </p>
        )}
      </div>
    </div>
  );
}

/** The Query page, which shows who gets what with what is unsaved beside what they get now */
function WhoGets({ definition }: { definition: Definition }) {
  const { manifest } = useCatalog();
  const { kind, key, set } = definition;
  if (kind !== "feature" && kind !== "variable") return null;
  const query = whoGetsThisQuery(kind, key, manifest.projectConfig.environments || []);
  return (
    <Link
      to={queryHref(getBasePath(manifest.sets ? set : undefined), query)}
      className="shrink-0 rounded-sm text-xs font-medium text-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent"
    >
      Who gets this?
    </Link>
  );
}

/** What is unsaved on other pages: how much of it, what is wrong with it, and a way there */
function Others(props: {
  entries: Entry[];
  others: Entry[];
  needed: Definition[];
  onSaveAll: () => void;
}) {
  const needed = new Set(props.needed.map(idOf));
  const getProblem = ({ conflicts, lastCheck }: Entry) =>
    conflicts
      ? tellConflict(conflicts[0])
      : (lastCheck?.problems[0] || lastCheck?.elsewhere[0])?.message;
  const rankOf = (entry: Entry) =>
    getProblem(entry) ? 0 : needed.has(idOf(entry.definition)) ? 1 : 2;
  const others = [...props.others].sort((left, right) => rankOf(left) - rankOf(right));
  return (
    <div className="border-t border-border px-4 pb-3 pt-2.5">
      <div className="flex items-center gap-3">
        <h2 className="min-w-0 flex-1 text-ui text-muted">Also unsaved</h2>
        {/* Which Save does by itself where this one needs them all */}
        {needed.size < others.length && (
          <button type="button" onClick={props.onSaveAll} className={BUTTON_CLASS}>
            Save all {others.length + props.entries.length}
          </button>
        )}
      </div>
      <ul className="mt-1.5 space-y-1.5">
        {others.slice(0, MOST_USERS).map((entry) => {
          const { definition } = entry;
          const problem = getProblem(entry);
          return (
            <li
              key={idOf(definition)}
              data-wrong={problem ? "" : undefined}
              className="flex flex-wrap items-baseline gap-x-3 text-xs leading-5"
            >
              <Way to={definition} />
              <span className="text-faint">
                {definition.kind}, {plural(countChanges(entry), "change")}
                {needed.has(idOf(definition)) && ", saved along with this one"}
              </span>
              {problem && <span className="basis-full text-danger">{problem}</span>}
            </li>
          );
        })}
      </ul>
      {others.length > MOST_USERS && (
        <p className="mt-1.5 text-xs leading-5 text-faint">and {others.length - MOST_USERS} more</p>
      )}
    </div>
  );
}
