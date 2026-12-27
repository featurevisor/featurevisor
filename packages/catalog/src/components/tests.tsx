import * as React from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import type {
  FeatureAssertion,
  ScenarioAssertion,
  SchemaAssertion,
  SegmentAssertion,
  Test,
  TestCheck,
  VariableAssertion,
} from "@featurevisor/types";

import { Editable, useDraft, useEditorial } from "../editable";
import { Badge, EmptyState, EntityKey, LabelValueBadge, MarkdownContent, getLead } from "./ui";
import { entityLabels, getEntityRoute } from "../entityTypes";
import { TestReferences } from "./testNavigation";
import { CheckSentence, getCheckLogic } from "./checkSentence";
import { ColorSwatch } from "./colorSwatch";
import { formatFieldPath } from "./valueFormat";
import type { CatalogEntityType, EntityDetail, TestReportResult } from "../types";
import {
  describeTestFailure,
  expandTestAssertions,
  findTestReportCase,
  getTestReportCoverage,
  getEarlierReason,
  getTestReportStatus,
  getTestAssertionPermalink,
  getTestCheckDisplayLabel,
  getTestCheckPath,
  getTestCheckPermalink,
  getTestValuePresence,
  NOT_IN_EARLIER_REPORT,
  NOT_IN_REPORT,
  type ExpandedTestAssertion,
  type TestCheckPathPart,
} from "../testModel";
import { Icon } from "./icons";

function getAssertionElementId(permalink: string) {
  return `assertion-${encodeURIComponent(permalink)}`;
}

function hasValue(value: unknown) {
  return value !== undefined;
}

function ValueDisplay(props: { value: unknown }) {
  const presence = getTestValuePresence(props.value);

  if (presence === "missing") {
    return <span className="text-faint">not set</span>;
  }

  if (presence === "null") {
    return <span className="font-mono text-xs [overflow-wrap:anywhere]">null</span>;
  }

  if (typeof props.value === "boolean") {
    return (
      <span className={`font-mono text-xs ${props.value ? "text-success" : "text-muted"}`}>
        {props.value ? "true" : "false"}
      </span>
    );
  }

  if (Array.isArray(props.value)) {
    if (props.value.length === 0) {
      return <span className="text-faint">empty</span>;
    }

    return (
      <div className="flex flex-wrap gap-1">
        {props.value.map((value, index) => (
          <span key={index} className="rounded bg-raised px-1.5 leading-6">
            <ValueDisplay value={value} />
          </span>
        ))}
      </div>
    );
  }

  if (typeof props.value === "object") {
    const entries = Object.entries(props.value as Record<string, unknown>);
    if (entries.length === 0) {
      return <span className="text-faint">empty</span>;
    }

    return (
      // One column for every key, as wide as the longest, so a value stays near its key
      <dl className="grid grid-cols-[fit-content(9rem)_minmax(0,1fr)] gap-x-4 gap-y-0.5 sm:grid-cols-[fit-content(14rem)_minmax(0,1fr)] sm:gap-x-6">
        {entries.map(([key, value]) => (
          <React.Fragment key={key}>
            <dt className="font-mono text-xs leading-6 text-faint [overflow-wrap:anywhere]">
              {key}
            </dt>
            <dd className="min-w-0 text-xs leading-6 [overflow-wrap:anywhere]">
              <ValueDisplay value={value} />
            </dd>
          </React.Fragment>
        ))}
      </dl>
    );
  }

  return (
    <span className="font-mono text-xs [overflow-wrap:anywhere]">
      <ColorSwatch value={props.value} />
      {String(props.value)}
    </span>
  );
}

function isEmptyObject(value: unknown) {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    !Object.keys(value as object).length
  );
}

/** Context and expectations sit side by side; an empty context is only a badge. */
function ContextAndExpected(props: { context: unknown; expected?: Record<string, unknown> }) {
  const hasExpected = Boolean(props.expected && Object.keys(props.expected).length);
  const hasContext = !isEmptyObject(props.context || {});

  if (!hasContext && !hasExpected) return null;

  const isShallow = (value: unknown) =>
    Object.values((value || {}) as Record<string, unknown>).every(
      (item) => item === null || typeof item !== "object",
    );
  const sideBySide =
    hasContext && hasExpected && isShallow(props.context) && isShallow(props.expected);

  return (
    <div className={`grid gap-x-8 gap-y-4 ${sideBySide ? "lg:grid-cols-2" : ""}`}>
      {hasContext && <TestDataPanel title="Context" value={props.context} />}
      {hasExpected && <TestDataPanel title="Expected" value={props.expected} />}
    </div>
  );
}

function ContextBadge(props: { context: unknown }) {
  return isEmptyObject(props.context || {}) ? (
    <LabelValueBadge label="Context" value="none" compact />
  ) : null;
}

function TestDataPanel(props: { title: string; value: unknown; className?: string }) {
  if (!hasValue(props.value)) {
    return null;
  }

  return (
    <section className={`min-w-0 ${props.className || ""}`}>
      <h4 className="caption mb-1">{props.title}</h4>
      <ValueDisplay value={props.value} />
    </section>
  );
}

function TestPermalink(props: {
  permalink: string;
  label: string;
  kind: "assertion" | "case" | "check";
}) {
  const location = useLocation();
  const search = new URLSearchParams(location.search);
  search.set("assertion", props.permalink);

  return (
    <Link
      to={{ pathname: location.pathname, search: `?${search.toString()}` }}
      aria-label={`Link to ${props.kind} ${props.label}`}
      data-tip={`Link to this ${props.kind}`}
      className="inline-flex rounded p-1 text-faint opacity-100 transition-[opacity,color] hover:text-text focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:opacity-0 md:group-hover:opacity-100"
    >
      <Icon name="link" className="h-3.5 w-3.5" />
    </Link>
  );
}

/** Checks as an indented outline. Each line reads as a sentence and groups indent their children. */
function CheckList(props: {
  checks: TestCheck[];
  testKey: string;
  assertionLabel: string;
  selectedPermalink?: string;
  setKey?: string;
  ownerVariable?: string;
  parentLabel?: string;
  parentPath?: TestCheckPathPart[];
}) {
  return (
    <ul className="space-y-0.5">
      {props.checks.map((check, index) => {
        const label = getTestCheckDisplayLabel(check, index, props.parentLabel);
        const checkPath = getTestCheckPath(check, index, props.parentPath);
        const permalink = getTestCheckPermalink(props.testKey, props.assertionLabel, checkPath);
        const selected = props.selectedPermalink === permalink;
        const logic = getCheckLogic(check);

        return (
          <li
            id={getAssertionElementId(permalink)}
            key={permalink}
            aria-current={selected ? "true" : undefined}
            className="scroll-mt-6"
          >
            <div
              className={[
                "group flex min-w-0 items-start justify-between gap-3 rounded-md px-2.5 py-0.5",
                selected ? "bg-accent-surface ring-1 ring-accent" : "hover:bg-raised/60",
              ].join(" ")}
            >
              <div className="min-w-0">
                <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-ui leading-6">
                  {logic && <Badge>{logic.operator.toUpperCase()}</Badge>}
                  {check.key && (
                    <span className="font-mono text-xs text-faint [overflow-wrap:anywhere]">
                      {check.key}
                    </span>
                  )}
                  <CheckSentence
                    check={check}
                    ownerVariable={props.ownerVariable}
                    setKey={props.setKey}
                  />
                </div>
                {check.description && <MarkdownContent value={check.description} quiet />}
              </div>
              <TestPermalink permalink={permalink} label={label} kind="check" />
            </div>
            {logic && (
              <div className="ml-4 border-l border-border pl-2">
                <CheckList
                  {...props}
                  checks={logic.checks}
                  parentLabel={label}
                  parentPath={checkPath}
                />
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function TestChecksPanel(props: {
  checks: TestCheck[] | undefined;
  testKey: string;
  assertionLabel: string;
  selectedPermalink?: string;
  setKey?: string;
  ownerVariable?: string;
  pathPrefix?: TestCheckPathPart[];
}) {
  if (!props.checks) return null;

  return (
    <section className="min-w-0">
      <h4 className="caption mb-1">Checks</h4>
      <div className="-mx-2.5">
        <CheckList {...props} checks={props.checks} parentPath={props.pathPrefix} />
      </div>
    </section>
  );
}

function FeatureAssertionContent(props: { assertion: FeatureAssertion }) {
  const assertion = props.assertion;
  const defaults = {
    ...(hasValue(assertion.defaultVariationValue)
      ? { variation: assertion.defaultVariationValue }
      : {}),
    ...(assertion.defaultVariableValues ? { variables: assertion.defaultVariableValues } : {}),
  };
  const expectations = {
    ...(hasValue(assertion.expectedToBeEnabled) ? { enabled: assertion.expectedToBeEnabled } : {}),
    ...(hasValue(assertion.expectedVariation) ? { variation: assertion.expectedVariation } : {}),
    ...(assertion.expectedVariables ? { variables: assertion.expectedVariables } : {}),
    ...(assertion.expectedEvaluations ? { evaluations: assertion.expectedEvaluations } : {}),
  };

  return (
    <>
      <div className="flex flex-wrap gap-2">
        {assertion.environment && (
          <LabelValueBadge label="Environment" value={assertion.environment} compact />
        )}
        {assertion.target && <LabelValueBadge label="Target" value={assertion.target} compact />}
        {hasValue(assertion.at) && (
          <LabelValueBadge label="Bucket" value={`${assertion.at}%`} compact />
        )}
        <ContextBadge context={assertion.context} />
      </div>

      <div className="space-y-3">
        <ContextAndExpected context={assertion.context} expected={expectations} />
        {Object.keys(defaults).length > 0 && <TestDataPanel title="Defaults" value={defaults} />}
        {assertion.stickyFeatures && (
          <TestDataPanel title="Sticky features" value={assertion.stickyFeatures} />
        )}
        {assertion.stickyVariables && (
          <TestDataPanel title="Sticky variables" value={assertion.stickyVariables} />
        )}
      </div>

      {assertion.children?.length ? (
        <section className="space-y-3 border-t border-border pt-4">
          <h4 className="caption">Child instances</h4>
          <div className="space-y-3">
            {assertion.children.map((child, index) => (
              <div key={index} className="border-l border-edge pl-4">
                <div className="mb-1 text-xs font-medium text-muted">Child {index + 1}</div>
                <ValueDisplay value={child} />
              </div>
            ))}
          </div>
        </section>
      ) : null}
    </>
  );
}

function SegmentAssertionContent(props: { assertion: SegmentAssertion }) {
  return (
    <div className="space-y-4">
      <TestDataPanel title="Context" value={props.assertion.context} />
      <section>
        <h4 className="caption mb-1">Expected</h4>
        <Badge tone={props.assertion.expectedToMatch ? "success" : "neutral"}>
          {props.assertion.expectedToMatch ? "Matches segment" : "Does not match segment"}
        </Badge>
      </section>
    </div>
  );
}

/**
 * A path in a value as a list, written as issues and handles write it, or,
 * before lint says otherwise, as anything else.
 */
function describeExpectedPath(path: unknown) {
  return Array.isArray(path)
    ? formatFieldPath(path) || "(the value)"
    : path
      ? JSON.stringify(path)
      : "";
}

/** What an issue's params or a field's constraints hold, such as `minLength 2, required true`. */
function describeExpectedMembers(members: unknown) {
  return (
    members &&
    typeof members === "object" &&
    Object.entries(members)
      .map(([name, value]) => `${name} ${JSON.stringify(value)}`)
      .join(", ")
  );
}

/** An issue a schema assertion expects, by the fields it gives, as `path · code` and the rest. */
function describeExpectedIssue(issue: NonNullable<SchemaAssertion["expectedIssues"]>[number]) {
  return [
    describeExpectedPath(issue.path),
    issue.code,
    issue.mutation && `from ${issue.mutation}`,
    describeExpectedMembers(issue.params),
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The constraints a schema assertion expects a field to have, as `path · required true`. */
function describeExpectedConstraints(
  expected: NonNullable<SchemaAssertion["expectedConstraints"]>[number],
) {
  const { path, ...constraints } = expected;
  return [describeExpectedPath(path), describeExpectedMembers(constraints)]
    .filter(Boolean)
    .join(" · ");
}

/** A field a schema assertion expects the view to leave out, as `path · excluded`. */
function describeExpectedExcluded(path: unknown) {
  return `${describeExpectedPath(path)} · excluded`;
}

/** What a schema assertion expects, one thing an item, or the value as it is before lint says otherwise. */
function ExpectedList<T>(props: {
  expected: T[];
  describe: (expected: NonNullable<T>) => string;
  message?: (expected: T) => string | undefined;
}) {
  if (!Array.isArray(props.expected)) return <ValueDisplay value={props.expected} />;
  return (
    <ul className="space-y-1">
      {props.expected.map((expected, index) => {
        const message = props.message?.(expected);
        return (
          <li key={index}>
            {expected && typeof expected === "object" ? (
              <code className="font-mono text-xs text-text [overflow-wrap:anywhere]">
                {props.describe(expected)}
              </code>
            ) : (
              <ValueDisplay value={expected} />
            )}
            {message && <p className="text-ui leading-5 text-muted">{message}</p>}
          </li>
        );
      })}
    </ul>
  );
}

function SchemaAssertionContent(props: { assertion: SchemaAssertion }) {
  const { assertion } = props;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {assertion.environment && (
          <LabelValueBadge label="Environment" value={assertion.environment} compact />
        )}
        {assertion.target && <LabelValueBadge label="Target" value={assertion.target} compact />}
      </div>
      {assertion.context && Object.keys(assertion.context).length > 0 && (
        <TestDataPanel title="Context" value={assertion.context} />
      )}
      {assertion.stickyFeatures && (
        <TestDataPanel title="Sticky features" value={assertion.stickyFeatures} />
      )}
      {assertion.stickyVariables && (
        <TestDataPanel title="Sticky variables" value={assertion.stickyVariables} />
      )}
      <TestDataPanel title="Value" value={assertion.value} />
      <section className="space-y-2">
        <h4 className="caption">Expected</h4>
        {assertion.expectedToBeValid !== undefined && !assertion.expectedIssues && (
          <Badge tone={assertion.expectedToBeValid ? "success" : "neutral"}>
            {assertion.expectedToBeValid ? "Valid" : "Invalid"}
          </Badge>
        )}
        {assertion.expectedIssues && (
          <ExpectedList
            expected={assertion.expectedIssues}
            describe={describeExpectedIssue}
            message={(issue) => issue?.message}
          />
        )}
        {assertion.expectedConstraints && (
          <ExpectedList
            expected={assertion.expectedConstraints}
            describe={describeExpectedConstraints}
          />
        )}
        {assertion.expectedExcluded &&
          (Array.isArray(assertion.expectedExcluded) && assertion.expectedExcluded.length === 0 ? (
            <Badge tone="neutral">Nothing excluded</Badge>
          ) : (
            <ExpectedList
              expected={assertion.expectedExcluded}
              describe={describeExpectedExcluded}
            />
          ))}
      </section>
    </div>
  );
}

function VariableAssertionContent(props: {
  assertion: VariableAssertion;
  testKey: string;
  assertionLabel: string;
  selectedPermalink?: string;
  setKey?: string;
  ownerVariable?: string;
}) {
  const defaults = hasValue(props.assertion.defaultVariableValue)
    ? { value: props.assertion.defaultVariableValue }
    : undefined;
  const expectations = {
    ...(hasValue(props.assertion.expectedValue) ? { value: props.assertion.expectedValue } : {}),
    ...(props.assertion.expectedEvaluation
      ? { evaluation: props.assertion.expectedEvaluation }
      : {}),
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {props.assertion.environment && (
          <LabelValueBadge label="Environment" value={props.assertion.environment} compact />
        )}
        {props.assertion.target && (
          <LabelValueBadge label="Target" value={props.assertion.target} compact />
        )}
        {hasValue(props.assertion.at) && (
          <LabelValueBadge
            label="Required feature bucket"
            value={`${props.assertion.at}%`}
            compact
          />
        )}
        <ContextBadge context={props.assertion.context} />
      </div>
      <ContextAndExpected context={props.assertion.context} expected={expectations} />
      <TestChecksPanel
        checks={props.assertion.checks}
        testKey={props.testKey}
        assertionLabel={props.assertionLabel}
        selectedPermalink={props.selectedPermalink}
        setKey={props.setKey}
        ownerVariable={props.ownerVariable}
      />
      <TestDataPanel title="Defaults" value={defaults} />
      {props.assertion.stickyFeatures && (
        <TestDataPanel title="Sticky features" value={props.assertion.stickyFeatures} />
      )}
      {props.assertion.stickyVariables && (
        <TestDataPanel title="Sticky variables" value={props.assertion.stickyVariables} />
      )}
      {props.assertion.children?.length ? (
        <section className="space-y-3 border-t border-border pt-4">
          <h4 className="caption">Child instances</h4>
          <div className="space-y-3">
            {props.assertion.children.map((child, index) => {
              const { checks, ...value } = child;
              return (
                <div key={index} className="space-y-3 border-l border-edge pl-4">
                  <div className="text-xs font-medium text-muted">Child {index + 1}</div>
                  <ValueDisplay value={value} />
                  <TestChecksPanel
                    checks={checks}
                    testKey={props.testKey}
                    assertionLabel={props.assertionLabel}
                    selectedPermalink={props.selectedPermalink}
                    setKey={props.setKey}
                    ownerVariable={props.ownerVariable}
                    pathPrefix={[["child", index]]}
                  />
                </div>
              );
            })}
          </div>
        </section>
      ) : null}
    </div>
  );
}

function ScenarioAssertionContent(props: {
  assertion: ScenarioAssertion;
  testKey: string;
  assertionLabel: string;
  selectedPermalink?: string;
  setKey?: string;
}) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {props.assertion.environment && (
          <LabelValueBadge label="Environment" value={props.assertion.environment} compact />
        )}
        {props.assertion.target && (
          <LabelValueBadge label="Target" value={props.assertion.target} compact />
        )}
        {hasValue(props.assertion.at) && (
          <LabelValueBadge
            label="Required feature bucket"
            value={`${props.assertion.at}%`}
            compact
          />
        )}
        <ContextBadge context={props.assertion.context} />
      </div>
      <ContextAndExpected context={props.assertion.context} />
      <TestChecksPanel
        checks={props.assertion.checks}
        testKey={props.testKey}
        assertionLabel={props.assertionLabel}
        selectedPermalink={props.selectedPermalink}
        setKey={props.setKey}
      />
      {props.assertion.stickyFeatures && (
        <TestDataPanel title="Sticky features" value={props.assertion.stickyFeatures} />
      )}
      {props.assertion.stickyVariables && (
        <TestDataPanel title="Sticky variables" value={props.assertion.stickyVariables} />
      )}
      {props.assertion.children?.length ? (
        <section className="space-y-3 border-t border-border pt-4">
          <h4 className="caption">Child instances</h4>
          <div className="space-y-3">
            {props.assertion.children.map((child, index) => {
              const { checks, ...value } = child;
              return (
                <div key={index} className="space-y-3 border-l border-edge pl-4">
                  <div className="text-xs font-medium text-muted">Child {index + 1}</div>
                  <ValueDisplay value={value} />
                  <TestChecksPanel
                    checks={checks}
                    testKey={props.testKey}
                    assertionLabel={props.assertionLabel}
                    selectedPermalink={props.selectedPermalink}
                    setKey={props.setKey}
                    pathPrefix={[["child", index]]}
                  />
                </div>
              );
            })}
          </div>
        </section>
      ) : null}
    </div>
  );
}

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
    return { label, issue: describeExpectedIssue({ path, code, mutation }), message };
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

function isMatrixTemplate(value: unknown) {
  return typeof value === "string" && value.includes("${{");
}

/**
 * One line describing a collapsed case: where it runs and what it expects.
 * Values filled in from the matrix are left out because the row already shows them.
 */
export function getAssertionSummary(
  test: Test,
  assertion: ExpandedTestAssertion["assertion"],
  template?: Record<string, unknown>,
) {
  const parts: string[] = [];
  const authored = assertion as Partial<FeatureAssertion & VariableAssertion & ScenarioAssertion>;
  const fromMatrix = (field: string) => isMatrixTemplate(template?.[field]);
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

function TestSpec(props: TestSpecProps) {
  const testKey = props.test.key || `test-${props.index + 1}`;
  const isEditorial = useEditorial();
  const assertions = expandTestAssertions(props.test);
  const authoredCount = props.test.assertions?.length || 0;
  const hasMatrix = props.test.assertions?.some((assertion) => Boolean(assertion.matrix));
  const assertionKind = "scenario" in props.test ? "case" : "assertion";
  const report = (props.test as unknown as { report?: TestReportResult }).report;
  const coverage = report && getTestReportCoverage(report, props.test, props.setKey);
  // As it was to begin with. What was added since is there to be looked at, and closes no other.
  const [firstCount] = React.useState(authoredCount);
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
    const toggle = toggled[permalink];
    const open =
      linked && toggle?.selection !== props.selectedPermalink
        ? true
        : (toggle?.open ??
          (!collapsible ||
            linked ||
            result?.passed === false ||
            expanded.assertionIndex >= firstCount));
    return { expanded, permalink, result, open };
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
  // A scenario's own page starts with all it checks. Elsewhere the heading says whose spec it is.
  const leadsWithReferences = "scenario" in props.test && !props.entity;

  const drawCase = ({ expanded, permalink, result, open }: (typeof items)[number]) => {
    const selected = props.selectedPermalink === permalink;
    const assertion = expanded.assertion;
    const bodyId = `${getAssertionElementId(permalink)}-body`;
    // A one line description is what the case is called, a longer one follows the name
    const lead = getLead(assertion.description);
    const summary = getAssertionSummary(
      props.test,
      assertion,
      props.test.assertions?.[expanded.assertionIndex] as Record<string, unknown>,
    );
    const matrixValues = Object.entries(expanded.matrixValues || {});
    // Without anything beside it, the name has the whole line
    const hasAside =
      assertion.promotable === false || matrixValues.length > 0 || (!open && summary);

    return (
      <article
        id={getAssertionElementId(permalink)}
        key={permalink}
        aria-current={selected ? "true" : undefined}
        className={selected ? "rounded-lg outline-2 -outline-offset-1 outline-accent" : ""}
      >
        <header className={`py-2.5 pl-4 ${isEditorial ? "pr-11" : "pr-4"}`}>
          <div className="group flex min-w-0 items-start justify-between gap-3">
            <div
              className={`grid min-w-0 flex-1 gap-x-6 ${
                hasAside ? "@3xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]" : ""
              }`}
            >
              <h3 className="min-w-0 text-ui font-normal leading-5 text-text">
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={bodyId}
                  className="flex w-full items-start gap-2 rounded text-left outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  onClick={() =>
                    setToggled((current) => ({
                      ...current,
                      [permalink]: { open: !open, selection: props.selectedPermalink },
                    }))
                  }
                >
                  <span className="flex h-5 shrink-0 items-center">
                    <Chevron open={open} />
                  </span>
                  {lead ? (
                    <>
                      <span className="sr-only">
                        {assertionKind === "case" ? "Case" : "Assertion"}
                      </span>{" "}
                      <span
                        className="shrink-0 tabular-nums text-faint"
                        style={{ minWidth: `${longestLabel}ch` }}
                      >
                        {expanded.label}
                      </span>
                      <span className="min-w-0">{lead}</span>
                    </>
                  ) : (
                    <span>
                      {assertionKind === "case" ? "Case" : "Assertion"} {expanded.label}
                    </span>
                  )}
                </button>
              </h3>
              {hasAside && (
                <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 pl-[1.375rem] text-xs leading-5 text-muted @3xl:pl-0">
                  {assertion.promotable === false && <Badge>not promotable</Badge>}
                  {matrixValues.map(([key, value]) => (
                    <LabelValueBadge key={key} label={key} value={String(value)} compact />
                  ))}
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
          {assertion.description && !lead && (
            <div className="mt-1 pl-[1.375rem]">
              <MarkdownContent value={assertion.description} quiet />
            </div>
          )}
        </header>

        {open && (
          <div id={bodyId} className="space-y-4 px-4 pb-4 pl-[2.375rem] pt-1">
            {result && !result.passed && (
              <TestFailures errors={result.errors} current={report?.verification === "current"} />
            )}
            <Editable
              kind="assertion"
              at={"scenario" in props.test ? [] : ["assertions", expanded.assertionIndex]}
            >
              <div className="space-y-4">
                {"feature" in props.test ? (
                  <FeatureAssertionContent assertion={assertion as FeatureAssertion} />
                ) : "variable" in props.test ? (
                  <VariableAssertionContent
                    assertion={assertion as VariableAssertion}
                    testKey={props.permalinkKey}
                    assertionLabel={expanded.label}
                    selectedPermalink={props.selectedPermalink}
                    setKey={props.setKey}
                    ownerVariable={(props.test as { variable: string }).variable}
                  />
                ) : "schema" in props.test ? (
                  <SchemaAssertionContent assertion={assertion as SchemaAssertion} />
                ) : "scenario" in props.test ? (
                  <ScenarioAssertionContent
                    assertion={assertion as ScenarioAssertion}
                    testKey={props.permalinkKey}
                    assertionLabel={expanded.label}
                    selectedPermalink={props.selectedPermalink}
                    setKey={props.setKey}
                  />
                ) : (
                  <SegmentAssertionContent assertion={assertion as SegmentAssertion} />
                )}
              </div>
            </Editable>
          </div>
        )}
      </article>
    );
  };

  const spec = (
    <section className="space-y-3">
      {(hasHeader || items.length > 1) && (
        <header className="flex min-h-6 flex-wrap items-center justify-between gap-x-6 gap-y-2">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-3">
            {leadsWithReferences && <h2 className="section-title">Cases</h2>}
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
            {subject && (
              <p className="text-ui text-muted">
                Tests {entityLabels[subject.type].singular.toLowerCase()}{" "}
                <Link
                  to={getEntityRoute(subject.type, subject.key, props.setKey)}
                  className="font-mono text-ui text-primary hover:underline"
                >
                  <EntityKey value={subject.key} />
                </Link>
              </p>
            )}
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
            {(assertionKind === "assertion" || hasMatrix) && (
              <span className="ml-1 text-xs text-muted">
                {[
                  assertionKind === "assertion" && pluralize(authoredCount, "assertion"),
                  hasMatrix && pluralize(assertions.length, "matrix case"),
                ]
                  .filter(Boolean)
                  .join(", ")}
              </span>
            )}
            {items.length > 1 && (
              <button
                type="button"
                className="ml-2 cursor-pointer rounded text-xs font-medium text-muted outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
                onClick={() =>
                  setToggled(
                    Object.fromEntries(
                      items.map((item) => [
                        item.permalink,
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
      {!leadsWithReferences && references}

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
            return "scenario" in props.test ? (
              listed
            ) : (
              <Editable key={index} kind="row" at={["assertions", index]} what="assertion">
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
      {references}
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
