import * as React from "react";

import { Icon } from "../components/icons";
import { BUTTON_CLASS, Message } from "../components/ui";
import { useCatalog } from "../context/CatalogContext";
import { formatRelative } from "../dates";
import type { Path } from "../editable";
import { joinWords } from "../environmentSets";
import type { CatalogManifest } from "../types";
import { isBehindMain, isPushable, nameMain, nameRemote, type Teller } from "./committing";
import { PRIMARY_CLASS } from "./create";
import { EditIcon } from "./icons";
import { Floating, OptionList, useFloating } from "./parts";
import { committing, useBranches, useCommitting } from "./repository";
import { useIsSlow } from "./SaveBar";
import { useOpened } from "./state";
import { suggestBranch, toBranchName } from "./suggest";
import { plural } from "./values";

/** The branches of the repository, opened from elsewhere, where a hint of `sync` does that too */
export const BRANCHES: Path = ["branches"];

const NAME_CLASS = "min-w-0 truncate font-mono text-xs text-text";

/** About as much of a name as the top bar has room for */
const SHOWN_LETTERS = 16;

/**
 * The branch that is checked out, which is where a commit goes, with where it stands with its remote
 * and the way to another one or to a new one. Whatever is not committed comes along.
 */
export function BranchMenu(props: { className?: string; inTopBar?: boolean }) {
  const { className = "", inTopBar } = props;
  const { state, busy } = useCommitting();
  const floating = useFloating();
  const isSlow = useIsSlow(busy !== undefined);
  const branch = state?.branch;
  const { unpulled = 0, unpushed = 0, isGone } = state?.remote ?? {};
  const label = "Switch branch, or sync with a remote";
  const isCut = inTopBar && (branch ?? "").length > SHOWN_LETTERS;
  const counts = [
    ["pull", unpulled],
    // Most of what is gone there was merged
    ["push", isGone ? 0 : unpushed],
  ] as const;
  const doing = {
    branch: "Switching",
    pull: unpulled > 0 ? "Pulling" : "Syncing",
    update: "Updating",
    push: "Pushing",
  };

  return (
    <>
      <button
        {...floating.button}
        aria-description={label}
        data-tip={inTopBar && !floating.open ? (isCut ? branch : label) : undefined}
        data-tip-side="bottom"
        className={
          inTopBar
            ? `pressable inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-ui text-muted outline-none hover:bg-raised hover:text-text focus-visible:ring-2 focus-visible:ring-accent aria-expanded:bg-raised aria-expanded:text-text pointer-coarse:h-10 ${className}`
            : `${BUTTON_CLASS} min-w-0 !px-2.5 aria-expanded:border-edge aria-expanded:bg-raised pointer-coarse:h-10 ${className}`
        }
      >
        <EditIcon
          name="branch"
          className={inTopBar ? "h-4 w-4" : "h-3.5 w-3.5 shrink-0 text-muted"}
        />
        <span className="sr-only">Branch </span>
        <span
          className={`min-w-0 truncate ${inTopBar ? "max-w-28 max-sm:sr-only xl:max-w-48" : ""}`}
        >
          {isSlow && busy && busy in doing
            ? doing[busy as keyof typeof doing]
            : (branch ?? (inTopBar ? "No branch" : "Choose a branch"))}
        </span>
        {inTopBar &&
          counts.map(
            ([verb, count]) =>
              count > 0 && (
                <span
                  key={verb}
                  className="inline-flex items-center gap-0.5 tabular-nums text-text"
                >
                  <EditIcon name={verb} className="h-3 w-3" />
                  {count}
                  <span className="sr-only"> to {verb}</span>
                </span>
              ),
          )}
        <Icon name="chevronDown" className="-ml-0.5 h-3.5 w-3.5 shrink-0 text-faint" />
      </button>
      {inTopBar && <OpenedFromElsewhere open={() => floating.setOpen(true)} />}
      <Floating {...floating.layer} label="Branches" align={inTopBar ? "right" : "left"} isSteady>
        <Branches onDone={() => floating.layer.onClose(true)} />
      </Floating>
    </>
  );
}

/** The palette leads here, as what is done to a branch is told where the branches are */
function OpenedFromElsewhere({ open }: { open: () => void }) {
  useOpened(BRANCHES, (hint) => {
    open();
    if (hint === "sync") void committing.sync();
    if (hint === "push") void committing.push();
    if (hint === "update") void committing.update();
  });
  return null;
}

function Branches({ onDone }: { onDone: () => void }) {
  const { state, busy } = useCommitting();
  const { branch, main, remote } = state ?? {};
  const ref = React.useRef<HTMLDivElement | null>(null);
  const { branches, isKnown } = useBranches();
  const failure = useFailure("menu");
  React.useEffect(() => {
    void committing.look();
    return () => {
      // It was read here, and is about nothing that is anywhere else
      if (committing.get().error?.teller === "menu") committing.forgetError();
    };
  }, []);
  // Once another one is checked out it is done with, as soon as that has nothing to pull
  const shown = React.useRef({ branch, isLeft: false }).current;
  const unpulled = remote?.unpulled ?? 0;
  React.useEffect(() => {
    if (branch !== shown.branch) Object.assign(shown, { branch, isLeft: true });
    if (shown.isLeft && !busy && unpulled === 0) onDone();
  }, [branch, busy]);
  // A button goes once there is nothing left for it to do, and the keyboard stays in here
  React.useEffect(() => {
    if (!busy && document.activeElement === document.body)
      ref.current?.querySelector("input")?.focus();
  }, [busy]);
  const names = branches.map(({ name }) => name);
  // The one that is gone back to most is not to be looked for among many
  const rank = ({ name }: { name: string }) =>
    name === branch ? 0 : name === main?.branch ? 1 : 2;
  const listed = [...branches].sort((one, other) => rank(one) - rank(other));

  /** What a new branch may be made from, of which the one that is most likely meant comes first */
  const isApart = main !== undefined && main.missing + main.own > 0;
  const isOnMain = branch === main?.branch;
  const sources = !isApart
    ? [undefined]
    : (isOnMain || branch === undefined) && main.own > 0
      ? [undefined, main]
      : [main, undefined];
  const tellSource = (source: typeof main) => {
    if (source === undefined)
      return isOnMain ? "from here" : `from ${branch ?? "what is checked out"}`;
    const from = `from ${isOnMain ? `${source.remote}/${source.branch}` : source.branch}`;
    // What was done so far stays behind, which is easily missed until it is not on the page
    return source.own > 0 ? `${from}, without the ${plural(source.own, "commit")} here` : from;
  };

  // What goes wrong is told in here
  function choose(value: string, way = 0) {
    const chosen = branches.find(({ name }) => name === value);
    if (value === branch) return onDone();
    if (chosen) return void committing.switchTo(chosen.name, { remote: chosen.remote });
    const source = sources[way];
    const from = source && { remote: source.remote, branch: source.branch };
    void committing.switchTo(toBranchName(value)!, from ? { from } : { isNew: true });
  }

  return (
    <div ref={ref} className="flex min-h-0 w-[26rem] max-w-[calc(100vw-1rem)] flex-col">
      <Standing failure={failure} />
      <OptionList
        label="Find a branch, or name a new one"
        empty={isKnown ? "Name the first branch" : "Reading the branches"}
        isWide
        options={listed.map(({ name, remote, author, at }) => ({
          value: name,
          detail: remote && `${author} on ${remote}`,
          aside: formatRelative(at),
        }))}
        chosen={branch === undefined ? [] : [branch]}
        // Whoever made a branch for it already most likely goes on on that
        suggested={
          branch === undefined || !main || isOnMain
            ? suggestBranch(committing.getSubject(), names)
            : undefined
        }
        create={(typed) => {
          const name = toBranchName(typed);
          // Before they are known, one that is there would be taken for a new one
          if (!isKnown || !name || names.includes(name)) return undefined;
          return sources.map((source, index) => (
            <span key={index} className="flex min-w-0 items-baseline gap-1.5">
              <span className="shrink-0">New branch</span>
              <span className={NAME_CLASS}>{name}</span>
              {isApart && <span className="shrink-0 text-xs text-faint">{tellSource(source)}</span>}
            </span>
          ));
        }}
        onChoose={choose}
      />
    </div>
  );
}

/** What went wrong, for the one place on the page that shows it */
export function useFailure(teller: Teller) {
  const { error } = useCommitting();
  React.useEffect(() => committing.tell(teller), [teller]);
  return error && (error.teller ?? teller) === teller ? error : undefined;
}

/** What went wrong, with what Git and the hooks of the repository had to say */
export function Failed({ failure }: { failure: NonNullable<ReturnType<typeof useFailure>> }) {
  return (
    <>
      <div role="alert" className="flex gap-2.5 text-ui leading-5 text-text">
        <Icon name="warning" className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <Message>{failure.message}</Message>
        </span>
        <button
          type="button"
          aria-label="Dismiss"
          onClick={committing.forgetError}
          className="-my-1.5 -mr-2 flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-faint outline-none transition-colors hover:bg-raised hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
        >
          <Icon name="close" className="h-3.5 w-3.5" />
        </button>
      </div>
      {failure.output && (
        <pre
          // What went wrong is said last by most
          ref={(pre) => pre?.scrollTo(0, pre.scrollHeight)}
          tabIndex={0}
          aria-label="What Git said"
          className="mt-2 max-h-60 overflow-y-auto whitespace-pre-wrap pl-[1.625rem] font-mono text-xs leading-5 text-muted [overflow-wrap:anywhere]"
        >
          {failure.output}
        </pre>
      )}
    </>
  );
}

/** Commits that are on their way, those that there is room for */
const MOST_COMMITS = 3;

/** Where the branch stands with its remote and with the main one, and what brings them together */
function Standing({ failure }: { failure: ReturnType<typeof useFailure> }) {
  const { state, isLooking, unreachable } = useCommitting();
  const requestUrl = useRequestUrl();
  const { branch, remote, main, askedAt } = state ?? {};
  const from = state && nameRemote(state);
  if (!state || from === undefined) {
    if (!failure && branch === undefined) return null;
    return (
      <div className="border-b border-border px-3 py-2.5 text-ui leading-5">
        {failure ? (
          <Failed failure={failure} />
        ) : (
          <>
            <p className="text-text">No remote yet</p>
            <p className="text-xs leading-5 text-muted">What you commit stays on this machine</p>
            {state?.last !== undefined && (
              <p className="mt-1.5 flex items-baseline gap-3 text-xs leading-5">
                <span className="min-w-0 truncate text-muted">{state.last}</span>
                <UndoCommit className="ml-auto" />
              </p>
            )}
          </>
        )}
      </div>
    );
  }
  const { unpulled = 0, unpushed = 0, isPushed, isGone } = remote ?? {};
  const { arriving = [], messages = [] } = remote ?? {};
  const commits =
    unpulled > 0 ? arriving : messages.map((message) => ({ message, author: undefined }));
  const count = unpulled > 0 ? unpulled : unpushed;
  return (
    <div className="max-h-[60vh] overflow-y-auto border-b border-border px-3 py-2.5 text-ui leading-5">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <p className="text-text">
            {branch === undefined
              ? "No branch is checked out"
              : isGone
                ? `Gone from ${from}`
                : unpulled > 0
                  ? `${plural(unpulled, "commit")} to pull${unpushed > 0 ? `, ${unpushed} to push` : ` from ${from}`}`
                  : unpushed > 0
                    ? `${plural(unpushed, "commit")} to push to ${remote!.name}`
                    : isPushed
                      ? `Up to date with ${from}`
                      : `Not on ${from} yet`}
          </p>
          <p role="status" className="text-xs leading-5 text-muted">
            {isLooking ? (
              `Checking ${from}`
            ) : unreachable && !failure ? (
              <span className="text-warning" data-tip={unreachable.output}>
                {unreachable.message.replace(/\.$/, "")}
              </span>
            ) : (
              askedAt && `Checked ${formatRelative(askedAt)}`
            )}
          </p>
        </div>
        <span className="flex shrink-0 gap-2">
          <StopButton />
          <SyncButton isShort />
          <PushButton isShort isListed />
        </span>
      </div>
      {!isGone && count > 0 && commits.length > 0 && (
        <ul className="mt-1.5 space-y-0.5 text-xs leading-5">
          {commits.slice(0, MOST_COMMITS).map(({ message, author }, index) => (
            <li key={index} className="flex gap-2">
              <span className="min-w-0 truncate text-muted">{message}</span>
              {author && (
                <span className="ml-auto max-w-[40%] shrink-0 truncate text-faint">{author}</span>
              )}
              {index === 0 && unpulled === 0 && <UndoCommit className="ml-auto" />}
            </li>
          ))}
          {count > MOST_COMMITS && (
            <li className="text-faint">and {count - MOST_COMMITS} before these</li>
          )}
        </ul>
      )}
      {isGone && main && (
        <div className="mt-3 flex items-center gap-3">
          <p className="min-w-0 flex-1 text-text [overflow-wrap:anywhere]">
            {main.own === 0
              ? `All of it is on ${nameMain(state)}`
              : `If it was merged, go on from ${main.branch}`}
          </p>
          <ToMainButton />
        </div>
      )}
      {main && !isGone && isBehindMain(state) && (
        <div className="mt-3 flex items-center gap-3">
          <p className="min-w-0 flex-1 text-text [overflow-wrap:anywhere]">
            {main.missing} new {main.missing === 1 ? "commit" : "commits"} on {nameMain(state)}
          </p>
          <UpdateButton />
        </div>
      )}
      {requestUrl && (
        <div className="mt-3 flex items-center gap-3">
          <p className="min-w-0 flex-1 text-text [overflow-wrap:anywhere]">
            {main && `${plural(main.own, "commit")} not on ${nameMain(state)} yet`}
          </p>
          <RequestLink url={requestUrl} className={BUTTON_CLASS} />
        </div>
      )}
      {failure && (
        <div className="mt-3">
          <Failed failure={failure} />
        </div>
      )}
    </div>
  );
}

/** Where a branch is proposed to be merged, on the site of whoever hosts the repository */
function getRequestUrl(links: CatalogManifest["links"], branch: string): string | undefined {
  const { provider, repository } = links ?? {};
  if (!provider || !repository) return undefined;
  // Without what the remote says is its main branch, that is one of the two names it always has
  const isMain =
    links?.branchKind === "default" ? branch === links.branch : /^(main|master)$/.test(branch);
  if (isMain) return undefined;
  const name = encodeURIComponent(branch);
  return {
    github: `${repository}/compare/${name}?expand=1`,
    gitlab: `${repository}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${name}`,
    bitbucket: `${repository}/pull-requests/new?source=${name}`,
  }[provider];
}

/**
 * That of the branch that is checked out, once all of it is pushed and as long as it has something
 * that the main one does not
 */
export function useRequestUrl(): string | undefined {
  const { branch, remote, main } = useCommitting().state ?? {};
  const { links } = useCatalog().manifest;
  // The links are those of the one that is called so
  if (!branch || remote?.name !== "origin" || !remote.isPushed) return undefined;
  if (remote.unpushed > 0 || remote.unpulled > 0 || main?.own === 0) return undefined;
  return getRequestUrl(links, branch);
}

/** What the host of the repository calls it */
export const nameRequest = (links: CatalogManifest["links"]) =>
  `Open a ${links?.provider === "gitlab" ? "merge" : "pull"} request`;

function RequestLink({ url, className }: { url: string; className: string }) {
  const { links } = useCatalog().manifest;
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className={`${className} shrink-0 pointer-coarse:h-10`}
    >
      {nameRequest(links)}
      <Icon
        name="external"
        className={`h-3.5 w-3.5 ${className === PRIMARY_CLASS ? "" : "text-faint"}`}
      />
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

/** Something that is done with a remote, of so many commits where that is known */
function StepButton(props: {
  verb: "Push" | "Pull" | "Sync" | "Update";
  doing: string;
  isBusy: boolean;
  count?: number;
  tip: string;
  isPrimary?: boolean;
  /** Where what is beside it says how many there are */
  isShort?: boolean;
  onClick: () => void;
}) {
  const { verb, doing, isBusy, count, isPrimary, isShort } = props;
  const isSlow = useIsSlow(isBusy);
  const icon = verb === "Push" ? "push" : verb === "Sync" ? "sync" : "pull";
  return (
    <button
      type="button"
      aria-busy={isBusy}
      aria-label={count === undefined ? verb : `${verb} ${plural(count, "commit")}`}
      data-tip={props.tip}
      onClick={props.onClick}
      className={`${isPrimary ? PRIMARY_CLASS : BUTTON_CLASS} shrink-0 tabular-nums pointer-coarse:h-10`}
    >
      <EditIcon name={icon} className="h-3.5 w-3.5" />
      {isSlow ? doing : count === undefined || isShort ? verb : `${verb} ${count}`}
      {!isSlow && !isShort && count !== undefined && (
        <span className={isPrimary ? "-ml-1" : "-ml-1 max-sm:hidden"}>
          {count === 1 ? "commit" : "commits"}
        </span>
      )}
    </button>
  );
}

type Shown = { isPrimary?: boolean; isShort?: boolean };

/** Brings what others pushed, by how much that is where it is known, and looks for it where not */
export function SyncButton(shown: Shown) {
  const { state, busy } = useCommitting();
  const { branch, remote } = state ?? {};
  const from = state && nameRemote(state);
  if (from === undefined) return null;
  const count = remote?.unpulled || undefined;
  return (
    <StepButton
      {...shown}
      verb={count === undefined ? "Sync" : "Pull"}
      doing={count === undefined ? "Syncing" : "Pulling"}
      isBusy={busy === "pull"}
      count={count}
      tip={
        remote?.from === undefined
          ? `Fetches what is new on ${from}`
          : count === undefined
            ? `Pulls what is new on ${from}/${branch}`
            : `From ${from}/${branch}`
      }
      onClick={() => void committing.sync()}
    />
  );
}

/**
 * Nothing where there is something to pull, as nothing is taken there before that is here, or where
 * the branch is gone, as one that was merged would be there again
 */
export function PushButton({ isListed, ...shown }: Shown & { isListed?: boolean }) {
  const { state, busy } = useCommitting();
  const { branch, remote } = state ?? {};
  if (!branch || !remote || !isPushable(remote)) return null;
  const { name, messages, unpushed } = remote;
  return (
    <StepButton
      {...shown}
      verb="Push"
      doing="Pushing"
      isBusy={busy === "push"}
      count={unpushed}
      tip={`To ${name}/${branch}${isListed ? "" : `: ${tellMessages(messages, unpushed)}`}`}
      onClick={() => void committing.push()}
    />
  );
}

/** Takes back the last commit, for as long as nobody else can have it */
export function UndoCommit({ className = "" }: { className?: string }) {
  const { state, busy } = useCommitting();
  if (state?.last === undefined) return null;
  return (
    <button
      type="button"
      aria-label={`Take back “${state.last}”`}
      aria-busy={busy === "undo"}
      data-tip="Takes the commit back, and leaves its files as they are"
      onClick={() => void committing.undoLast()}
      className={`relative -mx-1.5 shrink-0 cursor-pointer rounded px-1.5 text-text outline-none transition-colors hover:bg-raised focus-visible:ring-2 focus-visible:ring-accent pointer-coarse:before:absolute pointer-coarse:before:-inset-2 ${className}`}
    >
      Undo
    </button>
  );
}

/** Brings what came to the main branch since this one was made from it */
function UpdateButton() {
  const { state, busy } = useCommitting();
  return (
    <StepButton
      verb="Update"
      doing="Updating"
      isBusy={busy === "update"}
      tip={`Pulls them into ${state?.branch}`}
      onClick={() => void committing.update()}
    />
  );
}

/** Leaves a branch that is done with, for the one that it was merged to */
function ToMainButton({ isPrimary }: { isPrimary?: boolean }) {
  const { state } = useCommitting();
  const { branches } = useBranches();
  const main = branches.find(({ name }) => name === state?.main?.branch);
  if (!main || main.name === state?.branch) return null;
  return (
    <button
      type="button"
      onClick={() => void committing.goToMain(main.remote)}
      className={`${isPrimary ? PRIMARY_CLASS : BUTTON_CLASS} shrink-0 pointer-coarse:h-10`}
    >
      Switch to {main.name}
    </button>
  );
}

/** What goes along with a push, as much of it as a tip has room for */
function tellMessages(messages: string[], count: number) {
  const told = messages.slice(0, 3).map((message) => `“${message}”`);
  return joinWords(count > told.length ? [...told, `${count - told.length} more`] : told);
}

/**
 * What comes after a commit: to push it, and then to have it merged. What others pushed comes first,
 * as nothing is taken there before it is here.
 */
export function NextStep({ isPrimary }: { isPrimary?: boolean }) {
  const { branch, remote } = useCommitting().state ?? {};
  const requestUrl = useRequestUrl();
  if (!branch || !remote) return null;
  if (remote.unpulled > 0) return <SyncButton isPrimary={isPrimary} />;
  if (remote.isGone) return isPrimary ? <ToMainButton isPrimary /> : null;
  // The page lists them once there is nothing else on it
  if (remote.unpushed > 0) return <PushButton isPrimary={isPrimary} isListed={isPrimary} />;
  if (!requestUrl) return null;
  return (
    <RequestLink
      url={requestUrl}
      className={isPrimary ? PRIMARY_CLASS : `${BUTTON_CLASS} max-sm:hidden`}
    />
  );
}

/** How long something may take before it may as well never end, as a hook that waits for an answer */
const LONG = 5000;

export function StopButton() {
  const { busy } = useCommitting();
  if (!useIsSlow(busy !== undefined, LONG)) return null;
  return (
    <button
      type="button"
      onClick={() => {
        // This one goes with what it stops
        document
          .querySelector<HTMLElement>('[role="dialog"] [aria-busy="true"], main [aria-busy="true"]')
          ?.focus();
        void committing.stop();
      }}
      className={`${BUTTON_CLASS} shrink-0 pointer-coarse:h-10`}
    >
      Stop
    </button>
  );
}
