import * as React from "react";
import type {
  InstructionIssue,
  LintInstructionResult,
  ReferencesResult,
} from "@featurevisor/types";
import { Link, NavLink, useNavigate } from "react-router-dom";

import { Icon, KindIcon } from "../components/icons";
import {
  BUTTON_CLASS,
  CheckBox,
  EmptyState,
  EntityKey,
  PageHeader,
  PageSkeleton,
} from "../components/ui";
import { useCatalog, useRevision } from "../context/CatalogContext";
import { joinWords } from "../environmentSets";
import { getLastKey, isMac } from "../platform";
import type { RepositoryState, UncommittedFile } from "../repository";
import { useDocumentTitle } from "../useDocumentTitle";
import {
  BRANCHES,
  BranchMenu,
  nameRequest,
  NextStep,
  StopButton,
  SyncButton,
  UndoCommit,
  useRequestUrl,
} from "./branch";
import { isBehindMain, isPushable, nameMain, nameRemote } from "./committing";
import { definitionOf, execute, idOf, refer, type Definition } from "./client";
import { useOffer } from "./commands";
import { Diff, readDiff } from "./diff";
import { PLAIN_HINTS } from "./drafts";
import { EditIcon, type EditIconName } from "./icons";
import { ICON_BUTTON_CLASS, WITH_ROW_CLASS } from "./parts";
import { committing, useCommitting, useRepository } from "./repository";
import { CHANGES_ROUTE, getRoute } from "./routes";
import { drafts, getLanes, openAt, useDrafted } from "./state";
import { useIsSlow } from "./SaveBar";
import { Elsewhere, Reach, Told, Way, WAY_CLASS } from "./told";
import { plural } from "./values";

/**
 * What was done takes its own button away at times. The keyboard goes on to what is said of it, from
 * where the next step is one more key away. It is not on that yet, as Enter may still be held.
 */
function useGoOn(busy: string | undefined) {
  const before = React.useRef(busy);
  React.useEffect(() => {
    const was = before.current;
    before.current = busy;
    if (!was || busy || getLastKey() === undefined) return;
    const timer = window.setTimeout(() => {
      if (document.activeElement !== document.body) return;
      document.querySelector<HTMLElement>("[data-done]")?.focus();
    });
    return () => window.clearTimeout(timer);
  }, [busy]);
}

/** How many there are of each, as in "2 edited, 1 added" */
function countKinds(files: UncommittedFile[]) {
  const words = { update: "edited", create: "added", rename: "renamed", delete: "deleted" };
  return Object.entries(words)
    .map(([change, word]) => [files.filter((file) => file.change === change).length, word] as const)
    .filter(([count]) => count > 0)
    .map(([count, word]) => `${count} ${word}`)
    .join(", ");
}

/** In the top bar: the branch that is checked out, and the way to what of it is not committed */
export function Uncommitted() {
  const { state } = useCommitting();
  const navigate = useNavigate();
  useRepository(useRevision());
  const { files = [], branch, remote } = state ?? {};
  const { unpushed = 0, unpulled = 0 } = remote ?? {};
  const from = state && nameRemote(state);
  const requestUrl = useRequestUrl();
  const { links } = useCatalog().manifest;
  const offer = (isOffered: boolean, label: string, icon: EditIconName, run: () => void) =>
    isOffered ? [{ label, icon: (props: object) => <EditIcon name={icon} {...props} />, run }] : [];
  // What is done to a branch is told where the branches are, so that is opened along with it
  const open = (hint?: string) => () => openAt(BRANCHES, hint);
  useOffer("repository", [
    ...offer(files.length > 0, `Commit ${plural(files.length, "file")}`, "commit", () =>
      navigate(CHANGES_ROUTE),
    ),
    ...offer(
      from !== undefined,
      unpulled > 0 ? `Pull ${plural(unpulled, "commit")} from ${from}` : `Sync with ${from}`,
      unpulled > 0 ? "pull" : "sync",
      open("sync"),
    ),
    ...offer(
      remote !== undefined && isPushable(remote),
      `Push ${plural(unpushed, "commit")} to ${remote?.name}`,
      "push",
      open("push"),
    ),
    ...offer(
      state !== undefined && isBehindMain(state),
      `Update ${branch} from ${state && nameMain(state)}`,
      "pull",
      open("update"),
    ),
    ...offer(requestUrl !== undefined, nameRequest(links), "branch", () =>
      window.open(requestUrl, "_blank", "noreferrer"),
    ),
    ...offer(state?.last !== undefined, `Take back “${state?.last}”`, "undo", () =>
      committing.undoLast(),
    ),
    ...offer(state !== undefined, "Switch branch, or make a new one", "branch", open()),
  ]);
  if (!state) return null;
  return (
    <span className="mr-1 inline-flex shrink-0 items-center gap-0.5">
      <BranchMenu inTopBar />
      {files.length > 0 && (
        <NavLink
          to={CHANGES_ROUTE}
          data-tip={countKinds(files)}
          data-tip-side="bottom"
          className="pressable inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-ui text-text outline-none hover:bg-raised focus-visible:ring-2 focus-visible:ring-accent aria-[current=page]:bg-raised pointer-coarse:h-10"
        >
          <EditIcon name="pencil" className="h-3.5 w-3.5 text-muted sm:hidden" />
          <span className="tabular-nums">
            {files.length}
            <span className="max-sm:sr-only"> uncommitted</span>
          </span>
        </NavLink>
      )}
    </span>
  );
}

type Problem = { issue: InstructionIssue; set?: string };

/** What is wrong with each of these files, by the definition it is, and what is wrong elsewhere */
function sortOut(problems: Problem[], files: UncommittedFile[]) {
  const byFile = new Map<string, InstructionIssue[]>();
  for (const { definition } of files) if (definition) byFile.set(idOf(definition), []);
  const elsewhere = problems.filter(({ issue, set }) => {
    const about = definitionOf(issue);
    const own = about && byFile.get(idOf({ ...about, set }));
    own?.push(issue);
    return !own;
  });
  return { byFile, elsewhere };
}

/** What an answer was given to, and it, or nothing where there was none */
interface Answered<T> {
  to: string;
  answer?: T;
}

/** Asks again each time that the question is another one, and keeps the last answer until then */
function useAnswer<T>(question: string, ask: () => Promise<T>) {
  const [last, setLast] = React.useState<Answered<T>>();
  React.useEffect(() => {
    let isActive = true;
    ask().then(
      (answer) => isActive && setLast({ to: question, answer }),
      () => isActive && setLast({ to: question }),
    );
    return () => {
      isActive = false;
    };
  }, [question]);
  return { answer: last?.answer, isAsking: last?.to !== question };
}

const NO_PROBLEMS: Problem[] = [];

/**
 * What is wrong with the project as its files are, by set, which is looked at after they are shown.
 * It is of all of them, whichever of them go into the commit.
 */
function useProblems(files: UncommittedFile[]) {
  const { manifest } = useCatalog();
  const sets = getLanes(manifest) ?? (manifest.sets ? manifest.setKeys : [undefined]);
  const question = JSON.stringify([sets, files.map(({ file, hash }) => [file, hash])]);
  const { answer, isAsking } = useAnswer(question, async () => {
    const all = sets.map(async (set) => {
      const { results, errors: refused } = await execute({ set, instructions: [{ op: "lint" }] });
      const result = results[0] as LintInstructionResult | undefined;
      if (!result) throw new Error(refused[0]?.message);
      return result.errors.map((issue) => ({ issue, set }));
    });
    return (await Promise.all(all)).flat();
  });
  return { problems: answer ?? NO_PROBLEMS, isAsking, isUnknown: !isAsking && !answer };
}

/**
 * Of the files that are left out and have a new name, which of those that go in go by it. The commit
 * would be wrong without them, while nothing is wrong with the files as they are.
 */
function useNeeded(files: UncommittedFile[], left: ReadonlySet<string>) {
  const omitted = files.filter(
    ({ file, change, definition }) =>
      left.has(file) && ["create", "rename"].includes(change) && definition,
  );
  const question = JSON.stringify([
    omitted.map(({ file }) => file),
    omitted.length > 0 && files.map(({ file, hash }) => [file, hash]),
  ]);
  const { answer } = useAnswer(question, async () => {
    const needed = new Map<string, UncommittedFile[]>();
    for (const set of new Set(omitted.map(({ definition }) => definition!.set))) {
      const ofSet = omitted.filter(({ definition }) => definition!.set === set);
      const { results } = await execute({
        set,
        instructions: ofSet.map(({ definition }) => ({ op: "references", ...refer(definition!) })),
      });
      (results as ReferencesResult[]).forEach(({ usedBy }, index) => {
        for (const id of new Set(usedBy.map((user) => idOf(definitionOf(user, set)!)))) {
          needed.set(id, [...(needed.get(id) ?? []), ofSet[index]]);
        }
      });
    }
    return needed;
  });
  return React.useMemo(() => {
    const byUser = [...(answer ?? [])].map(([id, all]): [string, UncommittedFile[]] => [
      id,
      // Until the next answer is here some may be chosen by now
      all.filter(({ file }) => left.has(file)),
    ]);
    return new Map(byUser);
  }, [answer, left]);
}

/** Lines of a diff that are shown before the rest is asked for */
const MOST_LINES = 40;
/** Files that show what changed in them right away */
const MOST_OPEN = 30;

const NONE: InstructionIssue[] = [];
const NO_FILES: UncommittedFile[] = [];

/** Drawn anew only for what is about it, as there can be hundreds, and a message is typed below */
const FileChange = React.memo(function FileChange(props: {
  file: UncommittedFile;
  isIn: boolean;
  isOpenAtFirst: boolean;
  /** It came or changed since the commit was begun */
  isArrived: boolean;
  problems: InstructionIssue[];
  /** New files that it goes by, and that are left out */
  needs: UncommittedFile[];
}) {
  const { file, isIn, isArrived, problems, needs } = props;
  const { definition, change, diff } = file;
  const [isOpen, setOpen] = React.useState(props.isOpenAtFirst && isIn);
  const bodyId = React.useId();
  const name = definition?.key ?? file.file;
  const lines = React.useMemo(() => readDiff(diff).flatMap((hunk) => hunk.lines), [diff]);
  const count = (sign: string) => lines.filter((line) => line[0] === sign).length;
  const [added, removed] = [count("+"), count("-")];
  const hints = file.hints.filter(({ code }) => !PLAIN_HINTS.includes(code));
  const kind = definition?.kind === "scenario" ? "test" : definition?.kind;
  const { from, previousKey = from } = file;

  function toggle() {
    committing.begin();
    setOpen(!isOpen);
  }

  async function discard() {
    const listButtons = () => [...document.querySelectorAll<HTMLElement>("[data-discards]")];
    const at = listButtons().indexOf(document.activeElement as HTMLElement);
    if (!(await committing.discard(file)) || at === -1) return;
    // It is gone, along with the button that has the keyboard
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body) return;
      const left = listButtons();
      left[Math.min(at, left.length - 1)]?.focus();
    });
  }

  return (
    <section
      aria-label={name}
      className="card overflow-clip"
      data-uncommitted={file.file}
      data-in={isIn}
    >
      <header
        className="group/row flex min-h-11 items-center gap-1 pr-1"
        onClick={({ target }) => {
          if (!(target as Element).closest("a, button")) toggle();
        }}
      >
        <button
          type="button"
          role="checkbox"
          aria-checked={isIn}
          aria-label={`Commit ${name}`}
          onClick={() => {
            committing.choose([file.file], !isIn);
            // What stays out of it needs no more of a look
            setOpen(!isIn);
          }}
          className="flex h-11 shrink-0 cursor-pointer items-center rounded-md pl-4 pr-2 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
        >
          <CheckBox checked={isIn} />
        </button>
        <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5 py-2 text-ui leading-5">
          <span className="flex min-w-0 items-baseline gap-2">
            {kind && <KindIcon kind={kind} className="h-3.5 w-3.5 self-center text-faint" />}
            {definition && change !== "delete" ? (
              <Link
                // Where sets are environments, this leads to the one that it is in
                to={getRoute(definition.kind, definition.key, definition.set)}
                className={`${WAY_CLASS} ${isIn ? "!text-text" : ""} !no-underline hover:!underline`}
              >
                <EntityKey value={name} />
              </Link>
            ) : (
              <span
                className={`min-w-0 font-mono [overflow-wrap:anywhere] ${isIn ? "text-text" : "text-muted"}`}
              >
                {name}
              </span>
            )}
          </span>
          {definition?.set && <span className="text-muted">in {definition.set}</span>}
          {change !== "update" && (
            <span className="text-muted [overflow-wrap:anywhere]">
              {change === "create" ? "new" : change === "delete" ? "deleted" : "renamed from "}
              {change === "rename" && <span className="font-mono">{previousKey}</span>}
            </span>
          )}
          {isArrived && <span className="text-warning">changed since you started</span>}
        </div>
        <button
          type="button"
          aria-label={
            change === "rename"
              ? `Put ${name} back as ${previousKey}`
              : `Discard ${change === "create" ? name : `what changed in ${name}`}`
          }
          data-tip={change === "rename" ? `Put back as ${previousKey}` : "Discard"}
          data-discards=""
          onClick={() => void discard()}
          className={`${ICON_BUTTON_CLASS} ${WITH_ROW_CLASS}`}
        >
          <EditIcon name="undo" className="h-3.5 w-3.5" />
        </button>
        {lines.length > 0 && (
          <button
            type="button"
            aria-expanded={isOpen}
            aria-controls={bodyId}
            aria-label={`${isOpen ? "Hide" : "Show"} what changed, ${added} added and ${removed} removed lines`}
            onClick={toggle}
            className="flex h-8 shrink-0 cursor-pointer items-center gap-2 rounded-md px-2 text-xs tabular-nums outline-none transition-colors hover:bg-raised focus-visible:ring-2 focus-visible:ring-accent pointer-coarse:h-10"
          >
            {added > 0 && <span className="text-success">+{added}</span>}
            {removed > 0 && <span className="text-danger">−{removed}</span>}
            <Icon
              name="chevronRight"
              className={`h-3.5 w-3.5 text-faint transition-transform ${isOpen ? "rotate-90" : ""}`}
            />
          </button>
        )}
      </header>
      {file.isStagedApart && (
        <Told tone="text-warning">
          Git has something else of it staged, which is not shown here. A commit takes the file as
          it is here instead.
        </Told>
      )}
      {isIn && needs.length > 0 && (
        <Told tone="text-warning">
          It needs {joinWords(needs.map(({ definition }) => definition!.key))}, which{" "}
          {needs.length === 1 ? "is" : "are"} new and left out.{" "}
          <button
            type="button"
            onClick={() =>
              committing.choose(
                needs.map((need) => need.file),
                true,
              )
            }
            className="cursor-pointer rounded-sm font-medium text-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent"
          >
            Commit {needs.length === 1 ? "it" : "them"} too
          </button>
        </Told>
      )}
      {/* What is wrong is told folded or not */}
      {isIn &&
        problems.map((issue, index) => (
          <Told key={index} tone="text-danger" path={issue.path}>
            {issue.message}
          </Told>
        ))}
      {isIn &&
        hints.map(({ message }) => (
          <Told key={message} tone="text-warning">
            {message}
          </Told>
        ))}
      {isIn && definition && change === "update" && <Reach of={definition} diff={diff} />}
      <div id={bodyId} hidden={!isOpen}>
        {isOpen && lines.length > 0 && (
          <div className="border-t border-border py-3">
            <Diff diff={diff} most={MOST_LINES} />
          </div>
        )}
      </div>
    </section>
  );
});

/** What was changed here and is not saved, so it is in no file yet and cannot be committed */
function Unsaved() {
  const drafted = useDrafted();
  const navigate = useNavigate();
  const { manifest } = useCatalog();
  const definitions = drafted.map(({ definition }) => definition);

  async function save() {
    const left = await drafts.save(definitions);
    if (left.length === 0) return;
    // What keeps it from being saved is told on its page
    const isWrong = (definition: Definition) => {
      const { conflicts, lastCheck } = drafts.get(definition) ?? {};
      return conflicts !== undefined || Boolean(lastCheck?.problems.length);
    };
    const { kind, key, set } = left.find(isWrong) ?? left[0];
    navigate(getRoute(kind, key, manifest.sets ? set : undefined));
  }
  const latest = React.useRef(save);
  latest.current = save;
  const hasAny = definitions.length > 0;
  React.useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!(isMac() ? event.metaKey : event.ctrlKey) || event.key.toLowerCase() !== "s") return;
      event.preventDefault();
      if (hasAny) void latest.current();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [hasAny]);

  if (!hasAny) return null;
  return (
    <p className="mb-5 flex flex-wrap items-center gap-x-3 gap-y-2 text-ui leading-5 text-muted">
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
        Not saved yet, so not in here:
        {definitions.slice(0, 3).map((definition: Definition) => (
          <Way key={idOf(definition)} to={definition} />
        ))}
        {definitions.length > 3 && <span>and {definitions.length - 3} more</span>}
      </span>
      <button type="button" onClick={() => void save()} className={BUTTON_CLASS}>
        Save {definitions.length === 1 ? "it" : definitions.length === 2 ? "both" : "them"}
      </button>
    </p>
  );
}

/** What there is to know once nothing is left to commit */
function describeCommitted({ branch, remote }: RepositoryState) {
  if (branch === undefined) return "No branch is checked out. Choose one before you go on.";
  const tell = (count: number) => `${plural(count, "commit")} ${count === 1 ? "is" : "are"}`;
  if (remote && remote.unpulled > 0) {
    const own = remote.unpushed > 0 ? `, and ${tell(remote.unpushed)} only here` : "";
    return `${tell(remote.unpulled)} on ${remote.from} and not here yet${own}.`;
  }
  if (remote?.isGone) {
    return `${remote.name} does not have ${branch} any more, as when it was merged there.`;
  }
  if (remote && remote.unpushed > 0) return `${tell(remote.unpushed)} not on ${remote.name} yet.`;
  return "What you save from here on goes on this branch.";
}

/** What a push takes along, which may be more than what was only just committed */
function Unpushed({ state: { remote, last } }: { state: RepositoryState }) {
  const { messages = last === undefined ? [] : [last], unpushed = 0 } = remote ?? {};
  if (messages.length === 0 || remote?.unpulled || remote?.isGone) return null;
  return (
    <ul className="card mt-5 w-full max-w-md divide-y divide-border text-left text-ui leading-5 text-text">
      {messages.map((message, index) => (
        <li key={index} className="flex gap-4 px-4 py-2">
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{message}</span>
          {index === 0 && <UndoCommit className="self-start text-muted hover:text-text" />}
        </li>
      ))}
      {unpushed > messages.length && (
        <li className="px-4 py-2 text-muted">and {unpushed - messages.length} before these</li>
      )}
    </ul>
  );
}

export function ChangesPage() {
  const { state, isKnown, unread, left, arrived, busy } = useCommitting();
  useGoOn(busy);
  const files = state?.files ?? NO_FILES;
  const { problems, isAsking, isUnknown } = useProblems(files);
  const isChecking = useIsSlow(isAsking);
  const needed = useNeeded(files, left);
  const { byFile, elsewhere } = React.useMemo(() => sortOut(problems, files), [problems, files]);
  useDocumentTitle("Uncommitted changes");
  // Whoever is about to commit or push is told of what others did before that is in the way
  React.useEffect(() => void committing.look(), [isKnown]);

  if (!isKnown) return <PageSkeleton label="Reading what is not committed" variant="list" />;
  if (!state && unread !== undefined) {
    return <EmptyState title="What is not committed could not be read" description={unread} />;
  }
  if (!state) {
    return (
      <EmptyState
        title="This project is not in a Git repository"
        description="Once it is, what you save here can be looked at and committed here as well."
      />
    );
  }

  const chosen = files.filter(({ file }) => !left.has(file));
  const isAll: boolean | "mixed" =
    chosen.length > 0 && chosen.length < files.length ? "mixed" : chosen.length > 0;
  const setsElsewhere = [...new Set(elsewhere.map(({ set }) => set))];

  return (
    <>
      <PageHeader
        title="Uncommitted changes"
        description={
          files.length > 0
            ? "What is saved in the project’s files, and not in Git yet. Users get it once it is merged and deployed."
            : undefined
        }
      />
      <div className="page-x max-w-[64rem] pb-5">
        {unread !== undefined && (
          <p role="status" className="mb-5 flex gap-2.5 text-ui leading-5 text-text">
            <Icon name="warning" className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
            <span className="min-w-0 [overflow-wrap:anywhere]">
              This may not be how things are any more. {unread}
            </span>
          </p>
        )}
        <Unsaved />
        {files.length > 1 && (
          <button
            type="button"
            role="checkbox"
            aria-checked={isAll}
            onClick={() =>
              committing.choose(
                files.map(({ file }) => file),
                isAll !== true,
              )
            }
            className="mb-2 flex h-8 cursor-pointer items-center gap-3 rounded-md pl-[1.0625rem] pr-2 text-ui text-muted outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-accent pointer-coarse:h-10"
          >
            <CheckBox checked={isAll} />
            <span>
              {isAll === true ? countKinds(files) : `${chosen.length} of ${files.length} chosen`}
              {arrived.size > 0 && (
                <span className="text-warning">, {arrived.size} changed since you started</span>
              )}
            </span>
          </button>
        )}
        <div className="space-y-3">
          {files.map((file, index) => (
            <FileChange
              key={file.file}
              file={file}
              isIn={!left.has(file.file)}
              isArrived={arrived.has(file.file)}
              needs={(file.definition && needed.get(idOf(file.definition))) ?? NO_FILES}
              isOpenAtFirst={index < MOST_OPEN && file.change !== "delete"}
              problems={(file.definition && byFile.get(idOf(file.definition))) ?? NONE}
            />
          ))}
        </div>
        {files.length > 0 && (isUnknown || isChecking || chosen.length < files.length) && (
          <p role="status" className="mt-3 px-1 text-xs leading-5 text-muted">
            {isUnknown
              ? "The files could not be checked for mistakes."
              : isChecking
                ? "Checking the files for mistakes"
                : "Mistakes are looked for in all files as they are, also in what you leave out."}
          </p>
        )}
        {elsewhere.length > 0 && files.length > 0 && (
          <div className="card mt-5 pt-3">
            <h2 className="px-4 pb-2 text-ui font-medium text-text">Elsewhere in the project</h2>
            {setsElsewhere.map((set) => (
              <Elsewhere
                key={set ?? ""}
                set={set}
                issues={elsewhere.filter((each) => each.set === set).map(({ issue }) => issue)}
              />
            ))}
          </div>
        )}
      </div>
      {files.length === 0 && (
        <EmptyState
          title={
            <span data-done="" tabIndex={-1} className="outline-none">
              Everything is committed
            </span>
          }
          description={describeCommitted(state)}
          details={<Unpushed state={state} />}
          action={
            <>
              <BranchMenu className="max-w-72" />
              <NextStep isPrimary />
              {!state.remote?.unpulled && <SyncButton />}
              <Link to="/history" className={`${BUTTON_CLASS} pointer-coarse:h-10`}>
                History
              </Link>
              <StopButton />
            </>
          }
        />
      )}
      {state.stagedApart.length > 0 && (
        <p className="page-x pb-5 text-ui leading-5 text-muted [overflow-wrap:anywhere]">
          Git has something staged of {joinWords(state.stagedApart.slice(0, 4))}
          {state.stagedApart.length > 4 && ` and ${state.stagedApart.length - 4} more`} that is not
          in {state.stagedApart.length === 1 ? "the file itself" : "the files themselves"}, so it is
          not shown here. Look at it with Git.
        </p>
      )}
      {state.others.length > 0 && (
        <p className="page-x pb-10 text-ui leading-5 text-muted [overflow-wrap:anywhere]">
          {state.others.length > 4 ? `${state.others.length} other files` : joinWords(state.others)}{" "}
          {state.others.length === 1
            ? "is not committed either, which is left to Git."
            : "are not committed either, which is left to Git."}
        </p>
      )}
    </>
  );
}
