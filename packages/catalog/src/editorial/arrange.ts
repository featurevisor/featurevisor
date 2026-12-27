import { omit } from "./values";

/** Where the items of a list stand while one of them is dragged, all relative to the list */

export interface Place {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** How a list lays its items out: one under another, or in lines as words are */
export type Layout = "rows" | "words";

interface Spacing {
  /** Between two of them on a line, and between two lines */
  x: number;
  y: number;
}

export function moveItem<Item>(list: readonly Item[], from: number, to: number): Item[] {
  const next = list.slice();
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

type Holder = Record<string, unknown>;
const listOf = (item: Holder, within: string) =>
  Array.isArray(item[within]) ? (item[within] as Holder[]) : [];

/** Puts an item at another place of its list, and then in the one before it there, as its last */
export function moveInside(
  list: readonly Holder[],
  within: string,
  from: number,
  to: number,
  rename: (item: Holder, others: Holder[]) => Holder = (item) => item,
): Holder[] {
  const next = moveItem(list, from, to);
  const [item] = next.splice(to, 1);
  const holder = next[to - 1];
  if (!item || !holder) return list.slice();
  const others = listOf(holder, within);
  next[to - 1] = { ...holder, [within]: [...others, rename(item, others)] };
  return next;
}

/** Takes an item out of the one it is in, and puts it after that. A list left empty goes as well. */
export function moveOutside(
  list: readonly Holder[],
  within: string,
  holderAt: number,
  index: number,
  rename: (item: Holder, others: Holder[]) => Holder = (item) => item,
): Holder[] {
  const holder = list[holderAt];
  const item = holder && listOf(holder, within)[index];
  if (!item) return list.slice();
  const left = listOf(holder, within).filter((_, position) => position !== index);
  const next = list.slice();
  // In its own place in the file, where there are others left
  next[holderAt] = left.length > 0 ? { ...holder, [within]: left } : omit(holder, within);
  next.splice(holderAt + 1, 0, rename(item, next as Holder[]));
  return next;
}

/** An object with one of its properties at another place among them */
export function moveKey<Value extends object>(value: Value, from: number, to: number): Value {
  return Object.fromEntries(moveItem(Object.entries(value), from, to)) as Value;
}

/** Where each item stands once they are in an order, given by where they stood */
export function arrange(
  places: Place[],
  order: number[],
  layout: Layout,
  spacing: Spacing,
  width: number,
): Array<{ left: number; top: number }> {
  const arranged: Array<{ left: number; top: number }> = [];
  const start = { left: places[0]?.left ?? 0, top: places[0]?.top ?? 0 };
  let { left, top } = start;
  let line = 0;
  for (const index of order) {
    const place = places[index];
    if (layout === "rows") {
      arranged[index] = { left: place.left, top };
      top += place.height + spacing.y;
      continue;
    }
    // Half a pixel is lost to rounding, and is no reason for a new line
    if (left > start.left && left + place.width > width + 0.5) {
      left = start.left;
      top += line + spacing.y;
      line = 0;
    }
    arranged[index] = { left, top };
    left += place.width + spacing.x;
    line = Math.max(line, place.height);
  }
  return arranged;
}

/**
 * The place in the list that something dragged is nearest to. Past half of a neighbour, that
 * neighbour's place is the nearer one.
 */
export function findNearest(
  places: Place[],
  from: number,
  at: { left: number; top: number },
  layout: Layout,
  spacing: Spacing,
  width: number,
): number {
  const order = places.map((_, index) => index);
  let nearest = from;
  let least = Infinity;
  for (const to of order) {
    const slot = arrange(places, moveItem(order, from, to), layout, spacing, width)[from];
    const distance = Math.hypot(layout === "rows" ? 0 : slot.left - at.left, slot.top - at.top);
    // Its own place wins a tie, as what has not moved is to stay
    if (distance < least || (distance === least && to === from)) {
      least = distance;
      nearest = to;
    }
  }
  return nearest;
}
