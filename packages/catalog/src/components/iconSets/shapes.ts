import type { CatalogEntityType } from "../../types";

/** What a page or a row is about: each kind of definition, and the pages beside them */
export type Kind = CatalogEntityType | "overview" | "rollouts" | "deadlines" | "query" | "history";

type Thing =
  | "book"
  | "info"
  | "keyboard"
  | "monitor"
  | "moon"
  | "rail"
  | "set"
  | "sidebar"
  | "sun"
  | "tree"
  | "warning";

type Action =
  | "arrowRight"
  | "centre"
  | "check"
  | "chevronDown"
  | "chevronRight"
  | "close"
  | "code"
  | "copy"
  | "expand"
  | "external"
  | "fold"
  | "link"
  | "menu"
  | "minus"
  | "plus"
  | "search"
  | "sort"
  | "unfold";

export type IconName = Thing | Action;

/** The lines of an icon, and the part of it that is lit */
export type Drawing = readonly [line: string, lit?: string];

/**
 * One weight of the Catalog's icons. Every weight draws the same things on the same grid of 16, so
 * that `icons.tsx` can use either.
 *
 * An icon is a whole, and the part of it that is lit, as in the logo and in a rollout. Things have
 * a lit part. Actions, such as closing or copying, are lines alone.
 */
export interface IconSet {
  kinds: Record<Kind, Drawing>;
  icons: Record<IconName, Drawing>;
  /** How heavy the lines are, at each size an icon is shown at */
  weight: string;
  /** The lit part at rest, where the reader is or what is chosen, and where there is nothing */
  rest: string;
  on: string;
  off: string;
}

/** A circle around x and y */
export const ring = (x: number, y: number, r: number) =>
  `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;

/** A box from its top left corner */
export const box = (x: number, y: number, width: number, height: number, r: number) =>
  `M${x + r} ${y}h${width - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${height - 2 * r}` +
  `a${r} ${r} 0 0 1 ${-r} ${r}h${2 * r - width}a${r} ${r} 0 0 1 ${-r} ${-r}` +
  `v${2 * r - height}a${r} ${r} 0 0 1 ${r} ${-r}z`;
