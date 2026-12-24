import * as React from "react";

import type { CatalogEntityType } from "../types";
import { DRAWINGS, KIND_DRAWINGS, type Drawing } from "./iconDrawings";

/** What a page or a row is about: each kind of definition, and the pages beside them */
export type Kind = CatalogEntityType | "overview" | "deadlines" | "query" | "history";

export type IconName = keyof typeof DRAWINGS;

/**
 * What the lit part of an icon says, in the colours of a rollout. It is "on" where the reader is or
 * what is chosen, and "off" where there is nothing. Anywhere else it has the colour of the lines.
 */
export type Light = "on" | "off";

const LIGHT_CLASSES: Record<Light, string> = { on: "fill-accent", off: "fill-slate-300" };

/**
 * Every icon is drawn in the colour of the text beside it, at the text's own size and weight.
 * It tells kinds apart by shape, and leaves colour to what is chosen and to status.
 */
function draw([line, lit]: Drawing, props: { className?: string; light?: Light }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      className={`shrink-0 ${props.className || "h-4 w-4"}`}
    >
      {/* Lines alone light up as a whole */}
      <path d={line} className={!lit && props.light === "on" ? "stroke-accent" : undefined} />
      {lit && (
        <path
          d={lit}
          fill="currentColor"
          stroke="none"
          className={props.light && LIGHT_CLASSES[props.light]}
        />
      )}
    </svg>
  );
}

export function KindIcon(props: { kind: Kind; className?: string; light?: Light }) {
  return draw(KIND_DRAWINGS[props.kind], props);
}

export function Icon(props: { name: IconName; className?: string; light?: Light }) {
  return draw(DRAWINGS[props.name], props);
}
