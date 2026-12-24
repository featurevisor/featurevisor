import * as React from "react";

// Only what is certainly a colour: a hex code, or a colour function of plain numbers
const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const FUNCTION = /^(?:rgb|hsl)a?\([\d\s.,%/deg-]+\)$/i;

export function isColor(value: unknown): value is string {
  return typeof value === "string" && (HEX.test(value) || FUNCTION.test(value));
}

/** The colour a value names, shown before it. Nothing for a value that is not a colour. */
export function ColorSwatch(props: { value: unknown }) {
  if (!isColor(props.value)) return null;
  return (
    <span
      aria-hidden="true"
      className="mr-1.5 inline-block h-3 w-3 rounded-[3px] align-[-0.125rem] shadow-[inset_0_0_0_1px_rgb(127_127_127/0.45)]"
      style={{ background: props.value }}
    />
  );
}
