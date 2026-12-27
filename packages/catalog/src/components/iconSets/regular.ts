import { box as frame, ring, type IconSet } from "./shapes";

/**
 * The regular icons, which weigh as much as the words beside them: their lines are as wide as the
 * stem of a letter in Inter's regular weight. They sit in a list without asking to be read first.
 *
 *   line   stroked, with flat ends, through the middle of a pixel
 *   lit    an outline too at rest, as a lamp that is off, and filled once it is on
 *
 * They fill 12 to 13 of the 16 pixels, which leaves air around them. A lit part may share a line
 * with the rest, as liquid does with its flask. Slopes are 45 or 60 degrees, except in perspective.
 * A closed line starts on a straight stretch, or its corner grows a spike.
 */

/** A box from its top left corner */
const box = (x: number, y: number, width: number, height: number, r = 1.5) =>
  frame(x, y, width, height, r);

/** A small box inside another, with the corners of a tick */
const tile = (x: number, y: number, width: number, height: number) =>
  frame(x, y, width, height, 0.5);

export const REGULAR: IconSet = {
  weight: "icon-regular",
  rest: "",
  on: "fill-accent/25 stroke-accent",
  off: "stroke-slate-300",

  // What a page or a row is about
  kinds: {
    // Sections of a page, one of them lit as in the rollout map
    overview: [box(2.5, 2.5, 4, 11, 1) + box(9.5, 9.5, 4, 4, 1), box(9.5, 2.5, 4, 4, 1)],
    // A flag whose field is the first bar of the logo's letter
    feature: ["M3.5 1.95V14", "M3.5 2.5h9.96L10 8.5H3.5"],
    // A value that can move, and one that has
    variable: ["M2 4.5h6.4M7 11.5h7" + ring(4.75, 11.5, 2.25), ring(11.25, 4.5, 2.25)],
    // What is known about someone
    attribute: [box(1.5, 3, 13, 10) + "M9.5 6.75H12M9.5 9.25H11", ring(5.5, 8, 1.75)],
    // Some people out of all of them
    segment: [
      "M10.5 2.85a2.25 2.25 0 0 1 0 4.3M11.75 9.6c1.4.55 2.25 1.95 2.25 3.9",
      ring(6, 5, 2.25) + "M2 13.5c0-2.6 1.55-4.25 4-4.25s4 1.65 4 4.25",
    ],
    // Where a datafile is meant to arrive
    target: [
      "M6.45 2.2A6 6 0 0 0 2.2 6.45M9.55 2.2a6 6 0 0 1 4.25 4.25" +
        "M13.8 9.55a6 6 0 0 1-4.25 4.25M2.2 9.55a6 6 0 0 0 4.25 4.25",
      ring(8, 8, 2),
    ],
    // The shape of a value, around the value
    schema: [
      "M6 2.5h-.75A1.75 1.75 0 0 0 3.5 4.25v2C3.5 7.3 2.95 8 1.75 8c1.2 0 1.75.7 1.75 1.75v2a1.75 1.75 0 0 0 1.75 1.75H6" +
        "M10 2.5h.75a1.75 1.75 0 0 1 1.75 1.75v2c0 1.05.55 1.75 1.75 1.75-1.2 0-1.75.7-1.75 1.75v2a1.75 1.75 0 0 1-1.75 1.75H10",
      tile(6.5, 6.5, 3, 3),
    ],
    // A flask with something in it
    test: [
      "M5.5 2.5h5M6.5 2.5v3.75l-3.2 5.54a1.15 1.15 0 0 0 1 1.71h7.4a1.15 1.15 0 0 0 1-1.71L9.5 6.25V2.5",
      "M4.62 9.5h6.76l1.32 2.29a1.15 1.15 0 0 1-1 1.71H4.3a1.15 1.15 0 0 1-1-1.71z",
    ],
    // Further each time, up to everyone
    rollouts: [box(1.5, 9.5, 3, 4, 1) + box(6.5, 6.5, 3, 7, 1), box(11.5, 2.5, 3, 11, 1)],
    // The day that counts
    deadlines: [box(2.5, 3.5, 11, 10) + "M2.5 6.5h11M5.5 2v1.5M10.5 2v1.5", tile(8.5, 8.5, 3, 3)],
    // A prompt that waits for a question
    query: ["M2.5 3.5L7 8l-4.5 4.5", "M8.5 12.5h5"],
    // Back in time, by as much as the hands are apart
    history: ["M2.5 2.25V5.5h3.25M2.55 5.5A6 6 0 1 1 2 8", "M8 4.5V8l2.6 1.5"],
  },

  icons: {
    // Things
    book: ["M8 13.5V4.75L2.5 2.75v8.75z", "M8 4.75l5.5-2v8.75L8 13.5"],
    keyboard: [box(1.5, 3.5, 13, 9) + "M3.75 6.5h1M6.25 6.5h1M8.75 6.5h1M11.25 6.5h1", "M5 9.5h6"],
    // Dark on one side, light on the other
    monitor: [
      box(1.5, 2.5, 13, 9) + "M5.5 14h5",
      "M8 2.5h5A1.5 1.5 0 0 1 14.5 4v6a1.5 1.5 0 0 1-1.5 1.5H8z",
    ],
    moon: ["M6.6 2.2A6 6 0 1 0 13.8 9.4 5 5 0 0 1 6.6 2.2z"],
    set: ["M2 8l6 3.25L14 8M2 10.75L8 14l6-3.25", "M8 2l6 3.25-6 3.25-6-3.25z"],
    // Open, and closed to a rail
    sidebar: [box(1.5, 3, 13, 10), "M6.5 3v10H3a1.5 1.5 0 0 1-1.5-1.5v-7A1.5 1.5 0 0 1 3 3z"],
    rail: [box(1.5, 3, 13, 10), "M4.5 3v10H3a1.5 1.5 0 0 1-1.5-1.5v-7A1.5 1.5 0 0 1 3 3z"],
    sun: [
      "M8 1.5V3M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1.06 1.06M11.54 11.54l1.06 1.06M3.4 12.6l1.06-1.06M11.54 4.46l1.06-1.06",
      ring(8, 8, 2.75),
    ],
    tree: ["M4 5.5v7h3M4 8.5h3M8.5 4H14M9 8.5h5M9 12.5h5", tile(2.5, 2.5, 3, 3)],

    // What a message is about
    info: [ring(8, 8, 6), "M8 4.9v1.2M8 7.5v3.6"],
    warning: [
      "M8 13h4.77a1.25 1.25 0 0 0 1.08-1.87L9.08 2.87a1.25 1.25 0 0 0-2.16 0L2.15 11.13A1.25 1.25 0 0 0 3.23 13z",
      "M8 5.75V9M8 10.2v1.2",
    ],

    // Actions
    arrowRight: ["M2.5 8h11M9 3.5L13.5 8 9 12.5"],
    centre: ["M2.5 5.5v-3h3M10.5 2.5h3v3M13.5 10.5v3h-3M5.5 13.5h-3v-3", tile(6, 6, 4, 4)],
    check: ["M3 8l3.5 3.5 7-7"],
    chevronDown: ["M4 6l4 4 4-4"],
    chevronRight: ["M6 4l4 4-4 4"],
    close: ["M4 4l8 8M12 4l-8 8"],
    code: ["M5 4.5L1.5 8 5 11.5M11 4.5L14.5 8 11 11.5M9.2 2.5L6.8 13.5"],
    copy: [
      box(5.5, 5.5, 8, 8) +
        "M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5",
    ],
    expand: ["M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5L9 7M2.5 13.5L7 9"],
    external: ["M3.5 12.5l9-9M6 3.5h6.5V10"],
    fold: ["M4.5 2.5L8 6l3.5-3.5M4.5 13.5L8 10l3.5 3.5"],
    link: [
      "M6.5 9.5l3-3M7.25 4.75l1.6-1.6a2.83 2.83 0 0 1 4 4l-1.6 1.6M8.75 11.25l-1.6 1.6a2.83 2.83 0 0 1-4-4l1.6-1.6",
    ],
    menu: ["M2 4.5h12M2 8h12M2 11.5h8"],
    minus: ["M3 8h10"],
    plus: ["M3 8h10M8 3v10"],
    search: [ring(7, 7, 4.5) + "M10.2 10.2l3.5 3.5"],
    sort: ["M2 4.5h12M2 8h8M2 11.5h4"],
    unfold: ["M4.5 6L8 2.5 11.5 6M4.5 10L8 13.5l3.5-3.5"],
  },
};
