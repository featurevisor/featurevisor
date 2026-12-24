import * as React from "react";
import {
  ArrowRight,
  ArrowUpDown,
  ArrowUpRight,
  BookOpen,
  Braces,
  CalendarClock,
  Check,
  ChevronsDownUp,
  ChevronsUpDown,
  Crosshair,
  Maximize2,
  Minus,
  Plus,
  ChevronDown,
  ChevronRight,
  Clock,
  Flag,
  FlaskConical,
  CodeXml,
  Copy,
  History,
  Info,
  Keyboard,
  Layers,
  LayoutDashboard,
  Link,
  ListTree,
  Menu,
  Monitor,
  Moon,
  PanelLeft,
  Search,
  SquareTerminal,
  Sun,
  Target,
  TriangleAlert,
  UserRound,
  UsersRound,
  Variable,
  X,
  type LucideIcon,
} from "lucide-react";

import type { CatalogEntityType } from "../types";

/** What a page or a row is about: each kind of definition, and the pages beside them */
export type Kind = CatalogEntityType | "overview" | "deadlines" | "query" | "history";

const KIND_ICONS: Record<Kind, LucideIcon> = {
  overview: LayoutDashboard,
  feature: Flag,
  variable: Variable,
  // A fact about whoever asks, and a group of them
  attribute: UserRound,
  segment: UsersRound,
  target: Target,
  schema: Braces,
  test: FlaskConical,
  deadlines: CalendarClock,
  query: SquareTerminal,
  history: History,
};

const ICONS = {
  arrowRight: ArrowRight,
  book: BookOpen,
  check: Check,
  chevronDown: ChevronDown,
  chevronRight: ChevronRight,
  clock: Clock,
  close: X,
  centre: Crosshair,
  code: CodeXml,
  copy: Copy,
  expand: Maximize2,
  external: ArrowUpRight,
  fold: ChevronsDownUp,
  info: Info,
  keyboard: Keyboard,
  link: Link,
  menu: Menu,
  minus: Minus,
  monitor: Monitor,
  moon: Moon,
  search: Search,
  set: Layers,
  sidebar: PanelLeft,
  sort: ArrowUpDown,
  sun: Sun,
  plus: Plus,
  tree: ListTree,
  unfold: ChevronsUpDown,
  warning: TriangleAlert,
} satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof ICONS;

/**
 * Every icon is drawn in the colour of the text beside it, at the text's own size and weight.
 * It tells kinds apart by shape, and leaves colour to what is chosen and to status.
 */
function draw(Drawn: LucideIcon, className = "h-4 w-4") {
  return <Drawn aria-hidden="true" strokeWidth={1.75} className={`shrink-0 ${className}`} />;
}

export function KindIcon(props: { kind: Kind; className?: string }) {
  return draw(KIND_ICONS[props.kind], props.className);
}

export function Icon(props: { name: IconName; className?: string }) {
  return draw(ICONS[props.name], props.className);
}
