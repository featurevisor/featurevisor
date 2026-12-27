import * as React from "react";

import { fromPointer } from "./patch";

/** `/rules/production/@everyone/percentage` as it is said rather than written */
export const tellPath = (path: Array<string | number>) =>
  path.map((name) => String(name).replace(/^@/, "")).join(" › ");

const tellPlace = (pointer: string) => tellPath(fromPointer(pointer));

/** How a line of a Git diff is drawn, by the sign it starts with */
const LINES: Record<string, { mark: string; className: string }> = {
  "+": { mark: "+", className: "bg-emerald-50 text-emerald-800" },
  "-": { mark: "−", className: "bg-rose-50 text-rose-800" },
  " ": { mark: "", className: "text-muted" },
};

/**
 * The parts of a unified diff that say what changed, each with where in the definition it is, and
 * without the header that names files
 */
export function readDiff(diff: string) {
  const hunks: Array<{ place: string; lines: string[] }> = [];
  for (const line of diff.replace(/\n$/, "").split("\n")) {
    const [, place] = /^@@ [^@]*@@ ?(.*)$/.exec(line) || [];
    if (place !== undefined) hunks.push({ place, lines: [] });
    else if (hunks.length > 0 && line[0] in LINES) hunks[hunks.length - 1].lines.push(line);
  }
  // What an empty line sets apart from the change is about something else
  const isGap = (line: string) => line[0] === " " && line.trim() === "";
  const isChange = (line: string) => line[0] !== " ";
  return hunks.map(({ place, lines }) => {
    const first = lines.findIndex(isChange);
    const last = lines.length - 1 - [...lines].reverse().findIndex(isChange);
    const start = lines.slice(0, first).map(isGap).lastIndexOf(true) + 1;
    const end = lines.slice(last).findIndex(isGap);
    return { place, lines: lines.slice(start, end === -1 ? undefined : last + end) };
  });
}

/** Only so many lines of it, as a new file is all new */
function cut(hunks: ReturnType<typeof readDiff>, most: number) {
  let left = most;
  return hunks.flatMap(({ place, lines }) => {
    const shown = lines.slice(0, Math.max(left, 0));
    left -= lines.length;
    return shown.length > 0 ? [{ place, lines: shown }] : [];
  });
}

/** A few lines more are shown rather than announced */
const TO_SPARE = 8;

/** A file's change as Git will show it, or so many lines of it until it is asked for whole */
export function Diff(props: { diff: string; most?: number }) {
  const { diff, most = Infinity } = props;
  const [isWhole, setWhole] = React.useState(false);
  const all = React.useMemo(() => readDiff(diff), [diff]);
  const count = all.reduce((total, { lines }) => total + lines.length, 0);
  const isCut = !isWhole && count > most + TO_SPARE;
  const hunks = isCut ? cut(all, most) : all;
  return (
    <div className="font-mono text-xs leading-5">
      {hunks.map(({ place, lines }, index) => (
        <div
          key={index}
          className={index > 0 ? "mt-2 border-t border-dashed border-border pt-2" : ""}
        >
          {/* The lines alone do not say which environment or rule they are of */}
          {place && (
            <h3 className="px-4 pb-1 text-faint [overflow-wrap:anywhere]">{tellPlace(place)}</h3>
          )}
          {lines.map((line, position) => {
            const { mark, className } = LINES[line[0]];
            return (
              <div key={position} className={`flex px-4 ${className}`}>
                <span aria-hidden="true" className="w-4 shrink-0 select-none opacity-60">
                  {mark}
                </span>
                <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {line.slice(1) || " "}
                </span>
              </div>
            );
          })}
        </div>
      ))}
      {isCut && (
        <button
          type="button"
          onClick={() => setWhole(true)}
          className="mt-2 flex h-8 w-full cursor-pointer items-center border-t border-border px-4 pt-2 font-sans text-ui text-muted outline-none transition-colors hover:text-text focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
        >
          Show all {count} lines
        </button>
      )}
    </div>
  );
}
