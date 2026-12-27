import type { CatalogEntityType } from "../types";
import type { Value } from "./values";

/** What is to be made, of nothing or of another one like it */
export interface Wanted {
  type: CatalogEntityType | "query";
  setKey?: string;
  /** What a test is for, such as `feature:checkout` */
  subject?: string;
  from?: { key: string; value: Value };
  /** What it is to be called, for one that was looked for and is not there */
  name?: string;
  /** What is there already, for a query that was typed before it is kept */
  value?: Value;
  /** Who is in a segment, where that was said before it had a name */
  conditions?: unknown;
  /** Goes on where it was missed once it is there, rather than on its own page */
  onCreated?: (key: string) => void;
}

let wanted: Wanted | undefined;
const listeners = new Set<() => void>();

export function openCreate(next: Wanted | undefined) {
  wanted = next;
  listeners.forEach((listener) => listener());
}

export const getWanted = () => wanted;

export function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Whether something can be called that, as long as nothing else is */
export const isKey = (name: string) => /^\w[\w./-]*$/.test(name);
