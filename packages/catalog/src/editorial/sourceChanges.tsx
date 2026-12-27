import * as React from "react";

import { markErrors, toLines, type CodeSegment } from "../components/codeEditor";
import type { LineChange } from "./lineDiff";

/** How many lines around a change stay in view */
const CONTEXT = 3;

type Sign = " " | "+" | "−";

interface Row {
  sign: Sign;
  /** The number of the line in the file, and in what it becomes */
  was?: number;
  now?: number;
  segments: CodeSegment[];
}

const ROWS: Record<Sign, { row: string; sign: string; word: string }> = {
  " ": { row: "", sign: "", word: "" },
  "+": {
    row: "bg-emerald-50",
    sign: "text-success",
    word: "!rounded-none !bg-emerald-200 !shadow-none",
  },
  "−": { row: "bg-rose-50", sign: "text-danger", word: "!rounded-none !bg-rose-200 !shadow-none" },
};

const isWord = (character = "") => /[\w.]/.test(character);

/** Where two lines that took each other's place differ, unless they have next to nothing alike */
export function compareWords(was: string, now: string) {
  const shorter = Math.min(was.length, now.length);
  let start = 0;
  while (start < shorter && was[start] === now[start]) start++;
  let end = 0;
  while (end < shorter - start && was[was.length - 1 - end] === now[now.length - 1 - end]) end++;
  // Whole words, as part of one says nothing by itself
  const wasAt = (at: number) => was[was.length - at];
  const nowAt = (at: number) => now[now.length - at];
  while (start && isWord(was[start - 1]) && (isWord(was[start]) || isWord(now[start]))) start--;
  while (end && isWord(wasAt(end)) && (isWord(wasAt(end + 1)) || isWord(nowAt(end + 1)))) end--;
  const alike = was.slice(0, start).trim().length + was.slice(was.length - end).trim().length;
  if (alike < 3) return undefined;
  return {
    was: { start, end: was.length - end },
    now: { start, end: now.length - end },
  };
}

/** The lines of both, those that changed among some that did not, in groups that belong together */
export function getRows(
  changes: LineChange[],
  was: CodeSegment[][],
  now: CodeSegment[][],
): Row[][] {
  const groups: Row[][] = [];
  let shown = 0;
  changes.forEach((change, index) => {
    const start = Math.max(0, change.at - CONTEXT);
    // Close to the one before it, both are read as one
    const isNear = groups.length > 0 && start <= shown;
    const rows = isNear ? groups[groups.length - 1] : [];
    if (!isNear) groups.push(rows);
    const by = change.wasAt - change.at;
    const same = (from: number, to: number, shift: number) => {
      for (let at = from; at < to; at++) {
        rows.push({ sign: " ", was: at + shift + 1, now: at + 1, segments: now[at] });
      }
    };
    same(isNear ? shown : start, change.at, by);

    const isPaired = change.was.length === change.lines.length;
    const words = change.lines.map((line, at) =>
      isPaired ? compareWords(change.was[at], line) : undefined,
    );
    change.was.forEach((_, at) => {
      const segments = was[change.wasAt + at];
      const range = words[at]?.was;
      rows.push({
        sign: "−",
        was: change.wasAt + at + 1,
        segments: range && range.end > range.start ? markErrors(segments, [range]) : segments,
      });
    });
    change.lines.forEach((_, at) => {
      const segments = now[change.at + at];
      const range = words[at]?.now;
      rows.push({
        sign: "+",
        now: change.at + at + 1,
        segments: range && range.end > range.start ? markErrors(segments, [range]) : segments,
      });
    });

    const after = change.at + change.lines.length;
    const next = changes[index + 1]?.at ?? now.length;
    shown = Math.min(after + CONTEXT, next, now.length);
    same(after, shown, change.wasAt + change.was.length - after);
  });
  return groups;
}

/** What changed in a file, beside what it was, in the colours that the file has */
export function SourceChanges(props: {
  changes: LineChange[];
  was: CodeSegment[];
  now: CodeSegment[];
}) {
  const { changes, was, now } = props;
  const groups = React.useMemo(
    () => getRows(changes, toLines(was), toLines(now)),
    [changes, was, now],
  );
  const digits = Math.max(2, ...groups.flat().map((row) => String(row.now ?? row.was).length));

  return (
    <div
      role="region"
      aria-label="Changes"
      className="card overflow-hidden font-mono text-xs leading-6"
      style={{ "--digits": digits } as React.CSSProperties}
    >
      {groups.map((rows, index) => (
        <div
          key={index}
          className={`${index > 0 ? "border-t border-dashed border-border" : ""} py-2`}
        >
          {rows.map(({ sign, was, now, segments }) => (
            <div key={`${sign}${was}:${now}`} className={`flex pr-5 pl-4 ${ROWS[sign].row}`}>
              {[was, now].map((number, side) => (
                <span
                  key={side}
                  data-line={number}
                  className="mr-3 w-[calc(var(--digits)*1ch)] shrink-0 text-right text-faint before:content-[attr(data-line)] max-sm:first:hidden"
                />
              ))}
              <span className={`w-5 shrink-0 select-none ${ROWS[sign].sign}`}>
                {sign === " " ? "" : sign}
              </span>
              <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">
                {segments.map(({ text, className, error }, at) => (
                  <span
                    key={at}
                    className={[className, error && ROWS[sign].word].filter(Boolean).join(" ")}
                  >
                    {text}
                  </span>
                ))}
                {segments.length === 0 && " "}
              </span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
