import * as React from "react";
import { Link, Navigate, Outlet, useLocation, useParams, useSearchParams } from "react-router-dom";

import { CatalogNotFoundError, fetchEntityDetail, fetchIndex, peekEntityDetail } from "../api";
import {
  decodeRouteSegment,
  getBasePath,
  entityTypeToPath,
  entityLabels,
  entityPathToType,
  getEntityListRoute,
  getEntityRoute,
  isEntityPath,
} from "../entityTypes";
import type { CatalogEntityType, EntityDetail, EntitySummary } from "../types";
import {
  BUTTON_CLASS,
  EmptyState,
  EntityKey,
  OverviewChipLink,
  PageHeader,
  PageSkeleton,
  Tabs,
  getLead,
} from "../components/ui";
import { DependencyMapFullView } from "../components/dependencyMap";
import { DeprecatedDependencies, LifecycleBanner } from "../components/insights";
import { useEntityDependencies } from "../components/dependencies";
import { describeDeadline } from "../components/metadata";
import {
  getDeadlineClock,
  getDeadlineLabel,
  getMostPressingDeadline,
  getSummaryDeadlines,
} from "../metadata";
import { EnvironmentDot, describeEnvironmentStatus } from "../components/EnvironmentDot";
import { Icon, KindIcon } from "../components/icons";
import { useCatalog, useRevision } from "../context/CatalogContext";
import { Editable, useDraft, useEditorial, useIsEditorial } from "../editable";
import { queryHref } from "../query/link";
import { whoGetsThisQuery } from "../query/report";
import { formatFullTimestamp, formatRelative } from "../dates";
import { useDocumentTitle } from "../useDocumentTitle";
import { recordRecentEntity } from "../recentEntities";
import { EditLink } from "../components/editLink";
import { describePresence } from "../environmentSets";
import { ENVIRONMENT_PARAM, EnvironmentSwitch, useDetailIn } from "./entityDetail/differences";
import { countItems } from "./entityDetail/shared";
import { countSchemaIssues, countSchemaMutations } from "./entityDetail/SchemaTabs";
import { useShownSummary } from "./entityDetail/summary";
import { countUsage } from "./entityDetail/UsageTab";

// Tabs live in entityDetail/. The router and tests import them from this page.
export { useEntityDetail } from "./entityDetail/shared";
export { OverviewTab } from "./entityDetail/OverviewTab";
export { FeatureRulesTab, FeatureForceTab } from "./entityDetail/RulesTab";
export { VariableOverridesTab } from "./entityDetail/OverridesTab";
export { SchemaMutationsTab, SchemaIssuesTab } from "./entityDetail/SchemaTabs";
export { FeatureVariationsTab } from "./entityDetail/VariationsTab";
export { getVariableSetters, FeatureVariablesTab } from "./entityDetail/VariablesTab";
export { UsageTab } from "./entityDetail/UsageTab";
export { TestsTab } from "./entityDetail/TestsTab";
export { HistoryTab } from "./entityDetail/HistoryTab";

async function copyText(value: string) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return;
    } catch {
      // Fall through for browsers that expose the API but deny access in the current context.
    }
  }

  const textarea = document.createElement("textarea");
  textarea.value = value;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();

  let copied = false;

  try {
    copied = document.execCommand("copy");
  } finally {
    document.body.removeChild(textarea);
  }

  if (!copied) {
    throw new Error("Could not copy entity key");
  }
}

function CopyEntityKeyButton(props: { entityKey: string }) {
  const [status, setStatus] = React.useState<"idle" | "copied" | "error">("idle");
  const resetTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => {
    return () => {
      if (resetTimer.current) {
        clearTimeout(resetTimer.current);
      }
    };
  }, []);

  async function handleCopy() {
    if (resetTimer.current) {
      clearTimeout(resetTimer.current);
    }

    try {
      await copyText(props.entityKey);
      setStatus("copied");
    } catch {
      setStatus("error");
    }

    resetTimer.current = setTimeout(() => {
      setStatus("idle");
      resetTimer.current = null;
    }, 2000);
  }

  const label =
    status === "copied"
      ? `Copied ${props.entityKey}`
      : status === "error"
        ? `Could not copy ${props.entityKey}`
        : `Copy ${props.entityKey}`;

  return (
    <>
      <button
        type="button"
        aria-label={label}
        data-tip={label}
        onClick={handleCopy}
        className={[
          "inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-faint outline-none transition-[color,background-color,opacity]",
          "opacity-100 md:opacity-0 md:group-hover:opacity-100",
          "hover:bg-raised hover:text-text",
          "focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-accent",
          status === "copied"
            ? "bg-emerald-50 text-emerald-700 !opacity-100"
            : status === "error"
              ? "bg-rose-50 text-rose-700 !opacity-100"
              : "",
        ].join(" ")}
      >
        <Icon name={status === "copied" ? "check" : "copy"} className="h-3.5 w-3.5" />
      </button>
      <span className="sr-only" aria-live="polite">
        {status === "copied" ? "Entity key copied" : status === "error" ? "Copy failed" : ""}
      </span>
    </>
  );
}

/** Every two letters in a row, which a mistyped or moved key still mostly shares */
function getLetterPairs(key: string) {
  const pairs = new Map<string, number>();
  for (let index = 0; index < key.length - 1; index++) {
    const pair = key.slice(index, index + 2);
    pairs.set(pair, (pairs.get(pair) || 0) + 1);
  }
  return pairs;
}

/** How alike two keys need to be, from 0 to 1, for one to be what a reader meant by the other */
const ALIKE = 0.45;

/** The keys most like the wanted one, or that hold it, or that it holds */
export function getKeySuggestions(keys: string[], wanted: string) {
  const needle = wanted.toLowerCase();
  const wantedPairs = getLetterPairs(needle);
  return keys
    .map((key) => {
      const candidate = key.toLowerCase();
      let shared = 0;
      for (const [pair, times] of getLetterPairs(candidate)) {
        shared += Math.min(times, wantedPairs.get(pair) || 0);
      }
      const holds = candidate.includes(needle) || needle.includes(candidate);
      const total = Math.max(1, candidate.length + needle.length - 2);
      return { key, score: (2 * shared) / total + (holds ? 0.5 : 0) };
    })
    .filter((item) => item.score >= ALIKE)
    .sort((left, right) => right.score - left.score || left.key.localeCompare(right.key))
    .slice(0, 5)
    .map((item) => item.key);
}

const ENTITY_TABS = new Set([
  "variations",
  "variables",
  "rules",
  "force",
  "overrides",
  "mutations",
  "issues",
  "tests",
  "usage",
  "contents",
  "history",
  "source",
]);

/**
 * Path segments after the entity key that are not a tab. A key pasted with its namespace
 * written as slashes, such as /tests/scenarios/checkout, arrives this way.
 */
export function getExtraKeySegments(pathname: string, entityPath: string, entityKey: string) {
  const segments = pathname.split("/").filter(Boolean);
  const keyIndex = segments.findIndex(
    (segment, index) =>
      segments[index - 1] === entityPath && decodeRouteSegment(segment) === entityKey,
  );
  if (keyIndex === -1) return [];
  const rest = segments.slice(keyIndex + 1).map(decodeRouteSegment);
  return rest.length && !ENTITY_TABS.has(rest[0]) ? rest : [];
}

/** Join extra segments with a slash or a dot, the two namespace characters in use. */
export function findNamespacedKey(keys: string[], entityKey: string, extra: string[]) {
  if (!extra.length) return undefined;
  const candidates = [[entityKey, ...extra].join("/"), [entityKey, ...extra].join(".")];
  return candidates.find((key) => keys.includes(key));
}

function EntityNotFound(props: { type: CatalogEntityType; entityKey: string; setKey?: string }) {
  const [suggestions, setSuggestions] = React.useState<string[]>([]);
  const [redirect, setRedirect] = React.useState<string>();
  const label = entityLabels[props.type];
  const location = useLocation();
  const extra = getExtraKeySegments(
    location.pathname,
    entityTypeToPath[props.type],
    props.entityKey,
  );
  const fullKey = [props.entityKey, ...extra].join("/");
  const revision = useRevision();

  React.useEffect(() => {
    let active = true;
    fetchIndex(props.setKey)
      .then((index) => {
        const keys = (index.entities[props.type] || []).map((entity) => entity.key);
        const match = findNamespacedKey(keys, props.entityKey, extra);
        if (!active) return;
        if (match) setRedirect(getEntityRoute(props.type, match, props.setKey));
        else setSuggestions(getKeySuggestions(keys, fullKey));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [props.type, props.entityKey, props.setKey, fullKey, extra.length, revision]);

  if (redirect) return <Navigate to={redirect} replace />;

  return (
    <div className="page-x flex flex-col items-center py-24 text-center">
      <p className="caption flex items-center gap-1.5">
        <KindIcon kind={props.type} className="h-3.5 w-3.5" />
        Not found
      </p>
      <h1 className="page-title mt-2">
        {label.singular} <span className="font-mono text-[0.92em]">{fullKey}</span> does not exist
      </h1>
      <p className="mt-2 text-sm text-muted">
        It may have been renamed or removed
        {props.setKey ? ", or it may belong to another set." : "."}
      </p>
      {suggestions.length > 0 && (
        <div className="mt-6">
          <p className="caption">Did you mean</p>
          <div className="mt-2 flex flex-wrap justify-center gap-2">
            {suggestions.map((key) => (
              <OverviewChipLink key={key} to={getEntityRoute(props.type, key, props.setKey)}>
                {key}
              </OverviewChipLink>
            ))}
          </div>
        </div>
      )}
      <Link to={getEntityListRoute(props.type, props.setKey)} className={`mt-6 ${BUTTON_CLASS}`}>
        Browse all {label.plural.toLowerCase()}
      </Link>
    </div>
  );
}

/** A tab with nothing in it opens where something can be added to it */
function withRoomForMore<Tab extends { to: string; count?: number }>(tab: Tab): Tab {
  return tab.to === "usage" || tab.to === "contents"
    ? tab
    : { ...tab, count: tab.count || undefined };
}

/** The file itself, for whatever is quicker to type and for all that has no place of its own */
export function SourceTab() {
  if (!useIsEditorial()) return <Navigate to=".." replace />;
  return <Editable kind="source" />;
}

/**
 * Remount per entity so tabs never render with the previous entity's detail. Otherwise a
 * link from a segment straight to a feature's rules would briefly see a segment, and the
 * feature only tabs would redirect to the overview before the new detail loads. The dependency
 * map's full view stays outside, so it stays open while the reader moves from entity to entity
 * inside it.
 */
export function EntityDetailPage() {
  const { entityPath, entityKey, setKey } = useParams();

  return (
    <>
      <EntityDetailView key={[setKey || "", entityPath || "", entityKey || ""].join("\u0000")} />
      <DependencyMapFullView
        type={isEntityPath(entityPath) ? entityPathToType[entityPath] : undefined}
        entityKey={entityKey ? decodeRouteSegment(entityKey) : undefined}
        setKey={setKey ? decodeRouteSegment(setKey) : undefined}
      />
    </>
  );
}

/**
 * The line under an entity's key: what it is, whether users get it, a deadline it has missed and
 * who changed it last. A feature's dot is the one its list row shows.
 */
function EntityByline(props: { detail: EntityDetail; setKey?: string }) {
  const { detail } = props;
  const summary = useShownSummary(detail, props.setKey);
  const status = detail.type === "feature" ? describeEnvironmentStatus(summary) : undefined;
  // A feature's rollout says so for each environment
  const presence =
    detail.type === "feature"
      ? undefined
      : describePresence(detail.perEnvironment?.versions, detail.environments);
  const changed = summary?.lastModified;
  const created = summary?.created;

  return (
    <span className="block overflow-hidden">
      <span className="-ml-5 flex flex-wrap items-center">
        <BylineItem>
          {detail.type === "test" && "scenario" in detail.entity
            ? "Scenario"
            : entityLabels[detail.type].singular}
        </BylineItem>
        {status && (
          <BylineItem>
            <EnvironmentDot summary={summary} tooltip={false} pulse />
            {status}
          </BylineItem>
        )}
        {presence && (
          <BylineItem>{presence.charAt(0).toUpperCase() + presence.slice(1)}</BylineItem>
        )}
        {summary && !summary.archived && <OverdueItem summary={summary} />}
        {changed && (
          <BylineItem
            title={[
              `Changed ${formatFullTimestamp(changed.timestamp)}`,
              ...(created && created.commit !== changed.commit
                ? [`Created ${formatFullTimestamp(created.timestamp)} by ${created.author}`]
                : []),
            ].join("\n")}
          >
            Changed {formatRelative(changed.timestamp)} by {changed.author}
          </BylineItem>
        )}
      </span>
    </span>
  );
}

/** A part of the byline after its dot, which the byline clips at the start of a line */
function BylineItem(props: { title?: string; className?: string; children: React.ReactNode }) {
  return (
    <span
      data-tip={props.title}
      className={`relative inline-flex items-center gap-2 pl-5 before:absolute before:left-2 before:text-faint before:content-['·'] ${props.className || ""}`}
    >
      {props.children}
    </span>
  );
}

/** The deadline missed by the most, since its own card is further down the page */
function OverdueItem(props: { summary: EntitySummary }) {
  const clock = getDeadlineClock();
  const pressing = getMostPressingDeadline(getSummaryDeadlines(props.summary), clock);
  if (!pressing) return null;
  const view = describeDeadline(pressing.deadline, clock);
  if (view.status !== "overdue") return null;
  // The state first, as "Remove overdue" would read as something to press. A name in capitals stays.
  const label = getDeadlineLabel(pressing.deadline.type).replace(/^[A-Z](?![A-Z])/, (letter) =>
    letter.toLowerCase(),
  );
  return <BylineItem className="font-medium text-rose-700">Overdue: {label}</BylineItem>;
}

/**
 * A ready Query report for this feature or global variable: a row per value its conditions
 * compare, a column per environment, as the product manager's "where is it on?" asks.
 */
function WhoGetsThis(props: { type: "feature" | "variable"; entityKey: string; setKey?: string }) {
  const { manifest } = useCatalog();
  const query = whoGetsThisQuery(
    props.type,
    props.entityKey,
    manifest.projectConfig.environments || [],
  );
  return (
    <Link to={queryHref(getBasePath(props.setKey), query)} className={BUTTON_CLASS}>
      <KindIcon kind="query" className="h-3.5 w-3.5 text-faint" />
      Who gets this?
    </Link>
  );
}

function EntityDetailView() {
  const { entityPath, entityKey, setKey: encodedSetKey } = useParams();
  const setKey = encodedSetKey ? decodeRouteSegment(encodedSetKey) : undefined;
  const decodedEntityKey = entityKey ? decodeRouteSegment(entityKey) : undefined;
  // This view remounts per entity, so the cached detail (if any) is always the right one.
  const [loaded, setDetail] = React.useState<EntityDetail | null>(() =>
    isEntityPath(entityPath) && decodedEntityKey
      ? (peekEntityDetail(entityPathToType[entityPath], decodedEntityKey, setKey) ?? null)
      : null,
  );
  // The page shows what one environment has, where they do not all have the same
  const detail = useDraft(useDetailIn(loaded), {
    type: isEntityPath(entityPath) ? entityPathToType[entityPath] : undefined,
    key: decodedEntityKey,
    setKey,
  });
  const [searchParams] = useSearchParams();
  const shownIn = searchParams.get(ENVIRONMENT_PARAM);
  const [error, setError] = React.useState<string | null>(null);
  const [notFound, setNotFound] = React.useState(false);
  const revision = useRevision();
  const isEditorial = useEditorial();
  const dependencies = useEntityDependencies(detail, setKey);
  useDocumentTitle(
    notFound ? "Not found" : decodedEntityKey,
    isEntityPath(entityPath) && entityLabels[entityPathToType[entityPath]].plural,
    setKey,
  );
  // Once, however often what it says changes, which it does with each letter while it is edited
  const { type: viewedType, key: viewedKey } = detail || {};
  React.useEffect(() => {
    if (viewedType && viewedKey) {
      recordRecentEntity({ type: viewedType, key: viewedKey, set: setKey });
    }
  }, [viewedType, viewedKey, setKey]);

  React.useEffect(() => {
    if (!isEntityPath(entityPath) || !decodedEntityKey) {
      return;
    }

    let active = true;
    fetchEntityDetail(entityPathToType[entityPath], decodedEntityKey, setKey)
      .then((value) => {
        if (!active) return;
        setDetail(value);
        setNotFound(false);
        setError(null);
      })
      .catch((err: Error) => {
        if (!active) return;
        if (err instanceof CatalogNotFoundError) {
          // Also of one that was here until now
          setDetail(null);
          setNotFound(true);
        } else setError(err.message);
      });
    return () => {
      active = false;
    };
  }, [entityPath, decodedEntityKey, setKey, revision]);

  if (!isEntityPath(entityPath) || !decodedEntityKey) {
    return <Navigate to="/features" replace />;
  }

  const type = entityPathToType[entityPath];

  // One that is only just made may be here before the Catalog has it
  if (notFound && !detail) {
    return <EntityNotFound type={type} entityKey={decodedEntityKey} setKey={setKey} />;
  }

  if (error) {
    return <EmptyState title="Unable to load entity" description={error} />;
  }

  if (!detail) {
    return (
      <PageSkeleton
        label={`Loading ${entityLabels[type].singular.toLowerCase()}`}
        variant="detail"
      />
    );
  }

  // Tabs with nothing to show are faint and cannot be opened. History is left enabled, since its
  // entries are only known once they load.
  const entity = detail.entity as Record<string, unknown>;
  const tabs = [
    { to: ".", label: "Overview" },
    ...(type === "feature"
      ? [
          { to: "variations", label: "Variations", count: countItems(entity.variations) },
          {
            to: "variables",
            label: "Variables",
            count: Object.keys((entity.variablesSchema as object) || {}).length,
          },
          { to: "rules", label: "Rules", count: countItems(entity.rules) },
          { to: "force", label: "Force", count: countItems(entity.force) },
        ]
      : []),
    ...(type === "variable"
      ? [{ to: "overrides", label: "Overrides", count: countItems(entity.overrides) }]
      : []),
    // A schema has no rules as features do: its mutations change its rules, and its issues check fields against each other.
    ...(type === "schema"
      ? [
          {
            to: "mutations",
            label: "Mutations",
            count: countSchemaMutations(entity, detail.embeddedSchemas),
          },
          {
            to: "issues",
            label: "Issues",
            count: countSchemaIssues(entity, detail.embeddedSchemas),
          },
        ]
      : []),
    ...(type === "feature" || type === "segment" || type === "variable" || type === "schema"
      ? [
          {
            to: "tests",
            label: "Tests",
            count: (detail.tests?.length || 0) + (detail.relatedScenarios?.length || 0),
          },
        ]
      : []),
    ...(type === "target"
      ? [{ to: "contents", label: "Contents", count: countUsage(detail, dependencies) }]
      : type !== "test"
        ? [{ to: "usage", label: "Usage", count: countUsage(detail, dependencies) }]
        : []),
    { to: "history", label: "History" },
    ...(isEditorial ? [{ to: "source", label: "Source" }] : []),
  ];
  const lead = getLead(entity.description);

  return (
    <Editable kind="definition" detail={detail} setKey={setKey}>
      <PageHeader
        // A long key breaks between its words, in lines of even length
        title={
          <Editable kind="key">
            <EntityKey value={detail.key} className="[text-wrap:balance]" />
          </Editable>
        }
        titleAction={<CopyEntityKeyButton entityKey={detail.key} />}
        lead={
          // Of a test, each of its assertions says what it is about instead
          detail.type === "test"
            ? lead
            : (lead || isEditorial) && (
                <Editable kind="text" at={["description"]} label="description" offer>
                  {lead}
                </Editable>
              )
        }
        description={<EntityByline detail={detail} setKey={setKey} />}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <EnvironmentSwitch detail={detail} />
            {(detail.type === "feature" || detail.type === "variable") && (
              <WhoGetsThis type={detail.type} entityKey={detail.key} setKey={setKey} />
            )}
            <EditLink
              sourcePath={detail.sourcePath}
              editLinks={detail.editLinks}
              perEnvironment={detail.perEnvironment}
            />
            <Editable kind="actions" />
          </div>
        }
      />
      <LifecycleBanner
        type={type}
        entity={detail.entity as Record<string, unknown>}
        usage={{
          direct: detail.usedBy?.length || 0,
          indirect: dependencies.usedIndirectlyBy.length,
        }}
      />
      <DeprecatedDependencies detail={detail} setKey={setKey} />
      {/* Going from tab to tab stays in the environment chosen */}
      <Tabs
        // Where there is nothing yet, there is something to add
        items={isEditorial ? tabs.map(withRoomForMore) : tabs}
        search={shownIn ? `?${new URLSearchParams({ [ENVIRONMENT_PARAM]: shownIn })}` : undefined}
      />
      <div className="page-x py-6">
        <Outlet context={{ detail, setKey }} />
      </div>
    </Editable>
  );
}
