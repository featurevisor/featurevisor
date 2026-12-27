import * as React from "react";
import { useParams, useSearchParams } from "react-router-dom";

import { fetchHistoryPage } from "../api";
import { encodeRouteSegment, entityLabels, getEntityRoute } from "../entityTypes";
import {
  Button,
  EmptyState,
  EntityChip,
  EntityKey,
  PageHeader,
  PageSkeleton,
  SearchField,
} from "../components/ui";
import { ActivityChart, describePeriodRange } from "../components/activityChart";
import { SelectMenu } from "../components/menu";
import { useCatalog, useRevision } from "../context/CatalogContext";
import type { ActivityDay, CatalogEntityType, HistoryEntity, HistoryEntry } from "../types";
import { useDocumentTitle } from "../useDocumentTitle";
import { joinWords } from "../environmentSets";
import { formatFullTimestamp, formatMonth, formatTime, toDate } from "../dates";
import { Icon } from "../components/icons";

/** Definitions a commit names beside its subject before the rest wait behind a button */
const HISTORY_INLINE_ENTITY_LIMIT = 2;

const HISTORY_TYPE_ORDER = [
  "feature",
  "variable",
  "segment",
  "attribute",
  "target",
  "schema",
  "test",
  "scenario",
];

const rankType = (type: string) => {
  const index = HISTORY_TYPE_ORDER.indexOf(type);
  return index === -1 ? HISTORY_TYPE_ORDER.length : index;
};

const dayFormatters = {
  weekday: new Intl.DateTimeFormat(undefined, { weekday: "short" }),
  full: new Intl.DateTimeFormat(undefined, { dateStyle: "full" }),
};

const startOfDay = (date: Date) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/** A day under its month's heading: "Today", "Yesterday", or its number and weekday */
function describeDay(value: string) {
  const date = toDate(value);
  if (!date) return { label: value, full: value };
  // Rounded, as a day the clocks change on is not 24 hours long
  const age = Math.round((startOfDay(new Date()) - startOfDay(date)) / 86_400_000);
  return {
    label: age === 0 ? "Today" : age === 1 ? "Yesterday" : String(date.getDate()),
    weekday: age === 0 || age === 1 ? undefined : dayFormatters.weekday.format(date),
    full: dayFormatters.full.format(date),
  };
}

function getDayKey(value: string) {
  const date = toDate(value);
  return date ? `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}` : value;
}

function getHistoryEntityRoute(entity: HistoryEntity, setKey?: string) {
  const type: CatalogEntityType =
    entity.type === "scenario" ? "test" : (entity.type as CatalogEntityType);

  return getEntityRoute(type, entity.key, entity.set || setKey);
}

function getHistoryTypeLabel(type: string, count: number) {
  if (type === "scenario") return count === 1 ? "scenario" : "scenarios";

  const labels = entityLabels[type as CatalogEntityType];

  if (!labels) return type;

  return (count === 1 ? labels.singular : labels.plural).toLowerCase();
}

function groupHistoryEntities(entities: HistoryEntity[]) {
  const groups = new Map<string, HistoryEntity[]>();
  for (const entity of entities) {
    if (groups.has(entity.type)) groups.get(entity.type)!.push(entity);
    else groups.set(entity.type, [entity]);
  }
  return [...groups].sort(([left], [right]) => rankType(left) - rankType(right));
}

/** "3 features, 1 segment", for a commit in one line, or how many in all for one of many types */
export function summarizeHistoryEntities(entities: HistoryEntity[]) {
  const groups = groupHistoryEntities(entities);
  if (groups.length > 3) return `${entities.length} definitions`;
  return groups
    .map(([type, items]) => `${items.length} ${getHistoryTypeLabel(type, items.length)}`)
    .join(", ");
}

/** The sets a commit changed, for a history of them all */
export function getHistorySets(entities: HistoryEntity[]) {
  return [...new Set(entities.flatMap(({ set }) => (set ? [set] : [])))];
}

/**
 * The environments or the set a commit changed a definition in. A history of one set needs no
 * name for it, and a history of them all does.
 */
function getPlaces(entity: HistoryEntity, setKey?: string) {
  return entity.environments || (entity.set && !setKey ? [entity.set] : undefined);
}

/** Where a commit changed all of its definitions, when that is the same for each of them */
export function getSharedPlaces(entities: HistoryEntity[], setKey?: string) {
  const [first, ...rest] = entities.map((entity) => getPlaces(entity, setKey)?.join(", "));
  return first && rest.every((places) => places === first) ? first : undefined;
}

function HistoryEntityChip(props: {
  entity: HistoryEntity;
  setKey?: string;
  hidePlaces?: boolean;
}) {
  const { entity } = props;
  const places = getPlaces(entity, props.setKey);
  return (
    <EntityChip
      to={getHistoryEntityRoute(entity, props.setKey)}
      kind={entity.type === "scenario" ? "test" : (entity.type as CatalogEntityType)}
      title={`${getHistoryTypeLabel(entity.type, 1)} ${entity.key}${places ? `, in ${joinWords(places)}` : ""}`}
    >
      <EntityKey value={entity.key} />
      {places && !props.hidePlaces && (
        <span className="ml-1.5 font-sans text-faint">{places.join(", ")}</span>
      )}
    </EntityChip>
  );
}

/** Everything a commit changed, by type, for a commit that changed more than its row can name */
function HistoryEntities(props: {
  id: string;
  entities: HistoryEntity[];
  setKey?: string;
  hidePlaces?: boolean;
}) {
  return (
    <dl
      id={props.id}
      className="mb-2 mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 border-l border-edge pl-4"
    >
      {groupHistoryEntities(props.entities).map(([type, items]) => (
        <React.Fragment key={type}>
          <dt className="text-xs leading-6 text-faint">
            {items.length} {getHistoryTypeLabel(type, items.length)}
          </dt>
          <dd className="flex min-w-0 flex-wrap gap-1">
            {items.map((entity) => (
              <HistoryEntityChip
                key={`${entity.key}-${entity.set || ""}`}
                entity={entity}
                setKey={props.setKey}
                hidePlaces={props.hidePlaces}
              />
            ))}
          </dd>
        </React.Fragment>
      ))}
    </dl>
  );
}

function CommitSubject(props: { entry: HistoryEntry; commitUrl?: string }) {
  const { entry } = props;
  const subject = entry.subject || `Changes by ${entry.author}`;
  const title = `${entry.commit.slice(0, 7)} by ${entry.author}, ${formatFullTimestamp(entry.timestamp)}`;
  if (!props.commitUrl) {
    return (
      <span data-tip={title} className="text-text [overflow-wrap:anywhere]">
        {subject}
      </span>
    );
  }
  return (
    <a
      href={props.commitUrl.replace("{{hash}}", entry.commit)}
      target="_blank"
      rel="noreferrer"
      data-tip={`Open commit ${title}`}
      className="rounded text-text decoration-slate-400 underline-offset-2 outline-none [overflow-wrap:anywhere] hover:underline focus-visible:ring-2 focus-visible:ring-accent"
    >
      {subject}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

/**
 * A commit in a line: its day where it is the first of it, a point on the rail, what it says,
 * what it changed, and who made it when more than one person did.
 */
function CommitRow(props: {
  entry: HistoryEntry;
  day?: ReturnType<typeof describeDay>;
  first: boolean;
  last: boolean;
  setKey?: string;
  commitUrl?: string;
  showEntities: boolean;
  showAuthor: boolean;
  /** Where the commit changed what this is the history of, when not in every environment */
  environments?: string[];
  action?: React.ReactNode;
}) {
  const { entry, day } = props;
  const id = React.useId();
  const [open, setOpen] = React.useState(false);
  const entities = React.useMemo(
    () => [...entry.entities].sort((a, b) => rankType(a.type) - rankType(b.type)),
    [entry],
  );
  const inline = entities.slice(0, HISTORY_INLINE_ENTITY_LIMIT);
  const more = entities.length - inline.length;
  // Said once for the commit, rather than on each of its definitions
  const shared = getSharedPlaces(entities, props.setKey);

  return (
    <li className="group/row grid grid-cols-[4.25rem_0.5625rem_minmax(0,1fr)] gap-x-3 text-ui leading-6">
      <div className="pt-1 text-right">
        {day && (
          <span data-tip={day.full} className="whitespace-nowrap tabular-nums">
            <span className="sr-only">{day.full}</span>
            <span aria-hidden="true">
              {day.weekday && <span className="mr-1.5 text-xs text-faint">{day.weekday}</span>}
              <span className={day.weekday ? "text-text" : "text-xs text-text"}>{day.label}</span>
            </span>
          </span>
        )}
      </div>
      {/* Each row draws its own length of the rail, and the points sit on it */}
      <div aria-hidden="true" className="relative">
        <span
          className={`absolute left-1/2 w-px -translate-x-1/2 bg-border ${props.first ? "top-4" : "top-0"} ${props.last ? "h-4" : "bottom-0"} ${props.first && props.last ? "hidden" : ""}`}
        />
        <span
          className={`absolute left-1/2 top-4 h-[7px] w-[7px] -translate-x-1/2 -translate-y-1/2 rounded-full ring-4 ring-surface ${day ? "bg-accent" : "bg-slate-400"}`}
        />
      </div>
      <div className="min-w-0 pb-1.5 pt-1">
        <div className="grid min-w-0 gap-x-6 gap-y-1 @xl:grid-cols-[minmax(0,1fr)_auto] @4xl:flex @4xl:items-baseline">
          <div className="min-w-0 flex-1">
            <CommitSubject entry={entry} commitUrl={props.commitUrl} />
          </div>
          {props.showEntities && inline.length > 0 && (
            <div className="flex min-w-0 flex-wrap items-center gap-1 @xl:col-span-2 @4xl:max-w-[55%] @4xl:justify-end">
              {shared && (
                <span translate="no" className="mr-1.5 text-xs text-faint">
                  {shared}
                </span>
              )}
              {/* Opened, all of them are listed below, and these would only be there twice */}
              {!open &&
                inline.map((entity) => (
                  <HistoryEntityChip
                    key={`${entity.type}-${entity.key}-${entity.set || ""}`}
                    entity={entity}
                    setKey={props.setKey}
                    hidePlaces={Boolean(shared)}
                  />
                ))}
              {more > 0 && (
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={open ? id : undefined}
                  data-tip={`Changed ${summarizeHistoryEntities(entities)}`}
                  onClick={() => setOpen((current) => !current)}
                  className="inline-flex h-6 cursor-pointer items-center gap-0.5 rounded px-1.5 text-xs tabular-nums text-muted outline-none transition-colors hover:bg-raised hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
                >
                  {open ? "less" : `${more} more`}
                  <Icon
                    name="chevronDown"
                    className={`h-3.5 w-3.5 text-faint transition-transform ${open ? "rotate-180" : ""}`}
                  />
                </button>
              )}
            </div>
          )}
          <div className="flex shrink-0 gap-x-3 text-xs leading-6 text-faint @xl:col-start-2 @xl:row-start-1 @xl:justify-end">
            {props.environments && (
              <span translate="no" className="text-muted">
                {props.environments.join(", ")}
              </span>
            )}
            {props.showAuthor && (
              <span
                className="min-w-0 truncate text-muted @xl:w-28"
                data-tip={entry.author}
                data-tip-cut=""
              >
                {entry.author}
              </span>
            )}
            <time
              dateTime={entry.timestamp}
              data-tip={formatFullTimestamp(entry.timestamp)}
              className="tabular-nums @xl:min-w-10 @xl:text-right"
            >
              {formatTime(entry.timestamp)}
            </time>
            {props.action}
          </div>
        </div>
        {open && (
          <HistoryEntities
            id={id}
            entities={entities}
            setKey={props.setKey}
            hidePlaces={Boolean(shared)}
          />
        )}
      </div>
    </li>
  );
}

interface HistoryState {
  path: string;
  /** The export its entries are of */
  revision?: string;
  entries: HistoryEntry[];
  page: number;
  totalPages: number;
  activity?: ActivityDay[];
  error?: string;
}

/** A history read one page at a time, newest first */
export function useHistory(path: string) {
  const unread: HistoryState = { path, entries: [], page: 0, totalPages: 1 };
  const [state, setState] = React.useState<HistoryState>(unread);
  const revision = useRevision();
  const loading = React.useRef<string | undefined>(undefined);
  // What was read of this history, and stays until a newer Catalog's is read as far
  const read = state.path === path ? state : unread;
  const readTo = React.useRef(0);
  readTo.current = read.page;

  const load = React.useCallback(
    async (from: number, to: number) => {
      const request = `${path}#${from}-${to}#${revision}`;
      if (loading.current === request) return;
      loading.current = request;
      try {
        const pages = [await fetchHistoryPage(path, from)];
        const last = Math.min(to, pages[0].totalPages);
        const others = Array.from(
          { length: Math.max(0, last - from) },
          (_, index) => from + index + 1,
        );
        pages.push(...(await Promise.all(others.map((page) => fetchHistoryPage(path, page)))));
        if (loading.current !== request) return;
        const { page, totalPages } = pages[pages.length - 1];
        const entries = pages.flatMap((item) => item.entries);
        setState((current) => ({
          path,
          revision,
          entries: from === 1 ? entries : [...current.entries, ...entries],
          page,
          totalPages,
          activity: from === 1 ? pages[0].activity : current.activity,
        }));
      } catch (error) {
        if (loading.current !== request) return;
        setState((current) => ({ ...current, path, error: (error as Error).message }));
      } finally {
        if (loading.current === request) loading.current = undefined;
      }
    },
    [path, revision],
  );

  React.useEffect(() => {
    void load(1, readTo.current);
    return () => {
      loading.current = undefined;
    };
  }, [load]);

  const { page, totalPages } = read;
  // Pages of two exports do not follow on, so after a newer one all of them are read again
  const next = read.revision === revision ? page + 1 : 1;
  const loadMore = React.useCallback(() => load(next, page + 1), [load, next, page]);
  return { ...read, hasMore: page > 0 && page < totalPages, loadMore };
}

/** Commits under the month they were made in, loaded one page of the history at a time */
export function HistoryTimeline(props: {
  history: ReturnType<typeof useHistory>;
  setKey?: string;
  commitUrl?: string;
  showEntities?: boolean;
  /** Where a commit changed what this is the history of, when not in every environment */
  environmentsOf?: (entry: HistoryEntry) => string[] | undefined;
  /** What can be done with a commit, by its place among all that are loaded */
  actionOf?: (entry: HistoryEntry, index: number) => React.ReactNode;
  /** Name the author of each commit, also when these are all by the same one */
  showAuthor?: boolean;
  /** Keep only matching commits. Applies to the pages loaded so far. */
  matches?: (entry: HistoryEntry) => boolean;
  /** Days to keep, as "2026-11-16". Pages load until they are all in. */
  period?: { from: string; to: string };
}) {
  const { entries, page, error, hasMore, loadMore } = props.history;
  const { matches, period } = props;
  const oldest = entries[entries.length - 1];
  const reachesPeriod = !period || !hasMore || (oldest && getUtcDay(oldest) < period.from);

  React.useEffect(() => {
    if (page > 0 && !reachesPeriod) loadMore();
  }, [page, reachesPeriod, loadMore]);

  if (error) {
    return <EmptyState title="The history could not be loaded" description={error} />;
  }
  if (page === 0 || !reachesPeriod) {
    return <PageSkeleton label="Loading history" variant="timeline" />;
  }
  if (entries.length === 0) {
    return (
      <EmptyState
        kind="history"
        title="No history yet"
        description="Commits that change definitions show here, read from the project’s Git history."
      />
    );
  }

  const within = period
    ? entries.filter((entry) => {
        const day = getUtcDay(entry);
        return day >= period.from && day <= period.to;
      })
    : entries;
  const shown = matches ? within.filter(matches) : within;
  const canLoadMore = hasMore && !period;
  const showAuthor = props.showAuthor || new Set(entries.map((entry) => entry.author)).size > 1;

  const months: Array<{ key: string; label: string; entries: HistoryEntry[] }> = [];
  for (const entry of shown) {
    const date = toDate(entry.timestamp);
    const key = date ? `${date.getFullYear()}-${date.getMonth()}` : entry.timestamp;
    const last = months[months.length - 1];
    if (last?.key === key) last.entries.push(entry);
    else months.push({ key, label: formatMonth(entry.timestamp), entries: [entry] });
  }

  return (
    <div className="@container">
      {/* A filter only sees loaded pages, so say how far back it looked */}
      {matches && (
        <p className="mb-4 text-ui leading-5 text-muted" aria-live="polite">
          {period
            ? `${shown.length} of ${within.length} commits match.`
            : `${shown.length} of the ${entries.length} most recent commits match.`}
          {canLoadMore && " Load older commits to search further."}
        </p>
      )}
      {shown.length === 0 && !matches && (
        <EmptyState kind="history" title="No commits in this period" />
      )}
      <div className="space-y-6 @5xl:space-y-8">
        {months.map((month, index) => {
          // The last month loaded may go on in the next page, so its count would be short
          const complete = !canLoadMore || index < months.length - 1;
          let previousDay: string | undefined;
          return (
            <section
              key={month.key}
              className="grid gap-x-6 gap-y-2 @5xl:grid-cols-[9.5rem_minmax(0,1fr)]"
            >
              <h2 className="section-title self-start @5xl:sticky @5xl:top-28 @5xl:pt-[5px]">
                {month.label}
                {complete && (
                  <span className="ml-2 font-sans text-xs font-normal tracking-normal text-faint @5xl:ml-0 @5xl:block">
                    {month.entries.length} {month.entries.length === 1 ? "commit" : "commits"}
                  </span>
                )}
              </h2>
              <ol className="min-w-0">
                {month.entries.map((entry, position) => {
                  const day = getDayKey(entry.timestamp);
                  const opensDay = day !== previousDay;
                  previousDay = day;
                  return (
                    <CommitRow
                      key={`${entry.commit}-${entry.timestamp}`}
                      entry={entry}
                      day={opensDay ? describeDay(entry.timestamp) : undefined}
                      first={position === 0}
                      last={position === month.entries.length - 1}
                      setKey={props.setKey}
                      commitUrl={props.commitUrl}
                      showEntities={props.showEntities !== false}
                      showAuthor={showAuthor}
                      environments={props.environmentsOf?.(entry)}
                      action={props.actionOf?.(entry, entries.indexOf(entry))}
                    />
                  );
                })}
              </ol>
            </section>
          );
        })}
      </div>
      {canLoadMore && (
        <div className="mt-6 @5xl:pl-44">
          <Button onClick={loadMore}>Load older commits</Button>
        </div>
      )}
    </div>
  );
}

/** The day a commit counts for in the activity chart, which has UTC days */
function getUtcDay(entry: HistoryEntry) {
  const date = toDate(entry.timestamp);
  return date ? date.toISOString().slice(0, 10) : "";
}

const HISTORY_TYPES: Array<{ value: HistoryEntity["type"] | ""; label: string }> = [
  { value: "", label: "Any definition" },
  { value: "feature", label: "Features" },
  { value: "variable", label: "Variables" },
  { value: "segment", label: "Segments" },
  { value: "attribute", label: "Attributes" },
  { value: "target", label: "Targets" },
  { value: "schema", label: "Schemas" },
  { value: "test", label: "Tests" },
  { value: "scenario", label: "Scenarios" },
];

/** Text matches a commit's subject, author, hash or any changed key. */
export function getHistoryMatcher(query: string, type?: string) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length && !type) return undefined;
  return (entry: HistoryEntry) => {
    if (type && !entry.entities.some((entity) => entity.type === type)) return false;
    const text = [
      entry.subject || "",
      entry.author,
      entry.commit,
      ...entry.entities.map((entity) => entity.key),
    ]
      .join(" ")
      .toLowerCase();
    return terms.every((term) => text.includes(term));
  };
}

/** A period in the address, as "2026-11-16..2026-11-22" */
export function parsePeriod(value: string | null) {
  const match = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(value || "");
  if (!match || Number.isNaN(Date.parse(match[1])) || Number.isNaN(Date.parse(match[2]))) {
    return undefined;
  }
  return match[1] <= match[2] ? { from: match[1], to: match[2] } : undefined;
}

export function HistoryPage() {
  const { manifest } = useCatalog();
  const { setKey } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  useDocumentTitle("History", setKey && decodeURIComponent(setKey));
  const history = useHistory(
    setKey ? `/data/sets/${encodeRouteSegment(setKey)}/history` : "/data/project/history",
  );
  const query = searchParams.get("q") || "";
  const type = searchParams.get("type") || undefined;
  const periodText = searchParams.get("period");
  const period = React.useMemo(() => parsePeriod(periodText), [periodText]);
  const matches = React.useMemo(() => getHistoryMatcher(query, type), [query, type]);
  const withParam = (key: string, value?: string) => {
    const next = new URLSearchParams(searchParams);
    if (value) next.set(key, value);
    else next.delete(key);
    return next;
  };
  const update = (key: string, value?: string) =>
    setSearchParams(withParam(key, value), { replace: true });
  const { activity } = history;
  const countCommits = (days: typeof activity) =>
    days?.reduce((total, day) => total + day[1], 0) ?? 0;
  const commits = activity && countCommits(activity);
  const inPeriod =
    period && countCommits(activity?.filter(([day]) => day >= period.from && day <= period.to));
  const hasSettled = history.page > 0 || Boolean(history.error);
  const isEmpty = hasSettled && history.entries.length === 0;

  return (
    <div>
      <PageHeader
        title={setKey ? `History of ${setKey}` : "History"}
        count={
          commits && inPeriod !== undefined && inPeriod < commits
            ? `${inPeriod} of ${commits}`
            : commits || undefined
        }
        description="What changed in the project’s definitions, commit by commit"
      />
      <div className="page-x pb-10">
        <div className={hasSettled ? "pt-3" : "h-41"}>
          {activity && activity.length > 0 && (
            <ActivityChart
              activity={activity}
              until={manifest.generatedAt}
              selected={period}
              hrefOf={(bar) => {
                const chosen = period?.from === bar.from && period.to === bar.to;
                return `?${withParam("period", chosen ? undefined : `${bar.from}..${bar.to}`)}`;
              }}
            />
          )}
        </div>
        {/* Below a chart whose height is not known yet, they would move once it is */}
        <div
          className={`mb-6 mt-6 flex flex-wrap items-center gap-2 ${isEmpty ? "hidden" : hasSettled ? "" : "invisible"}`}
        >
          <SearchField
            type="search"
            value={query}
            onChange={(event) => update("q", event.target.value || undefined)}
            placeholder="Search commits, authors and keys…"
            aria-label="Search history"
            className="w-full sm:w-80"
          />
          <SelectMenu
            label="Changed definitions"
            containerClassName="max-sm:-ml-2"
            value={type || ""}
            options={HISTORY_TYPES}
            onChange={(value) => update("type", value || undefined)}
          />
          {period && (
            <button
              type="button"
              onClick={() => update("period")}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md bg-accent-surface px-2.5 text-ui text-primary outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {describePeriodRange(period)}
              <Icon name="close" className="h-3.5 w-3.5" />
              <span className="sr-only">Show the whole history</span>
            </button>
          )}
        </div>
        <HistoryTimeline
          history={history}
          setKey={setKey}
          commitUrl={manifest.links?.commit}
          matches={matches}
          period={period}
        />
      </div>
    </div>
  );
}
