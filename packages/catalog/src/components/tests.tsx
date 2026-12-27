import * as React from "react";
import { Link, useSearchParams } from "react-router-dom";
import type {
  FeatureAssertion,
  ScenarioAssertion,
  SchemaAssertion,
  SegmentAssertion,
  Test,
  VariableAssertion,
} from "@featurevisor/types";

import { Editable, useDraft, useEditorial, type Path } from "../editable";
import { AssertionContent, getAssertionElementId, TestPermalink } from "./assertions";
import { Badge, EmptyState, EntityKey, LabelValueBadge, MarkdownContent, useLead } from "./ui";
import { entityLabels, getEntityRoute } from "../entityTypes";
import { TestReferences, hasReferences } from "./testNavigation";
import type { CatalogEntityType, EntityDetail, TestReportResult } from "../types";
import {
  describeTestFailure,
  expandTestAssertions,
  findTestReportCase,
  getTestReportCoverage,
  getEarlierReason,
  getTestReportStatus,
  getTestAssertionPermalink,
  NOT_IN_EARLIER_REPORT,
  NOT_IN_REPORT,
  type ExpandedTestAssertion,
} from "../testModel";
import { Icon } from "./icons";
import { WHOLE } from "./assertionParts";
import { useRowKeys } from "./rowKeys";
import { formatFieldPath } from "./valueFormat";

const hasValue = (value: unknown) => value !== undefined;

/** How a whole spec ended, on its heading */
function SpecResult(props: {
  passed: boolean;
  /** Of more cases than one */
  failed?: number;
  verification?: TestReportResult["verification"];
}) {
  if (props.verification !== "current")
    return <Badge>{props.passed ? "Passed" : "Failed"} earlier</Badge>;
  return (
    <Badge tone={props.passed ? "success" : "danger"}>
      <Icon name={props.passed ? "check" : "close"} className="h-3 w-3" />
      {props.passed ? "Passed" : props.failed ? `${props.failed} failed` : "Failed"}
    </Badge>
  );
}

/** How one case ended, at the end of its line. Only a failure stands out. */
function CaseResult(props: { passed: boolean; verification?: TestReportResult["verification"] }) {
  if (props.verification === "current" && !props.passed) {
    return <SpecResult passed={false} verification="current" />;
  }
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap text-xs leading-5 text-muted">
      {props.verification === "current" ? (
        <>
          <Icon name="check" className="h-3 w-3 text-success" />
          Passed
        </>
      ) : (
        `${props.passed ? "Passed" : "Failed"} earlier`
      )}
    </span>
  );
}

function FailureValue(props: { value: unknown; className: string }) {
  if (props.value === undefined) return <span className={props.className}>nothing</span>;
  return (
    <code className={`font-mono text-xs [overflow-wrap:anywhere] ${props.className}`}>
      {typeof props.value === "string" && props.value !== ""
        ? props.value
        : typeof props.value === "number"
          ? String(props.value)
          : JSON.stringify(props.value)}
    </code>
  );
}

/** An issue the runner lists as missing or unexpected, or nothing when the line is not one */
function readReportedIssue(line: string) {
  const [, label, json] = line.match(/^(missing|unexpected): (\{.*\})$/) || [];
  if (!json) return undefined;
  try {
    const { path, code, mutation, message } = JSON.parse(json);
    const place = Array.isArray(path) ? formatFieldPath(path) || WHOLE : path;
    const issue = [place, code, mutation && `from ${mutation}`].filter(Boolean).join(" · ");
    return { label, issue, message };
  } catch {
    return undefined;
  }
}

/** The lines below a failure's first, the issues among them as a case's expected ones read */
function FailureDetail(props: { line: string }) {
  const reported = readReportedIssue(props.line);
  return (
    <span className="block leading-5">
      {reported && <span className="mr-2">{reported.label}</span>}
      <code className="font-mono text-xs text-text [overflow-wrap:anywhere]">
        {reported ? reported.issue : props.line}
      </code>
      {reported?.message && <span className="ml-2">{String(reported.message)}</span>}
    </span>
  );
}

/** What went wrong in a case, a line each, such as `enabled expected false, got true` */
function TestFailures(props: {
  errors: TestReportResult["cases"][number]["errors"];
  /** Results of these definitions, and not of earlier ones */
  current: boolean;
}) {
  const failures = props.errors.flatMap(describeTestFailure);
  if (failures.length === 0) return null;
  const wrong = props.current ? "text-danger" : "text-text";

  return (
    <ul
      className={`space-y-1.5 rounded-md px-3 py-2 text-ui leading-6 text-muted ${
        props.current ? "bg-rose-50" : "bg-raised"
      }`}
    >
      {failures.map(({ scope, name, message, compared }, index) => {
        const [line, ...details] = (message || "")
          .split("\n")
          .map((part) => part.trim())
          .filter(Boolean);
        return (
          <li key={index}>
            {scope && <span className="mr-2 text-text">{scope}</span>}
            {name && (
              <code className="mr-3 font-mono text-xs text-text [overflow-wrap:anywhere]">
                {name}
              </code>
            )}
            {compared ? (
              <>
                expected <FailureValue value={compared.expected} className="text-text" />, got{" "}
                <FailureValue value={compared.actual} className={`font-medium ${wrong}`} />
              </>
            ) : (
              <span className={`${wrong} [overflow-wrap:anywhere]`}>{line}</span>
            )}
            {details.map((detail, detailIndex) => (
              <FailureDetail key={detailIndex} line={detail} />
            ))}
          </li>
        );
      })}
    </ul>
  );
}

/** The feature, segment or variable an entity test spec is written for. */
function getTestSubject(test: Test): { type: CatalogEntityType; key: string } | undefined {
  const record = test as unknown as Record<string, unknown>;

  for (const type of ["feature", "segment", "variable", "schema"] as const) {
    if (typeof record[type] === "string") return { type, key: record[type] as string };
  }

  return undefined;
}

/** Specs with more cases than this start with cases collapsed to one line each. */
const COLLAPSE_AFTER = 3;

function formatSummaryValue(value: unknown) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > 40 ? `${text.slice(0, 39)}…` : text;
}

function pluralize(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

const NO_CASES = "None until there is a value for each of these";

/** What is filled in from a matrix, so that every case has its own */
function getFilledIn(value: unknown) {
  if (typeof value !== "string") return [];
  return [...value.matchAll(/\${{(.+?)}}/g)].map(([, name]) => name.trim());
}

const isFilledIn = (value: unknown) => getFilledIn(value).length > 0;

/**
 * One line describing a collapsed case: where it runs and what it expects.
 * Values filled in from the matrix are left out, as the row shows them or its name says them.
 */
export function getAssertionSummary(
  test: Test,
  assertion: ExpandedTestAssertion["assertion"],
  template?: Record<string, unknown>,
) {
  const parts: string[] = [];
  const authored = assertion as Partial<FeatureAssertion & VariableAssertion & ScenarioAssertion>;
  const fromMatrix = (field: string) => isFilledIn(template?.[field]);
  if (authored.environment && !fromMatrix("environment")) parts.push(`in ${authored.environment}`);
  if (authored.target && !fromMatrix("target")) parts.push(`target ${authored.target}`);
  if (hasValue(authored.at) && !fromMatrix("at")) parts.push(`at ${authored.at}%`);

  if ("feature" in test) {
    const feature = assertion as FeatureAssertion;
    const expects: string[] = [];
    if (hasValue(feature.expectedToBeEnabled))
      expects.push(feature.expectedToBeEnabled ? "enabled" : "disabled");
    if (hasValue(feature.expectedVariation))
      expects.push(`variation ${formatSummaryValue(feature.expectedVariation)}`);
    if (feature.expectedVariables)
      expects.push(pluralize(Object.keys(feature.expectedVariables).length, "variable"));
    if (feature.expectedEvaluations) expects.push("evaluations");
    if (expects.length) parts.push(`expects ${expects.join(", ")}`);
  } else if ("segment" in test) {
    parts.push(
      (assertion as SegmentAssertion).expectedToMatch ? "expects a match" : "expects no match",
    );
  } else if ("schema" in test) {
    const schema = assertion as SchemaAssertion;
    const expects: string[] = [];
    if (schema.expectedIssues)
      expects.push(
        Array.isArray(schema.expectedIssues)
          ? pluralize(schema.expectedIssues.length, "issue")
          : "issues",
      );
    else if (schema.expectedToBeValid !== undefined)
      expects.push(schema.expectedToBeValid ? "valid" : "invalid");
    if (schema.expectedConstraints) expects.push("constraints");
    if (schema.expectedExcluded)
      expects.push(
        Array.isArray(schema.expectedExcluded) && schema.expectedExcluded.length === 0
          ? "nothing excluded"
          : "excluded fields",
      );
    if (expects.length) parts.push(`expects ${expects.join(", ")}`);
  } else {
    const variable = assertion as VariableAssertion;
    if (hasValue(variable.expectedValue))
      parts.push(`expects ${formatSummaryValue(variable.expectedValue)}`);
    if (variable.expectedEvaluation) parts.push("expects evaluation details");
    if (authored.checks?.length) parts.push(pluralize(authored.checks.length, "check"));
  }
  if (authored.children?.length) parts.push(pluralize(authored.children.length, "child instance"));

  return parts.join(" · ");
}

function Chevron(props: { open: boolean }) {
  return (
    <Icon
      name="chevronRight"
      className={`h-3.5 w-3.5 text-faint transition-transform ${props.open ? "rotate-90" : ""}`}
    />
  );
}

interface TestSpecProps {
  test: Test;
  index: number;
  permalinkKey: string;
  selectedPermalink?: string;
  setKey?: string;
  entity?: { type: string; key: string };
  reportSupplied?: boolean;
}

/** A spec on the page of what it is for, where it is a definition of its own all the same */
function OwnTestSpec(props: TestSpecProps) {
  const { test, setKey } = props;
  const own = React.useMemo(() => {
    const { report, ...entity } = test as Test & { report?: TestReportResult };
    return { type: "test", key: test.key, entity, report } as unknown as EntityDetail;
  }, [test]);
  const detail = useDraft(own, { type: "test", key: test.key, setKey }) || own;
  const drafted = React.useMemo(
    () => (detail === own ? test : ({ ...detail.entity, report: own.report } as unknown as Test)),
    [detail, own, test],
  );
  return (
    <Editable kind="definition" detail={detail} setKey={setKey}>
      <TestSpec {...props} test={drafted} />
    </Editable>
  );
}

/** Every assertion there is, with one for each whose matrix has no values yet to make cases of */
function withUnfilled(test: Test, cases: ExpandedTestAssertion[]): ExpandedTestAssertion[] {
  const filled = new Set(cases.map(({ assertionIndex }) => assertionIndex));
  const others = (test.assertions || []).flatMap((assertion, assertionIndex) =>
    filled.has(assertionIndex)
      ? []
      : [{ assertion, assertionIndex, label: assertion.key || String(assertionIndex + 1) }],
  );
  if (others.length === 0) return cases;
  return [...cases, ...others].sort((one, other) => one.assertionIndex - other.assertionIndex);
}

function TestSpec(props: TestSpecProps) {
  const testKey = props.test.key || `test-${props.index + 1}`;
  const isEditorial = useEditorial();
  const getLead = useLead();
  const assertions = isEditorial
    ? withUnfilled(props.test, expandTestAssertions(props.test))
    : expandTestAssertions(props.test);
  const authoredCount = props.test.assertions?.length || 0;
  const hasMatrix = props.test.assertions?.some((assertion) => Boolean(assertion.matrix));
  const assertionKind = "scenario" in props.test ? "case" : "assertion";
  const report = (props.test as unknown as { report?: TestReportResult }).report;
  const coverage = report && getTestReportCoverage(report, props.test, props.setKey);
  // As it was to begin with. What was added since is there to be looked at, and closes no other.
  const [firstCount] = React.useState(authoredCount);
  const rowKeys = useRowKeys(props.test.assertions || []);
  const [collapsible] = React.useState(assertions.length > COLLAPSE_AFTER);
  // Only explicit toggles are stored. Everything else follows the defaults below.
  // Each toggle remembers the permalink selected when it was made. Following a newer
  // permalink into a collapsed case opens it, so the target is rendered before scrolling.
  const [toggled, setToggled] = React.useState<
    Record<string, { open: boolean; selection?: string }>
  >({});
  const items = assertions.map((expanded) => {
    const permalink = getTestAssertionPermalink(props.permalinkKey, expanded.label);
    const result = findTestReportCase(report, props.test, expanded, props.setKey);
    const linked =
      props.selectedPermalink === permalink ||
      Boolean(props.selectedPermalink?.startsWith(`${permalink}:check:`));
    // The first case of a matrix is as open as it was before it had one
    const rowKey = rowKeys[expanded.assertionIndex];
    const id = expanded.caseIndex === undefined ? `${rowKey}` : `${rowKey}.${expanded.caseIndex}`;
    // All of them say the same but for a value or two, so the first is enough to read
    const isOneMore = Boolean(expanded.caseIndex);
    const toggle = toggled[id] ?? (isOneMore ? undefined : toggled[rowKey]);
    const isOpenAtFirst = !isOneMore && (!collapsible || rowKey >= firstCount);
    const open =
      linked && toggle?.selection !== props.selectedPermalink
        ? true
        : (toggle?.open ?? (isOpenAtFirst || linked || result?.passed === false));
    return { id, expanded, permalink, result, open };
  });
  const allOpen = items.every((item) => item.open);
  // The cases of a matrix are one assertion in the file
  const byAssertion = new Map<number, typeof items>();
  for (const item of items) {
    const { assertionIndex } = item.expanded;
    byAssertion.set(assertionIndex, [...(byAssertion.get(assertionIndex) || []), item]);
  }
  // Every name starts at the same place, whatever its number
  const longestLabel = Math.max(...items.map((item) => item.expanded.label.length), 1);
  const passedWhole = Boolean(report?.passed && coverage?.complete && coverage.passed);
  // Every case ran once against these definitions, and some failed
  const failedWhole = Boolean(
    report?.verification === "current" && !report.passed && coverage?.complete && !coverage.passed,
  );
  // What the badge leaves to say
  const reportNote =
    report &&
    [
      !passedWhole && !failedWhole && `${getTestReportStatus(report, props.test, props.setKey)}.`,
      getEarlierReason(report.verification),
    ]
      .filter(Boolean)
      .join(" ");

  const showScenarioName = "scenario" in props.test && props.test.scenario !== testKey;
  // On a spec's own page, name the entity it tests instead of repeating the spec key.
  const subject = !props.entity ? getTestSubject(props.test) : undefined;
  const hasHeader =
    Boolean(props.entity) ||
    showScenarioName ||
    Boolean(report) ||
    props.reportSupplied ||
    props.test.promotable === false ||
    assertionKind === "assertion" ||
    hasMatrix;

  const references = (
    <TestReferences test={props.test} entity={props.entity} setKey={props.setKey} />
  );
  // The own page of a spec starts with all it checks, unless its one case says that right there.
  // Elsewhere the heading says whose spec it is.
  const isOnItsOwn = !props.entity;
  const leadsWithReferences = isOnItsOwn && items.length > 1 && hasReferences({ test: props.test });

  const isMore = hasMatrix && assertions.length !== authoredCount;
  // How many there are, but for what the heading over them has beside it already
  const counts = [
    !leadsWithReferences && assertionKind === "assertion" && pluralize(authoredCount, "assertion"),
    isMore &&
      !(leadsWithReferences && assertionKind === "case") &&
      pluralize(assertions.length, "case"),
  ]
    .filter(Boolean)
    .join(", ");

  const whatFor = subject && (
    <p className="text-ui text-muted">
      Tests {entityLabels[subject.type].singular.toLowerCase()}{" "}
      <Link
        to={getEntityRoute(subject.type, subject.key, props.setKey)}
        className="font-mono text-ui text-primary hover:underline"
      >
        <EntityKey value={subject.key} />
      </Link>
    </p>
  );

  const drawCase = ({ id, expanded, permalink, result, open }: (typeof items)[number]) => {
    const selected = props.selectedPermalink === permalink;
    const assertion = expanded.assertion;
    const bodyId = `${getAssertionElementId(permalink)}-body`;
    // A scenario is its one assertion, which is all that its file has
    const at = "scenario" in props.test ? [] : ["assertions", expanded.assertionIndex];
    const authored = props.test.assertions?.[expanded.assertionIndex];
    // All but those that what it is called says already
    const inName = getFilledIn(authored?.description);
    const matrixValues = Object.entries(expanded.matrixValues || {}).filter(
      ([name]) => !inName.includes(name),
    );
    // What all cases of a matrix are called is said once, above them
    const isToldAbove = Boolean(authored?.matrix) && inName.length === 0;
    const description = isToldAbove ? undefined : assertion.description;
    // A one line description is what the case is called, a longer one follows the name
    const lead = getLead([...at, "description"], description);
    const summary = getAssertionSummary(props.test, assertion, authored as Record<string, unknown>);
    // What it is called is changed where it stands, once there is more of it than its name
    const isNamed =
      isEditorial && open && !authored?.matrix && (Boolean(lead) || !assertion.description);
    const values = matrixValues.map(([key, value]) => (
      <LabelValueBadge key={key} label={key} value={String(value)} compact />
    ));
    // Without anything beside it, the name has the whole line
    const hasAside =
      assertion.promotable === false || (!isToldAbove && values.length > 0) || (!open && summary);

    return (
      <article
        id={getAssertionElementId(permalink)}
        key={id}
        aria-current={selected ? "true" : undefined}
        className={selected ? "rounded-lg outline-2 -outline-offset-1 outline-accent" : ""}
      >
        <header
          className={`py-2.5 pl-4 ${
            !isEditorial
              ? "pr-4"
              : assertionKind === "case"
                ? "pr-11"
                : "pr-18 pointer-coarse:pr-21"
          }`}
        >
          <div className="group flex min-w-0 items-start justify-between gap-3">
            <div
              className={`grid min-w-0 flex-1 gap-x-6 ${
                hasAside ? "@3xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]" : ""
              }`}
            >
              <h3 className="relative flex min-w-0 items-start gap-2 text-ui font-normal leading-5 text-text">
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={bodyId}
                  // All of its line, but for a description that is there to be changed
                  className={`flex items-start gap-2 rounded text-left outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                    isNamed ? "shrink-0 after:absolute after:inset-0" : "w-full"
                  }`}
                  onClick={() =>
                    setToggled((current) => ({
                      ...current,
                      [id]: { open: !open, selection: props.selectedPermalink },
                    }))
                  }
                >
                  <span className="flex h-5 shrink-0 items-center">
                    <Chevron open={open} />
                  </span>
                  <span className={lead || isToldAbove ? "sr-only" : ""}>
                    {assertionKind === "case" ? "Case" : "Assertion"}
                    {!lead && !isToldAbove && ` ${expanded.label}`}
                  </span>
                  {(lead || isToldAbove) && (
                    <>
                      {" "}
                      <span
                        className="shrink-0 tabular-nums text-faint"
                        style={{ minWidth: `${longestLabel}ch` }}
                      >
                        {expanded.label}
                      </span>
                      {isToldAbove ? (
                        <span className="flex min-w-0 flex-wrap gap-x-3">
                          {values.length > 0 ? values : NO_CASES}
                        </span>
                      ) : (
                        !isNamed && <span className="min-w-0">{lead}</span>
                      )}
                    </>
                  )}
                </button>
                {isNamed && (
                  <span className="relative min-w-0">
                    <Editable
                      kind="text"
                      at={[...at, "description"]}
                      label="description"
                      offer="with-row"
                      next={[...at, "schema" in props.test ? "value" : "context"]}
                    >
                      {lead}
                    </Editable>
                  </span>
                )}
              </h3>
              {hasAside && (
                <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 self-start pl-[1.375rem] text-xs leading-5 text-muted @3xl:pl-0">
                  {assertion.promotable === false && <Badge>not promotable</Badge>}
                  {!isToldAbove && values}
                  {!open && summary && <span className="min-w-0 flex-1 basis-56">{summary}</span>}
                </div>
              )}
            </div>
            <div className="-my-0.5 flex shrink-0 items-center gap-2">
              <TestPermalink permalink={permalink} label={expanded.label} kind={assertionKind} />
              {/* A complete pass is said once, by the spec's own badge */}
              {result && !(passedWhole && result.passed) && (
                <CaseResult passed={result.passed} verification={report?.verification} />
              )}
              {!result && (report || props.reportSupplied) && (
                <span className="whitespace-nowrap text-xs leading-5 text-muted">
                  {report && report.verification !== "current"
                    ? NOT_IN_EARLIER_REPORT
                    : NOT_IN_REPORT}
                </span>
              )}
            </div>
          </div>
          {description && !lead && (
            <div className="mt-1 pl-[1.375rem]">
              {open && !authored?.matrix ? (
                <Editable kind="text" at={[...at, "description"]} label="description" block>
                  <MarkdownContent value={description} quiet />
                </Editable>
              ) : (
                <MarkdownContent value={description} quiet />
              )}
            </div>
          )}
        </header>

        {open && (
          <div id={bodyId} className="space-y-4 px-4 pb-4 pt-1 @md:pl-[2.375rem]">
            {result && !result.passed && (
              <TestFailures errors={result.errors} current={report?.verification === "current"} />
            )}
            <AssertionContent
              test={props.test}
              assertion={assertion as Record<string, unknown>}
              at={at}
              links={{
                testKey: props.permalinkKey,
                assertionLabel: expanded.label,
                selectedPermalink: props.selectedPermalink,
                setKey: props.setKey,
                ownerVariable: (props.test as { variable?: string }).variable,
              }}
            />
          </div>
        )}
      </article>
    );
  };

  /** What the cases of a matrix have in common, which is said once above them */
  const drawShared = (index: number, at: Path) => {
    const { matrix, description, key } = props.test.assertions?.[index] ?? {};
    if (!matrix) return null;
    // One that is filled in is read in each case
    const isTold = isEditorial || !isFilledIn(description);
    const text = { kind: "text", at: [...at, "description"], label: "description" } as const;
    const lead = getLead(text.at, description);
    return (
      <>
        {isTold && (
          <header className={`pl-4 pt-2.5 ${isEditorial ? "pr-18 pointer-coarse:pr-21" : "pr-4"}`}>
            <h3 className="flex min-w-0 items-start gap-2 pl-[1.375rem] text-ui font-normal leading-5 text-text">
              <span className={lead ? "sr-only" : "shrink-0"}>
                {assertionKind === "case" ? "Case" : "Assertion"} {key || index + 1}
              </span>
              {lead && (
                <span
                  aria-hidden="true"
                  className="shrink-0 tabular-nums text-faint"
                  style={{ minWidth: `${longestLabel}ch` }}
                >
                  {key || index + 1}
                </span>
              )}
              {(lead || !description) && (
                <span className="min-w-0">
                  <Editable {...text} offer="with-row">
                    {lead}
                  </Editable>
                </span>
              )}
            </h3>
            {description && !lead && (
              <div className="mt-1 pl-[1.375rem]">
                <Editable {...text} block>
                  <MarkdownContent value={description} quiet />
                </Editable>
              </div>
            )}
          </header>
        )}
        <Editable kind="assertion" at={at} of="matrix" label="matrix" />
      </>
    );
  };

  const spec = (
    <section className="space-y-3">
      {(hasHeader || items.length > 1) && (
        <header className="flex min-h-6 flex-wrap items-center justify-between gap-x-6 gap-y-2">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-3">
            {leadsWithReferences && (
              <h2 className="section-title">
                {assertionKind === "case" ? "Cases" : "Assertions"}{" "}
                <span className="ml-1 font-sans text-ui font-normal tabular-nums text-faint">
                  {assertionKind === "case" ? items.length : authoredCount}
                </span>
              </h2>
            )}
            {props.entity && (
              <h2 className="font-mono text-ui font-medium [overflow-wrap:anywhere]">
                <EntityKey value={testKey} />
              </h2>
            )}
            {props.entity && (
              <Link
                className="text-xs text-primary hover:underline"
                to={getEntityRoute("test", testKey, props.setKey)}
              >
                Open<span className="sr-only"> {testKey}</span>
              </Link>
            )}
            {!leadsWithReferences && whatFor}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {showScenarioName && (
              <LabelValueBadge
                label="Scenario"
                value={(props.test as { scenario: string }).scenario}
                compact
              />
            )}
            {report &&
              coverage &&
              (report.verification !== "current" ||
                (coverage.complete && report.passed === coverage.passed)) && (
                <SpecResult
                  passed={report.passed}
                  failed={failedWhole && items.length > 1 ? coverage.failed : undefined}
                  verification={report.verification}
                />
              )}
            {report?.environment && (
              <span className="text-xs text-muted">in {report.environment}</span>
            )}
            {!report && props.reportSupplied && <Badge>{NOT_IN_REPORT}</Badge>}
            {props.test.promotable === false && <Badge>not promotable</Badge>}
            {counts && <span className="ml-1 text-xs text-muted">{counts}</span>}
            {items.length > 1 && (
              <button
                type="button"
                className="ml-2 cursor-pointer rounded text-xs font-medium text-muted outline-none transition-colors hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
                onClick={() =>
                  setToggled(
                    Object.fromEntries(
                      items.map((item) => [
                        item.id,
                        { open: !allOpen, selection: props.selectedPermalink },
                      ]),
                    ),
                  )
                }
              >
                {allOpen ? "Collapse all" : "Expand all"}
              </button>
            )}
          </div>
        </header>
      )}

      {reportNote && <p className="text-ui text-muted">{reportNote}</p>}
      {!isOnItsOwn && references}

      {assertions.length === 0 ? (
        <EmptyState
          title={`No ${assertionKind === "case" ? "cases" : "assertions"} in this test spec`}
          action={<Editable kind="add" at={["assertions"]} what="assertion" first />}
        />
      ) : (
        <div className="card @container divide-y divide-border">
          {[...byAssertion].map(([index, cases]) => {
            const listed = cases.map(drawCase);
            // A scenario is its one case, and has it at the root of its file
            const at = "scenario" in props.test ? [] : ["assertions", index];
            return (
              <Editable key={rowKeys[index]} kind="row" at={at} what="assertion">
                {drawShared(index, at)}
                {listed}
              </Editable>
            );
          })}
        </div>
      )}
      {!("scenario" in props.test) && assertions.length > 0 && (
        <Editable kind="add" at={["assertions"]} what="assertion" />
      )}
    </section>
  );
  return leadsWithReferences ? (
    <div className="space-y-10">
      <div className="space-y-6">
        {whatFor}
        {references}
      </div>
      {spec}
    </div>
  ) : (
    spec
  );
}

export function EntityTests(props: {
  tests: Test[];
  setKey?: string;
  entity?: { type: string; key: string };
  allTests?: Test[];
  reportSupplied?: boolean;
}) {
  const [searchParams] = useSearchParams();
  const selectedPermalink = searchParams.get("assertion") || undefined;
  const testKeyCounts = (props.allTests || props.tests).reduce<Map<string, number>>(
    (counts, test, index) => {
      const key = test.key || `test-${index + 1}`;
      counts.set(key, (counts.get(key) || 0) + 1);
      return counts;
    },
    new Map(),
  );

  React.useEffect(() => {
    if (!selectedPermalink) {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      document
        .getElementById(getAssertionElementId(selectedPermalink))
        ?.scrollIntoView({ block: "start" });
    });

    return () => window.cancelAnimationFrame(frame);
  }, [selectedPermalink, props.tests]);

  return (
    <div className="space-y-10">
      {props.tests.map((test, index) => {
        const testKey = test.key || `test-${index + 1}`;
        const permalinkKey =
          (testKeyCounts.get(testKey) || 0) > 1
            ? `${"scenario" in test ? "scenario" : "test"}:${testKey}`
            : testKey;

        const Spec = props.entity ? OwnTestSpec : TestSpec;
        return (
          <Spec
            key={permalinkKey}
            test={test}
            index={index}
            permalinkKey={permalinkKey}
            selectedPermalink={selectedPermalink}
            entity={props.entity}
            setKey={props.setKey}
            reportSupplied={props.reportSupplied}
          />
        );
      })}
    </div>
  );
}
