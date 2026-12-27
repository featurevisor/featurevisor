import * as React from "react";

import {
  matchLabel,
  type Completion,
  type CompletionItem,
  type CompletionKind,
} from "../completion";
import { KindIcon } from "./icons";
import { TOKEN_CLASSES } from "./trees";

/**
 * A coloured piece of text: the class that colours it, and whether an error is about it. An
 * error's piece with no text marks where something is missing, as at the end of a query.
 */
export type CodeSegment = { text: string; className?: string; error?: true };

/**
 * The segments with each error's range marked, split where a range starts or ends inside one, and
 * an empty segment where a range is empty, so the editor underlines exactly what each error is
 * about. The segments' text is the query's, in order.
 */
export function markErrors(
  segments: CodeSegment[],
  ranges: Array<{ start: number; end: number }>,
): CodeSegment[] {
  if (!ranges.length) return segments;
  const marked: CodeSegment[] = [];
  const empties = ranges.filter((range) => range.end <= range.start).map((range) => range.start);
  const inside = (at: number) => ranges.some((range) => range.start <= at && at < range.end);
  const cuts = new Set(ranges.flatMap((range) => [range.start, range.end]));
  let at = 0;
  const empty = (offset: number) => {
    if (empties.includes(offset)) marked.push({ text: "", error: true });
  };
  for (const segment of segments) {
    let piece = "";
    let start = at;
    for (const character of segment.text) {
      if (cuts.has(at) && piece) {
        marked.push(
          inside(start) ? { ...segment, text: piece, error: true } : { ...segment, text: piece },
        );
        piece = "";
        start = at;
      }
      if (piece === "") empty(at);
      piece += character;
      at += character.length;
    }
    if (piece)
      marked.push(
        inside(start) ? { ...segment, text: piece, error: true } : { ...segment, text: piece },
      );
  }
  empty(at);
  return marked;
}

const EDITOR_TEXT = "m-0 font-mono whitespace-pre-wrap [overflow-wrap:anywhere]";

/** A wavy line under what an error is about, as editors mark them */
const ERROR_MARK =
  "underline decoration-rose-500 decoration-wavy decoration-[1.5px] underline-offset-[5px] [text-decoration-skip-ink:none]";

/**
 * Clause keywords, in the violet family of `and`, `or` and `not`, so FQL's own words share one hue
 * beside the sky of text, the rose of calls and the amber of numbers. A shade stronger than theirs,
 * so on a dark page they stand apart from the near white of names.
 */
export const KEYWORD_CLASS = "font-bold text-violet-700 dark:text-violet-400";

/** Featurevisor's own words in a file, apart from the names that a project gives */
export const OWN_KEY_CLASS = "text-violet-800";

/** How each kind of completion shows its label, as the editor colours the same words */
const COMPLETION_CLASSES: Record<CompletionKind, string> = {
  keyword: KEYWORD_CLASS,
  feature: "text-text",
  variable: "text-text",
  attribute: "text-text",
  column: "text-text",
  key: OWN_KEY_CLASS,
  operator: TOKEN_CLASSES.operator,
  value: TOKEN_CLASSES.string,
  constant: TOKEN_CLASSES.constant,
};

/** Characters that open completions as they are typed: names, the start of a key, or a read */
const OPENS_COMPLETIONS = /^[\w'.{*]$/;

/** Characters that open completions where the text waits for something (`expectsMore`) */
const WAITS = /^[ ,([:"]$/;

/** The list's width, wide enough for a namespaced key and what it is */
const COMPLETIONS_WIDTH = 384;

/** What an editor shows of its lines besides their text, by the number of each */
export interface LineSlots {
  /** In the gutter, between its number and its text */
  gutter?: Map<number, React.ReactNode>;
  /** After its text, in what room the text leaves */
  after?: Map<number, React.ReactNode>;
}

interface LineProps {
  segments: CodeSegment[];
  /** Its number, where lines have one. It is drawn by its style and is no part of the text. */
  number?: number;
  isCurrent: boolean;
  isWrong: boolean;
  gutter?: React.ReactNode;
  after?: React.ReactNode;
  /** What of it is before what completions are for, whose place the marker then has */
  before?: string;
  markerRef: React.RefObject<HTMLSpanElement | null>;
}

const isSameLine = (left: LineProps, right: LineProps) =>
  left.number === right.number &&
  left.isCurrent === right.isCurrent &&
  left.isWrong === right.isWrong &&
  left.gutter === right.gutter &&
  left.after === right.after &&
  left.before === right.before &&
  left.segments.length === right.segments.length &&
  left.segments.every((segment, index) => {
    const other = right.segments[index];
    return (
      segment.text === other.text &&
      segment.className === other.className &&
      segment.error === other.error
    );
  });

/**
 * A line of the highlighted copy, drawn again only once something in it changes, as most of a long
 * file stays the same with every letter typed
 */
const Line = React.memo(function Line(props: LineProps) {
  const text = (
    <>
      {props.segments.map(({ text, className, error }, index) =>
        error && !text ? (
          // Where something is missing: a mark one character wide that takes no room
          <span key={index} className={`absolute ${ERROR_MARK}`}>
            {"\u00a0"}
          </span>
        ) : className || error ? (
          <span key={index} className={[className, error && ERROR_MARK].filter(Boolean).join(" ")}>
            {text}
          </span>
        ) : (
          <React.Fragment key={index}>{text}</React.Fragment>
        ),
      )}
      {/* keeps a line with nothing on it as tall as the text area's */}
      {"\n"}
    </>
  );
  return (
    <div className={`relative ${props.after ? "flex" : ""}`}>
      {props.number !== undefined && (
        <>
          {props.isCurrent && (
            <span className="absolute inset-y-0 -right-5 left-[calc(-2.25rem-var(--digits)*1ch)] transition-colors group-focus-within/code:bg-[color-mix(in_oklab,var(--mv-color-text)_4%,transparent)]" />
          )}
          <span
            data-line={props.number}
            className={`absolute right-full mr-5 font-normal whitespace-nowrap transition-colors before:content-[attr(data-line)] ${
              props.isWrong
                ? "text-danger"
                : props.isCurrent
                  ? "text-faint group-focus-within/code:text-text"
                  : "text-faint"
            }`}
          />
          {props.gutter}
        </>
      )}
      {props.before !== undefined && (
        // An invisible copy of it, as only text says where text is
        <span className="invisible absolute inset-0">
          {props.before}
          <span ref={props.markerRef}>{"\u200b"}</span>
        </span>
      )}
      {props.after ? (
        <>
          {/* wraps where it does without anything beside it */}
          <span className="max-w-full min-w-0 shrink">{text}</span>
          {props.after}
        </>
      ) : (
        text
      )}
    </div>
  );
}, isSameLine);

/** The segments of each line, without the line breaks between them */
export function toLines(segments: CodeSegment[]): CodeSegment[][] {
  const lines: CodeSegment[][] = [[]];
  for (const segment of segments) {
    segment.text.split("\n").forEach((text, index) => {
      if (index > 0) lines.push([]);
      if (text || segment.text === "") lines[lines.length - 1].push({ ...segment, text });
    });
  }
  return lines;
}

const lineAt = (value: string, offset: number) => value.slice(0, offset).split("\n").length;

/** A label with the letters typed marked, as the list matched them */
function Matched(props: { label: string; typed: string }) {
  const letters = new Set(matchLabel(props.typed, props.label)?.letters);
  if (!letters.size) return <>{props.label}</>;
  return (
    <>
      {props.label.split("").map((character, at) =>
        letters.has(at) ? (
          <span key={at} className="font-bold underline decoration-1 underline-offset-2">
            {character}
          </span>
        ) : (
          character
        ),
      )}
    </>
  );
}

/**
 * A plain text area over its own highlighted copy, so typing, selecting and the caret are the
 * browser's own while the text shows in colour. Completions open as names are typed, where the
 * text waits for something, or with Ctrl+Space, under where what they complete starts.
 */
export function CodeEditor(props: {
  value: string;
  onChange: (value: string) => void;
  /** What it edits, for a reader who cannot see it */
  label: string;
  highlight: (value: string) => CodeSegment[];
  complete?: (value: string, caret: number) => Completion | null;
  /** Whether something particular has to follow where the caret is, so that it is offered */
  expectsMore?: (value: string, caret: number) => boolean;
  /** Cmd+Enter, or Ctrl+Enter */
  onSubmit?: () => void;
  /** The editor is focused or typed in, first of all, so what completions need can load */
  onUse?: () => void;
  /** Whether completions are showing, while which a query that does not parse waits to run */
  onCompleting?: (showing: boolean) => void;
  /** What is wrong in the text shown, each underlined where it is */
  errors?: Array<{ start: number; end: number }>;
  textareaRef?: React.RefObject<HTMLTextAreaElement | null>;
  /** At the end of its text, or as far into it as it says */
  autoFocus?: boolean | number;
  placeholder?: string;
  /** Its lines have numbers, as a file's do */
  numbered?: boolean;
  /** What its lines show besides. The same map as before says that nothing of it changed. */
  slots?: LineSlots;
  /** The completions stand above the page, where what the editor is in would cut them off */
  floats?: boolean;
  /** Its frame, and the size and room of its text */
  className?: string;
  textClassName?: string;
}) {
  const { value, errors, highlight, complete, onCompleting, numbered, slots } = props;
  const lines = React.useMemo(
    () => toLines(markErrors(highlight(value), errors || [])),
    [value, errors, highlight],
  );
  const text = `${EDITOR_TEXT} ${props.textClassName || "px-4 py-3 text-ui leading-6"} ${
    numbered ? "pl-[calc(2.25rem+var(--digits)*1ch)]" : ""
  }`;
  const boxRef = React.useRef<HTMLDivElement | null>(null);
  const ownRef = React.useRef<HTMLTextAreaElement | null>(null);
  const textareaRef = props.textareaRef ?? ownRef;
  const markerRef = React.useRef<HTMLSpanElement | null>(null);
  const listRef = React.useRef<HTMLUListElement | null>(null);
  const activeRef = React.useRef<HTMLLIElement | null>(null);
  const [caret, setCaret] = React.useState<number | null>(null);
  const [open, setOpen] = React.useState(false);
  // The item chosen of the list, once one is
  const [chosen, setChosen] = React.useState<number>();
  const [position, setPosition] = React.useState<{ top: number; left: number } | null>(null);
  // Where the caret goes once a chosen completion is in the text
  const pendingCaret = React.useRef<number | null>(null);
  // Set while a completion goes in through the browser's editing, which reports it as typing
  const accepting = React.useRef(false);
  const listId = React.useId();

  const completion = React.useMemo(
    () => (open && caret !== null && complete ? complete(value, caret) : null),
    [open, caret, value, complete],
  );
  const completedLine = completion ? lineAt(value, completion.from) : undefined;
  const completedText =
    completion && value.slice(value.lastIndexOf("\n", completion.from - 1) + 1, completion.from);
  const items = completion?.items || [];
  const showing = items.length > 0 && position !== null;
  // Enter takes the first, unless what is typed is something whole already, which it then ends
  const active = chosen === undefined ? (completion?.isWhole ? -1 : 0) : chosen;
  React.useEffect(() => onCompleting?.(showing), [showing, onCompleting]);
  // What is written of the item so far, whose letters the list marks in each label
  const written =
    completion && caret !== null ? (completion.typed ?? value.slice(completion.from, caret)) : "";

  React.useLayoutEffect(() => {
    const marker = markerRef.current;
    const box = boxRef.current;
    if (!completion || !marker || !box) {
      setPosition(null);
      return;
    }
    const at = marker.getBoundingClientRect();
    const around = box.getBoundingClientRect();
    const left = at.left - around.left - box.clientLeft;
    setPosition({
      top: at.bottom - around.top - box.clientTop,
      left: Math.max(0, Math.min(left, box.clientWidth - COMPLETIONS_WIDTH - 8)),
    });
  }, [completion, value]);

  // Placed by where the marker is seen, and again whenever that moves
  React.useLayoutEffect(() => {
    const list = listRef.current;
    if (!props.floats || !showing || !list) return;
    list.showPopover?.();
    const place = () => {
      const { left, top, bottom } = markerRef.current!.getBoundingClientRect();
      const { offsetHeight: height, offsetWidth: width } = list;
      const goesBelow = bottom + height + 12 < window.innerHeight || top < height + 12;
      list.style.left = `${Math.max(8, Math.min(left - 12, window.innerWidth - width - 8))}px`;
      list.style.top = `${goesBelow ? bottom + 4 : top - height - 4}px`;
    };
    place();
    window.addEventListener("scroll", place, { capture: true, passive: true });
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, { capture: true });
      window.removeEventListener("resize", place);
    };
  }, [props.floats, showing, completion]);

  React.useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (pendingCaret.current === null || !textarea) return;
    textarea.setSelectionRange(pendingCaret.current, pendingCaret.current);
    setCaret(pendingCaret.current);
    pendingCaret.current = null;
  }, [value]);

  React.useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest" });
  }, [active, showing]);

  // One that opens to be typed in is typed on from where its text ends
  React.useEffect(() => {
    const textarea = textareaRef.current;
    const { autoFocus = false } = props;
    if (autoFocus === false || !textarea) return;
    const start = autoFocus === true ? value.length : autoFocus;
    textarea.setSelectionRange(start, start);
    // Where there is something to say first, it is offered right away
    if (complete && start === value.length && props.expectsMore?.(value, start)) {
      setCaret(start);
      setOpen(true);
    }
    // Only as it opens, since where the caret goes from there is up to whoever types
  }, []);

  const accept = (item: CompletionItem) => {
    const textarea = textareaRef.current;
    if (!completion || !textarea) return;
    let insert = item.insert;
    let target = completion.from + (item.cursor ?? insert.length);
    // A keyword's space is not doubled where one already follows, and the caret steps over it
    if (item.cursor === undefined && insert.endsWith(" ") && value.charAt(completion.to) === " ") {
      insert = insert.slice(0, -1);
      target = completion.from + insert.length + 1;
    }
    const next = value.slice(0, completion.from) + insert + value.slice(completion.to);
    setChosen(undefined);
    setOpen(Boolean(item.chain));
    if (next === value) {
      // Completing a word already written in full changes no text, so nothing later would move
      // the caret. It moves now, rather than at the next keystroke.
      textarea.setSelectionRange(target, target);
      setCaret(target);
      return;
    }
    pendingCaret.current = target;
    // Through the browser's own editing, so Undo takes the completion back as it does typing. Only
    // what is missing goes in, as Undo would otherwise select what was typed, to be typed over.
    const typed = value.slice(completion.from, completion.to);
    const start = insert.startsWith(typed) ? completion.to : completion.from;
    textarea.setSelectionRange(start, completion.to);
    accepting.current = true;
    let inserted = false;
    try {
      inserted = document.execCommand("insertText", false, insert.slice(start - completion.from));
    } finally {
      accepting.current = false;
    }
    if (!inserted) props.onChange(next);
  };

  const wrong = React.useMemo(
    () => new Set((errors || []).map(({ start }) => lineAt(value, start))),
    [value, errors],
  );
  const current = numbered && caret !== null ? lineAt(value, caret) : undefined;
  // Room for two from the start, so that the tenth line moves nothing
  const digits = Math.max(2, String(lines.length).length);
  // Kept, as a list of completions that is placed or gone through changes none of it
  const drawn = React.useMemo(
    () =>
      lines.map((segments, index) => {
        const line = index + 1;
        return (
          <Line
            key={index}
            segments={segments}
            number={numbered ? line : undefined}
            isCurrent={line === current}
            isWrong={wrong.has(line)}
            gutter={slots?.gutter?.get(line)}
            after={slots?.after?.get(line)}
            before={line === completedLine ? (completedText ?? undefined) : undefined}
            markerRef={markerRef}
          />
        );
      }),
    [lines, numbered, current, wrong, slots, completedLine, completedText],
  );

  const caretOf = (textarea: HTMLTextAreaElement) =>
    textarea.selectionStart === textarea.selectionEnd ? textarea.selectionEnd : null;

  return (
    <div
      ref={boxRef}
      className={`group/code relative ${props.className ?? "card transition-colors focus-within:border-accent"}`}
      style={numbered ? ({ "--digits": digits } as React.CSSProperties) : undefined}
    >
      <pre
        aria-hidden="true"
        className={`${text} pointer-events-none text-text [&_button]:pointer-events-auto`}
      >
        {drawn}
      </pre>
      <textarea
        ref={textareaRef}
        value={value}
        onChange={(event) => {
          // A completion going in has set the list already
          if (!accepting.current) {
            // Typing starts afresh: a caret a completion meant to place no longer applies
            pendingCaret.current = null;
            const input = event.nativeEvent as InputEvent;
            const isTyped = input.inputType === "insertText";
            const end = event.target.selectionEnd ?? 0;
            const char = isTyped ? event.target.value.charAt(end - 1) : "";
            // A name, a quote or a read opens the list, and so does a space or bracket where
            // the query waits for something particular, such as after WHERE or an operator
            if (
              OPENS_COMPLETIONS.test(char) ||
              (WAITS.test(char) && props.expectsMore?.(event.target.value, end))
            )
              setOpen(true);
            else if (!input.inputType?.startsWith("delete")) setOpen(false);
            setChosen(undefined);
          }
          setCaret(caretOf(event.target));
          props.onChange(event.target.value);
        }}
        onSelect={(event) => setCaret(caretOf(event.currentTarget))}
        onMouseDown={() => setOpen(false)}
        onFocus={props.onUse}
        onBlur={() => setOpen(false)}
        onKeyDown={(event) => {
          props.onUse?.();
          if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
            event.preventDefault();
            setOpen(false);
            props.onSubmit?.();
            return;
          }
          if (event.ctrlKey && event.key === " ") {
            event.preventDefault();
            setCaret(caretOf(event.currentTarget));
            setOpen(true);
            return;
          }
          if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) setOpen(false);
          if (!showing) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const last = items.length - 1;
            const next = event.key === "ArrowDown" ? active + 1 : active - 1;
            setChosen(next > last ? 0 : next < 0 ? last : next);
          } else if (event.key === "Enter" && active === -1) {
            setOpen(false);
          } else if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
            event.preventDefault();
            accept(items[Math.max(0, Math.min(active, items.length - 1))]);
          } else if (event.key === "Escape") {
            // Closes the list only, not a full view around the editor
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
          }
        }}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        aria-label={props.label}
        autoFocus={props.autoFocus !== undefined && props.autoFocus !== false}
        placeholder={props.placeholder}
        aria-autocomplete="list"
        aria-controls={showing ? listId : undefined}
        aria-activedescendant={showing && active !== -1 ? `${listId}-${active}` : undefined}
        className={`${text} absolute inset-0 h-full w-full resize-none overflow-hidden bg-transparent text-transparent caret-text outline-none selection:bg-sky-200/60 placeholder:text-faint`}
      />
      {showing && (
        <ul
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label="Completions"
          // Keeps the caret in the text area while an item is clicked
          onMouseDown={(event) => event.preventDefault()}
          popover={props.floats ? "manual" : undefined}
          className={`${props.floats ? "fixed inset-auto m-0 max-w-[calc(100vw-1rem)] text-text" : "absolute z-30"} max-h-64 overflow-auto rounded-lg bg-elevated p-1 text-xs shadow-pop`}
          style={{ ...(props.floats ? undefined : position), width: COMPLETIONS_WIDTH }}
        >
          {items.map((item, index) => (
            <li
              key={index}
              id={`${listId}-${index}`}
              ref={index === active ? activeRef : undefined}
              role="option"
              aria-selected={index === active}
              onMouseMove={() => index !== active && setChosen(index)}
              onClick={() => accept(item)}
              className={`flex cursor-pointer items-baseline gap-3 rounded px-2 py-1.5 ${index === active ? "bg-raised" : ""}`}
            >
              {item.icon && (
                <KindIcon
                  kind={item.icon}
                  className="-mr-1 h-3.5 w-3.5 shrink-0 self-center text-faint"
                />
              )}
              <span className={`shrink-0 font-mono ${COMPLETION_CLASSES[item.kind]}`}>
                <Matched label={item.label} typed={written} />
              </span>
              {item.detail && <span className="ml-auto truncate text-faint">{item.detail}</span>}
            </li>
          ))}
          {completion?.more ? (
            <li aria-hidden="true" className="px-2 py-1 text-faint">
              {completion.more.toLocaleString()} more. Type to narrow them.
            </li>
          ) : null}
        </ul>
      )}
    </div>
  );
}
