import * as React from "react";

import { ColorSwatch, isColor } from "./colorSwatch";
import { joinPath } from "./mutationPath";
import { cut, getShown, type Piece } from "./valuePieces";
import type { Difference } from "./valueShape";

/** What a tooltip has room for */
const TIP_LENGTH = 600;

const TONES = { name: "text-muted", structure: "text-faint" };

/** Each piece in its tone, as names are told from values by that alone */
export const Pieces = (props: { pieces: Piece[] }) =>
  props.pieces.map(({ text, tone }, index) =>
    tone ? (
      <span key={index} className={TONES[tone]}>
        {text}
      </span>
    ) : (
      text
    ),
  );

/**
 * A value short enough for a table cell. Text is bare, as in the variation below, unless it
 * would read as another type. The full value is in its tooltip.
 */
export function CompactValue(props: { value: unknown }) {
  const { value } = props;
  return (
    <code
      className={`font-mono text-xs ${isColor(value) ? "whitespace-nowrap" : "[overflow-wrap:anywhere]"}`}
      data-tip={cut(JSON.stringify(value) ?? "", TIP_LENGTH)}
    >
      <ColorSwatch value={value} />
      <Pieces pieces={getShown(value)} />
    </code>
  );
}

/** How a value differs from another, a line for each part that does, as far as there is room */
export function DifferenceLines(props: { differences: Difference[]; most: number }) {
  const { differences, most } = props;
  const shown = differences.length > most + 1 ? differences.slice(0, most) : differences;
  const more = differences.length - shown.length;
  return (
    <>
      {shown.map(({ path, with: added, without, missing, ...difference }, index) => (
        <span
          key={index}
          data-tip={missing && `${missing}, so this changes nothing`}
          className={`block min-w-0 ${missing ? "line-through decoration-faint opacity-60" : ""}`}
        >
          {path.length > 0 && (
            <code className="font-mono text-xs text-muted">{joinPath(path.map(nameOf))} </code>
          )}
          {"value" in difference ? (
            <CompactValue value={difference.value} />
          ) : (
            <>
              <span className="text-muted">{added ? "with" : "without"} </span>
              <code className="font-mono text-xs">
                {(added || without)!.map(nameOf).join(", ")}
              </code>
            </>
          )}
        </span>
      ))}
      {more > 0 && <span className="block text-faint">and {more} more</span>}
    </>
  );
}

const nameOf = (name: string) => name || '""';
