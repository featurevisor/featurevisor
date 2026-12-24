import * as React from "react";
import { createPortal } from "react-dom";
import { NavLink, Link, useLocation, useMatch, useResolvedPath } from "react-router-dom";

import { JsonText } from "./json";
import { Icon, KindIcon, type Kind } from "./icons";

export type Tone = "neutral" | "info" | "success" | "warning" | "danger";

/**
 * One palette for every badge: a wash of the hue with text in the same hue, which stays readable
 * (AA) in both themes. There is no outline, so a badge reads as one quiet shape.
 */
export const toneClasses: Record<Tone, string> = {
  neutral: "bg-raised text-muted",
  info: "bg-sky-50 text-sky-800",
  success: "bg-emerald-50 text-emerald-800",
  warning: "bg-amber-50 text-amber-800",
  danger: "bg-rose-50 text-rose-800",
};

type BadgeTone = Tone | "primary" | "default";

function resolveTone(tone?: BadgeTone): Tone {
  if (!tone || tone === "default") return "neutral";
  if (tone === "primary") return "info";

  return tone;
}

export function Badge(props: { children: React.ReactNode; tone?: BadgeTone; title?: string }) {
  return (
    <span
      title={props.title}
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-xs font-medium leading-4 ${toneClasses[resolveTone(props.tone)]}`}
    >
      {props.children}
    </span>
  );
}

const CHIP_SHAPE = "inline-flex max-w-full items-center rounded px-1.5 py-0.5 text-xs leading-5";

/** A short value that is not a link, such as a tag or an attribute's type */
export const CHIP_CLASS = `${CHIP_SHAPE} bg-raised font-mono text-text`;

/** The same for a key that opens its definition */
export const CHIP_LINK_CLASS = `${CHIP_CLASS} outline-none transition-colors hover:bg-accent-surface hover:text-primary focus-visible:ring-2 focus-visible:ring-accent`;

/** Small label naming what kind of thing follows it, such as "segment". */
export function TypeLabel(props: { children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center text-xs leading-4 text-faint">{props.children}</span>
  );
}

/** A linked reference to another entity, by its key as the definition writes it */
export function EntityChip(props: {
  to: string;
  label?: React.ReactNode;
  /** Its kind's icon, where the kinds of the chips around it differ */
  kind?: Kind;
  children: React.ReactNode;
  title?: string;
}) {
  return (
    <Link to={props.to} title={props.title} className={`${CHIP_LINK_CLASS} gap-1.5`}>
      {props.kind && <KindIcon kind={props.kind} className="h-3.5 w-3.5 text-faint" />}
      {props.label && (
        <span className="shrink-0 font-sans text-faint first-letter:lowercase">{props.label}</span>
      )}
      <span className="min-w-0 [overflow-wrap:anywhere]">{props.children}</span>
    </Link>
  );
}

/** Instant hover and focus tooltip, rendered in a portal so overflow never clips it. */
export function HoverTooltip(props: {
  label: string;
  children: React.ReactNode;
  className?: string;
  /** For a label that names a picture, such as a status dot */
  role?: "img";
  /**
   * Centred over what it describes, or starting at its left edge, for a small mark near the
   * start of a row whose label should read across the row rather than spill to its left
   */
  align?: "center" | "start";
}) {
  const ref = React.useRef<HTMLSpanElement | null>(null);
  const [tooltipPosition, setTooltipPosition] = React.useState<{
    left: number;
    top: number;
  } | null>(null);

  function showTooltip() {
    const rect = ref.current?.getBoundingClientRect();

    if (!rect) {
      return;
    }

    setTooltipPosition({
      left: props.align === "start" ? rect.left - 8 : rect.left + rect.width / 2,
      top: rect.top,
    });
  }

  function hideTooltip() {
    setTooltipPosition(null);
  }

  return (
    <span
      ref={ref}
      className={`relative inline-flex ${props.className || ""}`}
      role={props.role}
      aria-label={props.label}
      onMouseEnter={showTooltip}
      onMouseLeave={hideTooltip}
      onFocus={showTooltip}
      onBlur={hideTooltip}
    >
      {props.children}
      {tooltipPosition &&
        createPortal(
          <span
            className={`pointer-events-none fixed z-50 -translate-y-full whitespace-nowrap rounded-md bg-slate-900 px-2 py-1 text-xs font-medium text-white shadow-pop dark:bg-slate-200 ${props.align === "start" ? "" : "-translate-x-1/2"}`}
            style={{
              left: tooltipPosition.left,
              top: tooltipPosition.top - 8,
            }}
          >
            {props.label}
          </span>,
          document.body,
        )}
    </span>
  );
}

function SkeletonBar(props: { className?: string }) {
  return (
    <div
      className={`animate-pulse rounded bg-raised motion-reduce:animate-none ${props.className || ""}`}
    />
  );
}

/** Rows as a list has them: a key, what it is for, and two short facts at the end */
function SkeletonRows(props: { count: number; className?: string }) {
  return (
    <>
      {Array.from({ length: props.count }, (_, index) => (
        <div
          key={index}
          className={`flex h-[2.5625rem] items-center gap-6 border-b border-border/60 ${props.className || ""}`}
        >
          <SkeletonBar className={`h-3 ${["w-40", "w-28", "w-48", "w-36"][index % 4]}`} />
          <SkeletonBar className="hidden h-3 w-1/4 @3xl:block" />
          <SkeletonBar className="ml-auto h-3 w-20" />
          <SkeletonBar className="h-3 w-10" />
        </div>
      ))}
    </>
  );
}

/**
 * Placeholder shaped like the page that is loading, so nothing jumps when it arrives. It waits a
 * moment before it shows, since most pages are there before a reader would notice one missing.
 */
export function PageSkeleton(props: {
  label: string;
  variant: "detail" | "list" | "overview" | "timeline";
}) {
  const heading = (
    <div className="page-x pb-5 pt-7">
      <SkeletonBar className="my-1.5 h-5 w-44" />
      {props.variant !== "list" && <SkeletonBar className="mt-4 h-3 w-80 max-w-full" />}
    </div>
  );

  return (
    <div role="status" aria-live="polite" aria-busy="true" className="appear-late @container">
      <span className="sr-only">{props.label}</span>
      {props.variant === "timeline" ? (
        <div className="space-y-5 py-2">
          {Array.from({ length: 6 }, (_, index) => (
            <div key={index} className="flex items-center gap-4">
              <SkeletonBar className="h-3 w-12" />
              <SkeletonBar className={`h-3 ${index % 2 ? "w-1/3" : "w-1/2"}`} />
            </div>
          ))}
        </div>
      ) : props.variant === "list" ? (
        <>
          {heading}
          <div className="page-x flex items-center gap-4 pb-8">
            <SkeletonBar className="h-8 w-72" />
            <SkeletonBar className="h-3 w-14" />
            <SkeletonBar className="h-3 w-14" />
          </div>
          <SkeletonRows count={12} className="page-x" />
        </>
      ) : props.variant === "detail" ? (
        <>
          {heading}
          <div className="page-x flex h-10 items-center gap-6 border-b border-border">
            {["w-16", "w-20", "w-16", "w-12"].map((width, index) => (
              <SkeletonBar key={index} className={`h-3 ${width}`} />
            ))}
          </div>
          <div className="page-x grid gap-10 py-6 @4xl:grid-cols-[minmax(0,1fr)_21rem]">
            <SkeletonBar className="h-44 rounded-lg" />
            <div className="space-y-5 py-1">
              {["w-3/4", "w-1/2", "w-2/3", "w-3/5"].map((width) => (
                <SkeletonBar key={width} className={`h-3 ${width}`} />
              ))}
            </div>
          </div>
        </>
      ) : (
        <>
          {heading}
          <div className="page-x space-y-10 py-6">
            <SkeletonBar className="h-56 rounded-lg" />
            <div className="grid gap-8 @4xl:grid-cols-2">
              <SkeletonBar className="h-64 rounded-lg" />
              <SkeletonBar className="h-64 rounded-lg" />
            </div>
          </div>
        </>
      )}
    </div>
  );
}

export function Button(props: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const { className = "", ...rest } = props;

  return <button className={`${BUTTON_CLASS} ${className}`} {...rest} />;
}

export function CodeBlock(props: { value: unknown }) {
  return (
    <pre className="well max-w-full whitespace-pre-wrap p-4 text-xs leading-5 text-text [overflow-wrap:anywhere]">
      <code>
        {typeof props.value === "string" ? props.value : <JsonText value={props.value} />}
      </code>
    </pre>
  );
}

// The Markdown renderer is the largest dependency; load it only when a page has Markdown.
const ReactMarkdown = React.lazy(() => import("react-markdown"));

function toMarkdownString(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }

  if (typeof value === "string") {
    return value;
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }

  if (Array.isArray(value)) {
    const lines = value
      .map((item) => toMarkdownString(item))
      .filter((item): item is string => Boolean(item?.trim()));

    return lines.length > 0 ? lines.join("\n") : undefined;
  }

  return undefined;
}

/** Authored Markdown. The quiet variant suits one line notes under a heading or row. */
export function MarkdownContent(props: { value?: unknown; quiet?: boolean }) {
  const markdown = toMarkdownString(props.value);

  if (!markdown?.trim()) {
    return <span className="text-muted">n/a</span>;
  }

  return (
    <div
      className={
        props.quiet
          ? "prose prose-sm prose-slate max-w-none text-xs dark:prose-invert prose-p:my-0 prose-p:text-xs prose-p:leading-5 prose-p:text-muted"
          : "prose prose-sm prose-slate max-w-[75ch] text-text dark:prose-invert"
      }
    >
      <React.Suspense fallback={<p className="whitespace-pre-wrap">{markdown}</p>}>
        <ReactMarkdown>{markdown}</ReactMarkdown>
      </React.Suspense>
    </div>
  );
}

/**
 * A description short enough to follow a definition's name in its header: one line of plain
 * writing. A longer one, or one with Markdown in it, is a section of the page instead.
 */
export function getLead(description: unknown): string | undefined {
  if (typeof description !== "string") return undefined;
  const text = description.trim();
  return text && text.length <= 200 && !/[\n`*_[\]<>#|]|https?:/.test(text) ? text : undefined;
}

/** A description's first line without its Markdown, for a row or a table with one line to give it */
export function getPlainLine(description: unknown): string | undefined {
  if (typeof description !== "string") return undefined;
  const line = description.trim().split("\n", 1)[0];
  return (
    line
      .replace(/^(?:#+|[-*>])\s+/, "")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/(`+|\*\*|__)(.+?)\1/g, "$2") || undefined
  );
}

export function DescriptionField(props: { value?: unknown; showTopDivider?: boolean }) {
  const showTopDivider = props.showTopDivider !== false;

  return (
    <div className={showTopDivider ? "border-t border-border pt-6" : undefined}>
      <h2 className="section-title">Description</h2>
      <div className="mt-2 min-w-0 text-sm [overflow-wrap:anywhere]">
        <MarkdownContent value={props.value} />
      </div>
    </div>
  );
}

export function LabelValueBadge(props: {
  label: React.ReactNode;
  value: React.ReactNode;
  to?: string;
  compact?: boolean;
}) {
  const valueContent = props.to ? (
    <Link to={props.to} className="font-mono text-primary hover:underline">
      {props.value}
    </Link>
  ) : (
    <span className="font-medium text-text">{props.value}</span>
  );

  if (props.compact) {
    return (
      <span className="inline-flex h-5 shrink-0 items-center gap-1 text-xs leading-none">
        <span className="text-faint">{props.label}</span>
        <span className="text-muted">{valueContent}</span>
      </span>
    );
  }

  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 rounded bg-raised px-1.5 py-0.5 text-xs leading-5">
      <span className="text-faint">{props.label}</span>
      {valueContent}
    </span>
  );
}

export function OverviewChip(props: { children: React.ReactNode; className?: string }) {
  return <span className={`${CHIP_CLASS} ${props.className || ""}`}>{props.children}</span>;
}

export function OverviewChipLink(props: { to: string; title?: string; children: React.ReactNode }) {
  return (
    <Link
      to={props.to}
      title={props.title}
      className={`${CHIP_LINK_CLASS} [overflow-wrap:anywhere]`}
    >
      {props.children}
    </Link>
  );
}

/** A label and its value side by side, in a panel that says how wide it is */
export const FACT_ROW_CLASS =
  "grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 @lg:grid-cols-[8rem_minmax(0,1fr)]";

/** Facts as labelled rows, and an optional footer below a rule, alone when no row shows */
export function OverviewMetaPanel(props: {
  children?: React.ReactNode;
  footer?: React.ReactNode;
  footerLabel?: string;
}) {
  return (
    <div className="@container">
      <dl className="peer space-y-2 empty:hidden">{props.children}</dl>
      {props.footer && (
        <div
          role="group"
          aria-label={props.footerLabel}
          className="mt-3.5 border-t border-border pt-3.5 peer-empty:mt-0 peer-empty:border-t-0 peer-empty:pt-0"
        >
          {props.footer}
        </div>
      )}
    </div>
  );
}

export function OverviewMetaRow(props: { label: string; children?: React.ReactNode }) {
  if (!props.children) {
    return null;
  }

  return (
    <div className={FACT_ROW_CLASS}>
      <dt className="caption leading-6">{props.label}</dt>
      <dd className="flex min-h-6 min-w-0 flex-wrap items-center gap-1 text-[13px]">
        {props.children}
      </dd>
    </div>
  );
}

export function OverviewSection(props: {
  title: string;
  /** How many things it lists, beside the title */
  count?: number;
  /** On the heading's right, such as a link to the page that has it all */
  action?: React.ReactNode;
  children?: React.ReactNode;
}) {
  if (!props.children) {
    return null;
  }

  return (
    <section>
      <div className="mb-3 flex items-baseline justify-between gap-4">
        <h2 className="section-title">
          {props.title}
          {props.count !== undefined && (
            <span className="ml-2 font-sans text-[13px] font-normal tabular-nums text-faint">
              {props.count}
            </span>
          )}
        </h2>
        {props.action}
      </div>
      {props.children}
    </section>
  );
}

/** Nothing to show, said plainly: what is missing, what it would be, and what to do next */
export function EmptyState(props: {
  title: React.ReactNode;
  description?: React.ReactNode;
  /** What is missing, as its icon, where the page is about nothing else */
  kind?: Kind;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center px-6 py-16 text-center">
      {props.kind && <KindIcon kind={props.kind} className="mb-4 h-6 w-6 text-faint" />}
      <p className="section-title max-w-lg [overflow-wrap:anywhere]">{props.title}</p>
      {props.description && (
        <p className="mt-1.5 max-w-md text-[13px] leading-5 text-muted [overflow-wrap:anywhere] [text-wrap:balance]">
          {props.description}
        </p>
      )}
      {props.action && (
        <div className="mt-5 flex flex-wrap justify-center gap-2">{props.action}</div>
      )}
    </div>
  );
}

const CONTROL_CLASS =
  "inline-flex cursor-pointer items-center rounded-md font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent disabled:pointer-events-none disabled:opacity-50";

/** A button, or a link that acts as one */
export const BUTTON_CLASS = `${CONTROL_CLASS} h-8 gap-2 whitespace-nowrap border border-border bg-elevated px-3 text-[13px] text-text hover:border-edge hover:bg-raised`;

/** One of several choices, such as an environment or a filter. The chosen one takes the accent. */
export function pillClass(active: boolean) {
  return `${CONTROL_CLASS} h-8 gap-1.5 border px-2.5 text-[13px] ${
    active
      ? "border-transparent bg-accent-surface text-primary"
      : "border-border bg-elevated text-muted hover:border-edge hover:text-text"
  }`;
}

/** What a dialog floats over: the page, dimmed. Search and the shortcuts open in the same place. */
export const OVERLAY_CLASS =
  "fade-in fixed inset-0 z-50 flex items-start justify-center overscroll-contain bg-slate-950/40 px-4 pt-[12vh] dark:bg-black/60";

export const DIALOG_CLASS = "pop-in w-full overflow-hidden rounded-xl bg-elevated shadow-pop";

/** A key of the keyboard */
export function Key(props: { children: React.ReactNode }) {
  return (
    <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded border border-border bg-raised px-1 font-sans text-[11px] leading-none text-muted">
      {props.children}
    </kbd>
  );
}

/** One segment of a small two or three way switch, whose track is `SEGMENTS_CLASS` */
export function segmentClass(active: boolean) {
  return `${CONTROL_CLASS} h-6 gap-1.5 !rounded px-2 text-xs ${
    active ? "bg-elevated text-text shadow-soft dark:bg-slate-200" : "text-muted hover:text-text"
  }`;
}
export const SEGMENTS_CLASS = "inline-flex shrink-0 rounded-md bg-raised p-0.5";

/** How much of the whole, always beside its number. Sky, since a rollout is an amount and no status. */
export function Meter(props: { value: number; colorClass?: string; className?: string }) {
  const value = Math.max(0, Math.min(100, props.value));

  return (
    <span
      aria-hidden="true"
      className={`block h-1.5 overflow-hidden rounded-sm bg-slate-200 ${props.className || ""}`}
    >
      <span
        className={`block h-full ${props.colorClass || "bg-accent"}`}
        style={{ width: `${value}%` }}
      />
    </span>
  );
}

/** Something to know before reading on, such as a deprecation or where the rules come from */
export function Notice(props: {
  tone?: "warning" | "danger" | "info";
  title?: React.ReactNode;
  role?: "status";
  className?: string;
  children?: React.ReactNode;
}) {
  const tone = props.tone || "warning";
  const tones = {
    warning: "border-amber-200 bg-amber-50 [&>svg]:text-warning",
    danger: "border-rose-200 bg-rose-50 [&>svg]:text-danger",
    info: "border-border bg-elevated [&>svg]:text-faint",
  };

  return (
    <div
      role={props.role}
      className={`flex gap-3 rounded-lg border px-4 py-3 text-[13px] leading-5 text-text ${tones[tone]} ${props.className || ""}`}
    >
      <Icon name={tone === "info" ? "info" : "warning"} className="mt-0.5 h-4 w-4" />
      <div className="min-w-0 flex-1">
        {props.title && <p className="font-medium">{props.title}</p>}
        {props.children && (
          <div className={`text-muted ${props.title ? "mt-0.5" : ""}`}>{props.children}</div>
        )}
      </div>
    </div>
  );
}

/** The search field of a list */
export function SearchField(
  props: Omit<React.InputHTMLAttributes<HTMLInputElement>, "size"> & { size?: "sm" | "md" },
) {
  const { className = "", size = "md", ...input } = props;
  return (
    <label
      className={`flex items-center gap-2 rounded-md border border-border bg-elevated text-[13px] text-faint transition-colors focus-within:border-accent focus-within:ring-1 focus-within:ring-accent hover:border-edge ${size === "sm" ? "h-7 px-2" : "h-8 px-2.5"} ${className}`}
    >
      <Icon name="search" className="h-3.5 w-3.5" />
      <input
        {...input}
        className="h-full min-w-0 flex-1 bg-transparent text-text outline-none placeholder:text-faint max-sm:text-base [&::-webkit-search-cancel-button]:appearance-none"
      />
    </label>
  );
}

/** How many a section holds, beside its title */
export function CountBadge(props: { children: React.ReactNode }) {
  return (
    <span className="font-sans text-[13px] font-normal tabular-nums text-faint">
      {props.children}
    </span>
  );
}

/** Opens a page: its name, what it is, and what to do with it */
export function PageHeader(props: {
  title: React.ReactNode;
  /** How many it lists, beside its name */
  count?: React.ReactNode;
  titleAction?: React.ReactNode;
  /** What it is for, in the words of its definition */
  lead?: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <div className="page-x flex flex-wrap items-start justify-between gap-4 pb-5 pt-7 md:flex-nowrap">
      <div className="min-w-0 max-w-full grow md:flex-1">
        <div className="group flex min-w-0 items-center gap-2">
          <h1 className="page-title min-w-0 [overflow-wrap:anywhere]">{props.title}</h1>
          {props.count !== undefined && (
            <span className="mt-1.5 text-[15px] tabular-nums leading-6 text-faint">
              {props.count}
            </span>
          )}
          {props.titleAction ? <div className="shrink-0">{props.titleAction}</div> : null}
        </div>
        {props.lead && (
          <p className="mt-1 max-w-[75ch] text-[15px] leading-6 text-text [overflow-wrap:anywhere] [text-wrap:pretty]">
            {props.lead}
          </p>
        )}
        {props.description && (
          <div
            className={`min-w-0 text-[13px] leading-5 text-muted [overflow-wrap:anywhere] ${props.lead ? "mt-2" : "mt-1"}`}
          >
            {props.description}
          </div>
        )}
      </div>
      {/* On a phone they wrap rather than run off the page */}
      {props.actions ? <div className="max-w-full md:shrink-0">{props.actions}</div> : null}
    </div>
  );
}

/** Arrow keys, Home and End move focus between the links of a horizontal section bar. */
function moveFocusBetweenLinks(event: React.KeyboardEvent<HTMLElement>) {
  const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];

  if (!keys.includes(event.key)) return;

  const links = Array.from(event.currentTarget.querySelectorAll<HTMLAnchorElement>("a[href]"));
  const current = links.indexOf(document.activeElement as HTMLAnchorElement);

  if (current === -1) return;

  event.preventDefault();
  const next =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? links.length - 1
        : (current + (event.key === "ArrowRight" ? 1 : -1) + links.length) % links.length;
  links[next].focus();
  links[next].scrollIntoView?.({ block: "nearest", inline: "nearest" });
}

const TAB_CLASS =
  "relative inline-flex h-10 shrink-0 items-center whitespace-nowrap text-[13px] font-medium outline-none transition-colors after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 focus-visible:text-text focus-visible:after:bg-slate-400";

function TabItem(props: { to: string; label: string; count?: number; search?: string }) {
  const resolved = useResolvedPath(props.to);
  const isActive = Boolean(useMatch({ path: resolved.pathname, end: props.to === "." }));
  const empty = props.count === 0;

  // Empty tabs are not links, unless already open through a direct URL.
  if (empty && !isActive) {
    return (
      <span
        aria-disabled="true"
        title="Nothing to show"
        className={`${TAB_CLASS} cursor-default text-slate-400`}
      >
        {props.label}
        <span className="sr-only"> (none)</span>
      </span>
    );
  }

  return (
    <NavLink
      to={{ pathname: props.to, search: props.search }}
      end={props.to === "."}
      className={[
        TAB_CLASS,
        isActive ? "text-text after:bg-accent" : "text-muted hover:text-text",
      ].join(" ")}
    >
      {props.label}
      {!empty && props.count !== undefined && (
        <span className="ml-1.5 text-xs font-normal tabular-nums text-faint">{props.count}</span>
      )}
    </NavLink>
  );
}

/**
 * Fade the edge of a sideways scroller that hides more content, so a clipped item reads as
 * "more this way" rather than as the end of the list.
 */
function useScrollFade(ref: React.RefObject<HTMLElement | null>) {
  const [overflow, setOverflow] = React.useState({ before: false, after: false });

  React.useEffect(() => {
    const scroller = ref.current;
    if (!scroller) return;
    const measure = () =>
      setOverflow({
        before: scroller.scrollLeft > 1,
        after: scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 1,
      });
    measure();
    scroller.addEventListener("scroll", measure, { passive: true });
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(scroller);
    return () => {
      scroller.removeEventListener("scroll", measure);
      observer?.disconnect();
    };
  }, [ref]);

  if (!overflow.before && !overflow.after) return undefined;
  const edge = (hidden: boolean) => (hidden ? "transparent" : "black");
  const mask = `linear-gradient(to right, ${edge(overflow.before)}, black 24px, black calc(100% - 24px), ${edge(overflow.after)})`;
  return { maskImage: mask, WebkitMaskImage: mask };
}

export function Tabs(props: {
  /** A count of 0 disables the tab, as there is nothing to show. Others say theirs. */
  items: { to: string; label: string; count?: number }[];
  /** What every tab's address carries, such as the environment a definition is shown as in */
  search?: string;
  children?: React.ReactNode;
}) {
  // Without children the wrapper is skipped, so the tab bar can stick within the page below it.
  const Wrapper = props.children ? "div" : React.Fragment;
  const scrollerRef = React.useRef<HTMLDivElement | null>(null);
  const location = useLocation();
  // On narrow screens tabs scroll sideways. Keep the active tab in view after navigating.
  const fade = useScrollFade(scrollerRef);

  React.useEffect(() => {
    scrollerRef.current
      ?.querySelector('[aria-current="page"]')
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [location.pathname]);

  return (
    <Wrapper>
      <nav
        aria-label="Sections"
        onKeyDown={moveFocusBetweenLinks}
        className="page-x sticky top-13 z-20 border-b border-border bg-surface"
      >
        <div
          ref={scrollerRef}
          className="-mb-px flex gap-5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          style={fade}
        >
          {props.items.map((item) => (
            <TabItem key={item.to} {...item} search={props.search} />
          ))}
        </div>
      </nav>
      {props.children ? <div className="page-x py-6">{props.children}</div> : null}
    </Wrapper>
  );
}

/**
 * Where a long key may wrap: after a dot, dash, underscore or slash, and before a capital that
 * starts a word, so `expressCheckoutForReturningCustomers` breaks between its words rather than
 * inside one. Anywhere else stays a last resort.
 */
const KEY_BREAKS = /([./_-])|([a-z0-9])(?=[A-Z])/g;

/** A key's parts between its break points, without lookbehind, which older Safari cannot parse */
function keyParts(key: string): string[] {
  return key.replace(KEY_BREAKS, "$1$2\u0000").split("\u0000").filter(Boolean);
}

export function EntityKey(props: { value: string; className?: string }) {
  return (
    <span
      translate="no"
      className={["inline leading-snug [overflow-wrap:anywhere]", props.className || ""].join(" ")}
    >
      {keyParts(props.value).flatMap((part, index) =>
        index === 0 ? [part] : [<wbr key={index} />, part],
      )}
    </span>
  );
}
