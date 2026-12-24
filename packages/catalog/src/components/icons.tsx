import * as React from "react";

import type { CatalogEntityType } from "../types";

/** What a page or a row is about: each kind of definition, and the pages beside them */
export type Kind = CatalogEntityType | "overview" | "deadlines" | "query" | "history";

const KIND_PATHS: Record<Kind, React.ReactNode> = {
  overview: (
    <>
      <rect x="3" y="3" width="6" height="7.5" rx="1.75" />
      <rect x="11.5" y="3" width="5.5" height="4.5" rx="1.75" />
      <rect x="3" y="13" width="6" height="4" rx="1.75" />
      <rect x="11.5" y="10" width="5.5" height="7" rx="1.75" />
    </>
  ),
  // A flag on its pole
  feature: (
    <path d="M4.75 17.25V3.25M4.75 4.5c1.75-1.1 3.5-1.1 5.25-.2s3.5.9 5.25-.2v7c-1.75 1.1-3.5 1.1-5.25.2s-3.5-.9-5.25.2" />
  ),
  // Two sliders
  variable: (
    <>
      <path d="M3 6.25h6.5M14 6.25h3M3 13.75h3M10.5 13.75H17" />
      <circle cx="11.75" cy="6.25" r="2.25" />
      <circle cx="8.25" cy="13.75" r="2.25" />
    </>
  ),
  // A person's card, since attributes describe who asks
  attribute: (
    <>
      <rect x="2.5" y="4.25" width="15" height="11.5" rx="2.5" />
      <circle cx="7" cy="8.75" r="1.5" />
      <path d="M4.75 12.75c.4-1.05 1.15-1.55 2.25-1.55s1.85.5 2.25 1.55M12 8.25h2.75M12 11.75h2.75" />
    </>
  ),
  // A slice of everyone
  segment: (
    <>
      <path d="M8.5 4a6.75 6.75 0 1 0 7.5 7.5H8.5V4Z" />
      <path d="M11.75 2.75a5.75 5.75 0 0 1 5.5 5.5h-5.5v-5.5Z" />
    </>
  ),
  target: (
    <>
      <circle cx="10" cy="10" r="7" />
      <circle cx="10" cy="10" r="3.5" />
      <circle cx="10" cy="10" r=".5" fill="currentColor" />
    </>
  ),
  // The braces of a shape
  schema: (
    <path d="M7.5 3.25h-.75A1.75 1.75 0 0 0 5 5v2.75C5 9 4.25 10 3 10c1.25 0 2 1 2 2.25V15c0 .97.78 1.75 1.75 1.75h.75M12.5 3.25h.75A1.75 1.75 0 0 1 15 5v2.75C15 9 15.75 10 17 10c-1.25 0-2 1-2 2.25V15c0 .97-.78 1.75-1.75 1.75h-.75" />
  ),
  // A flask, a third full
  test: (
    <path d="M7.75 3h4.5M8.75 3v4.75l-4.2 6.9A1.55 1.55 0 0 0 5.9 17h8.2a1.55 1.55 0 0 0 1.35-2.35l-4.2-6.9V3M6.6 12.5h6.8" />
  ),
  deadlines: (
    <>
      <rect x="3" y="4.25" width="14" height="12.75" rx="2.5" />
      <path d="M3 8.25h14M6.75 2.75v3M13.25 2.75v3M7 12.6l2.05 2 3.95-3.85" />
    </>
  ),
  query: (
    <>
      <rect x="2.5" y="3.75" width="15" height="12.5" rx="2.5" />
      <path d="m6 7.75 2.5 2.25L6 12.25M10.75 12.5H14" />
    </>
  ),
  history: (
    <>
      <path d="M3.4 11.25a6.75 6.75 0 1 0 1.35-5.4L3.25 7.5" />
      <path d="M3.25 3.75V7.5H7M10 6.5V10l2.5 1.5" />
    </>
  ),
};

/** The icon of a kind, in the colour of the text around it unless it is asked to take its hue */
export function KindIcon(props: { kind: Kind; className?: string; hue?: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`shrink-0 ${props.className || "h-5 w-5"}`}
      style={props.hue ? { color: `var(--mv-hue-${props.kind})` } : undefined}
    >
      {KIND_PATHS[props.kind]}
    </svg>
  );
}

/** A kind's icon on a tile tinted with its hue, which opens a page and names what it is about */
export function KindTile(props: { kind: Kind; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center ${props.className || "h-11 w-11 rounded-[14px]"}`}
      style={{
        color: `var(--mv-hue-${props.kind})`,
        background: `color-mix(in oklab, var(--mv-hue-${props.kind}) 15%, transparent)`,
      }}
    >
      <KindIcon kind={props.kind} className="h-1/2 w-1/2" />
    </span>
  );
}

const UI_PATHS = {
  search: (
    <>
      <circle cx="9" cy="9" r="5.5" />
      <path d="m13.25 13.25 3.5 3.5" />
    </>
  ),
  sidebar: (
    <>
      <rect x="2.75" y="4" width="14.5" height="12" rx="2.75" />
      <path d="M7.75 4v12M5.1 7.25h.4M5.1 9.75h.4" />
    </>
  ),
  menu: <path d="M3.5 6.5h13M3.5 13.5h13" />,
  close: <path d="m5.5 5.5 9 9M14.5 5.5l-9 9" />,
  sun: (
    <>
      <circle cx="10" cy="10" r="3.25" />
      <path d="M10 2.5v1.75M10 15.75v1.75M4.7 4.7l1.25 1.25M14.05 14.05l1.25 1.25M2.5 10h1.75M15.75 10h1.75M4.7 15.3l1.25-1.25M14.05 5.95l1.25-1.25" />
    </>
  ),
  moon: <path d="M16.5 11.6A6.9 6.9 0 1 1 8.4 3.5a5.5 5.5 0 0 0 8.1 8.1Z" />,
  monitor: (
    <>
      <rect x="2.75" y="3.75" width="14.5" height="10" rx="2" />
      <path d="M7 16.75h6M10 13.75v3" />
    </>
  ),
  book: (
    <path d="M10 5.75C8.6 4.6 6.6 4 3.75 4a.75.75 0 0 0-.75.75v9.5c0 .41.34.75.75.75 2.85 0 4.85.6 6.25 1.75 1.4-1.15 3.4-1.75 6.25-1.75a.75.75 0 0 0 .75-.75v-9.5a.75.75 0 0 0-.75-.75C13.4 4 11.4 4.6 10 5.75Zm0 0v11" />
  ),
  external: <path d="M7 5.5h7.5V13M14.25 5.75 5.5 14.5" />,
  chevronRight: <path d="m8 5.5 4.5 4.5L8 14.5" />,
  chevronDown: <path d="m5.5 8 4.5 4.5L14.5 8" />,
  arrowRight: <path d="M4 10h12M11.5 5.5 16 10l-4.5 4.5" />,
  warning: (
    <path d="M10 7.75v3M10 13.4v.1M8.6 3.8 2.9 13.9A1.6 1.6 0 0 0 4.3 16.3h11.4a1.6 1.6 0 0 0 1.4-2.4L11.4 3.8a1.6 1.6 0 0 0-2.8 0Z" />
  ),
  check: <path d="m4.5 10.5 3.75 3.75 7.25-8.5" />,
  clock: (
    <>
      <circle cx="10" cy="10" r="7" />
      <path d="M10 6v4l2.5 1.5" />
    </>
  ),
  sort: <path d="M6.5 4v12M3.5 13l3 3 3-3M13.5 16V4M10.5 7l3-3 3 3" />,
} satisfies Record<string, React.ReactNode>;

export type IconName = keyof typeof UI_PATHS;

export function Icon(props: { name: IconName; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`shrink-0 ${props.className || "h-5 w-5"}`}
    >
      {UI_PATHS[props.name]}
    </svg>
  );
}
