import * as React from "react";
import { Link, Navigate, useParams } from "react-router-dom";

import { useCatalog } from "../context/CatalogContext";
import {
  decodeRouteSegment,
  encodeRouteSegment,
  entityTypeToPath,
  getBasePath,
  getEntityRoute,
} from "../entityTypes";
import {
  EmptyState,
  EntityChip,
  EntityKey,
  OverviewChipLink,
  OverviewSection,
  PageSkeleton,
  toneClasses,
  type Tone,
} from "../components/ui";
import { Icon, KindIcon, type IconName, type Kind } from "../components/icons";
import type { CatalogEntityType, CatalogIndex, EntitySummary } from "../types";
import { HistoryTimeline } from "./HistoryPage";
import { TestReportSummary } from "../components/testReport";
import { useCatalogIndex } from "../useCatalogIndex";
import { useDocumentTitle } from "../useDocumentTitle";
import { getDeadlineClock, getProjectDeadlines } from "../metadata";
import { ProjectDeadlineList } from "../components/metadata";

/** How many deadlines the home page shows before linking to the rest */
const COMING_UP_LIMIT = 5;

function AttentionRow(props: {
  label: string;
  count: number;
  to: string;
  tone?: "danger" | "warning";
  items?: Array<{ type: CatalogEntityType; entity: EntitySummary }>;
  setKey?: string;
}) {
  if (props.count === 0) return null;
  const items = props.items || [];
  const shown = items.slice(0, ATTENTION_LIMIT);

  return (
    <li className="px-5 py-4">
      <div className="flex items-center gap-2.5">
        <span
          className={`w-7 text-lg font-semibold leading-6 tabular-nums tracking-[-0.02em] ${
            props.tone === "danger"
              ? "text-danger"
              : props.tone === "warning"
                ? "text-warning"
                : "text-text"
          }`}
        >
          {props.count}
        </span>
        <Link
          to={props.to}
          className="rounded text-sm font-medium text-text outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent"
        >
          {props.label}
        </Link>
      </div>
      {shown.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5 pl-[2.375rem]">
          {shown.map(({ type, entity }) => (
            <EntityChip
              key={`${type}:${entity.key}`}
              to={getEntityRoute(type, entity.key, props.setKey)}
              kind={type}
            >
              <EntityKey value={entity.key} />
            </EntityChip>
          ))}
          {items.length > shown.length && (
            <Link to={props.to} className="px-1 text-xs font-medium text-muted hover:text-text">
              {items.length - shown.length} more
            </Link>
          )}
        </div>
      )}
    </li>
  );
}

/** How many definitions a row of Needs attention names before linking to the rest */
const ATTENTION_LIMIT = 6;

/** A part of the opening sentence that leads to the page behind it */
function SentenceLink(props: {
  to: string;
  kind?: Kind;
  tone?: Tone;
  icon?: IconName;
  children: React.ReactNode;
}) {
  return (
    <Link
      to={props.to}
      className={`inline-flex items-center gap-2 whitespace-nowrap rounded-full px-3 py-0.5 align-baseline font-semibold leading-7 outline-none transition-[filter] hover:brightness-110 focus-visible:ring-2 focus-visible:ring-accent ${props.tone ? toneClasses[props.tone] : "bg-slate-100 text-text"}`}
    >
      {props.kind && <KindIcon kind={props.kind} hue className="h-[18px] w-[18px]" />}
      {props.icon && <Icon name={props.icon} className="h-[18px] w-[18px]" />}
      {props.children}
    </Link>
  );
}

const count = (length: number, singular: string, plural = `${singular}s`) =>
  `${length} ${length === 1 ? singular : plural}`;

/**
 * The project in a sentence or two, as a colleague would sum it up: what users get, what it is
 * made of, and what wants a look. Each part links to the page that says more.
 */
function ProjectSentence(props: {
  index: CatalogIndex;
  basePath: string;
  overdue: number;
  failing: number;
}) {
  const { index, basePath } = props;
  const { manifest } = useCatalog();
  const features = (index.entities.feature || []).filter((entity) => !entity.archived);
  const live = features.filter(
    (entity) => entity.environmentStatus === "production" || entity.environmentStatus === "enabled",
  );
  const production = features.find(
    (entity) => entity.environmentStatusEnvironment,
  )?.environmentStatusEnvironment;
  const others = (["variable", "segment"] as const).filter((type) => index.counts[type] > 0);
  const cases = manifest.testReport?.cases;
  const passed = manifest.testReport?.passed && manifest.testReport.verification !== "stale";

  return (
    <div className="max-w-5xl text-lg leading-9 text-muted sm:text-xl sm:leading-10">
      {features.length > 0 ? (
        <>
          <SentenceLink to={`${basePath}/features`} kind="feature">
            {live.length === features.length && live.length > 1
              ? `All ${count(features.length, "feature")}`
              : live.length === features.length
                ? count(1, "feature")
                : `${live.length} of ${count(features.length, "feature")}`}
          </SentenceLink>{" "}
          {live.length === 1 && features.length === 1 ? "is" : "are"} live
          {production ? ` in ${production}` : ""}
        </>
      ) : (
        "No features yet"
      )}
      {others.length > 0 && (
        <>
          , alongside{" "}
          {others.map((type, position) => (
            <React.Fragment key={type}>
              {position > 0 && " and "}
              <SentenceLink to={`${basePath}/${entityTypeToPath[type]}`} kind={type}>
                {count(index.counts[type], type)}
              </SentenceLink>
            </React.Fragment>
          ))}
        </>
      )}
      .{" "}
      {props.failing > 0 ? (
        <>
          <SentenceLink
            to={`${basePath}/tests?q=${encodeURIComponent("status:failed")}`}
            tone="danger"
            icon="warning"
          >
            {count(props.failing, "test spec")}
          </SentenceLink>{" "}
          {props.failing === 1 ? "fails" : "fail"}
          {props.overdue > 0 ? " and " : "."}
        </>
      ) : passed ? (
        <>
          <SentenceLink to={`${basePath}/tests`} tone="success" icon="check">
            {cases && cases.executed === cases.total && cases.total > 1
              ? `All ${count(cases.total, "test case")}`
              : "Every reported test"}
          </SentenceLink>{" "}
          {cases && cases.executed === cases.total && cases.total > 1 ? "pass" : "passes"}
          {props.overdue > 0 ? ", and " : "."}
        </>
      ) : null}
      {props.overdue > 0 && (
        <>
          <SentenceLink
            to={`${basePath}/deadlines?status=overdue`}
            tone={props.failing > 0 ? "warning" : "danger"}
            icon="clock"
          >
            {count(props.overdue, "deadline")}
          </SentenceLink>{" "}
          {props.overdue === 1 ? "is" : "are"} overdue.
        </>
      )}
    </div>
  );
}

/** Where features reach users, as one bar and a legend that counts each part */
function ReachBar(props: { features: EntitySummary[]; basePath: string }) {
  const { manifest } = useCatalog();
  const features = props.features.filter((entity) => entity.environmentStatus);
  if (features.length === 0) return null;

  const environments = manifest.projectConfig.environments || [];
  const { inheritEnvironments } = manifest.projectConfig;
  const production =
    features.find((entity) => entity.environmentStatusEnvironment)?.environmentStatusEnvironment ||
    "production";
  const of = (...statuses: string[]) =>
    features.filter((entity) => statuses.includes(entity.environmentStatus!)).length;
  const parts = [
    {
      label: environments.length ? `Live in ${production}` : "Live",
      count: of("production", "enabled"),
      className: "bg-green-500",
    },
    {
      label: `Live outside ${production} only`,
      count: of("other"),
      className: "bg-amber-500",
    },
    { label: "Off everywhere", count: of("disabled"), className: "bg-slate-400" },
  ].filter((part) => part.count > 0);

  return (
    <div className="card px-5 py-5">
      <div className="flex h-2.5 gap-1" aria-hidden="true">
        {parts.map((part) => (
          <span
            key={part.label}
            className={`min-w-2 rounded-full ${part.className}`}
            style={{ flexGrow: part.count }}
          />
        ))}
      </div>
      <ul className="mt-4 flex flex-wrap gap-x-7 gap-y-2 text-sm">
        {parts.map((part) => (
          <li key={part.label} className="flex items-center gap-2 text-muted">
            <span className={`h-2 w-2 rounded-full ${part.className}`} />
            <span className="font-semibold tabular-nums text-text">{part.count}</span>
            {part.label}
          </li>
        ))}
      </ul>
      {environments.length > 0 && (
        <div className="mt-5 flex flex-wrap items-center gap-1.5 border-t border-border pt-4">
          <span className="mr-1.5 text-[13px] text-faint">Features with rules in</span>
          {environments.map((environment) => (
            <OverviewChipLink
              key={environment}
              to={`${props.basePath}/features?q=${encodeURIComponent(`in:${environment}`)}`}
            >
              {environment}
              {inheritEnvironments?.[environment]?.from && (
                <span className="ml-1 font-normal text-faint">
                  inherits from {inheritEnvironments[environment].from}
                </span>
              )}
            </OverviewChipLink>
          ))}
        </div>
      )}
    </div>
  );
}

/** Landing page for the project or one set: counts, gaps worth attention and recent changes. */
export function OverviewPage() {
  const { manifest } = useCatalog();
  const { setKey: encodedSetKey } = useParams();
  const setKey = encodedSetKey ? decodeRouteSegment(encodedSetKey) : undefined;
  const basePath = getBasePath(setKey);
  const { index, error } = useCatalogIndex(setKey);
  useDocumentTitle("Overview", setKey);

  if (error) return <EmptyState title="Unable to load catalog index" description={error} />;
  if (!index) return <PageSkeleton label="Loading overview" variant="overview" />;

  const features = index.entities.feature || [];
  const variables = index.entities.variable || [];
  const untestedFeatures = features.filter(
    (entity) => entity.hasTests === false && !entity.archived,
  );
  const untestedVariables = variables.filter(
    (entity) => entity.hasTests === false && !entity.archived,
  );
  const deprecated = [
    ...features.map((entity) => ({ type: "feature" as const, entity })),
    ...variables.map((entity) => ({ type: "variable" as const, entity })),
  ].filter((item) => item.entity.deprecated);
  const archived = features.filter((entity) => entity.archived);
  const onDeprecated = [
    ...features.map((entity) => ({ type: "feature" as const, entity })),
    ...variables.map((entity) => ({ type: "variable" as const, entity })),
    ...(index.entities.segment || []).map((entity) => ({ type: "segment" as const, entity })),
  ].filter((item) => item.entity.dependsOnDeprecated && !item.entity.archived);
  const unused = (type: "segment" | "attribute" | "schema") =>
    (index.entities[type] || []).filter((entity) => entity.usedByCount === 0);
  const unusedSegments = unused("segment");
  const unusedAttributes = unused("attribute");
  const unusedSchemas = unused("schema");
  const failingSpecs = (index.entities.test || []).filter((entity) => entity.testPassed === false);
  // Statuses are worked out now, in the browser, so an export never shows a stale one
  const clock = getDeadlineClock();
  const deadlines = getProjectDeadlines(index, clock);
  const overdue = deadlines.filter((item) => item.status === "overdue");
  const overdueEntities = [
    ...new Map(overdue.map((item) => [`${item.type}:${item.entity.key}`, item])).values(),
  ];
  const comingUp = deadlines.filter(
    (item) => item.status === "today" || item.status === "upcoming" || item.status === "later",
  );
  // As many as the Deadlines page lists as open, overdue ones too
  const openCount = deadlines.filter((item) => item.status !== "done").length;
  // Only once a project names owners does a feature without one need attention
  const unownedFeatures = features.some((entity) => entity.owners?.length)
    ? features.filter((entity) => !entity.owners?.length && !entity.archived)
    : [];
  const historyPath = setKey
    ? `/data/sets/${encodeRouteSegment(setKey)}/history`
    : "/data/project/history";
  const hasAttention =
    overdue.length +
      unownedFeatures.length +
      failingSpecs.length +
      untestedFeatures.length +
      untestedVariables.length +
      deprecated.length +
      onDeprecated.length +
      archived.length +
      unusedSegments.length +
      unusedAttributes.length +
      unusedSchemas.length >
    0;

  return (
    <div className="page-x pt-8 lg:pt-10">
      <h1 className="text-[1.75rem] font-bold leading-9 tracking-[-0.024em] text-text">
        {setKey ? `Set ${setKey}` : "Overview"}
      </h1>
      <div className="mt-4">
        <ProjectSentence
          index={index}
          basePath={basePath}
          overdue={overdue.length}
          failing={failingSpecs.length}
        />
      </div>

      {/* What to act on takes the wider column, and what is happening runs beside it. */}
      <div className="mt-10 grid items-start gap-x-8 gap-y-10 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <div className="space-y-10">
          {features.length > 0 && (
            <OverviewSection title="Reach">
              <ReachBar features={features} basePath={basePath} />
            </OverviewSection>
          )}

          {hasAttention && (
            <OverviewSection title="Needs attention">
              <ul className="card divide-y divide-border">
                <AttentionRow
                  label="Overdue deadlines"
                  count={overdue.length}
                  to={`${basePath}/deadlines?status=overdue`}
                  items={overdueEntities.map(({ type, entity }) => ({ type, entity }))}
                  tone="danger"
                  setKey={setKey}
                />
                <AttentionRow
                  label="Failing test specs"
                  count={failingSpecs.length}
                  to={`${basePath}/tests?q=${encodeURIComponent("status:failed")}`}
                  items={failingSpecs.map((entity) => ({ type: "test" as const, entity }))}
                  tone="danger"
                  setKey={setKey}
                />
                <AttentionRow
                  label="Features without tests"
                  count={untestedFeatures.length}
                  to={`${basePath}/features?q=${encodeURIComponent("without:tests")}`}
                  items={untestedFeatures.map((entity) => ({ type: "feature" as const, entity }))}
                  setKey={setKey}
                />
                <AttentionRow
                  label="Variables without tests"
                  count={untestedVariables.length}
                  to={`${basePath}/variables?q=${encodeURIComponent("without:tests")}`}
                  items={untestedVariables.map((entity) => ({ type: "variable" as const, entity }))}
                  setKey={setKey}
                />
                <AttentionRow
                  label="Deprecated features and variables"
                  count={deprecated.length}
                  to={`${basePath}/features?q=${encodeURIComponent("deprecated:true")}`}
                  items={deprecated}
                  tone="warning"
                  setKey={setKey}
                />
                <AttentionRow
                  label="Depend on deprecated features"
                  count={onDeprecated.length}
                  to={`${basePath}/features?q=${encodeURIComponent("with:deprecated-dependency")}`}
                  items={onDeprecated}
                  tone="warning"
                  setKey={setKey}
                />
                <AttentionRow
                  label="Archived features"
                  count={archived.length}
                  to={`${basePath}/features?q=${encodeURIComponent("archived:true")}`}
                  items={archived.map((entity) => ({ type: "feature" as const, entity }))}
                  setKey={setKey}
                />
                {(
                  [
                    ["segment", "segments", unusedSegments],
                    ["attribute", "attributes", unusedAttributes],
                    ["schema", "schemas", unusedSchemas],
                  ] as const
                ).map(([type, path, items]) => (
                  <AttentionRow
                    key={type}
                    label={`Unused ${path}`}
                    count={items.length}
                    to={`${basePath}/${path}?q=${encodeURIComponent("without:usage")}`}
                    items={items.map((entity) => ({ type, entity }))}
                    setKey={setKey}
                  />
                ))}
                <AttentionRow
                  label="Features without an owner"
                  count={unownedFeatures.length}
                  to={`${basePath}/features?q=${encodeURIComponent("without:owner")}`}
                  items={unownedFeatures.map((entity) => ({ type: "feature" as const, entity }))}
                  setKey={setKey}
                />
              </ul>
            </OverviewSection>
          )}
        </div>
        <div className="space-y-10">
          {manifest.testReport && (
            <OverviewSection
              title="Test report"
              action={<MoreLink to={`${basePath}/tests`}>All tests</MoreLink>}
            >
              <TestReportSummary report={manifest.testReport} />
            </OverviewSection>
          )}

          {comingUp.length > 0 && (
            <OverviewSection
              title="Coming up"
              action={
                <MoreLink to={`${basePath}/deadlines`}>
                  {openCount > COMING_UP_LIMIT
                    ? `All ${openCount} open deadlines`
                    : "All deadlines"}
                </MoreLink>
              }
            >
              <ProjectDeadlineList
                items={comingUp.slice(0, COMING_UP_LIMIT)}
                clock={clock}
                setKey={setKey}
              />
            </OverviewSection>
          )}

          <OverviewSection
            title="Recent changes"
            action={<MoreLink to={`${basePath}/history`}>All history</MoreLink>}
          >
            <HistoryTimeline
              path={historyPath}
              setKey={setKey}
              commitUrl={manifest.links?.commit}
              limit={5}
            />
          </OverviewSection>
        </div>
      </div>
    </div>
  );
}

/** From a section to the page that has all of it */
function MoreLink(props: { to: string; children: React.ReactNode }) {
  return (
    <Link
      to={props.to}
      className="shrink-0 rounded text-[13px] font-medium text-muted outline-none transition-colors hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
    >
      {props.children}
    </Link>
  );
}

export function HomePage() {
  const { manifest } = useCatalog();

  if (!manifest.sets) {
    return <OverviewPage />;
  }

  const firstSetKey = manifest.setKeys[0];

  return (
    <Navigate to={firstSetKey ? `/sets/${encodeRouteSegment(firstSetKey)}` : "/history"} replace />
  );
}
