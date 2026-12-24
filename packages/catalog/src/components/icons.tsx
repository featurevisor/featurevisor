import * as React from "react";

// The weight the Catalog is drawn in. The other one is `BOLD`, from "./iconSets/bold".
import { REGULAR as SET } from "./iconSets/regular";
import type { Drawing, IconName, IconSet, Kind } from "./iconSets/shapes";

export type { IconName, Kind };

/**
 * What the lit part of an icon says, in the colours of a rollout. It is "on" where the reader is or
 * what is chosen, and "off" where there is nothing. Anywhere else it has the colour of the lines.
 */
export type Light = "on" | "off";

/**
 * Every icon is drawn in the colour of the text beside it, at the text's own size. It tells kinds
 * apart by shape, and leaves colour to what is chosen and to status.
 */
export function Drawn(props: {
  drawing: Drawing;
  set: IconSet;
  className?: string;
  light?: Light;
}) {
  const { set, light } = props;
  const [line, lit] = props.drawing;

  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      className={`shrink-0 ${set.weight} ${props.className || "h-4 w-4"}`}
    >
      {/* Under the lines, which stay whole where the two meet */}
      {lit && <path d={lit} className={set[light || "rest"] || undefined} />}
      {/* Lines alone light up as a whole */}
      <path d={line} className={!lit && light === "on" ? "stroke-accent" : undefined} />
    </svg>
  );
}

export function KindIcon(props: { kind: Kind; className?: string; light?: Light }) {
  return (
    <Drawn
      drawing={SET.kinds[props.kind]}
      set={SET}
      className={props.className}
      light={props.light}
    />
  );
}

export function Icon(props: { name: IconName; className?: string; light?: Light }) {
  return (
    <Drawn
      drawing={SET.icons[props.name]}
      set={SET}
      className={props.className}
      light={props.light}
    />
  );
}
