import { Drawn } from "../components/icons";
import { REGULAR } from "../components/iconSets/regular";
import { ring } from "../components/iconSets/shapes";

/** What only editing needs, on the grid of the Catalog's own icons and as heavy */
const DRAWINGS = {
  // The one that copies, with one more in front
  duplicate: "M5.75 5.75h7.5v7.5h-7.5zM3.5 10.25h-.75v-7.5h7.5v.75M9.5 7.75v3.5M7.75 9.5h3.5",
  grip: [6, 10].flatMap((x) => [4, 8, 12].map((y) => ring(x, y, 0.5))).join(""),
  nest: "M4 3v7h2.5M11 7.5v5M8.5 10h5",
  more: [3.5, 8, 12.5].map((x) => ring(x, 8, 0.5)).join(""),
  paste: "M6 4H4v9.5h8V4h-2M6 2.75h4v2.5H6zM8 7.5v3.75M6.5 9.75L8 11.25l1.5-1.5",
  pencil: "M10.5 3.5l2 2-7 7-2.75.75.75-2.75z",
  trash: "M3 4.5h10M6.25 4.5V3h3.5v1.5M4.25 4.5l.5 8.5h6.5l.5-8.5",
  undo: "M5.5 3.5L3 6l2.5 2.5M3 6h6.5a3.25 3.25 0 0 1 0 6.5H6.5",
};

export type EditIconName = keyof typeof DRAWINGS;

export function EditIcon(props: { name: EditIconName; className?: string }) {
  return (
    <Drawn
      drawing={[DRAWINGS[props.name]]}
      set={REGULAR}
      className={props.className || "h-4 w-4"}
    />
  );
}
