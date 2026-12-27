import * as React from "react";
import { compile, formatExpression } from "@featurevisor/expressions";

import { CodeEditor } from "../components/codeEditor";
import { colourExpression } from "../components/expressionTokens";
import { TOKEN_CLASSES, toExpression } from "../components/trees";
import { checkExpression, type Finding } from "./checkExpression";
import { completeExpression, expectsMore, type Names } from "./completeExpression";
import type { WriteSettings } from "./conditionModel";
import { equal, expandTree, isObject } from "./values";

/** How long nothing is typed before what is wrong with it is said, and kept as it is */
const PAUSE = 700;

const LAYOUT = { indent: 2, input: true };

/** Conditions as the text to edit them in, laid out the way they are read */
export function toText(conditions: unknown, settings: WriteSettings): string {
  if (conditions === undefined || conditions === "*") return "";
  return typeof conditions === "string"
    ? layOut(conditions, settings)
    : (toExpression(expandTree(conditions, settings), settings.namespaceCharacter) ?? "");
}

const layOut = (text: string, { namespaceCharacter }: WriteSettings) =>
  formatExpression(text, { ...LAYOUT, namespaceCharacter }) ?? text;

/**
 * What typed text is in the file, which has its own way to write conditions: in words where the
 * project does, and otherwise as the tree they mean. Text that cannot be read stays what it is, for
 * whoever wrote it to go on with.
 */
export function fromText(text: string, origin: unknown, settings: WriteSettings): unknown {
  if (!text.trim()) return undefined;
  // However it was written, it still says the same
  if (origin !== undefined && layOut(text.trim(), settings) === toText(origin, settings)) {
    return origin;
  }
  const { conditions, errors } = compile(text, settings);
  const isInWords =
    settings.conditionExpressions && (origin === undefined || typeof origin === "string");
  if (errors.length > 0 || isInWords) return text.trim();
  if (Array.isArray(origin) && !Array.isArray(conditions)) return [conditions];
  if (isObject(origin) && Array.isArray(origin.and)) {
    if (Array.isArray(conditions)) return { and: conditions };
    if (origin.and.length === 1) return { and: [conditions] };
  }
  return conditions;
}

/** Conditions as text, with what can be said next offered as it is typed */
export function ExpressionEditor(props: {
  value: unknown;
  /** How the file has them, to go by */
  origin: unknown;
  /** What there is without any condition, which for some is everyone */
  empty: "*" | undefined;
  write: (value: unknown, step?: string) => void;
  names: Names;
  settings: WriteSettings;
  /** What the first condition is about, where that was chosen already */
  start?: string;
  /** How far into the text it was pressed */
  caret?: number;
  setAhead?: (isAhead: boolean) => void;
  placeholder: string;
  /** What stands below the text, which says what is wrong with it */
  foot: (finding: Finding | undefined, fix: () => void) => React.ReactNode;
}) {
  const { value, origin, settings, names, setAhead } = props;
  const [state, setState] = React.useState(() => ({
    text: props.start ? `${props.start} ` : toText(value, settings),
    written: value,
  }));
  // Changed from elsewhere, as by taking a step back
  if (!equal(state.written, value)) setState({ text: toText(value, settings), written: value });
  const { text } = state;
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null);
  const [isCompleting, setCompleting] = React.useState(false);
  const isSettled = useSettled(text) && !isCompleting;

  const findings = React.useMemo(
    () => checkExpression(text, names, settings),
    [text, names, settings],
  );
  const isAhead = findings.length > 0;
  React.useEffect(() => {
    setAhead?.(isAhead);
    return () => setAhead?.(false);
  }, [isAhead, setAhead]);

  function keep(next: string) {
    const written = fromText(next, origin, settings) ?? props.empty;
    setState({ text: next, written });
    props.write(written, "expression");
    isKept.current = true;
  }
  function change(next: string) {
    isTyped.current = true;
    isKept.current = false;
    setState({ ...state, text: next });
    if (!next.trim() || compile(next, settings).errors.length === 0) keep(next);
  }
  // What cannot be read yet is kept after a while too, and whatever there is once this closes
  const isKept = React.useRef(true);
  const isTyped = React.useRef(false);
  const close = React.useRef<() => void>(undefined);
  React.useEffect(() => {
    close.current = () => {
      if (isTyped.current) keep(layOut(text.trim(), settings));
      isTyped.current = false;
    };
    if (isSettled && !isKept.current) keep(text);
  });
  React.useEffect(() => () => close.current?.(), []);

  return (
    <div className="edit-frame">
      <CodeEditor
        label="Conditions, as an expression"
        floats
        autoFocus={props.caret ?? true}
        value={text}
        placeholder={props.placeholder}
        highlight={highlightExpression}
        complete={(source, caret) => completeExpression(source, caret, names)}
        expectsMore={expectsMore}
        onCompleting={setCompleting}
        errors={isSettled ? findings : undefined}
        className=""
        textClassName="text-xs leading-6"
        onChange={change}
        textareaRef={textareaRef}
      />
      {props.foot(isSettled ? findings[0] : undefined, () => {
        const { start, end, fix } = findings[0];
        change(text.slice(0, start) + (fix?.text ?? "") + text.slice(end));
        textareaRef.current?.focus();
      })}
    </div>
  );
}

/** Whether a text is as it was a while ago already */
function useSettled(text: string) {
  const [settled, setSettled] = React.useState<string>();
  React.useEffect(() => {
    const timer = window.setTimeout(() => setSettled(text), PAUSE);
    return () => window.clearTimeout(timer);
  }, [text]);
  return settled === text;
}

function highlightExpression(source: string) {
  return colourExpression(source).flatMap((line, index) => [
    ...(index > 0 ? [{ text: "\n" }] : []),
    ...line
      // Guides are drawn for reading, and are plain room in the text
      .map(({ type, text }) => ({
        text,
        // The ground of a name takes no room either, so that the text stays under its colours
        className:
          type === "guide"
            ? undefined
            : type === "segment"
              ? "rounded bg-slate-100 text-text shadow-[0_0_0_2px_var(--color-slate-100)]"
              : TOKEN_CLASSES[type] || undefined,
      })),
  ]);
}

/** How far into an expression a press on its lines was */
export function getPressed({ target, clientX, clientY }: React.MouseEvent): number | undefined {
  const lines = (target as Element).closest("pre")?.children;
  const caret = document.caretPositionFromPoint?.(clientX, clientY);
  const range = caret ? undefined : document.caretRangeFromPoint?.(clientX, clientY);
  const node = caret?.offsetNode ?? range?.startContainer;
  if (!lines || !node) return undefined;
  let length = 0;
  for (const line of lines) {
    if (line.contains(node)) {
      const before = document.createRange();
      before.setStart(line, 0);
      before.setEnd(node, caret?.offset ?? range?.startOffset ?? 0);
      return length + before.toString().length;
    }
    length += line.textContent!.length + 1;
  }
  return undefined;
}
