import * as React from "react";

import { ColorSwatch, isColor } from "./colorSwatch";

// Text that would read as a number, a boolean or nothing at all without its quotes
const AMBIGUOUS_TEXT = /^(|true|false|null|-?\d+(\.\d+)?|.*[,{}[\]].*)$/;

/**
 * A value short enough for a table cell. Text is bare, as in the variation below, unless it
 * would read as another type. The full value is in the title.
 */
export function CompactValue(props: { value: unknown }) {
  const value = props.value;
  const text = getCellText(value);
  const shortened = text.length > CELL_LENGTH ? `${text.slice(0, CELL_LENGTH - 1)}…` : text;
  return (
    <code
      className={`font-mono text-xs ${isColor(value) ? "whitespace-nowrap" : "[overflow-wrap:anywhere]"}`}
      data-tip={JSON.stringify(value)}
    >
      <ColorSwatch value={value} />
      {shortened}
    </code>
  );
}

/** The longest value a table cell shows whole */
const CELL_LENGTH = 48;

/** A value on one line, with quotes only where a reader needs them */
function getCellText(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(getCellText).join(", ")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value).map(([key, item]) => `${key}: ${getCellText(item)}`);
    return entries.length > 0 ? `{ ${entries.join(", ")} }` : "{}";
  }
  return typeof value === "string" && !AMBIGUOUS_TEXT.test(value) ? value : JSON.stringify(value);
}

/** Whether a cell shows the value whole */
export function fitsCell(value: unknown) {
  return getCellText(value).length <= CELL_LENGTH;
}
