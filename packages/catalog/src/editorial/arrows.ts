/*
 * The arrow keys go to whatever can be changed nearest that way, as they do in a sheet: from value
 * to value on a page, and from part to part in one that is open. While something is typed they are
 * the caret's, until it is at the edge and has nowhere else to go.
 */

import { getLastKey } from "../platform";

type Way = "up" | "down" | "left" | "right";

const WAYS: Record<string, Way> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};

/** What can have the keyboard, other than what only leads elsewhere or only goes with another */
const STOP =
  "textarea, input:not([type=hidden]), button:not(:disabled), [role=button], [role=slider]";
/** What is only a way to put something back, move it along or drag it, beside what it is for */
const PASSED =
  "[tabindex='-1']:not([data-action]), [data-put-back]:not([data-action]), [data-grip], [role=slider], [data-code] *";

/** Half of a line of text with what is around it, within which things are on one line */
const HALF = 10;
/** Edges that touch or overlap by this little are still beside one another */
const TOUCH = 4;

/** Where the keyboard was across the page when it began to go up or down, as a caret remembers */
let column: { left: number; element: Element } | undefined;

/** What the arrow keys led to. They go on from there, even from a number they would change. */
let walkedTo: Element | undefined;
export const isWalkedTo = (element: EventTarget) => element === walkedTo;
/** Any field the keyboard came to, by whichever key, which has all it says selected */
let arrivedAt: EventTarget | null = null;

/** With the pointer it is that one field that is meant */
export const endWalk = () => (walkedTo = undefined);
export const onArrive = ({ target }: FocusEvent) =>
  (arrivedAt = getLastKey() === undefined ? null : target);

/**
 * What shows once something is pointed at is not there to be led to, but for the button that an area
 * is pressed by, as all of that area is seen
 */
const isSeen = (element: Element) =>
  element.getClientRects().length > 0 &&
  (element.matches("[data-area] > button") ||
    (element.checkVisibility?.({ opacityProperty: true }) ?? true));

export interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** The middle of the first and of the last line of something, however many it has */
const firstLine = ({ top, bottom }: Box) => Math.min((top + bottom) / 2, top + HALF + TOUCH);
const lastLine = ({ top, bottom }: Box) => Math.max((top + bottom) / 2, bottom - HALF - TOUCH);
const spanGap = (from: number, to: number, at: number) => Math.max(from - at, at - to, 0);

/** Which of some boxes is next in a direction, by its place in the list */
export function findNext(from: Box, boxes: Box[], way: Way, left = from.left): number {
  const isUp = way === "up";
  if (isUp || way === "down") {
    // By the middle of the line that comes first that way, as what can be pressed may overlap
    const near = isUp ? lastLine : firstLine;
    const own = isUp ? firstLine(from) : lastLine(from);
    const beyond = boxes
      .map((box, index) => ({ box, index, line: (near(box) - own) * (isUp ? -1 : 1) }))
      .filter(({ line }) => line > HALF);
    // No line is passed over, whatever is on it, and on it what is most nearly above or below
    const nearest = Math.min(...beyond.map(({ line }) => line));
    const line = beyond.filter((each) => each.line - nearest <= HALF);
    const away = ({ left: start, right }: Box) =>
      spanGap(start, right, left) + Math.abs(start - left) / 1000;
    line.sort((a, b) => away(a.box) - away(b.box));
    return line[0]?.index ?? -1;
  }
  // Of what is taller, the first line is where the eye is
  const bottom = Math.min(from.bottom, from.top + 3 * HALF);
  const beside = boxes
    .map((box, index) => ({ box, index }))
    .filter(({ box }) => box.top < bottom - TOUCH && box.bottom > from.top + TOUCH)
    .map(({ box, index }) => ({
      index,
      gap: way === "right" ? box.left - from.right : from.left - box.right,
    }))
    .filter(({ gap }) => gap >= -TOUCH);
  beside.sort((a, b) => a.gap - b.gap);
  return beside[0]?.index ?? -1;
}

/** What it is around, where all of an area is there to be pressed */
const getBox = (element: Element) =>
  (element.closest("[data-area]") ?? element).getBoundingClientRect();

const isField = (element: Element): element is HTMLTextAreaElement | HTMLInputElement =>
  element.matches("textarea, input");

/** Whether the caret still has somewhere to go that way in what is typed */
function hasRoom(field: HTMLTextAreaElement | HTMLInputElement, way: Way, isHeld: boolean) {
  // Dates and colours have parts of their own that the keys go through
  if (field instanceof HTMLInputElement && field.type !== "text") return true;
  const { selectionStart: start, selectionEnd: end, value } = field;
  if (start === null || end === null) return true;
  const isAll = start === 0 && end === value.length;
  // In a value that is open it is still the whole of it that is meant, and not a letter
  const isWhole = arrivedAt === field && field.closest("[data-open]") !== null;
  if (isAll && (isWhole || isWalkedTo(field))) return false;
  if (way === "left" || way === "right") {
    if (value === "") return false;
    // A key that is held down stops at the edge, rather than running on into what is beside it
    return isHeld || start !== end || (way === "left" ? start > 0 : end < value.length);
  }
  if (isAll) return false;
  const line = parseFloat(getComputedStyle(field).lineHeight) || 20;
  const isTall = field.clientHeight > line * 1.6;
  return isTall && (way === "up" ? start > 0 : end < value.length);
}

/** Goes to what is nearest, and says whether there was anything */
function go(from: HTMLElement, way: Way, isHeld: boolean) {
  const isVertical = way === "up" || way === "down";
  // What is open is left up or down, as a line is, but not from the end of one of its own lines,
  // nor by a key that is still held once it is at the edge
  const own = isHeld || !isVertical ? from.closest("[data-open]") : null;
  const scope = own ?? from.closest("[role=dialog]") ?? document.getElementById("main-content");
  if (!scope?.contains(from)) return false;
  const stops = [...scope.querySelectorAll<HTMLElement>(STOP)].filter(
    (element) =>
      element !== from &&
      !element.matches(PASSED) &&
      // What can be done with a line is at the end of it, and shows once it is come to
      (isSeen(element) || (!isVertical && element.closest("[data-open]") !== null)),
  );
  const box = getBox(from);
  const left = isVertical && column?.element === from ? column.left : box.left;
  const next = stops[findNext(box, stops.map(getBox), way, left)];
  if (!next) return false;
  next.focus();
  if (isField(next) && next.type !== "date") next.select();
  walkedTo = next;
  column = isVertical ? { left, element: next } : undefined;
  return true;
}

export function onArrowKey(event: KeyboardEvent) {
  const way = WAYS[event.key];
  const { target } = event;
  if (event.key.toLowerCase() === "a" && (event.metaKey || event.ctrlKey)) arrivedAt = null;
  if (!way || event.defaultPrevented || !(target instanceof HTMLElement)) return;
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.isComposing) return;
  if (!target.matches(STOP) || target.matches("[data-code] *, [role=menuitem], [role=option]")) {
    return;
  }
  // A list that is open beside it has the keys
  if (target.matches("[role=combobox], [aria-expanded=true]")) return;
  if (isField(target) && hasRoom(target, way, event.repeat)) return;
  if (go(target, way, event.repeat)) event.preventDefault();
}
