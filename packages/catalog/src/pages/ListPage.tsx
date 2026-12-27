import * as React from "react";
import { prefetchEntityDetail } from "../api";
import { Link, Navigate, useLocation, useParams, useSearchParams } from "react-router-dom";

import { useCatalog } from "../context/CatalogContext";
import { Editable } from "../editable";
import { TestReportSummary } from "../components/testReport";
import {
  decodeRouteSegment,
  entityLabels,
  entityPathToType,
  entityTypeToPath,
  getBasePath,
  getEntityRoute,
} from "../entityTypes";
import { searchToFql } from "../query/fromSearch";
import { queryHref } from "../query/link";
import type { CatalogEntityType, CatalogIndex, EntityPath, EntitySummary } from "../types";
import {
  BUTTON_CLASS,
  Badge,
  Button,
  EmptyState,
  EntityKey,
  PageHeader,
  PageSkeleton,
  RowsSkeleton,
  SearchField,
  Notice,
  getPlainLine,
  ReadAboutLink,
} from "../components/ui";
import { useCatalogIndex } from "../useCatalogIndex";
import { getDependencyNodes, getDependentNodes } from "../dependencyIndex";
import { useDocumentTitle } from "../useDocumentTitle";
import { rememberListSearch } from "../listMemory";
import { formatFullTimestamp, formatRelative } from "../dates";
import { DECODED_JSON_DESCRIPTION, formatVariableType } from "../components/valueFormat";
import { ColorSwatch } from "../components/colorSwatch";
import { Pieces } from "../components/compactValue";
import { readPieces } from "../components/valuePieces";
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
import { FilterMenus, getFilterFacets, type FilterChip } from "../components/filterMenus";
import { SelectMenu } from "../components/menu";
import { NoRollout, RolloutCell } from "../components/rollout";
import {
  describeDifference,
  describePresence,
  getAbsence,
  getSummaryVersions,
} from "../environmentSets";
import {
  ROLLOUT_STATES,
  getRollout,
  getRolloutState,
  matchesRolloutFilter,
  orderEnvironments,
  rolloutToken,
} from "../rolloutState";
import { Icon, KindIcon } from "../components/icons";

const LIST_INITIAL_LIMIT = 1000;

// Rows off screen skip layout and paint until scrolled near, which keeps long lists cheap.
const LIST_ROW_CLASS =
  "group page-x flex scroll-mt-32 items-start gap-4 py-2.5 outline-none transition-colors hover:bg-elevated focus-visible:bg-elevated focus-visible:shadow-[inset_2px_0_0_var(--mv-color-accent)] [content-visibility:auto] [contain-intrinsic-size:auto_41px] @lg:gap-6 @3xl:items-center";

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
  name: "Name, A to Z",
  "-name": "Name, Z to A",
  modified: "Recently changed",
  created: "Recently created",
};

function getSortOrder(sortValue: string | null): SortOrder {
  if (sortValue === "-name" || sortValue === "name:desc" || sortValue === "desc") return "-name";
  if (sortValue === "modified" || sortValue === "-modified") return "modified";
  if (sortValue === "created" || sortValue === "-created") return "created";

  return "name";
}

/** The commit a row shows and a date sort orders by: when it was created, or last changed */
type RowDate = "lastModified" | "created";

function getRowDate(sortOrder: SortOrder): RowDate {
  return sortOrder === "created" ? "created" : "lastModified";
}

/** What has no commit yet is newer than anything that has one */
function getTime(entity: EntitySummary, date: RowDate) {
  const time = Date.parse(entity[date]?.timestamp || "");

  return Number.isNaN(time) ? Infinity : time;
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
export function getFilterChips(
  index: CatalogIndex,
  entityPath: EntityPath,
  environments?: string[],
): FilterChip[] {
  const type = entityPathToType[entityPath];
  // A filter finds a definition by what any environment says, so each of those counts here too
  const entities = (index.entities[type] || []).flatMap(getSummaryVersions);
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
    // Where a feature ends up is what most ask of it, so only the last environment has filters
    const last = orderEnvironments(environments).pop();
    const states = new Set(
      entities
        .filter((entity) => entity.rollouts)
        .map((entity) => getRolloutState(getRollout(entity, environments, last))),
    );
    ROLLOUT_STATES.filter((item) => states.has(item.state)).forEach((item) =>
      chips.push({
        label: `${item.label}${last ? ` in ${last}` : ""}`,
        token: rolloutToken(item.state, last),
        group: "Rollout",
      }),
    );
    if (entities.some((entity) => entity.hasVariations))
      chips.push({ label: "With variations", token: "with:variations", group: "Contains" });
    if (entities.some((entity) => entity.hasVariables))
      chips.push({ label: "With variables", token: "with:variables", group: "Contains" });
  }

  if (entityPath === "variables") {
    pushInheritedChips();
    sortValuesOf(entities.map((entity) => entity.variableType)).forEach((variableType) =>
      chips.push({
        label: formatVariableType(variableType)!,
        token: `type:${variableType}`,
        group: "Type",
      }),
    );
    if (entities.some((entity) => entity.isComposed))
      chips.push({ label: "Composed", token: "with:composition", group: "Type" });
  }

  if (entityPath === "attributes") {
    sortValuesOf(entities.map((entity) => entity.attributeType)).forEach((attributeType) =>
      chips.push({
        label: formatVariableType(attributeType)!,
        token: `type:${attributeType}`,
        group: "Type",
      }),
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
      schema: "Schemas",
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

  // Which environments are still without a definition, in a project that promotes from one to the next
  orderEnvironments(environments).forEach((environment) => {
    if (entities.some((entity) => getAbsence(entity.versions, environments, environment)))
      chips.push({
        label: `Not in ${environment}`,
        token: `missing:${environment}`,
        group: "Environment",
      });
  });
  if (entities.some((entity) => entity.environmentsDiffer))
    chips.push({ label: "Differs across environments", token: "with:drift", group: "Status" });
  orderEnvironments(environments).forEach((environment) => {
    if (entities.some((entity) => entity.undone?.includes(environment)))
      chips.push({
        label: `Changed only in ${environment}`,
        token: `undone:${environment}`,
        group: "Status",
      });
  });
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

  if (entityPath !== "tests" && entityPath !== "targets")
    chips.push(...getTargetChips(entities, index.entities.target || []));

  if (entityPath === "features") {
    sortValuesOf(entities.flatMap((entity) => entity.tags || [])).forEach((tag) =>
      chips.push({ label: tag, token: `tag:${tag}`, group: "Tags" }),
    );
  }

  if (entityPath !== "tests") chips.push(...getMetadataChips(entities));

  return chips;
}

/**
 * Every Target of the project, also one that none of the list is in, since that is an answer too.
 * They are known before what each delivers is, so the menu is there while that is worked out.
 */
function getTargetChips(entities: EntitySummary[], targets: EntitySummary[]): FilterChip[] {
  const chips = sortValuesOf(targets.map((target) => target.key)).map((key) => ({
    label: key,
    token: `target:${key}`,
    group: "Targets",
  }));
  if (chips.length > 0 && entities.some((entity) => !entity.targets?.length && !entity.archived))
    chips.push({ label: "None", token: "without:targets", group: "Targets" });
  return chips;
}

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
  owners.forEach((owner) =>
    chips.push({ label: owner, token: qualifierToken("owner", owner), group: "Owner" }),
  );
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
  sortValuesOf(deadlines.map((item) => item.type)).forEach((type) =>
    deadline(getDeadlineLabel(type), `deadline:${type}`, "Type"),
  );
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
  "target",
  "in",
  "missing",
  "undone",
  "inherited",
  "rollout",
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

/** Whether a search needs to know what each Target delivers, which a dev server finds out last */
export function asksForTargets(query: string) {
  return parseSearchQuery(query).qualifiers.some(
    ({ key, value }) =>
      key === "target" || ((key === "with" || key === "without") && value === "targets"),
  );
}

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
    <Notice
      role="status"
      className="mb-4"
      title={
        <>
          <span className="font-mono">{names}</span> {one ? "is not a filter" : "are not filters"},
          so the list ignores {one ? "it" : "them"}
        </>
      }
    >
      {suggestion && (
        <>
          {suggestedQuery ? (
            <Link
              to={{ search: `?${params.toString()}` }}
              replace
              className="font-mono text-primary hover:underline"
            >
              uses:{suggestion.key}
            </Link>
          ) : (
            <code className="font-mono">uses:{suggestion.key}</code>
          )}{" "}
          lists what depends on {suggestion.key}, directly or not.{" "}
        </>
      )}
      <code className="font-mono">usedby:</code> lists what an entity depends on. Other filters are
      tag, target, in, rollout, type, kind, status, variation, variable, owner, deadline, metadata,
      with, without, deprecated and archived.
    </Notice>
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
  /** The project's environments, in its own order, as rollouts are listed */
  environments?: string[];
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
  // The whole name, as "web" is often how another Target's begins
  if (key === "target")
    return (entity.targets || []).some((target) => target.toLowerCase() === value);
  if (key === "in") return listIncludes(entity.environments, value);
  if (key === "missing")
    return (context.environments || []).some(
      (environment) =>
        environment.toLowerCase() === value &&
        Boolean(getAbsence(entity.versions, context.environments, environment)),
    );
  if (key === "undone")
    return (entity.undone || []).some((environment) => environment.toLowerCase() === value);
  if (key === "inherited") return listIncludes(entity.inheritedEnvironments, value);
  if (key === "rollout") return matchesRolloutFilter(entity, value, context.environments);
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
    if (value === "targets") return Boolean(entity.targets?.length);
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
    if (value === "targets") return !entity.targets?.length;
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
  const matches = (entity: EntitySummary) =>
    parsedQuery.qualifiers.every((qualifier) =>
      matchesQualifier(entity, qualifier.key, qualifier.value, related, context),
    ) &&
    (deadlineValues.length === 0 ||
      ((!entity.archived || !byStatus || askedForArchived) &&
        matchesDeadlineFilters(getSummaryDeadlines(entity), deadlineValues, clock))) &&
    parsedQuery.terms.every((term) => getHaystack(entity).includes(term));
  return (entity) => getSummaryVersions(entity).some(matches);
}

export function matchesQuery(entity: EntitySummary, query: string, context?: QueryContext) {
  return createQueryMatcher(query, context)(entity);
}

/** Filters that mean the same for every kind of definition, such as an owner */
const SHARED_FILTERS = new Set(["undone", "missing", "deprecated", "archived", "owner", "with"]);

const DEFINITION_TYPES = [
  "feature",
  "variable",
  "segment",
  "attribute",
  "schema",
  "target",
] as const;

/**
 * How many definitions of each other kind the filters of a list find too, as a page that leads
 * to one list may count all of them. Words are left out, being about the list they are typed in.
 */
export function getMatchesElsewhere(
  index: CatalogIndex,
  type: CatalogEntityType,
  query: string,
  environments?: string[],
) {
  const { terms, qualifiers } = parseSearchQuery(query);
  const isShared = qualifiers.every(({ key }) => SHARED_FILTERS.has(key));
  if (type === "test" || terms.length > 0 || qualifiers.length === 0 || !isShared) return [];
  return DEFINITION_TYPES.filter((other) => other !== type).flatMap((other) => {
    const matches = createQueryMatcher(query, { index, type: other, environments });
    const count = (index.entities[other] || []).filter(matches).length;
    return count > 0 ? [{ type: other, count }] : [];
  });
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
    <>
      {entity.archived && <Badge>archived</Badge>}
      {entity.deprecated && <Badge tone="warning">deprecated</Badge>}
      {entity.promotable === false && <Badge>not promotable</Badge>}
    </>
  );
}

/** "2 features · 1 variable", leaving out what there is none of */
function formatCounts(counts: Array<[count: number | undefined, noun: string]>) {
  return counts
    .filter(([count]) => count)
    .map(([count, noun]) => `${count} ${noun}${count === 1 ? "" : "s"}`)
    .join(" · ");
}

/** Everything that depends on an entity, directly or not */
export function formatDependentCounts(entity: EntitySummary) {
  return formatCounts([
    [entity.usedInFeatureCount, "feature"],
    [entity.usedInVariableCount, "variable"],
  ]);
}

/** What needs attention about a row, beside its key */
function RowBadges(props: { entity: EntitySummary; type: CatalogEntityType }) {
  const { environments } = useCatalog().manifest.projectConfig;
  // A feature says where it is missing in the environment's own column
  const presence =
    (props.type === "feature"
      ? undefined
      : describePresence(props.entity.versions, environments)) ||
    describeDifference(props.entity, environments);
  const clock = getDeadlineClock();
  const pressing = props.entity.deadlines?.length
    ? getMostPressingDeadline(getSummaryDeadlines(props.entity), clock)
    : undefined;

  return (
    <>
      {getStatusBadges(props.entity)}
      {presence && <Badge>{presence}</Badge>}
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
  /** What a cell says, for a column that is no wider than the longest of them */
  text?: (entity: EntitySummary) => string | undefined;
  /** The most it needs, which leaves the rest to the names and what they are */
  maxWidth?: string;
}

function shorten(values: string[], shown = 1) {
  return values.length > shown
    ? `${values.slice(0, shown).join(", ")} +${values.length - shown}`
    : values.join(", ");
}

/** Environments a list has room for: those nearest production, which sorts last */
const ROLLOUT_COLUMNS = 3;

/** How far each feature is rolled out, a column per environment, or one in a project without any */
function getRolloutColumns(environments: string[] | undefined): ListColumn[] {
  if (!environments?.length) {
    return [
      {
        label: "Rollout",
        className: "block w-35",
        cell: (entity) => entity.rollouts && <RolloutCell rollout={entity.rollouts[0]} />,
      },
    ];
  }
  const shown = orderEnvironments(environments).slice(-ROLLOUT_COLUMNS);
  // The last one, production in most projects, stays even on a phone
  const widths = ["block w-35", "hidden w-35 @3xl:block", "hidden w-35 @6xl:block"];
  return shown.map((environment, index) => {
    const position = environments.indexOf(environment);
    return {
      label: environment,
      className: widths[shown.length - 1 - index],
      cell: (entity) => {
        const absence = getAbsence(entity.versions, environments, environment);
        if (absence) return <NoRollout absence={absence} className="text-xs" />;
        return (
          entity.rollouts?.[position] && (
            <RolloutCell rollout={entity.rollouts[position]} environment={environment} />
          )
        );
      },
    };
  });
}

function getAttributeType(entity: EntitySummary) {
  return entity.attributeFormat
    ? `${entity.attributeType} · ${entity.attributeFormat}`
    : formatVariableType(entity.attributeType);
}

function shortenTags(entity: EntitySummary) {
  return shorten(
    sortValues(entity.tags).map((tag) => `#${tag}`),
    2,
  );
}

const COLUMNS = {
  variableType: {
    label: "Type",
    className: "hidden w-32 @xl:block",
    cell: (entity) => (
      <code
        className="font-mono text-xs"
        data-tip={
          entity.variableType === "json" && entity.isComposed ? DECODED_JSON_DESCRIPTION : undefined
        }
      >
        {formatVariableType(entity.variableType, entity.isComposed)}
      </code>
    ),
    text: (entity) => formatVariableType(entity.variableType, entity.isComposed),
  },
  defaultValue: {
    label: "Default",
    className: "hidden w-52 @4xl:block @7xl:w-72",
    cell: (entity) => {
      if (!entity.defaultValue) return null;
      const pieces = readPieces(entity.defaultValue);
      const text = pieces.map((piece) => piece.text).join("");
      return (
        <code className="font-mono text-xs text-text" data-tip={text} data-tip-cut="">
          <ColorSwatch value={text} />
          <Pieces pieces={pieces} />
        </code>
      );
    },
  },
  attributeType: {
    label: "Type",
    className: "hidden w-44 @xl:block",
    cell: (entity) => <code className="font-mono text-xs">{getAttributeType(entity)}</code>,
    text: getAttributeType,
  },
  tags: {
    label: "Tags",
    className: "hidden w-36 @7xl:block",
    cell: (entity) =>
      entity.tags?.length ? (
        <span data-tip={entity.tags.map((tag) => `#${tag}`).join(" ")} data-tip-cut="">
          {shortenTags(entity)}
        </span>
      ) : null,
    text: shortenTags,
  },
  owner: {
    label: "Owner",
    className: "hidden w-32 @5xl:block",
    cell: (entity) =>
      entity.owners?.length ? (
        <span data-tip={entity.owners.join(", ")} data-tip-cut="">
          {shorten(entity.owners)}
        </span>
      ) : null,
    text: (entity) => shorten(entity.owners || []),
  },
  requiredBy: {
    label: "Required by",
    className: "hidden w-36 @5xl:block",
    cell: (entity) => formatDependentCounts(entity),
    text: formatDependentCounts,
  },
  usedBy: {
    label: "Used by",
    className: "hidden w-44 @3xl:block",
    cell: (entity) => formatDependentCounts(entity),
    text: formatDependentCounts,
  },
  /** No definition has to refer to a schema that applications check values with */
  schemaUsedBy: {
    label: "Used by",
    className: "hidden w-44 @3xl:block",
    cell: (entity) =>
      formatDependentCounts(entity) ||
      (entity.targets?.length ? "applications" : entity.usedByCount ? "other schemas" : null),
  },
} satisfies Record<string, ListColumn>;

const TYPE_COLUMNS: Record<CatalogEntityType, ListColumn[]> = {
  feature: [COLUMNS.tags, COLUMNS.owner],
  variable: [
    COLUMNS.variableType,
    COLUMNS.defaultValue,
    COLUMNS.tags,
    COLUMNS.requiredBy,
    COLUMNS.owner,
  ],
  attribute: [COLUMNS.attributeType, COLUMNS.usedBy, COLUMNS.owner],
  segment: [COLUMNS.usedBy, COLUMNS.owner],
  target: [COLUMNS.owner],
  schema: [COLUMNS.tags, COLUMNS.schemaUsedBy, COLUMNS.owner],
  test: [],
};

/** What applications that load a Target's datafiles get from it, counted once for the whole list */
function getContentsColumn(index: CatalogIndex): ListColumn {
  const count = (type: CatalogEntityType) => {
    const counts: Record<string, number> = {};
    for (const entity of index.entities[type] || [])
      for (const target of entity.targets || []) counts[target] = (counts[target] || 0) + 1;
    return counts;
  };
  const features = count("feature");
  const variables = count("variable");
  return {
    label: "Contents",
    className: "hidden w-44 @xl:block",
    cell: (entity) =>
      formatCounts([
        [features[entity.key], "feature"],
        [variables[entity.key], "variable"],
      ]),
  };
}

/** The columns a list needs: one that no definition in the project fills would only be a gap */
function getListColumns(type: CatalogEntityType, index: CatalogIndex, environments?: string[]) {
  const entities = index.entities[type] || [];
  return [
    ...(type === "feature" ? getRolloutColumns(environments) : []),
    ...(type === "target" ? [getContentsColumn(index)] : []),
    ...TYPE_COLUMNS[type],
  ]
    .filter((column) => entities.some((entity) => column.cell(entity)))
    .map((column) => {
      const { text } = column;
      if (!text) return column;
      const lengths = entities.map((entity) => (text(entity) || "").length);
      // Half a rem holds any letter of these two sizes but the widest few
      return { ...column, maxWidth: `${Math.max(column.label.length, ...lengths) / 2}rem` };
    });
}

/**
 * A narrow list has room for one column beside the name. In the order of a date that is the date,
 * as a list whose order cannot be seen reads as one without any.
 */
const NARROW = {
  date: (isByDate: boolean) =>
    `${isByDate ? "" : "hidden @lg:block"} w-24 shrink-0 whitespace-nowrap text-right`,
  column: (isByDate: boolean) => (isByDate ? "@max-lg:hidden" : ""),
};

/** Row details that are useful but too noisy to show on every row, as hover text. */
function getRowHint(entity: EntitySummary) {
  const targets = sortValues(entity.targets);
  const dependents = formatDependentCounts(entity);

  return (
    [
      entity.rollouts && dependents && `Required by ${dependents}`,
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

/**
 * A definition's key and, after it on the same line, its badges and what it is. The key goes first:
 * whatever has too little room left wraps out of sight. A narrow list puts them below. The
 * namespace the row's group already names recedes.
 */
function RowName(props: {
  entityKey: string;
  namespace?: string;
  badges?: React.ReactNode;
  description?: React.ReactNode;
}) {
  const { namespace, entityKey } = props;
  const rest = namespace ? entityKey.slice(namespace.length) : entityKey;
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-x-2.5 @3xl:-mb-px @3xl:max-h-5.25 @3xl:flex-row @3xl:flex-wrap @3xl:content-start @3xl:items-baseline @3xl:gap-y-2 @3xl:overflow-hidden">
      <div className="flex min-w-0 max-w-full shrink-0 flex-wrap items-baseline gap-x-2 gap-y-1 @3xl:contents">
        <span
          translate="no"
          className="min-w-0 max-w-full font-mono text-ui font-medium leading-5 text-text [overflow-wrap:anywhere] @3xl:shrink-0 @3xl:truncate @3xl:[&_wbr]:hidden"
        >
          {namespace && <span className="font-normal text-faint">{namespace}</span>}
          <EntityKey value={rest} />
        </span>
        {props.badges}
      </div>
      {props.description && (
        <p className="min-w-0 truncate text-ui leading-5 text-muted @3xl:flex-1 @3xl:basis-28">
          {props.description}
        </p>
      )}
    </div>
  );
}

/** Rows are memoized: while typing, most visible entities stay the same between renders. */
const ListRow = React.memo(function ListRow(props: {
  entity: EntitySummary;
  type: CatalogEntityType;
  setKey?: string;
  columns: ListColumn[];
  /** The date on the row's right, the one the list is sorted by when it sorts by a date */
  date: RowDate;
  isByDate: boolean;
  /** Whether others in the list have commits, so that one without is told apart */
  hasCommits: boolean;
  namespace?: string;
}) {
  const { entity, type, setKey } = props;
  const when = (
    <RowDateValue
      entity={entity}
      date={props.date}
      isByDate={props.isByDate}
      hasCommits={props.hasCommits}
    />
  );

  if (type === "test") {
    return <TestListRow entity={entity} setKey={setKey} when={when} namespace={props.namespace} />;
  }

  return (
    <Link
      to={getEntityRoute(type, entity.key, setKey)}
      onMouseEnter={() => prefetchEntityDetail(type, entity.key, setKey)}
      onFocus={() => prefetchEntityDetail(type, entity.key, setKey)}
      data-tip={getRowHint(entity)}
      data-row=""
      className={LIST_ROW_CLASS}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        {type === "feature" && (
          <EnvironmentDot summary={entity} line="font-mono text-ui leading-5" />
        )}
        <RowName
          entityKey={entity.key}
          namespace={props.namespace}
          description={getPlainLine(entity.description)}
          badges={
            <>
              {type === "variable" && entity.isComposed && <Badge>composed</Badge>}
              <RowBadges entity={entity} type={type} />
            </>
          }
        />
      </div>
      {props.columns.map((column) => (
        <span
          key={column.label}
          style={{ maxWidth: column.maxWidth }}
          className={`${column.className} ${NARROW.column(props.isByDate)} shrink-0 truncate text-ui leading-5 text-muted`}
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
  schema: "Schema",
  scenario: "Scenario",
  query: "Query",
};

function TestListRow(props: {
  entity: EntitySummary;
  setKey?: string;
  when: React.ReactNode;
  namespace?: string;
}) {
  const { entity } = props;
  const kind = entity.testKind;
  const count = entity.caseCount ?? 0;
  const unit = kind === "scenario" ? "check" : "case";
  // The key usually names its subject already, as in features.checkout for checkout.
  const subjectIsInKey = Boolean(
    entity.testSubject &&
    (entity.key === entity.testSubject || entity.key.endsWith(`.${entity.testSubject}`)),
  );
  const summary =
    getPlainLine(entity.description) ||
    (kind === "scenario"
      ? "Standalone scenario"
      : subjectIsInKey
        ? undefined
        : `Tests ${TEST_KIND_LABELS[kind || ""]?.toLowerCase() || "entity"} ${entity.testSubject || ""}`);
  // How the spec ended has a place of its own, and any caveats follow what the test is
  const [status, ...caveats] = (entity.testReportStatus || "").split(". ");
  // The cases have a column, so one that they all share goes without their number
  const outcome = status.replace(/^\d+ cases? p/, "P");

  return (
    <Link
      to={getEntityRoute("test", entity.key, props.setKey)}
      onMouseEnter={() => prefetchEntityDetail("test", entity.key, props.setKey)}
      onFocus={() => prefetchEntityDetail("test", entity.key, props.setKey)}
      data-row=""
      className={LIST_ROW_CLASS}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <KindIcon
          kind={kind && kind in KIND_ICONS ? (kind as "feature") : "test"}
          className="mt-0.5 h-4 w-4 text-faint"
        />
        <RowName
          entityKey={entity.key}
          namespace={props.namespace}
          description={[summary, ...caveats].filter(Boolean).join(". ") || undefined}
        />
      </div>
      {entity.testPassed !== undefined && (
        <span
          className={`flex shrink-0 items-center gap-1.5 text-ui leading-5 ${entity.testPassed ? "text-success" : "text-danger"}`}
        >
          <Icon name={entity.testPassed ? "check" : "close"} className="h-3.5 w-3.5" />
          {outcome || (entity.testPassed ? "Passed" : "Failed")}
        </span>
      )}
      {/* An earlier result, or part of one, is no verdict on the definitions as they are */}
      {entity.testPassed === undefined && outcome && (
        <span className="shrink-0 text-ui leading-5 text-muted">{outcome}</span>
      )}
      <span
        data-tip={`${count} ${count === 1 ? unit : `${unit}s`}`}
        className="hidden w-16 shrink-0 text-right text-ui tabular-nums leading-5 text-muted @xl:block"
      >
        {count}
        <span className="sr-only"> {count === 1 ? unit : `${unit}s`}</span>
      </span>
      {props.when}
    </Link>
  );
}

/** The kinds of tests that are definitions with an icon of their own */
const KIND_ICONS: Record<string, true> = { feature: true, segment: true, variable: true };

const ROW_DATE_LABELS: Record<RowDate, string> = {
  lastModified: "Changed",
  created: "Created",
};

/** When the commit a row is about was made: its last change, or the one that created it */
function RowDateValue(props: {
  entity: EntitySummary;
  date: RowDate;
  isByDate: boolean;
  hasCommits: boolean;
}) {
  const commit = props.entity[props.date];

  return (
    <span className={`${NARROW.date(props.isByDate)} text-ui tabular-nums leading-5 text-muted`}>
      {commit && (
        <time
          dateTime={commit.timestamp}
          data-tip={`${ROW_DATE_LABELS[props.date]} ${formatFullTimestamp(commit.timestamp)} by ${commit.author}`}
        >
          {formatRelative(commit.timestamp)}
        </time>
      )}
      {!commit && props.hasCommits && (
        <span className="text-faint" data-tip="Its file has no commit in Git yet">
          uncommitted
        </span>
      )}
    </span>
  );
}

/** Rows under one namespace, or those outside any, which come first and need no heading */
export interface ListGroup {
  /** Its first part with the character after it, such as `accounts.` */
  namespace?: string;
  entities: EntitySummary[];
}

/** Below this a list fits on a screen, where headings would only push rows off it */
const GROUPED_FROM = 12;

/**
 * A list by name split by the first part of its keys, when most keys have one. Other orders
 * would scatter a namespace over many groups, so they stay one list.
 */
export function getListGroups(
  entities: EntitySummary[],
  sortOrder: SortOrder,
  namespaceCharacter: string | undefined,
): ListGroup[] {
  const whole = [{ entities }];
  if (!namespaceCharacter || entities.length < GROUPED_FROM) return whole;
  if (sortOrder !== "name" && sortOrder !== "-name") return whole;

  const groups = new Map<string, EntitySummary[]>();
  const outside: EntitySummary[] = [];
  for (const entity of entities) {
    const end = entity.key.indexOf(namespaceCharacter);
    if (end <= 0) {
      outside.push(entity);
      continue;
    }
    const namespace = entity.key.slice(0, end + namespaceCharacter.length);
    const group = groups.get(namespace);
    if (group) group.push(entity);
    else groups.set(namespace, [entity]);
  }
  // A few namespaces of one or two keys each would be headings with nothing under them
  if (groups.size < 2 || outside.length > entities.length / 2) return whole;
  if ((entities.length - outside.length) / groups.size < 2) return whole;
  return [
    ...(outside.length ? [{ entities: outside }] : []),
    ...[...groups].map(([namespace, grouped]) => ({ namespace, entities: grouped })),
  ];
}

/** Arrow keys, or j and k, move between rows, from the page as well as from a row */
function useRowKeys(ref: React.RefObject<HTMLElement | null>) {
  React.useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
      const target = event.target as HTMLElement;
      const onRow = target.hasAttribute?.("data-row");
      const step =
        event.key === "j" || (onRow && event.key === "ArrowDown")
          ? 1
          : event.key === "k" || (onRow && event.key === "ArrowUp")
            ? -1
            : 0;
      if (!step || (!onRow && target !== document.body && target.id !== "main-content")) return;
      const rows = [...(ref.current?.querySelectorAll<HTMLElement>("[data-row]") || [])];
      const current = rows.indexOf(target);
      const next = rows[current === -1 ? 0 : current + step];
      if (!next) return;
      event.preventDefault();
      next.focus({ preventScroll: true });
      next.scrollIntoView({ block: "nearest" });
    }

    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [ref]);
}

/** What each type is for, for a project that has none of it yet */
const TYPE_INTRODUCTIONS: Record<CatalogEntityType, { text: string; docs: string }> = {
  feature: {
    text: "Features turn functionality on for the right users, with variations and variables of their own.",
    docs: "features",
  },
  variable: {
    text: "Global variables hold configuration that belongs to no single feature, and change by context as features do.",
    docs: "global-variables",
  },
  attribute: {
    text: "Attributes describe the context applications pass, such as a country or a plan.",
    docs: "attributes",
  },
  segment: {
    text: "Segments name a group of users once, so that rules can share it.",
    docs: "segments",
  },
  target: {
    text: "Targets decide which definitions go into the datafile each application loads.",
    docs: "targets",
  },
  schema: {
    text: "Schemas describe the shape of values, for variables and forms alike.",
    docs: "schemas",
  },
  test: {
    text: "Tests check what users get before a change is merged.",
    docs: "testing",
  },
};

function sortValues(values?: string[]) {
  return Array.from(new Set(values || [])).sort((left, right) => left.localeCompare(right));
}

/** What counts as using each type that exports a usage count. */
const USAGE_OWNERS: Partial<Record<CatalogEntityType, string>> = {
  segment: "a feature or variable, directly or through other segments",
  attribute: "a feature or variable, directly or through segments",
  schema: "a feature or variable",
};

/** What a menu of the row takes in rem, and what the sort order and one filter that is on do */
const MENU_WIDTH = 5.75;
const SORT_AND_FILTER_WIDTH = 17.5;

function SearchControls(props: {
  query: string;
  label: string;
  chips: FilterChip[];
  /** How many definitions a query finds, for the counts in the filter menus, once that is known */
  countMatches: (query: string) => number | undefined;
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

  const { chips } = props;
  // Beside the search field only with room for a filter that is on, by how many menus there are and
  // not by what they say, or the row would leave from under the pointer that picks one
  const width = React.useMemo(
    () => getFilterFacets(chips).length * MENU_WIDTH + SORT_AND_FILTER_WIDTH,
    [chips],
  );

  return (
    <div className="flex flex-wrap items-start gap-x-5 gap-y-2">
      <SearchField
        value={props.query}
        onChange={(event) => setQuery(event.target.value, true)}
        placeholder={`Search ${props.label.toLowerCase()}…`}
        className="w-full @3xl:w-72"
      />
      {/* Buttons without an edge line up with the page by their text, also where they wrap */}
      <div
        style={{ flexBasis: `${width}rem` }}
        className="-mx-2 flex min-w-0 max-w-[calc(100%+1rem)] grow flex-wrap items-start gap-y-1 sm:gap-x-2 @3xl:flex-nowrap"
      >
        <div className="contents min-w-0 grow flex-wrap gap-x-2 gap-y-1 @3xl:flex">
          <FilterMenus
            query={props.query}
            chips={chips}
            onChange={setQuery}
            countMatches={props.countMatches}
          />
        </div>
        <div className="ml-auto shrink-0">{props.sort}</div>
      </div>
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
  const { environments } = manifest.projectConfig;
  // The column keeps its heading while history is read, as its dates are on their way
  const isReadingHistory = Boolean(manifest.dev?.pending?.includes("history"));
  const isReadingTargets = Boolean(manifest.dev?.pending?.includes("targets"));
  const isByDate = sortOrder === "created" || sortOrder === "modified";
  // Asked for by what is still being read, rows would only seem to be the answer
  const isWaiting =
    (isByDate && isReadingHistory) || (isReadingTargets && asksForTargets(listQuery));
  const filtered = React.useMemo(
    () =>
      index && listType && !isWaiting
        ? getListEntities(index.entities[listType] || [], listQuery, sortOrder, {
            index,
            type: listType,
            environments,
          })
        : [],
    [index, listType, listQuery, sortOrder, environments, isWaiting],
  );
  const filterChips = React.useMemo(
    () =>
      index && isEntityPath(entityPath) ? getFilterChips(index, entityPath, environments) : [],
    [index, entityPath, environments],
  );
  const columns = React.useMemo(
    () => (index && listType ? getListColumns(listType, index, environments) : []),
    [index, listType, environments],
  );
  const rowsRef = React.useRef<HTMLDivElement | null>(null);
  useRowKeys(rowsRef);
  const countMatches = React.useCallback(
    (countQuery: string) =>
      index && listType && !(isReadingTargets && asksForTargets(countQuery))
        ? (index.entities[listType] || []).filter(
            createQueryMatcher(countQuery, { index, type: listType, environments }),
          ).length
        : undefined,
    [index, listType, environments, isReadingTargets],
  );
  const elsewhere = React.useMemo(
    () =>
      index && listType && !isWaiting
        ? getMatchesElsewhere(index, listType, listQuery, environments)
        : [],
    [index, listType, listQuery, environments, isWaiting],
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
  const hasCommits = !isReadingHistory && index.entities[type].some((entity) => entity[rowDate]);

  const total = index.entities[type].length;
  const plural = entityLabels[type].plural.toLowerCase();
  // Features keep a column with a heading at every width, and so does the order of a date
  const headed = type === "feature" || isByDate;
  const groups = getListGroups(visible, sortOrder, manifest.projectConfig.namespaceCharacter);
  const setSearch = (key: string, value?: string) =>
    setSearchParams(setSearchParam(searchParams, key, value), { replace: true });

  const create = (name?: string) => (
    <Editable kind="create" type={type} setKey={setKey && decodeRouteSegment(setKey)} name={name} />
  );

  return (
    <div>
      <PageHeader
        title={entityLabels[type].plural}
        count={
          total === 0 ? undefined : (
            <>
              {isWaiting || filtered.length === total ? total : `${filtered.length} of ${total}`}
              {elsewhere.length > 0 && (
                <span className="text-ui">
                  {elsewhere.map((other, position) => (
                    <React.Fragment key={other.type}>
                      {position === 0
                        ? ", also "
                        : position === elsewhere.length - 1
                          ? " and "
                          : ", "}
                      <Link
                        to={`${getBasePath(setKey && decodeRouteSegment(setKey))}/${entityTypeToPath[other.type]}?q=${encodeURIComponent(query)}`}
                        className="whitespace-nowrap rounded text-primary outline-none hover:underline hover:underline-offset-4 focus-visible:ring-2 focus-visible:ring-accent"
                      >
                        {other.count}{" "}
                        {entityLabels[other.type][
                          other.count === 1 ? "singular" : "plural"
                        ].toLowerCase()}
                      </Link>
                    </React.Fragment>
                  ))}
                </span>
              )}
            </>
          )
        }
        actions={
          <div className="flex flex-wrap items-center gap-2 empty:hidden">
            {QUERY_TYPES.has(type) && total > 0 && (
              <Link
                to={queryHref(
                  getBasePath(setKey && decodeRouteSegment(setKey)),
                  searchToFql(
                    type as QuerySubject,
                    query,
                    sortOrder,
                    filtered.length < total ? filtered.map((entity) => entity.key) : [],
                  ),
                )}
                className={BUTTON_CLASS}
                data-tip="This list as an FQL report, with its search and its order"
              >
                <KindIcon kind="query" className="h-3.5 w-3.5 text-faint" />
                Open in Query
              </Link>
            )}
            {/* With none yet, it is in the middle of the page instead */}
            {total > 0 && create()}
          </div>
        }
      />

      {type === "test" && manifest.testReport && (
        <div className="page-x pb-5">
          <TestReportSummary report={manifest.testReport} />
        </div>
      )}

      <div className="@container">
        {total > 0 && (
          <div className="page-x pb-3">
            <SearchControls
              query={query}
              label={entityLabels[type].plural}
              chips={filterChips}
              countMatches={countMatches}
              sort={
                <SelectMenu
                  label="Sort order"
                  icon="sort"
                  align="right"
                  value={sortOrder}
                  options={(Object.keys(SORT_LABELS) as SortOrder[]).map((order) => ({
                    value: order,
                    label: SORT_LABELS[order],
                  }))}
                  onChange={(order) => setSearch("sort", order === "name" ? undefined : order)}
                />
              }
              searchParams={searchParams}
              setSearchParams={setSearchParams}
            />
          </div>
        )}

        {unknownQualifiers.length > 0 && (
          <div className="page-x">
            <UnknownFilterNotice query={query} unknown={unknownQualifiers} index={index} />
          </div>
        )}

        {isWaiting && <RowsSkeleton label={`Loading ${plural}`} />}

        {!isWaiting && filtered.length === 0 && (
          <div className="page-x">
            {total === 0 ? (
              <EmptyState
                kind={type}
                title={`No ${plural} yet`}
                description={TYPE_INTRODUCTIONS[type].text}
                action={
                  <>
                    {create()}
                    <ReadAboutLink docs={TYPE_INTRODUCTIONS[type].docs} what={plural} />
                  </>
                }
              />
            ) : query.trim().toLowerCase() === "without:usage" && USAGE_OWNERS[type] ? (
              <EmptyState
                title={`No unused ${plural}`}
                description={`Every one is used by ${USAGE_OWNERS[type]}.`}
                action={<Button onClick={() => setSearch("q")}>Show all {plural}</Button>}
              />
            ) : (
              <EmptyState
                title={
                  <>
                    No {plural} match <span className="font-mono text-ui">{query.trim()}</span>
                  </>
                }
                description="Try a shorter search, or fewer filters."
                action={
                  <>
                    {create(query.trim())}
                    <Button onClick={() => setSearch("q")}>Clear search</Button>
                  </>
                }
              />
            )}
          </div>
        )}

        {visible.length > 0 && (
          // The headings stay in view below the top bar, since a long list outgrows the screen
          <div
            className={`page-x caption sticky top-13 z-10 h-9 items-center gap-4 border-b border-border bg-surface @lg:flex @lg:gap-6 ${headed ? "flex" : "hidden"}`}
          >
            <span className={type === "feature" ? "flex-1 pl-5" : "flex-1"}>Name</span>
            {type === "test" && (
              <span className="hidden w-16 shrink-0 text-right @xl:block">Cases</span>
            )}
            {columns.map((column) => (
              <span
                key={column.label}
                style={{ maxWidth: column.maxWidth }}
                className={`${column.className} ${NARROW.column(isByDate)} shrink-0 truncate`}
              >
                {column.label}
              </span>
            ))}
            <span className={NARROW.date(isByDate)}>
              {(isReadingHistory || hasCommits) && ROW_DATE_LABELS[rowDate]}
            </span>
          </div>
        )}
        <div ref={rowsRef}>
          {groups.map((group) => (
            <section key={group.namespace || ""} aria-label={group.namespace}>
              {group.namespace && (
                <h2
                  translate="no"
                  className={`page-x sticky z-[9] flex h-9 items-center gap-2 border-b border-border/60 bg-surface font-mono text-xs font-medium text-text @lg:top-22 ${headed ? "top-22" : "top-13"}`}
                >
                  {group.namespace.slice(0, -1)}
                  <span className="font-sans font-normal tabular-nums text-faint">
                    {group.entities.length}
                  </span>
                </h2>
              )}
              <div className="divide-y divide-border/60 border-b border-border/60 empty:hidden">
                {group.entities.map((entity) => (
                  <ListRow
                    key={entity.key}
                    entity={entity}
                    type={type}
                    setKey={setKey}
                    columns={columns}
                    date={rowDate}
                    isByDate={isByDate}
                    hasCommits={hasCommits}
                    namespace={group.namespace}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>

      {hasHiddenEntities && (
        <div className="page-x flex flex-col items-center gap-3 pt-6 text-ui text-muted">
          <p>
            Showing the first {visible.length} of {filtered.length}
          </p>
          <Button onClick={() => setLoadAll(true)}>
            Load all {filtered.length} {plural}
          </Button>
        </div>
      )}
    </div>
  );
}
