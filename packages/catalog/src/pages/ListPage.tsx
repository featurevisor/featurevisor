import * as React from "react";
import { prefetchEntityDetail } from "../api";
import { Link, Navigate, useLocation, useParams, useSearchParams } from "react-router-dom";

import { useCatalog } from "../context/CatalogContext";
import { TestReportSummary } from "../components/testReport";
import {
  decodeRouteSegment,
  entityLabels,
  entityPathToType,
  getBasePath,
  getEntityRoute,
} from "../entityTypes";
import { searchToFql } from "../query/fromSearch";
import { queryHref } from "../query/link";
import type { CatalogEntityType, CatalogIndex, EntityPath, EntitySummary } from "../types";
import {
  AuthorAvatar,
  BUTTON_CLASS,
  Badge,
  Button,
  EmptyState,
  EntityKey,
  PageHeader,
  PageSkeleton,
  SearchField,
} from "../components/ui";
import { useCatalogIndex } from "../useCatalogIndex";
import { getDependencyNodes, getDependentNodes } from "../dependencyIndex";
import { useDocumentTitle } from "../useDocumentTitle";
import { rememberListSearch } from "../listMemory";
import { formatDateTime, formatFullTimestamp } from "../dates";
import { DECODED_JSON_DESCRIPTION, formatVariableType } from "../components/valueFormat";
import {
  getDeadlineClock,
  getDeadlineLabel,
  getDeadlineStatus,
  getMostPressingDeadline,
  getSummaryDeadlines,
  isDeadlineStatusFilter,
  matchesDeadlineFilters,
  matchesMetadataFilter,
  splitMetadataTerm,
  type DeadlineClock,
} from "../metadata";
import { DeadlineRowBadge, qualifierToken } from "../components/metadata";
import { EnvironmentDot } from "../components/EnvironmentDot";
import { FilterMenus, type FilterChip } from "../components/filterMenus";
import { Icon, KindIcon } from "../components/icons";

const LIST_INITIAL_LIMIT = 1000;

// Rows off screen skip layout and paint until scrolled near, which keeps long lists cheap.
const LIST_ROW_CLASS =
  "group page-x flex items-center gap-6 py-2.5 outline-none transition-colors hover:bg-elevated focus-visible:bg-elevated [content-visibility:auto] [contain-intrinsic-size:auto_61px]";

function isEntityPath(value: string | undefined): value is EntityPath {
  return (
    value === "features" ||
    value === "segments" ||
    value === "attributes" ||
    value === "targets" ||
    value === "schemas" ||
    value === "variables" ||
    value === "tests"
  );
}

type SortOrder = "name" | "-name" | "modified" | "created";

const SORT_LABELS: Record<SortOrder, string> = {
  name: "Name A-Z",
  "-name": "Name Z-A",
  modified: "Recently modified",
  created: "Recently created",
};

function getSortOrder(sortValue: string | null): SortOrder {
  if (sortValue === "-name" || sortValue === "name:desc" || sortValue === "desc") return "-name";
  if (sortValue === "modified" || sortValue === "-modified") return "modified";
  if (sortValue === "created" || sortValue === "-created") return "created";

  return "name";
}

/** The commit a row shows and a date sort orders by: when it was created, or last modified */
type RowDate = "lastModified" | "created";

function getRowDate(sortOrder: SortOrder): RowDate {
  return sortOrder === "created" ? "created" : "lastModified";
}

function getTime(entity: EntitySummary, date: RowDate) {
  const commit = entity[date];
  const time = commit ? Date.parse(commit.timestamp) : NaN;

  return Number.isNaN(time) ? 0 : time;
}

function setSearchParam(searchParams: URLSearchParams, key: string, value?: string) {
  const next = new URLSearchParams(searchParams);

  if (!value) {
    next.delete(key);
  } else {
    next.set(key, value);
  }

  return next;
}

interface ParsedSearchQuery {
  terms: string[];
  qualifiers: Array<{ key: string; value: string }>;
}

export function parseSearchQuery(query: string): ParsedSearchQuery {
  const terms: string[] = [];
  const qualifiers: Array<{ key: string; value: string }> = [];
  const matcher = /(?:(\w+):"([^"]+)")|(?:(\w+):([^\s]+))|(?:"([^"]+)")|(\S+)/g;
  let match: RegExpExecArray | null;

  while ((match = matcher.exec(query))) {
    const qualifierKey = match[1] || match[3];
    const qualifierValue = match[2] || match[4];
    const term = match[5] || match[6];

    if (qualifierKey && qualifierValue) {
      qualifiers.push({
        key: qualifierKey.toLowerCase(),
        value: qualifierValue.toLowerCase(),
      });
    } else if (term) {
      terms.push(term.toLowerCase());
    }
  }

  return { terms, qualifiers };
}

function sortValuesOf(values: Array<string | undefined>) {
  return sortValues(values.filter((value): value is string => Boolean(value)));
}

/** Filters shown as chips, each backed by a search qualifier token. */
export function getFilterChips(index: CatalogIndex, entityPath: EntityPath): FilterChip[] {
  const type = entityPathToType[entityPath];
  const entities = index.entities[type] || [];
  const chips: FilterChip[] = [];

  const pushInheritedChips = () =>
    sortValuesOf(entities.flatMap((entity) => entity.inheritedEnvironments || [])).forEach(
      (environment) =>
        chips.push({
          label: `Inherited in ${environment}`,
          token: `inherited:${environment}`,
          group: "Environment",
        }),
    );

  if (entityPath === "features") {
    sortValuesOf(entities.flatMap((entity) => entity.environments || [])).forEach((environment) =>
      chips.push({ label: environment, token: `in:${environment}`, group: "Environment" }),
    );
    pushInheritedChips();
    if (entities.some((entity) => entity.hasVariations))
      chips.push({ label: "With variations", token: "with:variations", group: "Contains" });
    if (entities.some((entity) => entity.hasVariables))
      chips.push({ label: "With variables", token: "with:variables", group: "Contains" });
    if (entities.some((entity) => entity.environmentsDiffer))
      chips.push({ label: "Differs across environments", token: "with:drift", group: "Status" });
  }

  if (entityPath === "variables") {
    pushInheritedChips();
    sortValuesOf(entities.map((entity) => entity.variableType)).forEach((variableType) =>
      chips.push({ label: variableType, token: `type:${variableType}`, group: "Type" }),
    );
    if (entities.some((entity) => entity.isComposed))
      chips.push({ label: "Composed", token: "with:composition", group: "Type" });
  }

  if (entityPath === "attributes") {
    sortValuesOf(entities.map((entity) => entity.attributeType)).forEach((attributeType) =>
      chips.push({ label: attributeType, token: `type:${attributeType}`, group: "Type" }),
    );
    sortValuesOf(entities.map((entity) => entity.attributeFormat)).forEach((attributeFormat) =>
      chips.push({ label: attributeFormat, token: `format:${attributeFormat}`, group: "Format" }),
    );
  }

  if (entityPath === "tests") {
    const labels: Record<string, string> = {
      feature: "Features",
      segment: "Segments",
      variable: "Variables",
      scenario: "Scenarios",
    };
    sortValuesOf(entities.map((entity) => entity.testKind)).forEach((kind) =>
      chips.push({ label: labels[kind] || kind, token: `kind:${kind}`, group: "Kind" }),
    );
    if (entities.some((entity) => entity.testPassed === false))
      chips.push({ label: "Failed", token: "status:failed", group: "Result" });
    if (entities.some((entity) => entity.testPassed === true))
      chips.push({ label: "Passed", token: "status:passed", group: "Result" });
  }

  if (entities.some((entity) => entity.hasTests === false))
    chips.push({ label: "Without tests", token: "without:tests", group: "Status" });
  // Segments, attributes and schemas export a usage count, so both chips always apply. An
  // empty Unused list is itself the answer. Other types never get these chips.
  if (entities.some((entity) => typeof entity.usedByCount === "number")) {
    chips.push({ label: "Used", token: "with:usage", group: "Usage" });
    chips.push({ label: "Unused", token: "without:usage", group: "Usage" });
  }
  if (
    (entityPath === "features" || entityPath === "variables") &&
    entities.some((entity) => hasDependents(entity))
  )
    chips.push({ label: "Required by others", token: "with:dependents", group: "Dependencies" });
  if (entities.some((entity) => entity.dependsOnDeprecated))
    chips.push({
      label: "Depends on deprecated",
      token: "with:deprecated-dependency",
      group: "Dependencies",
    });
  if (entities.some((entity) => entity.deprecated))
    chips.push({ label: "Deprecated", token: "deprecated:true", group: "Status" });
  if (entities.some((entity) => entity.archived))
    chips.push({ label: "Archived", token: "archived:true", group: "Status" });

  if (entityPath === "features") {
    sortValuesOf(entities.flatMap((entity) => entity.tags || [])).forEach((tag) =>
      chips.push({ label: tag, token: `tag:${tag}`, group: "Tags" }),
    );
  }

  if (entityPath !== "tests") chips.push(...getMetadataChips(entities));

  return chips;
}

/** More than this many owners or deadline types read better through search than as chips */
const METADATA_CHIP_LIMIT = 12;

/** Owners and deadlines, only for lists where some definition has them */
export function getMetadataChips(
  entities: EntitySummary[],
  clock: DeadlineClock = getDeadlineClock(),
): FilterChip[] {
  const chips: FilterChip[] = [];
  // A chip toggles one whitespace separated token, so names with spaces are left to search
  const owners = sortValuesOf(entities.flatMap((entity) => entity.owners || [])).filter(
    (owner) => !/\s/.test(owner),
  );
  if (owners.length > 0 && owners.length <= METADATA_CHIP_LIMIT) {
    owners.forEach((owner) =>
      chips.push({
        label: owner,
        token: qualifierToken("owner", owner),
        group: "Owner",
      }),
    );
  }
  if (owners.length > 0 && entities.some((entity) => !entity.owners?.length && !entity.archived)) {
    chips.push({ label: "None", token: "without:owner", group: "Owner" });
  }

  const deadlines = entities.flatMap((entity) => getSummaryDeadlines(entity));
  if (deadlines.length === 0) return chips;
  // Status chips count only what needs attention, which leaves archived definitions out
  const statuses = new Set(
    entities
      .filter((entity) => !entity.archived)
      .flatMap((entity) => getSummaryDeadlines(entity))
      .map((deadline) => getDeadlineStatus(deadline, clock)),
  );
  // Statuses and types sit under their own headings in the Deadlines menu
  const deadline = (label: string, token: string, section: string) =>
    chips.push({ label, token, group: "Deadlines", section });
  if (statuses.has("overdue")) deadline("Overdue", "deadline:overdue", "Status");
  if (statuses.has("today") || statuses.has("upcoming")) {
    deadline("Due in 30 days", "deadline:upcoming", "Status");
  }
  const types = sortValuesOf(deadlines.map((item) => item.type));
  if (types.length <= METADATA_CHIP_LIMIT) {
    types.forEach((type) => deadline(getDeadlineLabel(type), `deadline:${type}`, "Type"));
  }
  return chips;
}

function listIncludes(values: string[] | undefined, value: string) {
  return (values || []).some((item) => item.toLowerCase().includes(value));
}

function hasDependents(entity: EntitySummary) {
  return (entity.usedInFeatureCount ?? 0) + (entity.usedInVariableCount ?? 0) > 0;
}

/** Qualifiers the list understands. Any other one is ignored, and the list says so. */
const KNOWN_QUALIFIERS = new Set([
  "tag",
  "in",
  "inherited",
  "archived",
  "deprecated",
  "type",
  "format",
  "kind",
  "status",
  "variation",
  "variable",
  "with",
  "without",
  "uses",
  "usedby",
  "owner",
  "deadline",
  "metadata",
]);

export function getUnknownQualifiers(query: string) {
  const unknown = new Map<string, string>();
  for (const qualifier of parseSearchQuery(query.trim().toLowerCase()).qualifiers) {
    if (!KNOWN_QUALIFIERS.has(qualifier.key) && !unknown.has(qualifier.key)) {
      unknown.set(qualifier.key, qualifier.value);
    }
  }
  return [...unknown].map(([key, value]) => ({ key, value }));
}

/**
 * The `uses:` filter an unknown one most likely meant. "segment:regions.eu" names an entity, so
 * it becomes "uses:regions.eu". Otherwise a used segment serves as an example.
 */
export function getUsesSuggestion(
  index: CatalogIndex,
  unknown: Array<{ key: string; value: string }>,
) {
  for (const { value } of unknown) {
    for (const rows of Object.values(index.entities)) {
      const match = rows.find((row) => row.key.toLowerCase() === value);
      if (match) return { key: match.key, named: true };
    }
  }
  const segment = (index.entities.segment || []).find((entity) => entity.usedByCount);
  return segment ? { key: segment.key, named: false } : undefined;
}

function UnknownFilterNotice(props: {
  query: string;
  unknown: Array<{ key: string; value: string }>;
  index: CatalogIndex;
}) {
  const location = useLocation();
  const suggestion = getUsesSuggestion(props.index, props.unknown);
  const names = props.unknown.map(({ key }) => `${key}:`).join(", ");
  const one = props.unknown.length === 1;
  const suggestedQuery = suggestion?.named
    ? props.query.replace(
        new RegExp(`(^|\\s)${props.unknown[0].key}:\\S+`, "i"),
        `$1uses:${suggestion.key}`,
      )
    : undefined;
  const params = new URLSearchParams(location.search);
  if (suggestedQuery) params.set("q", suggestedQuery);

  return (
    <div role="status" className="mb-4 rounded-2xl bg-amber-50 px-5 py-4 text-sm text-amber-900">
      <p className="font-semibold">
        {names} {one ? "is not a filter" : "are not filters"}, so the list ignores{" "}
        {one ? "it" : "them"}
      </p>
      <p className="mt-0.5 text-amber-900/90">
        {suggestion && (
          <>
            {suggestedQuery ? (
              <Link
                to={{ search: `?${params.toString()}` }}
                replace
                className="font-mono font-medium underline underline-offset-2"
              >
                uses:{suggestion.key}
              </Link>
            ) : (
              <code className="font-mono">uses:{suggestion.key}</code>
            )}{" "}
            lists what depends on {suggestion.key}, directly or not.{" "}
          </>
        )}
        <code className="font-mono">usedby:</code> lists what an entity depends on. Other filters
        are tag, in, type, kind, status, variation, variable, owner, deadline, metadata, with,
        without, deprecated and archived.
      </p>
    </div>
  );
}

/** "regions.eu" names an entity of any type, and "segment:regions.eu" one exact entity. */
function matchesReference(node: string, value: string) {
  const lower = node.toLowerCase();
  return lower === value || lower.slice(lower.indexOf(":") + 1) === value;
}

/** Context a query needs beyond one summary, such as what another entity depends on. */
interface QueryContext {
  index?: CatalogIndex;
  type?: CatalogEntityType;
  /** The day deadline statuses are worked out on, today unless a test fixes it */
  clock?: DeadlineClock;
}

function matchesQualifier(
  entity: EntitySummary,
  key: string,
  value: string,
  related?: Map<string, Set<string>>,
  context: QueryContext = {},
) {
  if (!KNOWN_QUALIFIERS.has(key)) return true;
  if (key === "uses" || key === "usedby") {
    const id = context.type ? `${context.type}:${entity.key}`.toLowerCase() : undefined;
    return Boolean(id && related?.get(`${key}:${value}`)?.has(id));
  }
  if (key === "tag") return listIncludes(entity.tags, value);
  if (key === "in") return listIncludes(entity.environments, value);
  if (key === "inherited") return listIncludes(entity.inheritedEnvironments, value);
  if (key === "archived") return String(Boolean(entity.archived)) === value;
  if (key === "deprecated") return String(Boolean(entity.deprecated)) === value;
  if (key === "type")
    return (entity.variableType || entity.attributeType || "").toLowerCase() === value;
  if (key === "format") return (entity.attributeFormat || "").toLowerCase() === value;
  if (key === "kind") return (entity.testKind || "").toLowerCase() === value;
  if (key === "status") {
    if (value === "failed") return entity.testPassed === false;
    if (value === "passed") return entity.testPassed === true;
  }
  if (key === "variation") return listIncludes(entity.variationValues, value);
  if (key === "variable") return listIncludes(entity.variableKeys, value);
  if (key === "owner") return (entity.owners || []).some((owner) => owner.toLowerCase() === value);
  // Every deadline: value is checked together, against one deadline, in createQueryMatcher
  if (key === "deadline") return true;
  if (key === "metadata") return matchesMetadataFilter(entity.metadataTerms, value);

  if (key === "with") {
    if (value === "composition") return Boolean(entity.isComposed);
    if (value === "variations") return Boolean(entity.hasVariations);
    if (value === "variables") return Boolean(entity.hasVariables);
    if (value === "tests") return Boolean(entity.hasTests);
    if (value === "drift") return Boolean(entity.environmentsDiffer);
    if (value === "usage") return (entity.usedByCount ?? 0) > 0;
    if (value === "dependents") return hasDependents(entity);
    if (value === "dependencies") return Boolean(entity.references?.length);
    if (value === "deprecated-dependency") return Boolean(entity.dependsOnDeprecated);
    if (value === "owner") return Boolean(entity.owners?.length);
    if (value === "deadlines") return Boolean(entity.deadlines?.length);
    if (value === "metadata") return hasMetadata(entity);
  }

  if (key === "without") {
    if (value === "composition") return !entity.isComposed;
    if (value === "variations") return !entity.hasVariations;
    if (value === "variables") return !entity.hasVariables;
    if (value === "tests") return entity.hasTests === false;
    // Only types that export a usage count can be unused. Unknown counts never match.
    if (value === "usage") return entity.usedByCount === 0;
    if (value === "dependents") return !hasDependents(entity);
    if (value === "dependencies") return !entity.references?.length;
    if (value === "deprecated-dependency") return !entity.dependsOnDeprecated;
    if (value === "owner") return !entity.owners?.length;
    if (value === "deadlines") return !entity.deadlines?.length;
    if (value === "metadata") return !hasMetadata(entity);
  }

  return true;
}

function hasMetadata(entity: EntitySummary) {
  return Boolean(entity.owners?.length || entity.deadlines?.length || entity.metadataTerms?.length);
}

// Index summaries are immutable once loaded, so each one's search text is built once.
const haystacks = new WeakMap<EntitySummary, string>();

function getHaystack(entity: EntitySummary) {
  let haystack = haystacks.get(entity);
  if (haystack === undefined) {
    haystack = [
      entity.key,
      entity.description || "",
      entity.testSubject || "",
      ...(entity.tags || []),
      ...(entity.targets || []),
      ...(entity.environments || []),
      ...(entity.owners || []),
      ...(entity.metadataTerms || []).map((term) => splitMetadataTerm(term).value),
    ]
      .join(" ")
      .toLowerCase();
    haystacks.set(entity, haystack);
  }
  return haystack;
}

/**
 * For each `uses:` value, everything depending on the named entities, and for each `usedby:`
 * value, everything they depend on, directly or not, as lowercase "type:key". The graph comes
 * from the index once, and each value is searched once per query.
 */
function getRelatedLookup(qualifiers: Array<{ key: string; value: string }>, index?: CatalogIndex) {
  const values = qualifiers.filter(
    (qualifier) => qualifier.key === "uses" || qualifier.key === "usedby",
  );
  if (!values.length || !index) return undefined;
  const lookup = new Map<string, Set<string>>();
  for (const { key, value } of values) {
    const related = new Set<string>();
    for (const [type, rows] of Object.entries(index.entities)) {
      for (const row of rows) {
        if (!matchesReference(`${type}:${row.key}`, value)) continue;
        const reference = { type: type as CatalogEntityType, key: row.key };
        const nodes =
          key === "uses"
            ? getDependentNodes(index, reference)
            : getDependencyNodes(index, reference);
        for (const node of nodes) related.add(node.toLowerCase());
      }
    }
    lookup.set(`${key}:${value}`, related);
  }
  return lookup;
}

/** Parse a list query once and return a matcher for every entity. */
export function createQueryMatcher(
  query: string,
  context: QueryContext = {},
): (entity: EntitySummary) => boolean {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) return () => true;

  const parsedQuery = parseSearchQuery(normalizedQuery);
  const related = getRelatedLookup(parsedQuery.qualifiers, context.index);
  // `deadline:remove deadline:upcoming` means one deadline that is both, such as a coming removal
  const deadlineValues = parsedQuery.qualifiers
    .filter((qualifier) => qualifier.key === "deadline")
    .map((qualifier) => qualifier.value);
  const clock = context.clock || getDeadlineClock();
  // An archived definition's deadlines need no attention, as on the home page and in lint, so a
  // status finds them only beside `archived:true`, as `list --archived=true --deadline` does
  const byStatus = deadlineValues.some(isDeadlineStatusFilter);
  const askedForArchived = parsedQuery.qualifiers.some(
    (qualifier) => qualifier.key === "archived" && qualifier.value === "true",
  );
  return (entity) =>
    parsedQuery.qualifiers.every((qualifier) =>
      matchesQualifier(entity, qualifier.key, qualifier.value, related, context),
    ) &&
    (deadlineValues.length === 0 ||
      ((!entity.archived || !byStatus || askedForArchived) &&
        matchesDeadlineFilters(getSummaryDeadlines(entity), deadlineValues, clock))) &&
    parsedQuery.terms.every((term) => getHaystack(entity).includes(term));
}

export function matchesQuery(entity: EntitySummary, query: string, context?: QueryContext) {
  return createQueryMatcher(query, context)(entity);
}

const keyCollator = new Intl.Collator();

/** Filter and sort one list. Callers memoize it, since lists can hold thousands of entities. */
export function getListEntities(
  entities: EntitySummary[],
  query: string,
  sortOrder: SortOrder,
  context?: QueryContext,
): EntitySummary[] {
  const matches = createQueryMatcher(query, context);
  const filtered = entities.filter(matches);
  if (sortOrder === "modified" || sortOrder === "created") {
    const date = getRowDate(sortOrder);
    const times = new Map(filtered.map((entity) => [entity, getTime(entity, date)]));
    return filtered.sort(
      (left, right) =>
        times.get(right)! - times.get(left)! || keyCollator.compare(left.key, right.key),
    );
  }
  const direction = sortOrder === "-name" ? -1 : 1;
  return filtered.sort((left, right) => direction * keyCollator.compare(left.key, right.key));
}

function getStatusBadges(entity: EntitySummary) {
  return (
    <div className="flex flex-wrap gap-2">
      {entity.archived && <Badge tone="danger">archived</Badge>}
      {entity.deprecated && <Badge tone="warning">deprecated</Badge>}
      {entity.promotable === false && <Badge>not promotable</Badge>}
    </div>
  );
}

/** "2 features · 1 variable", counting everything that depends on an entity, directly or not. */
export function formatDependentCounts(entity: EntitySummary) {
  const count = (value: number | undefined, noun: string) =>
    value ? `${value} ${noun}${value === 1 ? "" : "s"}` : undefined;
  return [
    count(entity.usedInFeatureCount, "feature"),
    count(entity.usedInVariableCount, "variable"),
  ]
    .filter(Boolean)
    .join(" · ");
}

/** What needs attention about a row, beside its key */
function RowBadges(props: { entity: EntitySummary }) {
  const clock = getDeadlineClock();
  const pressing = props.entity.deadlines?.length
    ? getMostPressingDeadline(getSummaryDeadlines(props.entity), clock)
    : undefined;

  return (
    <>
      {getStatusBadges(props.entity)}
      {pressing && !props.entity.archived && (
        <DeadlineRowBadge deadline={pressing.deadline} clock={clock} />
      )}
      {/* Phones keep the key readable. The filters still find these there. */}
      {props.entity.dependsOnDeprecated && (
        <span className="hidden sm:inline-flex">
          <Badge tone="warning" title="Depends on a deprecated feature, directly or not">
            deprecated dependency
          </Badge>
        </span>
      )}
    </>
  );
}

interface ListColumn {
  label: string;
  /** Its width, and the list width it needs before it shows, narrowest first to go */
  className: string;
  cell: (entity: EntitySummary) => React.ReactNode;
}

function shorten(values: string[], shown = 1) {
  return values.length > shown
    ? `${values.slice(0, shown).join(", ")} +${values.length - shown}`
    : values.join(", ");
}

const COLUMNS = {
  variableType: {
    label: "Type",
    className: "hidden w-32 @xl:block",
    cell: (entity) => (
      <code
        className="font-mono text-xs"
        title={
          entity.variableType === "json" && entity.isComposed ? DECODED_JSON_DESCRIPTION : undefined
        }
      >
        {formatVariableType(entity.variableType, entity.isComposed)}
      </code>
    ),
  },
  attributeType: {
    label: "Type",
    className: "hidden w-44 @xl:block",
    cell: (entity) => (
      <code className="font-mono text-xs">
        {entity.attributeFormat
          ? `${entity.attributeType} · ${entity.attributeFormat}`
          : entity.attributeType}
      </code>
    ),
  },
  tags: {
    label: "Tags",
    className: "hidden w-44 @6xl:block",
    cell: (entity) =>
      entity.tags?.length ? (
        <span title={entity.tags.map((tag) => `#${tag}`).join(" ")}>
          {shorten(
            sortValues(entity.tags).map((tag) => `#${tag}`),
            2,
          )}
        </span>
      ) : null,
  },
  owner: {
    label: "Owner",
    className: "hidden w-36 @4xl:block",
    cell: (entity) =>
      entity.owners?.length ? (
        <span title={entity.owners.join(", ")}>{shorten(entity.owners)}</span>
      ) : null,
  },
  requiredBy: {
    label: "Required by",
    className: "hidden w-44 @3xl:block",
    cell: (entity) => formatDependentCounts(entity),
  },
  usedBy: {
    label: "Used by",
    className: "hidden w-44 @3xl:block",
    cell: (entity) => formatDependentCounts(entity),
  },
} satisfies Record<string, ListColumn>;

const TYPE_COLUMNS: Record<CatalogEntityType, ListColumn[]> = {
  feature: [COLUMNS.tags, COLUMNS.requiredBy, COLUMNS.owner],
  variable: [COLUMNS.variableType, COLUMNS.tags, COLUMNS.requiredBy, COLUMNS.owner],
  attribute: [COLUMNS.attributeType, COLUMNS.usedBy, COLUMNS.owner],
  segment: [COLUMNS.usedBy, COLUMNS.owner],
  target: [COLUMNS.owner],
  schema: [COLUMNS.tags, COLUMNS.owner],
  test: [],
};

/** The columns a list needs: one that no definition in the project fills would only be a gap */
function getListColumns(type: CatalogEntityType, entities: EntitySummary[]) {
  return TYPE_COLUMNS[type].filter((column) => entities.some((entity) => column.cell(entity)));
}

const DATE_COLUMN_CLASS = "hidden w-48 @lg:flex";

/** Row details that are useful but too noisy to show on every row, as hover text. */
function getRowHint(entity: EntitySummary) {
  const targets = sortValues(entity.targets);

  return (
    [
      entity.hasVariations && "Has variations",
      entity.hasVariables && "Has variables",
      targets.length > 0 && `Targets: ${targets.join(", ")}`,
    ]
      .filter(Boolean)
      .join(" · ") || undefined
  );
}

/** The headings are out of a screen reader's sight inside a row, so each value names its own */
function ColumnValue(props: { column: ListColumn; entity: EntitySummary }) {
  const value = props.column.cell(props.entity);
  return value ? (
    <>
      <span className="sr-only">{props.column.label}: </span>
      {value}
    </>
  ) : null;
}

/** Rows are memoized: while typing, most visible entities stay the same between renders. */
const ListRow = React.memo(function ListRow(props: {
  entity: EntitySummary;
  type: CatalogEntityType;
  setKey?: string;
  columns: ListColumn[];
  /** The date on the row's right, the one the list is sorted by when it sorts by a date */
  date: RowDate;
}) {
  const { entity, type, setKey } = props;
  const when = (
    <span className={`${DATE_COLUMN_CLASS} shrink-0 justify-end text-xs text-muted`}>
      <RowCommit entity={entity} date={props.date} />
    </span>
  );

  if (type === "test") {
    return <TestListRow entity={entity} setKey={setKey} when={when} />;
  }

  return (
    <Link
      to={getEntityRoute(type, entity.key, setKey)}
      onMouseEnter={() => prefetchEntityDetail(type, entity.key, setKey)}
      onFocus={() => prefetchEntityDetail(type, entity.key, setKey)}
      title={getRowHint(entity)}
      className={LIST_ROW_CLASS}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        {type === "feature" && <EnvironmentDot summary={entity} line="text-sm leading-snug" />}
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <EntityKey
              value={entity.key}
              className="text-sm font-semibold text-text [text-wrap:balance]"
            />
            {type === "variable" && entity.isComposed && <Badge>composed</Badge>}
            <RowBadges entity={entity} />
          </div>
          {entity.description && (
            <p className="mt-0.5 truncate text-[13px] leading-5 text-muted">{entity.description}</p>
          )}
        </div>
      </div>
      {props.columns.map((column) => (
        <span
          key={column.label}
          className={`${column.className} shrink-0 truncate text-[13px] text-muted`}
        >
          <ColumnValue column={column} entity={entity} />
        </span>
      ))}
      {when}
    </Link>
  );
});

const TEST_KIND_LABELS: Record<string, string> = {
  feature: "Feature",
  segment: "Segment",
  variable: "Variable",
  scenario: "Scenario",
  query: "Query",
};

function TestListRow(props: { entity: EntitySummary; setKey?: string; when: React.ReactNode }) {
  const { entity } = props;
  const kind = entity.testKind;
  const count = entity.assertionCount ?? 0;
  const unit = kind === "scenario" ? "check" : "assertion";
  // The key usually names its subject already, as in features.checkout for checkout.
  const subjectIsInKey = Boolean(
    entity.testSubject &&
    (entity.key === entity.testSubject || entity.key.endsWith(`.${entity.testSubject}`)),
  );
  const summary =
    entity.description ||
    (kind === "scenario"
      ? "Standalone scenario"
      : subjectIsInKey
        ? undefined
        : `Tests ${TEST_KIND_LABELS[kind || ""]?.toLowerCase() || "entity"} ${entity.testSubject || ""}`);
  // A whole spec result reads as one badge, such as "✓ 13 cases passed". Any caveats follow.
  const [outcome, ...caveats] = (entity.testReportStatus || "").split(". ");
  const details = entity.testPassed === undefined ? entity.testReportStatus : caveats.join(". ");

  return (
    <Link
      to={getEntityRoute("test", entity.key, props.setKey)}
      onMouseEnter={() => prefetchEntityDetail("test", entity.key, props.setKey)}
      onFocus={() => prefetchEntityDetail("test", entity.key, props.setKey)}
      className={LIST_ROW_CLASS}
    >
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <EntityKey
            value={entity.key}
            className="text-sm font-semibold text-text [text-wrap:balance]"
          />
          {kind && (
            <Badge tone={kind === "scenario" ? "accent" : "neutral"}>
              {TEST_KIND_LABELS[kind]}
            </Badge>
          )}
          {entity.testPassed !== undefined && (
            <Badge tone={entity.testPassed ? "success" : "danger"}>
              {entity.testPassed ? "✓" : "✗"} {outcome || (entity.testPassed ? "Passed" : "Failed")}
            </Badge>
          )}
        </div>
        {summary && <p className="mt-0.5 truncate text-[13px] leading-5 text-muted">{summary}</p>}
        {details && <p className="mt-0.5 text-xs leading-5 text-muted">{details}</p>}
      </div>
      <span className="hidden w-32 shrink-0 text-[13px] text-muted @xl:block">
        {count} {count === 1 ? unit : `${unit}s`}
      </span>
      {props.when}
    </Link>
  );
}

const ROW_DATE_LABELS: Record<RowDate, string> = {
  lastModified: "Last modified",
  created: "Created",
};

/**
 * Who made the commit a row shows, as an avatar named on hover, and when, to the minute: the
 * last change, or the one that created it when the list is sorted by that.
 */
function RowCommit(props: { entity: EntitySummary; date: RowDate }) {
  const commit = props.entity[props.date];

  if (!commit) return null;

  const formatted = formatDateTime(commit.timestamp);

  return (
    // The avatar sits last, on the row's right edge, so avatars line up in one column
    // however long each timestamp is.
    <span className="inline-flex items-center gap-2">
      <time
        dateTime={commit.timestamp}
        title={`${ROW_DATE_LABELS[props.date]} ${formatFullTimestamp(commit.timestamp)} by ${commit.author}`}
        className="tabular-nums"
      >
        {formatted}
      </time>
      <AuthorAvatar name={commit.author} size="sm" />
    </span>
  );
}

function sortValues(values?: string[]) {
  return Array.from(new Set(values || [])).sort((left, right) => left.localeCompare(right));
}

/** What counts as using each type that exports a usage count. */
const USAGE_OWNERS: Partial<Record<CatalogEntityType, string>> = {
  segment: "a feature or variable, directly or through other segments",
  attribute: "a feature or variable, directly or through segments",
  schema: "a feature or variable",
};

function SearchControls(props: {
  query: string;
  label: string;
  chips: FilterChip[];
  /** How many definitions a query finds, for the counts in the filter menus */
  countMatches: (query: string) => number;
  /** At the end of the row, after the search box and the filters */
  sort: React.ReactNode;
  searchParams: URLSearchParams;
  setSearchParams: (params: URLSearchParams, options?: { replace?: boolean }) => void;
}) {
  // Typing replaces the history entry, so Back leaves the list instead of undoing keystrokes.
  function setQuery(value?: string, replace = false) {
    props.setSearchParams(setSearchParam(props.searchParams, "q", value || undefined), {
      replace,
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <SearchField
        value={props.query}
        onChange={(event) => setQuery(event.target.value, true)}
        placeholder={`Search ${props.label.toLowerCase()}...`}
        className="w-full @3xl:mr-2 @3xl:w-80"
      />
      <FilterMenus
        query={props.query}
        chips={props.chips}
        onChange={setQuery}
        countMatches={props.countMatches}
      />
      <div className="ml-auto">{props.sort}</div>
    </div>
  );
}

/** The lists FQL reads, which open as a report with their search as WHERE */
type QuerySubject = "feature" | "variable" | "segment" | "attribute";
const QUERY_TYPES = new Set<CatalogEntityType>(["feature", "variable", "segment", "attribute"]);

export function ListPage() {
  const { manifest } = useCatalog();
  const { entityPath, setKey } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const { index, error } = useCatalogIndex(setKey);
  const [loadAll, setLoadAll] = React.useState(false);
  // "Load all" adds rows a chunk per frame, so thousands of rows never block one task.
  const [rendered, setRendered] = React.useState(LIST_INITIAL_LIMIT);
  const query = searchParams.get("q") || "";
  // The input follows every keystroke while the list catches up at a lower priority.
  const listQuery = React.useDeferredValue(query);
  const sortOrder = getSortOrder(searchParams.get("sort"));
  const listType = isEntityPath(entityPath) ? entityPathToType[entityPath] : undefined;
  const filtered = React.useMemo(
    () =>
      index && listType
        ? getListEntities(index.entities[listType] || [], listQuery, sortOrder, {
            index,
            type: listType,
          })
        : [],
    [index, listType, listQuery, sortOrder],
  );
  const filterChips = React.useMemo(
    () => (index && isEntityPath(entityPath) ? getFilterChips(index, entityPath) : []),
    [index, entityPath],
  );
  const columns = React.useMemo(
    () => (index && listType ? getListColumns(listType, index.entities[listType] || []) : []),
    [index, listType],
  );
  const countMatches = React.useCallback(
    (countQuery: string) =>
      index && listType
        ? (index.entities[listType] || []).filter(
            createQueryMatcher(countQuery, { index, type: listType }),
          ).length
        : 0,
    [index, listType],
  );
  const unknownQualifiers = React.useMemo(() => getUnknownQualifiers(listQuery), [listQuery]);
  const location = useLocation();

  React.useEffect(() => {
    if (!loadAll || rendered >= filtered.length) return;
    const frame = window.requestAnimationFrame(() =>
      React.startTransition(() => setRendered((count) => count + LIST_INITIAL_LIMIT)),
    );
    return () => window.cancelAnimationFrame(frame);
  }, [loadAll, rendered, filtered.length]);

  React.useEffect(() => {
    if (isEntityPath(entityPath)) {
      rememberListSearch(setKey && decodeRouteSegment(setKey), entityPath, location.search);
    }
  }, [entityPath, setKey, location.search]);
  useDocumentTitle(
    isEntityPath(entityPath) && entityLabels[entityPathToType[entityPath]].plural,
    setKey && decodeRouteSegment(setKey),
  );

  React.useEffect(() => {
    setLoadAll(false);
    setRendered(LIST_INITIAL_LIMIT);
  }, [query, sortOrder, entityPath, setKey]);

  if (!isEntityPath(entityPath)) {
    return <Navigate to="features" replace />;
  }

  const type = entityPathToType[entityPath];

  if (error) {
    return <EmptyState title="Unable to load catalog index" description={error} />;
  }

  if (!index) {
    return (
      <PageSkeleton label={`Loading ${entityLabels[type].plural.toLowerCase()}`} variant="list" />
    );
  }

  const visible = filtered.slice(0, loadAll ? rendered : LIST_INITIAL_LIMIT);
  const hasHiddenEntities = filtered.length > LIST_INITIAL_LIMIT && !loadAll;
  const rowDate = getRowDate(sortOrder);
  const hasTimestamps = visible.some((entity) => entity[rowDate]);

  const total = index.entities[type].length;
  const noun = entityLabels[type][total === 1 ? "singular" : "plural"].toLowerCase();

  return (
    <div>
      <PageHeader
        kind={type}
        title={entityLabels[type].plural}
        description={
          filtered.length === total ? `${total} ${noun}` : `${filtered.length} of ${total} ${noun}`
        }
        actions={
          QUERY_TYPES.has(type) && (
            <Link
              to={queryHref(
                getBasePath(setKey && decodeRouteSegment(setKey)),
                searchToFql(type as QuerySubject, query),
              )}
              className={BUTTON_CLASS}
              title="This list as an FQL report, its search written as conditions"
            >
              <KindIcon kind="query" className="h-4 w-4 text-faint" />
              Open in Query
            </Link>
          )
        }
      />

      {type === "test" && manifest.testReport && (
        <div className="page-x pb-5">
          <TestReportSummary report={manifest.testReport} />
        </div>
      )}

      <div className="@container">
        <div className="page-x pb-4">
          <SearchControls
            query={query}
            label={entityLabels[type].plural}
            chips={filterChips}
            countMatches={countMatches}
            sort={
              <label className="relative inline-flex h-9 w-fit max-w-full items-center gap-1.5 rounded-full pl-2.5 pr-8 text-[13px] text-muted transition-colors hover:bg-slate-100 focus-within:ring-2 focus-within:ring-accent">
                <Icon name="sort" className="h-4 w-4 text-faint" />
                <select
                  value={sortOrder}
                  onChange={(event) =>
                    setSearchParams(
                      setSearchParam(
                        searchParams,
                        "sort",
                        event.target.value === "name" ? undefined : event.target.value,
                      ),
                      { replace: true },
                    )
                  }
                  aria-label="Sort order"
                  className="-mr-8 cursor-pointer appearance-none bg-transparent pr-8 [field-sizing:content] font-medium text-text outline-none [&>option]:bg-surface [&>option]:text-text"
                >
                  {(Object.keys(SORT_LABELS) as SortOrder[]).map((order) => (
                    <option key={order} value={order}>
                      {SORT_LABELS[order]}
                    </option>
                  ))}
                </select>
                <Icon
                  name="chevronDown"
                  className="pointer-events-none absolute right-2.5 h-4 w-4 text-faint"
                />
              </label>
            }
            searchParams={searchParams}
            setSearchParams={setSearchParams}
          />
        </div>

        {unknownQualifiers.length > 0 && (
          <div className="page-x">
            <UnknownFilterNotice query={query} unknown={unknownQualifiers} index={index} />
          </div>
        )}

        {filtered.length === 0 && (
          <div className="page-x">
            {query.trim().toLowerCase() === "without:usage" && USAGE_OWNERS[type] ? (
              <EmptyState
                title={`No unused ${entityLabels[type].plural.toLowerCase()}`}
                description={`Every one is used by ${USAGE_OWNERS[type]}.`}
              />
            ) : (
              <EmptyState title="No results found" />
            )}
          </div>
        )}

        {visible.length > 0 && (
          // The headings stay in view below the top bar, since a long list outgrows the screen
          <div className="page-x caption sticky top-14 z-10 hidden items-center gap-6 border-b border-border bg-surface py-2 @lg:flex">
            <span className="flex-1">Name</span>
            {type === "test" && <span className="hidden w-32 shrink-0 @xl:block">Cases</span>}
            {columns.map((column) => (
              <span key={column.label} className={`${column.className} shrink-0`}>
                {column.label}
              </span>
            ))}
            <span className={`${DATE_COLUMN_CLASS} shrink-0 justify-end pr-7`}>
              {hasTimestamps && ROW_DATE_LABELS[rowDate]}
            </span>
          </div>
        )}
        <div className="divide-y divide-border/60">
          {visible.map((entity) => (
            <ListRow
              key={entity.key}
              entity={entity}
              type={type}
              setKey={setKey}
              columns={columns}
              date={rowDate}
            />
          ))}
        </div>
      </div>

      {hasHiddenEntities && (
        <div className="page-x flex flex-col items-center gap-3 pt-6 text-sm text-muted">
          <p>
            Showing the first {visible.length} of {filtered.length}
          </p>
          <Button onClick={() => setLoadAll(true)}>
            Load all {filtered.length} {entityLabels[type].plural.toLowerCase()}
          </Button>
        </div>
      )}
    </div>
  );
}
