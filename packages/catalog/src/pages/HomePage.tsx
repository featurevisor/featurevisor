import * as React from "react";
import { Link, Navigate, useParams } from "react-router-dom";

import { useCatalog } from "../context/CatalogContext";
import { Editable } from "../editable";
import {
  decodeRouteSegment,
  encodeRouteSegment,
  entityTypeToPath,
  getBasePath,
  getEntityRoute,
} from "../entityTypes";
import { EmptyState, OverviewSection, PageSkeleton, ReadAboutLink } from "../components/ui";
import type { CatalogEntityType, CatalogIndex, EntitySummary } from "../types";
import { getHistorySets, summarizeHistoryEntities, useHistory } from "./HistoryPage";
import { ActivityChart } from "../components/activityChart";
import { UnderwaySection } from "../components/underway";
import { getAbsence, getMovement, joinWords } from "../environmentSets";
import { TestReportSummary } from "../components/testReport";
import { RolloutShares } from "../components/rolloutStates";
import { RolloutTable } from "../components/rolloutTable";
import { SetTable } from "../components/setTable";
import {
  countRolloutStates,
  getRollout,
  getRolloutFeatures,
  getRolloutState,
  orderEnvironments,
  rolloutSearch,
  rolloutToken,
} from "../rolloutState";
import { useCatalogIndex } from "../useCatalogIndex";
import { useDocumentTitle } from "../useDocumentTitle";
import { getDeadlineClock, getProjectDeadlines } from "../metadata";
import { ProjectDeadlineList } from "../components/metadata";
import { formatFullTimestamp, formatRelative } from "../dates";

/** How many deadlines the home page shows before linking to the rest */
const COMING_UP_LIMIT = 4;

const ROLLING_OUT_LIMIT = 6;
const RECENT_LIMIT = 6;

interface Finding {
  label: string;
  /** The list it leads to, by what follows the project's or the set's path */
  to: string;
  tone?: "danger" | "warning";
  items: Array<{ type: CatalogEntityType; entity: EntitySummary }>;
  /** When it counts something else than its definitions, such as deadlines */
  count?: number;
}

const FINDING_TONES = { danger: "bg-danger", warning: "bg-warning" };

/**
 * What a look at every definition turned up: how many there are, and the first few by name. A
 * row leads to all of them, and each name to its own page.
 */
function Findings(props: { title: string; findings: Finding[]; setKey?: string }) {
  const findings = props.findings.filter((finding) => finding.items.length > 0);
  if (findings.length === 0) return null;
  const basePath = getBasePath(props.setKey);

  return (
    <OverviewSection title={props.title}>
      <ul className="card @container divide-y divide-border overflow-hidden">
        {findings.map((finding) => (
          <li
            key={finding.label}
            className="relative grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 px-4 py-2.5 text-ui leading-5 transition-colors hover:bg-raised @xl:grid-cols-[15rem_minmax(0,1fr)_auto]"
          >
            <Link
              to={`${basePath}${finding.to}`}
              className="flex min-w-0 items-baseline gap-2.5 text-text outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-accent"
            >
              {finding.tone && (
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 shrink-0 self-center rounded-full ${FINDING_TONES[finding.tone]}`}
                />
              )}
              <span className="min-w-0">{finding.label}</span>
            </Link>
            {/* As many names as fit in the line, which the count beside them completes */}
            <span
              className={`col-span-2 row-start-2 min-w-0 truncate font-mono text-xs leading-5 text-faint @xl:col-span-1 @xl:col-start-2 @xl:row-start-1 ${finding.tone ? "@max-xl:pl-4" : ""}`}
            >
              {finding.items.slice(0, FINDING_NAMES).map(({ type, entity }, index) => (
                <React.Fragment key={`${type}:${entity.key}`}>
                  {index > 0 && ", "}
                  <Link
                    to={getEntityRoute(type, entity.key, props.setKey)}
                    className="relative z-10 text-muted outline-none hover:text-text hover:underline hover:underline-offset-4 focus-visible:text-text focus-visible:underline"
                  >
                    {entity.key}
                  </Link>
                </React.Fragment>
              ))}
            </span>
            <span className="text-right font-medium tabular-nums text-text">
              {finding.count ?? finding.items.length}
            </span>
          </li>
        ))}
      </ul>
    </OverviewSection>
  );
}

/** Names a finding writes out. More would never fit in its line. */
const FINDING_NAMES = 5;

/** A part of the opening sentence that leads to the page behind it */
function SentenceLink(props: {
  to: string;
  tone?: "danger" | "warning";
  children: React.ReactNode;
}) {
  const tone =
    props.tone === "danger"
      ? "text-danger"
      : props.tone === "warning"
        ? "text-warning"
        : "text-text";

  return (
    <Link
      to={props.to}
      className={`whitespace-nowrap rounded-sm font-medium underline decoration-edge decoration-1 underline-offset-[5px] outline-none transition-colors hover:decoration-current focus-visible:ring-2 focus-visible:ring-accent ${tone}`}
    >
      {props.children}
    </Link>
  );
}

/** All there is of something, as a person says it */
function wholeOf(total: number, noun: string) {
  if (total === 1) return `Its only ${noun}`;
  return total === 2 ? `Both ${noun}s` : `All ${count(total, noun)}`;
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
  ).length;
  const production = features.find(
    (entity) => entity.environmentStatusEnvironment,
  )?.environmentStatusEnvironment;
  const where = production ? ` in ${production}` : "";
  const others = (["variable", "segment"] as const).filter((type) => index.counts[type] > 0);
  const cases = manifest.testReport?.cases;
  const passed = manifest.testReport?.passed && manifest.testReport.verification !== "stale";
  const allCases = cases && cases.executed === cases.total && cases.total > 1;
  // Archived ones too, as the sidebar and the list count them
  const total = index.counts.feature;
  const all = (text: string) => <SentenceLink to={`${basePath}/features`}>{text}</SentenceLink>;

  return (
    <div className="max-w-[96ch] text-lead leading-7 text-muted [text-wrap:pretty]">
      {total === 0 ? (
        "No features yet"
      ) : live === 0 ? (
        <>
          {total === 1 ? "Its " : "None of its "}
          {all(total === 1 ? "only feature" : count(total, "feature"))}{" "}
          {total === 1 ? "is not" : "are"} live{where} yet
        </>
      ) : (
        <>
          {live < total
            ? all(`${live} of ${count(total, "feature")}`)
            : all(wholeOf(total, "feature"))}{" "}
          {live === 1 ? "is" : "are"} live{where}
        </>
      )}
      {others.length > 0 && (
        <>
          {/* With nothing live there is nothing for them to be alongside */}
          {live > 0 ? ", alongside " : total > 0 ? ". It also has " : ". It has "}
          {others.map((type, position) => (
            <React.Fragment key={type}>
              {position > 0 && " and "}
              <SentenceLink to={`${basePath}/${entityTypeToPath[type]}`}>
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
          >
            {count(props.failing, "test spec")}
          </SentenceLink>{" "}
          {props.failing === 1 ? "fails" : "fail"}
          {props.overdue > 0 ? " and " : "."}
        </>
      ) : passed ? (
        <>
          <SentenceLink to={`${basePath}/tests`}>
            {allCases ? wholeOf(cases.total, "test case") : "Every reported test"}
          </SentenceLink>{" "}
          {allCases && cases.total > 1 ? "pass" : "passes"}
          {props.overdue > 0 ? ", and " : "."}
        </>
      ) : null}
      {props.overdue > 0 && (
        <>
          <SentenceLink
            to={`${basePath}/deadlines?status=overdue`}
            tone={props.failing > 0 ? "warning" : "danger"}
          >
            {count(props.overdue, "deadline")}
          </SentenceLink>{" "}
          {props.overdue === 1 ? "is" : "are"} overdue.
        </>
      )}
    </div>
  );
}

/** The project's whole history as a small chart, and what changed last */
function Activity(props: { setKey?: string; basePath: string }) {
  const { manifest } = useCatalog();
  const { entries, activity, page } = useHistory(
    props.setKey
      ? `/data/sets/${encodeRouteSegment(props.setKey)}/history`
      : "/data/project/history",
  );
  if (page > 0 && entries.length === 0) return null;

  return (
    <OverviewSection
      title="Activity"
      action={<MoreLink to={`${props.basePath}/history`}>All history</MoreLink>}
    >
      {page === 0 ? (
        <PageSkeleton label="Loading history" variant="timeline" />
      ) : (
        <div className="card overflow-hidden">
          {activity && activity.length > 0 && (
            <div className="border-b border-border px-4 pb-2.5 pt-4">
              <ActivityChart
                activity={activity}
                until={manifest.generatedAt}
                height={68}
                hrefOf={(bar) => `${props.basePath}/history?period=${bar.from}..${bar.to}`}
              />
            </div>
          )}
          <ul className="divide-y divide-border">
            {entries.slice(0, RECENT_LIMIT).map((entry) => {
              const subject = entry.subject || `Changes by ${entry.author}`;
              const commitUrl = manifest.links?.commit;
              const sets = props.setKey ? [] : getHistorySets(entry.entities);
              return (
                <li
                  key={entry.commit}
                  className="flex items-baseline justify-between gap-4 px-4 py-2.5 text-ui leading-5"
                >
                  <div className="min-w-0">
                    {commitUrl ? (
                      <a
                        href={commitUrl.replace("{{hash}}", entry.commit)}
                        target="_blank"
                        rel="noreferrer"
                        data-tip={subject}
                        data-tip-cut=""
                        // Positioned, so that the note for a screen reader is cut with the subject
                        className="relative block truncate rounded text-text underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-accent"
                      >
                        {subject}
                        <span className="sr-only"> (opens in a new tab)</span>
                      </a>
                    ) : (
                      <span data-tip={subject} data-tip-cut="" className="block truncate text-text">
                        {subject}
                      </span>
                    )}
                    <span className="block truncate text-xs leading-5 text-faint">
                      {summarizeHistoryEntities(entry.entities) || "No definitions"}
                      {sets.length > 0 && ` in ${joinWords(sets)}`} by {entry.author}
                    </span>
                  </div>
                  <time
                    dateTime={entry.timestamp}
                    data-tip={formatFullTimestamp(entry.timestamp)}
                    className="shrink-0 text-xs tabular-nums text-faint"
                  >
                    {formatRelative(entry.timestamp)}
                  </time>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </OverviewSection>
  );
}

/** How far the features are, as one bar. The Rollouts page has them one by one. */
function RolloutSummary(props: { index: CatalogIndex; environments?: string[]; basePath: string }) {
  const { index, environments } = props;
  const production = orderEnvironments(environments).pop();

  return (
    <OverviewSection
      title="Rollouts"
      count={production && `in ${production}`}
      action={<MoreLink to={`${props.basePath}/rollouts`}>See every feature</MoreLink>}
    >
      <div className="card @container p-4 sm:p-5">
        <RolloutShares
          counts={countRolloutStates(index.entities.feature || [], environments, production)}
          linkTo={(state) =>
            `${props.basePath}/features?q=${encodeURIComponent(rolloutSearch(state, production, index))}`
          }
        />
      </div>
    </OverviewSection>
  );
}

/** Landing page for the project or one set: how far everything is rolled out, and what to look at */
export function OverviewPage() {
  const { manifest } = useCatalog();
  const { setKey: encodedSetKey } = useParams();
  const setKey = encodedSetKey ? decodeRouteSegment(encodedSetKey) : undefined;
  const basePath = getBasePath(setKey);
  const { index, error } = useCatalogIndex(setKey);
  useDocumentTitle("Overview", setKey);

  if (error) return <EmptyState title="The Catalog could not be loaded" description={error} />;
  if (!index) return <PageSkeleton label="Loading overview" variant="overview" />;

  const { environments } = manifest.projectConfig;
  const of = (type: CatalogEntityType) =>
    (index.entities[type] || []).map((entity) => ({ type, entity }));
  const kept = (type: CatalogEntityType) => of(type).filter((item) => !item.entity.archived);
  const { features, isTable } = getRolloutFeatures(index);
  const production = orderEnvironments(environments).pop();
  const rollingOut = features
    .filter(
      (feature) => getRolloutState(getRollout(feature, environments, production)) === "partial",
    )
    .sort((a, b) =>
      (b.lastModified?.timestamp || "").localeCompare(a.lastModified?.timestamp || ""),
    );
  const failing = of("test").filter((item) => item.entity.testPassed === false);

  // Statuses are worked out now, in the browser, so an export never shows a stale one
  const clock = getDeadlineClock();
  const deadlines = getProjectDeadlines(index, clock);
  const overdue = deadlines.filter((item) => item.status === "overdue");
  const comingUp = deadlines.filter(
    (item) => item.status === "today" || item.status === "upcoming" || item.status === "later",
  );
  // As many as the Deadlines page lists as open, overdue ones too
  const openCount = deadlines.filter((item) => item.status !== "done").length;

  const list = (path: string, filter: string) => `/${path}?q=${encodeURIComponent(filter)}`;
  // Only once a project has tests, or names owners, does a definition without one stand out
  const untested = (type: CatalogEntityType) =>
    index.entities.test?.length ? kept(type).filter((item) => item.entity.hasTests === false) : [];
  const unowned = features.some((entity) => entity.owners?.length)
    ? kept("feature").filter((item) => !item.entity.owners?.length)
    : [];
  const unused = (type: CatalogEntityType) =>
    kept(type).filter((item) => item.entity.usedByCount === 0);
  // Nothing archived is waiting for tests, an owner or a use, so the list leaves it out as well
  const without = (type: CatalogEntityType, what: string) =>
    list(
      entityTypeToPath[type],
      `without:${what}${of(type).length > kept(type).length ? " archived:false" : ""}`,
    );

  const attention: Finding[] = [
    {
      label: "Overdue deadlines",
      to: "/deadlines?status=overdue",
      tone: "danger",
      count: overdue.length,
      items: [
        ...new Map(
          overdue.map(({ type, entity }) => [`${type}:${entity.key}`, { type, entity }]),
        ).values(),
      ],
    },
    {
      label: "Failing test specs",
      to: list("tests", "status:failed"),
      tone: "danger",
      items: failing,
    },
    {
      label: "Depend on deprecated features",
      to: list("features", "with:deprecated-dependency"),
      tone: "warning",
      items: [...kept("feature"), ...kept("variable"), ...kept("segment")].filter(
        (item) => item.entity.dependsOnDeprecated,
      ),
    },
  ];
  const definitions = (
    ["feature", "variable", "segment", "attribute", "schema", "target"] as const
  ).flatMap(kept);
  // What an environment changed for itself, which the environment before it knows nothing of
  const undone = orderEnvironments(environments).map((environment): Finding => {
    const items = definitions.filter(({ entity }) => entity.undone?.includes(environment));
    return {
      label: `Promoting to ${environment} would undo`,
      to: list(entityTypeToPath[items[0]?.type || "feature"], `undone:${environment}`),
      tone: "warning",
      items,
    };
  });
  const [first] = orderEnvironments(environments);
  const housekeeping: Finding[] = [
    {
      // Left over where a promotion could not take them away, or made there and never brought back
      label: `Not in ${first}`,
      to: list("features", `missing:${first}`),
      items: definitions.filter((item) => getAbsence(item.entity.versions, environments, first)),
    },
    {
      label: "Deprecated",
      to: list("features", "deprecated:true"),
      items: [...of("feature"), ...of("variable")].filter((item) => item.entity.deprecated),
    },
    {
      label: "Archived features",
      to: list("features", "archived:true"),
      items: of("feature").filter((item) => item.entity.archived),
    },
    {
      label: "Features without tests",
      to: without("feature", "tests"),
      items: untested("feature"),
    },
    {
      label: "Variables without tests",
      to: without("variable", "tests"),
      items: untested("variable"),
    },
    {
      label: "Features without an owner",
      to: without("feature", "owner"),
      items: unowned,
    },
    ...(["segment", "attribute", "schema"] as const).map((type) => ({
      label: `Unused ${entityTypeToPath[type]}`,
      to: without(type, "usage"),
      items: unused(type),
    })),
  ];

  const { underway, unsure } = getMovement(definitions);
  const actionable = [
    underway.length > 0 && (
      <UnderwaySection
        key="underway"
        title={`On the way to ${production}`}
        items={underway}
        environments={environments || []}
        setKey={setKey}
      />
    ),
    unsure.length > 0 && (
      <UnderwaySection
        key="unsure"
        title="Differs between environments"
        items={unsure}
        environments={environments || []}
        setKey={setKey}
      />
    ),
    !isTable && rollingOut.length > 0 && (
      <OverviewSection
        key="rolling-out"
        title="Rolling out now"
        action={
          rollingOut.length > ROLLING_OUT_LIMIT && (
            <MoreLink to={`${basePath}${list("features", rolloutToken("partial", production))}`}>
              All {rollingOut.length}
            </MoreLink>
          )
        }
      >
        <RolloutTable
          features={rollingOut.slice(0, ROLLING_OUT_LIMIT)}
          environments={environments}
          setKey={setKey}
        />
      </OverviewSection>
    ),
  ].filter(Boolean);
  // Outside a Git repository nothing says what happened
  const hasHistory =
    manifest.dev?.pending?.includes("history") ||
    definitions.some(({ entity }) => entity.lastModified);
  const happening = [
    // First beside what is moving, and first of all on a phone, where there is one column
    [...attention, ...undone].some((finding) => finding.items.length > 0) && (
      <div key="attention" className="max-xl:-order-1">
        <Findings title="Needs attention" findings={[...attention, ...undone]} setKey={setKey} />
      </div>
    ),
    hasHistory && <Activity key="activity" setKey={setKey} basePath={basePath} />,
    comingUp.length > 0 && (
      <OverviewSection
        key="coming-up"
        title="Coming up"
        action={
          <MoreLink to={`${basePath}/deadlines`}>
            {openCount > COMING_UP_LIMIT ? `All ${openCount} open deadlines` : "All deadlines"}
          </MoreLink>
        }
      >
        <ProjectDeadlineList
          items={comingUp.slice(0, COMING_UP_LIMIT)}
          clock={clock}
          setKey={setKey}
        />
      </OverviewSection>
    ),
    manifest.testReport && (
      <OverviewSection
        key="tests"
        title="Test report"
        action={<MoreLink to={`${basePath}/tests`}>All tests</MoreLink>}
      >
        <TestReportSummary report={manifest.testReport} />
      </OverviewSection>
    ),
  ].filter(Boolean);
  // It can wait, so it goes last: under the wider column while that is short, and otherwise in a
  // row of its own under both
  const tidying = housekeeping.some((finding) => finding.items.length > 0) && (
    <Findings key="housekeeping" title="Housekeeping" findings={housekeeping} setKey={setKey} />
  );
  const tidyBeside = actionable.length < 2;
  if (tidying && tidyBeside) actionable.push(tidying);
  // With nothing for the wider column, it takes the first of the other
  const [main, side] =
    actionable.length > 0 ? [actionable, happening] : [happening.slice(0, 1), happening.slice(1)];
  // Below two columns the wrappers step aside, so that every section can take its own place
  const column = "min-w-0 max-xl:contents xl:space-y-10";

  return (
    <div className="page-x pb-10 pt-7">
      <h1 className="page-title">{setKey ? `Set ${setKey}` : "Overview"}</h1>
      <div className="mt-1.5">
        <ProjectSentence
          index={index}
          basePath={basePath}
          overdue={overdue.length}
          failing={failing.length}
        />
      </div>

      <div className="mt-8">
        {features.length === 0 ? (
          <EmptyState
            kind="feature"
            title="Define the first feature"
            description="A feature is a file in the project that says who gets it, in which environment and how far it is rolled out."
            action={
              <>
                <Editable kind="create" type="feature" setKey={setKey} />
                <ReadAboutLink docs="features" what="features" />
              </>
            }
          />
        ) : isTable ? (
          <OverviewSection
            title="Rollouts"
            action={<MoreLink to={`${basePath}/features`}>All features</MoreLink>}
          >
            <RolloutTable features={features} environments={environments} setKey={setKey} />
          </OverviewSection>
        ) : (
          <RolloutSummary index={index} environments={environments} basePath={basePath} />
        )}
      </div>

      {/* What to act on takes the wider column, and what is happening runs beside it. */}
      <div
        className={`mt-10 grid grid-cols-[minmax(0,1fr)] items-start gap-x-8 gap-y-10 ${side.length > 0 ? "xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]" : ""}`}
      >
        <div className={column}>{main}</div>
        {side.length > 0 && <div className={column}>{side}</div>}
        {tidying && !tidyBeside && <div className="xl:col-span-full">{tidying}</div>}
      </div>
    </div>
  );
}

/** From a section to the page that has all of it */
function MoreLink(props: { to: string; children: React.ReactNode }) {
  return (
    <Link
      to={props.to}
      className="shrink-0 rounded text-ui text-primary outline-none hover:underline hover:underline-offset-4 focus-visible:ring-2 focus-visible:ring-accent"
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
  if (manifest.setKeys.length > 1) return <SetsPage />;

  const firstSetKey = manifest.setKeys[0];

  return (
    <Navigate to={firstSetKey ? `/sets/${encodeRouteSegment(firstSetKey)}` : "/history"} replace />
  );
}

/** Landing page of a project that keeps its sets apart: what each comes to, and what changed */
function SetsPage() {
  const { manifest } = useCatalog();
  const { setKeys, counts } = manifest;
  const totalOf = (type: CatalogEntityType) =>
    setKeys.reduce((total, key) => total + (counts[key]?.[type] || 0), 0);
  const others = (["variable", "segment"] as const).filter((type) => totalOf(type) > 0);
  useDocumentTitle("Overview");
  if (manifest.dev?.pending?.includes("definitions"))
    return <PageSkeleton label="Loading overview" variant="overview" />;

  return (
    <div className="page-x pb-10 pt-7">
      <h1 className="page-title">Overview</h1>
      <p className="mt-1.5 max-w-[96ch] text-lead leading-7 text-muted [text-wrap:pretty]">
        {count(setKeys.length, "set")} with {count(totalOf("feature"), "feature")}
        {others.length > 0 &&
          `, alongside ${others.map((type) => count(totalOf(type), type)).join(" and ")}`}
        .
      </p>
      <div className="mt-8 space-y-10">
        <OverviewSection title="Sets">
          <SetTable manifest={manifest} />
        </OverviewSection>
        <Activity basePath="" />
      </div>
    </div>
  );
}
