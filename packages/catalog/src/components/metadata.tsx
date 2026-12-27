import * as React from "react";

import { entityTypeToPath, getBasePath, getEntityRoute } from "../entityTypes";
import { formatDate, formatDateTime, formatFullTimestamp } from "../dates";
import {
  compareDeadlines,
  DEADLINE_FIELDS,
  getDaysUntilDeadline,
  getDeadlineClock,
  getDeadlines,
  getDeadlineLabel,
  getDeadlineStatus,
  getDeadlineTimestamp,
  getSafeUrl,
  type Deadline,
  type DeadlineClock,
  type DeadlineStatus,
  type ProjectDeadline,
} from "../metadata";
import type { CatalogEntityType } from "../types";
import { Editable } from "../editable";
import {
  Badge,
  EntityChip,
  EntityKey,
  MarkdownContent,
  OverviewChipLink,
  type Tone,
  FACT_ROW_CLASS,
} from "./ui";

/**
 * Owners, deadlines and the rest of a definition's metadata, as Overview, lists, the home page
 * and the Deadlines page show them. Values are always text, never HTML, and only http and https
 * URLs become links.
 */

export const DEADLINE_TONES: Record<DeadlineStatus, Tone> = {
  overdue: "danger",
  today: "warning",
  upcoming: "info",
  later: "neutral",
  done: "success",
};

function plural(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** "9 days", or "about 4 months" once days stop being useful */
export function formatDayDistance(days: number) {
  if (days <= 60) return plural(days, "day");
  if (days < 365 * 2) return `about ${plural(Math.round(days / 30.44), "month")}`;
  return `about ${plural(Math.round(days / 365.25), "year")}`;
}

export interface DeadlineView {
  status?: DeadlineStatus;
  days?: number;
  tone: Tone;
  /** For a badge on a list row, such as "due in 12 days" */
  short: string;
  /** For the deadline itself, such as "Overdue by 9 days" */
  long: string;
}

/**
 * How a deadline stands, in words and a tone. An archived definition needs nothing more, so its
 * open deadlines read only as not done, never as overdue, as lint and the home page treat them.
 */
export function describeDeadline(
  deadline: Deadline,
  clock: DeadlineClock,
  archived = false,
): DeadlineView {
  const status = getDeadlineStatus(deadline, clock);
  const days = getDaysUntilDeadline(deadline.by, clock);
  if (archived && status && status !== "done") {
    return { status, days, tone: "neutral", short: "not done", long: "Not done" };
  }
  const tone = status ? DEADLINE_TONES[status] : "neutral";
  if (status === "done") {
    const doneAt = typeof deadline.done === "string" ? getDeadlineTimestamp(deadline.done) : null;
    const late =
      doneAt !== null
        ? (getDaysUntilDeadline(deadline.by, getDeadlineClock(deadline.done as string)) ?? 0) * -1
        : 0;
    const long =
      doneAt !== null
        ? `Done on ${formatDate(deadline.done as string)}${late > 0 ? `, ${plural(late, "day")} after its deadline` : ""}`
        : "Done";
    return { status, days, tone, short: "done", long };
  }
  if (status === "overdue" && days !== undefined) {
    const long = days < 0 ? `Overdue by ${formatDayDistance(-days)}` : "Overdue since today";
    return { status, days, tone, short: "overdue", long };
  }
  if (status === "today") return { status, days, tone, short: "due today", long: "Due today" };
  if (days === 1) return { status, days, tone, short: "due tomorrow", long: "Due tomorrow" };
  if (days !== undefined && days > 0) {
    const distance = formatDayDistance(days);
    return { status, days, tone, short: `due in ${distance}`, long: `Due in ${distance}` };
  }
  return { status, days, tone, short: "no date", long: "Not a date Featurevisor can read" };
}

/** The status of one deadline on a list row, only while it needs attention */
export function DeadlineRowBadge(props: { deadline: Deadline; clock: DeadlineClock }) {
  const view = describeDeadline(props.deadline, props.clock);
  if (view.status !== "overdue" && view.status !== "today" && view.status !== "upcoming") {
    return null;
  }
  const title = `${getDeadlineLabel(props.deadline.type)}, due ${formatFullTimestamp(props.deadline.by)}`;
  const badge = (
    <Badge tone={view.tone} title={title}>
      {view.short}
    </Badge>
  );
  // An overdue deadline stays on phones, where the longer ones would squeeze the key
  return view.status === "overdue" ? badge : <span className="hidden sm:inline-flex">{badge}</span>;
}

export function getListRoute(type: CatalogEntityType, setKey: string | undefined, query: string) {
  return `${getBasePath(setKey)}/${entityTypeToPath[type]}?q=${encodeURIComponent(query)}`;
}

/** A qualifier with a value that can hold spaces */
export function qualifierToken(key: string, value: string) {
  return /\s/.test(value) ? `${key}:"${value}"` : `${key}:${value}`;
}

export function OwnerChips(props: { owners: string[]; type: CatalogEntityType; setKey?: string }) {
  return (
    <>
      {props.owners.map((owner) => (
        <OverviewChipLink
          key={owner}
          to={getListRoute(props.type, props.setKey, qualifierToken("owner", owner))}
          title={`Everything ${owner} owns`}
        >
          {owner}
        </OverviewChipLink>
      ))}
    </>
  );
}

/** A value a person wrote, as text, with http and https URLs as links */
function MetadataText(props: { value: string }) {
  const url = getSafeUrl(props.value);
  if (url) {
    return (
      <a
        href={url}
        target="_blank"
        rel="noreferrer noopener"
        className="text-primary underline-offset-2 [overflow-wrap:anywhere] hover:underline"
      >
        {props.value}
      </a>
    );
  }
  return <span className="text-text [overflow-wrap:anywhere]">{props.value}</span>;
}

function Literal(props: { value: unknown }) {
  return <code className="font-mono text-xs text-text">{JSON.stringify(props.value)}</code>;
}

const COLLAPSE_AFTER = 12;

function isScalar(value: unknown) {
  return value === null || ["string", "number", "boolean"].includes(typeof value);
}

function MetadataValue(props: { value: unknown; depth: number }) {
  const [open, setOpen] = React.useState(false);
  const { value } = props;

  if (typeof value === "string") {
    return (
      <span className="beside-caption">
        <MetadataText value={value} />
      </span>
    );
  }
  if (isScalar(value)) return <Literal value={value} />;

  if (Array.isArray(value)) {
    if (value.length === 0) return <span className="text-muted">none</span>;
    const shown = open ? value : value.slice(0, COLLAPSE_AFTER);
    const more = value.length - shown.length;
    if (value.every(isScalar)) {
      return (
        <span className="flex flex-wrap items-center gap-1.5">
          {shown.map((item, index) => (
            <span
              key={index}
              className="inline-flex items-center rounded bg-raised px-1.5 py-0.5 text-xs leading-5 text-text"
            >
              {typeof item === "string" ? <MetadataText value={item} /> : JSON.stringify(item)}
            </span>
          ))}
          {more > 0 && (
            <button
              type="button"
              onClick={() => setOpen(true)}
              className="text-xs text-primary hover:underline"
            >
              +{more} more
            </button>
          )}
        </span>
      );
    }
    return (
      <ol className="w-full space-y-2">
        {shown.map((item, index) => (
          <li key={index} className="flex gap-2">
            <span className="w-5 shrink-0 text-right font-mono text-2xs text-faint">
              {index + 1}
            </span>
            <div className="min-w-0 flex-1">
              <MetadataValue value={item} depth={props.depth + 1} />
            </div>
          </li>
        ))}
        {more > 0 && (
          <li>
            <button
              type="button"
              onClick={() => setOpen(true)}
              className="text-xs text-primary hover:underline"
            >
              +{more} more
            </button>
          </li>
        )}
      </ol>
    );
  }

  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return <span className="text-muted">empty</span>;
    return (
      <dl className="w-full space-y-2 border-l border-border pl-3">
        {entries.map(([key, item]) => (
          <MetadataRow key={key} name={key} value={item} depth={props.depth + 1} />
        ))}
      </dl>
    );
  }

  return <Literal value={value} />;
}

function MetadataRow(props: { name: string; value: unknown; depth: number }) {
  return (
    <div className={props.depth === 0 ? FACT_ROW_CLASS : "flex flex-wrap gap-x-3"}>
      <dt className="font-mono text-xs leading-6 text-faint [overflow-wrap:anywhere]">
        {props.name}
      </dt>
      <dd className="flex min-h-6 min-w-0 flex-wrap items-center gap-1 text-ui leading-5">
        {props.depth === 0 ? (
          <Editable kind="value" at={["metadata", props.name]} label={props.name}>
            <MetadataValue value={props.value} depth={0} />
          </Editable>
        ) : (
          <MetadataValue value={props.value} depth={props.depth} />
        )}
      </dd>
    </div>
  );
}

/** Every key a project wrote in metadata, apart from owner and deadlines */
export function getMetadataEntries(metadata: unknown): Array<[string, unknown]> {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return [];
  return Object.entries(metadata).filter(([key]) => key !== "owner" && key !== "deadlines");
}

/** Those keys as written, one row each */
export function MetadataFields(props: { entries: Array<[string, unknown]> }) {
  return (
    <dl className="space-y-1.5">
      {props.entries.map(([key, value]) => (
        <MetadataRow key={key} name={key} value={value} depth={0} />
      ))}
    </dl>
  );
}

export interface DeadlineEntry extends Deadline {
  /** Fields of the deadline's type, beyond by, done and description */
  fields: Array<[string, unknown]>;
}

/** Each deadline of one definition's metadata, with its type's own fields */
export function getDeadlineEntries(metadata: unknown): DeadlineEntry[] {
  const written = (metadata as { deadlines?: Record<string, Record<string, unknown>> } | undefined)
    ?.deadlines;
  return getDeadlines(metadata).map((deadline) => ({
    ...deadline,
    fields: Object.entries(written![deadline.type]).filter(
      ([field]) => !DEADLINE_FIELDS.includes(field),
    ),
  }));
}

/** One deadline: what, when and how it stands */
export function DeadlineItem(props: {
  deadline: DeadlineEntry | Deadline;
  clock: DeadlineClock;
  typeDescription?: string;
  /** Whether its definition is archived, so that nothing about it needs attention */
  archived?: boolean;
}) {
  const { deadline, clock } = props;
  const view = describeDeadline(deadline, clock, props.archived);
  const done = view.status === "done";
  const fields = "fields" in deadline ? deadline.fields : [];

  return (
    <div className="px-4 py-3">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <span className={`text-ui font-medium leading-6 ${done ? "text-muted" : "text-text"}`}>
          {getDeadlineLabel(deadline.type)}
        </span>
        <Badge tone={view.tone}>{view.long}</Badge>
      </div>
      <p className="text-xs leading-5 text-faint">
        <time
          dateTime={deadline.by}
          data-tip={formatFullTimestamp(deadline.by)}
          className="tabular-nums text-muted"
        >
          {done ? "Due " : ""}
          {formatDateTime(deadline.by)}
        </time>
        {props.typeDescription && <> · {props.typeDescription}</>}
      </p>
      {deadline.description && (
        <div className="mt-1.5 min-w-0 [overflow-wrap:anywhere]">
          <MarkdownContent value={deadline.description} quiet />
        </div>
      )}
      {fields.length > 0 && (
        <dl className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
          {fields.map(([field, value]) => (
            <div key={field} className="inline-flex items-baseline gap-1.5 text-xs leading-5">
              <dt className="font-mono text-faint">{field}</dt>
              <dd className="text-text">
                {typeof value === "string" ? <MetadataText value={value} /> : JSON.stringify(value)}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

/** A definition's deadlines, open ones first by date, then those done */
export function DeadlineList(props: {
  deadlines: DeadlineEntry[];
  clock: DeadlineClock;
  types?: Record<string, { description?: string }>;
  archived?: boolean;
}) {
  const sorted = props.deadlines
    .map((deadline) => ({ deadline, status: getDeadlineStatus(deadline, props.clock) }))
    .sort(compareDeadlines);

  return (
    <ul className="card divide-y divide-border overflow-hidden">
      {sorted.map(({ deadline }) => (
        <li key={deadline.type}>
          <Editable kind="deadline" at={["metadata", "deadlines", deadline.type]}>
            <DeadlineItem
              deadline={deadline}
              clock={props.clock}
              typeDescription={props.types?.[deadline.type]?.description}
              archived={props.archived}
            />
          </Editable>
        </li>
      ))}
    </ul>
  );
}

/** A deadline among those of the whole project: when it is, whose it is and how it stands */
function ProjectDeadlineRow(props: {
  item: ProjectDeadline;
  clock: DeadlineClock;
  setKey?: string;
}) {
  const { deadline, type, entity } = props.item;
  const view = describeDeadline(deadline, props.clock);
  const done = view.status === "done";
  const owners = (entity.owners || []).join(", ");

  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-0.5 px-4 py-3 text-ui leading-6 @3xl:grid-cols-[6.5rem_minmax(0,1fr)_auto]">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 @3xl:col-start-2 @3xl:row-start-1">
        <EntityChip to={getEntityRoute(type, entity.key, props.setKey)} kind={type}>
          <EntityKey value={entity.key} />
        </EntityChip>
        <span className={done ? "text-muted" : "text-text"}>{getDeadlineLabel(deadline.type)}</span>
        {owners && <span className="hidden pt-px text-xs text-faint @3xl:inline">{owners}</span>}
      </div>
      <span className="inline-flex h-6 items-center">
        <Badge tone={view.tone}>{view.long}</Badge>
      </span>
      <div className="col-span-2 text-xs leading-5 text-muted @3xl:col-span-1 @3xl:row-start-1 @3xl:text-ui @3xl:leading-6">
        <time
          dateTime={deadline.by}
          data-tip={formatFullTimestamp(deadline.by)}
          className="tabular-nums"
        >
          {formatDate(deadline.by)}
        </time>
        {owners && <span className="text-faint @3xl:hidden"> · {owners}</span>}
      </div>
      {deadline.description && (
        <div className="col-span-2 min-w-0 pt-0.5 leading-5 [overflow-wrap:anywhere] @3xl:col-start-2">
          <MarkdownContent value={deadline.description} quiet />
        </div>
      )}
    </li>
  );
}

export function ProjectDeadlineList(props: {
  items: ProjectDeadline[];
  clock: DeadlineClock;
  setKey?: string;
}) {
  return (
    <ul className="card @container divide-y divide-border overflow-hidden">
      {props.items.map((item) => (
        <ProjectDeadlineRow
          key={`${item.type}:${item.entity.key}:${item.deadline.type}`}
          item={item}
          clock={props.clock}
          setKey={props.setKey}
        />
      ))}
    </ul>
  );
}
