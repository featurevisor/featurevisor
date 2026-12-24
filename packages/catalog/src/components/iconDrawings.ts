import type { Kind } from "./icons";

/**
 * The Catalog's own icons, drawn like its logo and its rollouts: a whole, and the part of it that
 * is lit. Things have a lit part. Actions, such as closing or copying, are lines alone.
 *
 * Every icon is two paths on a grid of 16, so that all of them follow the same few rules:
 *
 *   line   stroked at 1.5 with flat ends, its outer edges on whole pixels, from 1 to 15
 *   lit    filled, a pixel or more away from the line
 *
 * Boxes have the radius of a control. Slopes are 45 or 60 degrees, except in perspective, and a
 * filled shape with a free end is sliced at 60 degrees, as the bars of the logo are.
 */
export type Drawing = readonly [line: string, lit?: string];

/** A circle around x and y */
const ring = (x: number, y: number, r: number) =>
  `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;

/** A box from its top left corner */
const box = (x: number, y: number, width: number, height: number, r = 1.25) =>
  `M${x + r} ${y}h${width - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${height - 2 * r}` +
  `a${r} ${r} 0 0 1 ${-r} ${r}h${2 * r - width}a${r} ${r} 0 0 1 ${-r} ${-r}` +
  `v${2 * r - height}a${r} ${r} 0 0 1 ${r} ${-r}z`;

/** A filled box, with the corners of a tick */
const tile = (x: number, y: number, width: number, height: number) => box(x, y, width, height, 0.5);

/** What a page or a row is about */
export const KIND_DRAWINGS: Record<Kind, Drawing> = {
  // Sections of a page, one of them lit as in the rollout map
  overview: [box(1.75, 1.75, 4.5, 12.5) + box(9.75, 9.75, 4.5, 4.5), tile(9, 1, 6, 6)],
  // A flag whose field is the first bar of the logo's letter
  feature: ["M2.75 1v14", "M5 1.5h10L10.96 8.5H5z"],
  // A value that can move, and one that has
  variable: ["M1 4.25h7.5M5.75 11.75H15" + ring(3.75, 11.75, 2), ring(12.25, 4.25, 2.75)],
  // What is known about someone
  attribute: [box(1.75, 2.75, 12.5, 10.5) + "M9.5 6.25h3M9.5 9.75h3", ring(5.75, 8, 2.25)],
  // Some people out of all of them
  segment: [
    ring(11.5, 4.75, 2) + "M11 9.65c2 .5 3.25 2.25 3.25 4.85",
    ring(5.25, 4.75, 2.5) + "M1 14.5c0-3.1 1.65-5 4.25-5s4.25 1.9 4.25 5z",
  ],
  // Where a datafile is meant to arrive
  target: [
    "M6.38 1.96a6.25 6.25 0 0 0-4.42 4.42M9.62 1.96a6.25 6.25 0 0 1 4.42 4.42" +
      "M14.04 9.62a6.25 6.25 0 0 1-4.42 4.42M1.96 9.62a6.25 6.25 0 0 0 4.42 4.42",
    ring(8, 8, 2.75),
  ],
  // The shape of a value, around the value
  schema: [
    "M6 1.75H5.25a2 2 0 0 0-2 2v2C3.25 7.1 2.5 8 1 8c1.5 0 2.25.9 2.25 2.25v2a2 2 0 0 0 2 2H6" +
      "M10 1.75h.75a2 2 0 0 1 2 2v2C12.75 7.1 13.5 8 15 8c-1.5 0-2.25.9-2.25 2.25v2a2 2 0 0 1-2 2H10",
    tile(6, 6, 4, 4),
  ],
  // A flask with something in it
  test: [
    "M4.75 1.75h6.5M6.25 1.75V6l-3.68 6.38a1.25 1.25 0 0 0 1.08 1.87h8.7a1.25 1.25 0 0 0 1.08-1.87L9.75 6V1.75",
    "M6.54 9h2.92l2.02 3.5H4.52z",
  ],
  // The day that counts
  deadlines: [
    box(1.75, 2.75, 12.5, 11.5) + "M1.75 6.25h12.5M5 1v3.25M11 1v3.25",
    tile(8.5, 8.5, 3.5, 3.5),
  ],
  // A prompt that waits for a question
  query: ["M1.5 3l5 5-5 5", tile(8, 11.25, 7, 2)],
  // Back in time, by as much as is lit
  history: ["M1.75 1.5v4h4M2.3 5.4A6.25 6.25 0 1 1 1.75 8", "M8 3.75A4.25 4.25 0 0 1 12.25 8H8z"],
};

export const DRAWINGS = {
  // Things
  book: ["M7.25 14.25v-10L1.75 2v10z", "M9 4.75L15 2.3v10.2l-6 2.45z"],
  keyboard: [
    box(1.75, 3.25, 12.5, 9.5) + "M3.5 6.25H5M6 6.25h1.5M8.5 6.25H10M11 6.25h1.5",
    tile(3.5, 9, 9, 1.75),
  ],
  // Dark on one side, light on the other
  monitor: [
    "M7 2.75H3A1.25 1.25 0 0 0 1.75 4v6A1.25 1.25 0 0 0 3 11.25h4M4.5 14.25h7",
    "M8 2h5a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H8z",
  ],
  // The dark side is there too
  moon: [
    "M9.5 1.93A6.25 6.25 0 0 1 14.07 6.5",
    "M6.6 1.15A7 7 0 1 0 14.85 9.4 5.9 5.9 0 0 1 6.6 1.15z",
  ],
  set: ["M1.3 7.6L8 11.25l6.7-3.65M1.3 10.45L8 14.1l6.7-3.65", "M8 1l7 3.75-7 3.75-7-3.75z"],
  // Open, and closed to a rail
  sidebar: [box(1.75, 2.75, 12.5, 10.5), tile(3.5, 4.5, 3.5, 7)],
  rail: [box(1.75, 2.75, 12.5, 10.5), tile(3.5, 4.5, 1.25, 7)],
  sun: [
    "M8 1v2.25M8 12.75V15M1 8h2.25M12.75 8H15M2.87 2.87l1.77 1.77M11.36 11.36l1.77 1.77M2.87 13.13l1.77-1.77M11.36 4.64l1.77-1.77",
    ring(8, 8, 3),
  ],
  tree: ["M3.5 6v6.25H7M3.5 7.75H7M8.5 3H15M8.5 7.75H15M8.5 12.25H15", tile(1, 1, 5, 4)],

  // What a message is about. A closed line starts on a straight stretch, or its corner grows a spike.
  info: [ring(8, 8, 6.25), "M7.1 4.25h1.8v1.8H7.1zM7.1 7.25h1.8v4.5H7.1z"],
  warning: [
    "M8 14.25h5a1.25 1.25 0 0 0 1.08-1.87l-5-8.66a1.25 1.25 0 0 0-2.16 0l-5 8.66A1.25 1.25 0 0 0 3 14.25z",
    "M7.1 6h1.8v3.6H7.1zM7.1 10.8h1.8v1.7H7.1z",
  ],

  // Actions
  arrowRight: ["M1.5 8h12M8.75 3.25L13.5 8l-4.75 4.75"],
  centre: ["M1.75 5V1.75H5M11 1.75h3.25V5M14.25 11v3.25H11M5 14.25H1.75V11", tile(5.5, 5.5, 5, 5)],
  check: ["M2 8.5l4 4 8.25-8.25"],
  chevronDown: ["M3.5 6L8 10.5 12.5 6"],
  chevronRight: ["M6 3.5L10.5 8 6 12.5"],
  close: ["M3.25 3.25l9.5 9.5M12.75 3.25l-9.5 9.5"],
  code: ["M5.25 4.25L1.5 8l3.75 3.75M10.75 4.25L14.5 8l-3.75 3.75M9.35 1.75l-2.7 12.5"],
  copy: [
    box(5.75, 5.75, 8.5, 8.5) +
      "M10.25 4V3A1.25 1.25 0 0 0 9 1.75H3A1.25 1.25 0 0 0 1.75 3v6A1.25 1.25 0 0 0 3 10.25h1",
  ],
  expand: ["M9.5 1.75h4.75V6.5M6.5 14.25H1.75V9.5M14 2L9.25 6.75M2 14l4.75-4.75"],
  external: ["M3.5 12.5l8.5-8.5M5 3.75h7.25V11"],
  fold: ["M4 2l4 4 4-4M4 14l4-4 4 4"],
  link: [
    "M6.75 9.25l2.5-2.5M7.5 4.25l1.9-1.9a3.0 3.0 0 0 1 4.25 4.25l-1.9 1.9M8.5 11.75l-1.9 1.9a3.0 3.0 0 0 1-4.25-4.25l1.9-1.9",
  ],
  menu: ["M1.5 3.75h13M1.5 8h13M1.5 12.25h8"],
  minus: ["M2.5 8h11"],
  plus: ["M2.5 8h11M8 2.5v11"],
  search: [ring(6.75, 6.75, 5) + "M10.3 10.3l4.2 4.2"],
  sort: ["M1.5 3.75h13M1.5 8h9M1.5 12.25h5"],
  unfold: ["M4 6l4-4 4 4M4 10l4 4 4-4"],
} satisfies Record<string, Drawing>;
