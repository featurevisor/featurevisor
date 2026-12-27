import * as React from "react";

/** How a line of a Git diff is drawn, by the sign it starts with */
const LINES: Record<string, { mark: string; className: string }> = {
  "+": { mark: "+", className: "bg-emerald-50 text-emerald-800" },
  "-": { mark: "−", className: "bg-rose-50 text-rose-800" },
  " ": { mark: "", className: "text-muted" },
};

/** The parts of a unified diff that say what changed, without the header that names files */
export function readDiff(diff: string) {
  const hunks: string[][] = [];
  for (const line of diff.replace(/\n$/, "").split("\n")) {
    if (line.startsWith("@@")) hunks.push([]);
    else if (hunks.length > 0 && line[0] in LINES) hunks[hunks.length - 1].push(line);
  }
  // An empty line around it that did not change is only a gap
  const isGap = (line: string | undefined) =>
    line !== undefined && line.trim() === "" && line[0] === " ";
  for (const lines of hunks) {
    while (isGap(lines[0])) lines.shift();
    while (isGap(lines[lines.length - 1])) lines.pop();
  }
  return hunks;
}

/** A file's change as Git will show it */
export function Diff(props: { diff: string }) {
  const hunks = React.useMemo(() => readDiff(props.diff), [props.diff]);
  return (
    <div className="font-mono text-xs leading-5">
      {hunks.map((lines, index) => (
        <div
          key={index}
          className={index > 0 ? "mt-2 border-t border-dashed border-border pt-2" : ""}
        >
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
    </div>
  );
}
