import { omit } from "./values";

/** An item of a list whose items hold others like themselves, under the name they have for that */
type Item = Record<string, unknown>;

const getInner = (item: Item, nest: string) =>
  Array.isArray(item[nest]) ? (item[nest] as Item[]) : [];

/** Puts an item in the one that is before it once it is at `to`, after what that has already */
export function putInside(items: Item[], nest: string, from: number, to: number): Item[] {
  const others = items.filter((_, index) => index !== from);
  return others.map((item, index) =>
    index === to - 1 ? { ...item, [nest]: [...getInner(item, nest), items[from]] } : item,
  );
}

/** Takes one out of what an item holds, to come right after that item */
export function putOutside(
  items: Item[],
  nest: string,
  at: number,
  position: number,
  /** Whether an item says that it holds none, rather than nothing about it */
  isKeptEmpty = false,
): Item[] {
  const holder = items[at];
  const inner = getInner(holder, nest);
  const left = inner.filter((_, index) => index !== position);
  const next = left.length > 0 || isKeptEmpty ? { ...holder, [nest]: left } : omit(holder, nest);
  return [...items.slice(0, at), next, inner[position], ...items.slice(at + 1)];
}
