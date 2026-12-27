import * as React from "react";

import { CodeEditor, type LineSlots } from "../components/codeEditor";
import { Message, toPlainMessage } from "../components/ui";
import { isMac } from "../platform";
import { useCompletionSource } from "../query/useCompletionSource";
import { useCatalogIndex } from "../useCatalogIndex";
import { idOf, type Definition } from "./client";
import { completeSource, isDashDoubled, type SourceProject } from "./completeSource";
import { getText, toTyped, type DefinitionFile, type Entry } from "./drafts";
import { startComment } from "./comments";
import { useSettled } from "./expressionEditor";
import { getGrammar } from "./grammar";
import { highlightSource } from "./highlightSource";
import { diffLines, putLinesBack, type LineChange } from "./lineDiff";
import { getFormat, readOutline } from "./outline";
import { Problems } from "./parts";
import { SourceChanges } from "./sourceChanges";
import { pressKey, type Typed } from "./sourceKeys";
import { findProblems, type SourceProblem } from "./sourceProblems";
import {
  drafts,
  useConfig,
  useCurrentFile,
  useOpened,
  useReader,
  useShown,
  useWriting,
} from "./state";

/**
 * The file itself, with what is unsaved in it. Whatever is changed elsewhere on the page shows
 * here as it will be written, and whatever is typed here shows there once it can be read.
 */
export function SourceControl() {
  const { definition, entry } = useCurrentFile();
  if (!entry?.file) return null;
  return <SourceEditor key={idOf(definition)} {...{ definition, entry, file: entry.file }} />;
}

const NO_ENVIRONMENTS: string[] = [];

const getMessages = (...problems: Array<Array<{ message: string }>>) =>
  new Set(problems.flat().map(({ message }) => message));

/** All that a file of the project can say: see `grammar.ts` */
function useSourceProject(definition: Definition, isUsed: boolean): SourceProject {
  const { setKey } = useShown();
  const { index } = useCatalogIndex(setKey);
  const config = useConfig();
  const read = useReader(definition.set);
  const environments = config?.environments || NO_ENVIRONMENTS;
  const query = useCompletionSource(isUsed, index, environments, setKey);
  return {
    grammar: getGrammar(definition.kind, definition.key, {
      index,
      config,
      read,
      owners: query.owners,
      values: query.values,
    }),
    names: { index, read, values: query.values, disallowed: config?.disallowOperators },
    query,
  };
}

function SourceEditor(props: { definition: Definition; entry: Entry; file: DefinitionFile }) {
  const { definition, entry, file } = props;
  const { draft, lastCheck, savedAt } = entry;
  const now = getText(entry)!.source;
  const source = React.useMemo(() => toTyped(now), [now]);
  const base = draft ? toTyped(draft.base.source) : source;
  const format = getFormat(file.path);
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null);
  const [isUsed, setUsed] = React.useState(false);
  const [isReviewing, setReviewing] = React.useState(false);
  const project = useSourceProject(definition, isUsed);
  const highlight = (text: string) =>
    format ? highlightSource(text, format, project.grammar) : [{ text }];

  const outline = React.useMemo(() => readOutline(source, format ?? "yml"), [source, format]);
  const changes = React.useMemo(() => diffLines(base, source), [base, source]);
  const { placed, others } = React.useMemo(
    () => findProblems(source, outline, (draft && lastCheck?.problems) || []),
    [source, outline, draft, lastCheck],
  );

  // Nothing new is called wrong while something is still being said, here or in what it is part of
  const [isCompleting, setCompleting] = React.useState(false);
  const isSettled = useSettled(source) && !isCompleting;
  const [known, setKnown] = React.useState(() => getMessages(placed, others));
  React.useEffect(() => {
    if (isSettled) setKnown(getMessages(placed, others));
  }, [isSettled, placed, others]);
  const isTold = ({ message }: { message: string }) => isSettled || known.has(message);
  const problems = placed.filter(isTold);
  const toldOthers = others.filter(isTold);
  useWriting(problems.length + toldOthers.length < placed.length + others.length);

  /** Changes the text as whoever types does, so that their browser can take it back */
  function type({ from, to, text, select }: Typed) {
    const field = textareaRef.current;
    if (!field) return;
    field.focus({ preventScroll: true });
    field.setSelectionRange(from, to);
    if (text) document.execCommand("insertText", false, text);
    else if (to > from) document.execCommand("delete");
    if (select) field.setSelectionRange(...select);
  }

  function show(from: number) {
    const row = source.slice(0, from).split("\n").length - 1;
    const lines = textareaRef.current?.parentElement?.querySelector("pre")?.children;
    lines?.[row]?.scrollIntoView({ block: "center" });
  }

  useOpened(["source"], (hint = "") => {
    // One of a list is given a comment, on a line of its own above it
    if (hint.startsWith("[")) {
      const line = startComment(source, outline, JSON.parse(hint));
      if (!line) return;
      show(line.from);
      // Not before the page is there, as what is typed until then loses its caret
      return void window.setTimeout(() => type(line));
    }
    // One that was read on a page is changed here, where it may have moved since
    const [start, line] = [parseInt(hint, 10), hint.slice(hint.indexOf(" ") + 1)];
    const from = source.startsWith(line, start) ? start : source.indexOf(line);
    const field = textareaRef.current;
    if (from < 0 || !field) return;
    field.focus({ preventScroll: true });
    field.setSelectionRange(from, from + line.length);
    show(from);
  });

  const slots = useSlots({
    changes: format ? changes : [],
    savedAt,
    problems,
    count: source.split("\n").length,
    putBack: (change) => type(putLinesBack(source, change)),
    fix: ({ start, end, fix }) => type({ from: start, to: end, text: fix! }),
    goTo: ({ start, end }) => {
      textareaRef.current?.focus({ preventScroll: true });
      textareaRef.current?.setSelectionRange(start, end);
    },
  });

  const added = changes.reduce((sum, { lines }) => sum + lines.length, 0);
  const removed = changes.reduce((sum, { was }) => sum + was.length, 0);
  const isInReview = isReviewing && changes.length > 0;

  return (
    <div
      className="@container max-w-4xl"
      onKeyDown={(event) => {
        const field = event.target;
        // A completion that was taken has had this key already
        if (!(field instanceof HTMLTextAreaElement) || event.defaultPrevented) return;
        if (event.nativeEvent.isComposing) return;
        // Tab is typed here, so there has to be a way out
        if (event.key === "Escape") return field.blur();
        const metaKey = isMac() ? event.metaKey : event.ctrlKey;
        if (event.altKey || (isMac() ? event.ctrlKey : event.metaKey)) return;
        const { selectionStart: start, selectionEnd: end } = field;
        const isDoubled =
          event.key === " " &&
          start === end &&
          format === "yml" &&
          isDashDoubled(source, start, project);
        const typed = isDoubled
          ? { from: start - 1, to: start, text: "" }
          : pressKey(
              { key: event.key, shiftKey: event.shiftKey, metaKey },
              source,
              start,
              end,
              format ?? "yml",
            );
        if (!typed) return;
        event.preventDefault();
        type(typed);
      }}
    >
      <div className="mb-2 flex min-h-6 items-center gap-4 text-xs">
        <p className="min-w-0 truncate font-mono text-muted">{file.path}</p>
        {changes.length > 0 && (
          <div className="ml-auto flex shrink-0 items-center gap-3">
            <p className="flex gap-1.5 font-mono tabular-nums">
              {added > 0 && (
                <span className="text-success">
                  +{added}
                  <span className="sr-only"> lines</span>
                </span>
              )}
              {removed > 0 && (
                <span className="text-danger">
                  −{removed}
                  <span className="sr-only"> lines</span>
                </span>
              )}
            </p>
            <button
              type="button"
              aria-pressed={isInReview}
              onClick={() => setReviewing(!isInReview)}
              className={`inline-flex h-6 cursor-pointer items-center rounded px-2 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent ${
                isInReview ? "bg-raised text-text" : "text-muted hover:bg-raised hover:text-text"
              }`}
            >
              Changes
            </button>
          </div>
        )}
      </div>
      {isInReview ? (
        <SourceChanges changes={changes} was={highlight(base)} now={highlight(source)} />
      ) : (
        <CodeEditor
          label={`Source of ${definition.key}`}
          value={source}
          highlight={highlight}
          complete={format && ((text, caret) => completeSource(text, caret, format, project))}
          onUse={() => setUsed(true)}
          onCompleting={setCompleting}
          errors={problems}
          numbered
          slots={slots}
          textareaRef={textareaRef}
          className="card transition-shadow focus-within:ring-1 focus-within:ring-accent"
          textClassName="py-4 pr-5 text-xs leading-6"
          onChange={(text) => drafts.type(definition, text)}
        />
      )}
      {problems.length > 0 && (
        // Beside its line there is room for each, but on a phone, or for who has them read out
        <ul className="mt-2 space-y-1 text-xs leading-4 text-danger @2xl:sr-only" role="alert">
          {problems.map(({ line, column, message }) => (
            <li key={`${line}:${column}:${message}`} className="[overflow-wrap:anywhere]">
              Line {line}: <Message>{message}</Message>
            </li>
          ))}
        </ul>
      )}
      <Problems field={{ problems: toldOthers }} />
    </div>
  );
}

/** As long as `change-saved` takes */
const SAVED = 1100;

/** The lines that were just saved, for as long as that is news */
function useSavedLines(changes: LineChange[], savedAt: number | undefined) {
  const [lines, setLines] = React.useState<number[]>([]);
  const before = React.useRef({ changes, savedAt });
  React.useLayoutEffect(() => {
    const was = before.current;
    before.current = { changes, savedAt };
    if (savedAt === was.savedAt || changes.length > 0) return;
    setLines(was.changes.flatMap(({ at, lines }) => lines.map((_, index) => at + index + 1)));
    const timer = window.setTimeout(() => setLines([]), SAVED);
    return () => window.clearTimeout(timer);
  }, [changes, savedAt]);
  return lines;
}

/** In the gutter, a press wide, with what it draws at the side of the text */
const GUTTER = "absolute right-full z-10 mr-1 flex w-3 justify-center";

/** What stands beside the lines: what became of them since they were saved, and what is wrong */
function useSlots(props: {
  changes: LineChange[];
  savedAt: number | undefined;
  problems: SourceProblem[];
  /** How many lines there are */
  count: number;
  putBack: (change: LineChange) => void;
  fix: (problem: SourceProblem) => void;
  goTo: (problem: SourceProblem) => void;
}): LineSlots {
  const { changes, problems } = props;
  const saved = useSavedLines(changes, props.savedAt);
  // All lines of a change are pointed at as one
  const [pointed, setPointed] = React.useState<number>();
  const gutter = new Map<number, React.ReactNode>();
  const after = new Map<number, React.ReactNode>();
  const put = (line: number, node: React.ReactNode) =>
    gutter.set(
      line,
      <React.Fragment>
        {gutter.get(line)}
        {node}
      </React.Fragment>,
    );

  for (const line of saved) {
    put(
      line,
      <span aria-hidden="true" className={`${GUTTER} inset-y-0`}>
        <span className="change-saved w-0.5 bg-success" />
      </span>,
    );
  }
  changes.forEach((change, index) => {
    const { at, lines, was } = change;
    const press = {
      type: "button" as const,
      // Whoever comes by keyboard has the text itself, and ⌘Z
      tabIndex: -1,
      onMouseEnter: () => setPointed(index),
      onMouseLeave: () => setPointed(undefined),
      onClick: () => {
        setPointed(undefined);
        props.putBack(change);
      },
    };
    const told = was.map((line) => line || " ").join("\n");
    if (lines.length === 0) {
      // At the very end there is no line that it was before
      const isLast = at >= props.count;
      put(
        isLast ? at : at + 1,
        <button
          {...press}
          data-put-back="gone"
          data-tip={`Was here:\n${told}\nPress to put it back`}
          aria-label="Put back what was here"
          className={`${GUTTER} ${isLast ? "-bottom-1.5" : "-top-1.5"} h-3 cursor-pointer items-center`}
        >
          <span
            className={`w-full rounded-full bg-danger transition-[height] ${pointed === index ? "h-1" : "h-0.5"}`}
          />
        </button>,
      );
      return;
    }
    const isNew = was.length === 0;
    lines.forEach((_, position) => {
      const isFirst = position === 0;
      const isEnd = position === lines.length - 1;
      put(
        at + position + 1,
        <button
          {...press}
          data-put-back={isNew ? "added" : "changed"}
          data-tip={isNew ? "New\nPress to remove it" : `Was:\n${told}\nPress to put it back`}
          aria-label={isNew ? "New. Remove it" : "Changed. Put it back"}
          className={`${GUTTER} inset-y-0 cursor-pointer`}
        >
          <span
            className={`transition-[width] ${pointed === index ? "w-1" : "w-0.5"} ${
              isNew ? "bg-success" : "bg-accent"
            } ${isFirst ? "mt-0.5 rounded-t-full" : ""} ${isEnd ? "mb-0.5 rounded-b-full" : ""}`}
          />
        </button>,
      );
    });
  });

  for (const problem of problems) {
    const { line, message, fix } = problem;
    if (after.has(line)) continue;
    put(
      line,
      <button
        type="button"
        tabIndex={-1}
        data-problem=""
        aria-label={`Go to the problem in line ${line}`}
        onClick={() => props.goTo(problem)}
        // Over the number, which is told in red
        className="absolute inset-y-0 right-full z-10 mr-5 w-[calc(var(--digits)*1ch)] cursor-pointer"
      />,
    );
    const others = problems.filter((each) => each.line === line).length - 1;
    // The likely one is there to press rather than to read
    const [said] = message.split(" Did you mean ");
    after.set(
      line,
      <span className="relative z-10 ml-6 hidden min-w-0 flex-1 items-baseline gap-2 font-sans whitespace-nowrap @2xl:flex">
        <button
          type="button"
          tabIndex={-1}
          data-tip={toPlainMessage(message)}
          onClick={() => props.goTo(problem)}
          className="min-w-0 cursor-pointer truncate text-danger"
        >
          <Message>{fix ? said : message}</Message>
        </button>
        {fix && (
          <button
            type="button"
            tabIndex={-1}
            onClick={() => props.fix(problem)}
            className="shrink-0 cursor-pointer rounded-sm text-muted transition-colors hover:text-text"
          >
            Use{" "}
            <span className="font-mono text-text underline decoration-line underline-offset-2">
              {fix}
            </span>
          </button>
        )}
        {others > 0 && <span className="shrink-0 text-faint">and {others} more</span>}
      </span>,
    );
  }
  return { gutter, after };
}
