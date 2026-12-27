import * as React from "react";

import { useEditorial } from "../editable";

/** The rows of a list, and the number that each has for as long as it is there */
export interface Rows {
  items: unknown[];
  keys: number[];
  /** What the next one that is new gets */
  next: number;
}

export const startRows = (items: unknown[], first = 0): Rows => ({
  items,
  keys: items.map((_, index) => first + index),
  next: first + items.length,
});

const nameOf = (item: unknown) => (item as { key?: unknown } | null | undefined)?.key;

/**
 * The same rows after the list has changed. One that says what it did is that one wherever it is
 * now, and so is one of the same name. Those that are left are taken for the ones they were in the
 * same order, as where one goes into another, both are changed at once.
 */
export function followRows(last: Rows, items: unknown[]): Rows {
  const { length } = last.items;
  const isSame = (from: number, to: number) => last.items[from] === items[to];
  if (length === items.length && items.every((_, index) => isSame(index, index))) return last;

  const texts = last.items.map((item) => JSON.stringify(item));
  const others = items.map((item) => JSON.stringify(item));
  const keys: Array<number | undefined> = items.map(() => undefined);
  const left = new Set(texts.keys());
  const claim = (from: number, to: number) => {
    keys[to] = last.keys[from];
    left.delete(from);
  };

  // Of several that say the same it is the one that was there already, and not the copy after it
  const shortest = Math.min(length, items.length);
  let start = 0;
  while (start < shortest && texts[start] === others[start]) claim(start, start++);
  for (let end = 1; end <= shortest - start; end++) {
    if (texts[length - end] !== others[items.length - end]) break;
    claim(length - end, items.length - end);
  }
  const claimBy = (isOne: (from: number, to: number) => boolean) =>
    items.forEach((_, to) => {
      if (keys[to] !== undefined) return;
      const from = [...left].find((index) => isOne(index, to));
      if (from !== undefined) claim(from, to);
    });
  claimBy((from, to) => texts[from] === others[to]);
  claimBy((from, to) => {
    const name = nameOf(items[to]);
    return name !== undefined && nameOf(last.items[from]) === name;
  });
  claimBy(() => true);
  let { next } = last;
  return { items, keys: keys.map((key) => key ?? next++), next };
}

/**
 * A key for each row of a list whose rows have no name of their own, so that what is open in one
 * stays with it when others come, go or move. Where nothing is ever changed it is its position.
 * Another list in the same place, such as that of another environment, says so by its `name`.
 */
export function useRowKeys(items: unknown[], name?: string): number[] {
  const isEditorial = useEditorial();
  const [last, setLast] = React.useState(() => ({ name, rows: startRows(items) }));
  if (!isEditorial) return items.map((_, index) => index);
  const rows = last.name === name ? followRows(last.rows, items) : startRows(items, last.rows.next);
  if (rows !== last.rows) setLast({ name, rows });
  return rows.keys;
}
