import type {
  AssertionMatrix,
  FeatureAssertion,
  ScenarioAssertion,
  SegmentAssertion,
  TestCheck,
  VariableAssertion,
  Test,
} from "@featurevisor/types";
import { getDifferences } from "./definitionDiff";
import type { TestReportResult } from "./types";

/** What a spec can be of, by the property that names it, as the runner writes it in a case's identity */
const SPEC_KINDS = ["scenario", "feature", "segment", "schema", "variable"] as const;

/** Match the complete public case identity, including keyed assertions and matrix position. */
export function findTestReportCase(
  report: TestReportResult | undefined,
  test: Test,
  expanded: ExpandedTestAssertion,
  set?: string,
) {
  const id = getTestCaseId(test, expanded, set);
  const matches = report?.cases.filter((item) => item.id === id) || [];
  if (matches.length < 2) return matches[0];
  // Display every failure without removing the raw rows used to detect ambiguous coverage.
  return {
    ...matches[0],
    passed: matches.every((item) => item.passed),
    errors: matches.flatMap((item) => item.errors),
  };
}

function getTestCaseId(test: Test, expanded: ExpandedTestAssertion, set?: string) {
  const type = SPEC_KINDS.find((kind) => kind in test);
  return JSON.stringify([
    set || null,
    type,
    test.key || "",
    expanded.assertion.key ?? expanded.assertionIndex,
    expanded.caseIndex ?? null,
  ]);
}

/** Coverage is a comparison of identities, not the number of report rows. */
export function getTestReportCoverage(report: TestReportResult, test: Test, set?: string) {
  const expected = new Set(
    expandTestAssertions(test).map((item) => getTestCaseId(test, item, set)),
  );
  const seen = new Set<string>();
  const failedIds = new Set<string>();
  let duplicates = 0;
  let unmatched = 0;
  let passed = true;
  for (const result of report.cases) {
    if (!result.id || !expected.has(result.id)) {
      unmatched++;
      continue;
    }
    if (seen.has(result.id)) duplicates++;
    seen.add(result.id);
    if (!result.passed) failedIds.add(result.id);
    passed = passed && result.passed;
  }
  return {
    total: expected.size,
    executed: seen.size,
    failed: failedIds.size,
    passed,
    duplicates,
    unmatched,
    complete: seen.size === expected.size && duplicates === 0 && unmatched === 0,
  };
}

function cases(count: number) {
  return `${count} case${count === 1 ? "" : "s"}`;
}

export const NOT_IN_REPORT = "Not in the report";
export const NOT_IN_EARLIER_REPORT = "Not in the earlier report";

/** Why a report's results are earlier ones, which say nothing about the definitions as they are */
export function getEarlierReason(verification: TestReportResult["verification"]) {
  if (verification === "current") return undefined;
  return verification === "stale"
    ? "Definitions have changed since these tests ran."
    : "The report does not say which definitions it tested, so they may have changed since.";
}

/** Short sentences describing which cases a report covers and how they ended. */
export function getTestReportStatus(report: TestReportResult, test: Test, set?: string) {
  const coverage = getTestReportCoverage(report, test, set);
  const { executed, total, failed, duplicates, unmatched } = coverage;
  // Results of other definitions than these are never said in the present
  const isEarlier = report.verification !== "current";
  const when = isEarlier ? " earlier" : "";
  const parts: string[] = [];

  if (executed === 0) {
    parts.push(isEarlier ? NOT_IN_EARLIER_REPORT : NOT_IN_REPORT);
  } else if (executed === total) {
    parts.push(
      failed === 0
        ? `${cases(total)} passed${when}`
        : `${executed - failed} passed, ${failed} failed${when}`,
    );
  } else {
    parts.push(
      `${executed} of ${cases(total)} in ${isEarlier ? "an earlier report" : "report"}`,
      failed === 0 ? "All reported cases passed" : `${failed} failed`,
    );
  }

  if (duplicates) parts.push(`${duplicates} duplicate case result${duplicates === 1 ? "" : "s"}`);
  if (unmatched) parts.push(`${unmatched} unmatched case result${unmatched === 1 ? "" : "s"}`);
  if (duplicates || unmatched) parts.push("Completeness cannot be confirmed");
  // Keep the runner's raw outcome visible even when its case rows disagree.
  if (report.passed !== coverage.passed || duplicates || unmatched)
    parts.push(`Reported result: ${report.passed ? "passed" : "failed"}`);
  return parts.join(". ");
}

type ReportedError = TestReportResult["cases"][number]["errors"][number];

/** One thing a failed case says: what was compared and both sides, or what the runner wrote */
export interface TestFailure {
  /** Where it is, when not on the case itself, such as `Child 2` */
  scope?: string;
  /** What was compared, as the case names it */
  name?: string;
  message?: string;
  compared?: { expected: unknown; actual: unknown };
}

/** Said by the runner when there is nothing to add to what was compared */
const ONLY_COMPARED = /^(?:\w+ expectation|Check) did not match$/;

const EXPECTED_NAMES: Record<string, string> = {
  expectedToBeEnabled: "enabled",
  expectedVariation: "variation",
  expectedToMatch: "matches",
  expectedValue: "value",
};

/** Where a failure is, in the words the case's own expectations are shown with */
function describeFailurePath(path: Array<string | number>) {
  const rest = path[0] === "assertions" ? path.slice(2) : [...path];
  const scopes: string[] = [];
  while ((rest[0] === "children" || rest[0] === "checks") && typeof rest[1] === "number") {
    const [kind, index] = rest.splice(0, 2);
    scopes.push(`${kind === "children" ? "Child" : "Check"} ${Number(index) + 1}`);
  }
  const [field, ...keys] = rest.map(String);
  const name =
    field === "expectedVariables" || field === "expectedEvaluation"
      ? keys.join(".")
      : field === "expectedEvaluations"
        ? keys.slice(keys[0] === "variables" ? 1 : 0).join(" ")
        : field && [EXPECTED_NAMES[field] || field, ...keys].join(".");
  return { scope: scopes.join(", ") || undefined, name: name || undefined };
}

/** A value as the runner had it. JSON has no way to write a missing value or `NaN`, so a report names those. */
function readReportValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(readReportValue);
  if (!value || typeof value !== "object") return value;
  const { $type, ...rest } = value as Record<string, unknown>;
  if (typeof $type === "string" && !Object.keys(rest).length) {
    return $type === "undefined" ? undefined : Number($type);
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, readReportValue(item)]),
  );
}

/** What a failed case has to say, an object only by the parts of it that differ */
export function describeTestFailure(error: ReportedError): TestFailure[] {
  const place = describeFailurePath(error.path || []);
  if (!ONLY_COMPARED.test(error.message)) {
    return [{ ...place, name: undefined, message: error.message }];
  }
  // A check has said what it compares, so only that it failed is left
  if (error.message.startsWith("Check") || !("expected" in error || "actual" in error)) {
    return [{ ...place, message: "did not match" }];
  }
  const differences = getDifferences([
    ["expected", readReportValue(error.expected)],
    ["actual", readReportValue(error.actual)],
  ]);
  if (!differences.length) return [{ ...place, message: "did not match" }];
  return differences.map(({ path, values }) => {
    const side = (name: string) =>
      values.find(({ environments }) => environments.includes(name))?.value;
    return {
      ...place,
      name: [place.name, ...path].filter(Boolean).join("."),
      compared: { expected: side("expected"), actual: side("actual") },
    };
  });
}

export interface ExpandedTestAssertion {
  assertion: FeatureAssertion | SegmentAssertion | VariableAssertion | ScenarioAssertion;
  assertionIndex: number;
  caseIndex?: number;
  caseCount?: number;
  label: string;
  matrixValues?: Record<string, unknown>;
}

export function getTestValuePresence(value: unknown): "missing" | "null" | "value" {
  if (value === undefined) {
    return "missing";
  }

  return value === null ? "null" : "value";
}

function getMatrixCombinations(matrix: AssertionMatrix) {
  // While it is being written, a value may not be a list yet
  const keys = Object.keys(matrix).filter((key) => Array.isArray(matrix[key]));

  if (keys.length === 0) {
    return [];
  }

  return keys.reduce<Array<Record<string, unknown>>>(
    (combinations, key) =>
      combinations.flatMap((combination) =>
        matrix[key].map((value) => ({ ...combination, [key]: value })),
      ),
    [{}],
  );
}

function applyCombinationToValue(value: unknown, combination: Record<string, unknown>) {
  if (typeof value === "string") {
    const placeholders = value.match(/\${{(.+?)}}/g);
    if (!placeholders) {
      return value;
    }

    if (placeholders.length === 1 && value.startsWith("${{") && value.endsWith("}}")) {
      const key = value.replace("${{", "").replace("}}", "").trim();
      return combination[key];
    }

    return value.replace(/\${{(.+?)}}/g, (_, key) => String(combination[key.trim()]));
  }

  if (Array.isArray(value)) {
    return value.map((item) => applyCombinationToValue(item, combination));
  }

  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, applyCombinationToValue(item, combination)]),
    );
  }

  return value;
}

function applyCombinationToContext(
  context: Record<string, unknown> | undefined,
  combination: Record<string, unknown>,
) {
  return Object.fromEntries(
    Object.entries(context || {}).map(([key, value]) => [
      key,
      applyCombinationToValue(value, combination),
    ]),
  );
}

function applyCombinationToAssertion(
  test: Test,
  assertion: FeatureAssertion | SegmentAssertion | VariableAssertion | ScenarioAssertion,
  combination: Record<string, unknown>,
) {
  const result = {
    ...assertion,
    context: applyCombinationToContext(assertion.context, combination),
  };
  delete result.matrix;

  if (result.description) {
    result.description = String(applyCombinationToValue(result.description, combination));
  }

  if ("feature" in test) {
    const featureResult = result as FeatureAssertion;
    featureResult.environment = applyCombinationToValue(
      featureResult.environment,
      combination,
    ) as FeatureAssertion["environment"];
    featureResult.target = applyCombinationToValue(
      featureResult.target,
      combination,
    ) as FeatureAssertion["target"];
    const at = applyCombinationToValue(featureResult.at, combination);
    featureResult.at = (
      typeof at === "string" ? (at.includes(".") ? parseFloat(at) : parseInt(at, 10)) : at
    ) as FeatureAssertion["at"];
    featureResult.stickyFeatures = applyCombinationToValue(
      featureResult.stickyFeatures,
      combination,
    ) as FeatureAssertion["stickyFeatures"];
    featureResult.stickyVariables = applyCombinationToValue(
      featureResult.stickyVariables,
      combination,
    ) as FeatureAssertion["stickyVariables"];
    featureResult.defaultVariationValue = applyCombinationToValue(
      featureResult.defaultVariationValue,
      combination,
    ) as FeatureAssertion["defaultVariationValue"];
    featureResult.defaultVariableValues = applyCombinationToValue(
      featureResult.defaultVariableValues,
      combination,
    ) as FeatureAssertion["defaultVariableValues"];
    featureResult.expectedToBeEnabled = applyCombinationToValue(
      featureResult.expectedToBeEnabled,
      combination,
    ) as FeatureAssertion["expectedToBeEnabled"];
    featureResult.expectedVariation = applyCombinationToValue(
      featureResult.expectedVariation,
      combination,
    ) as FeatureAssertion["expectedVariation"];
    featureResult.expectedVariables = applyCombinationToValue(
      featureResult.expectedVariables,
      combination,
    ) as FeatureAssertion["expectedVariables"];
    featureResult.expectedEvaluations = applyCombinationToValue(
      featureResult.expectedEvaluations,
      combination,
    ) as FeatureAssertion["expectedEvaluations"];
    featureResult.children = applyCombinationToValue(
      featureResult.children,
      combination,
    ) as FeatureAssertion["children"];
  }
  if ("segment" in test) {
    const segmentResult = result as SegmentAssertion;
    segmentResult.expectedToMatch = applyCombinationToValue(
      segmentResult.expectedToMatch,
      combination,
    ) as SegmentAssertion["expectedToMatch"];
  }
  if ("variable" in test || "scenario" in test) {
    const checkResult = result as VariableAssertion | ScenarioAssertion;
    checkResult.environment = applyCombinationToValue(
      checkResult.environment,
      combination,
    ) as VariableAssertion["environment"];
    checkResult.target = applyCombinationToValue(
      checkResult.target,
      combination,
    ) as VariableAssertion["target"];
    const at = applyCombinationToValue(checkResult.at, combination);
    checkResult.at = (
      typeof at === "string" ? (at.includes(".") ? parseFloat(at) : parseInt(at, 10)) : at
    ) as VariableAssertion["at"];
    checkResult.stickyFeatures = applyCombinationToValue(
      checkResult.stickyFeatures,
      combination,
    ) as VariableAssertion["stickyFeatures"];
    checkResult.stickyVariables = applyCombinationToValue(
      checkResult.stickyVariables,
      combination,
    ) as VariableAssertion["stickyVariables"];
    checkResult.checks = applyCombinationToValue(
      checkResult.checks,
      combination,
    ) as VariableAssertion["checks"];
    checkResult.children = applyCombinationToValue(
      checkResult.children,
      combination,
    ) as VariableAssertion["children"];

    if ("variable" in test) {
      const variableResult = checkResult as VariableAssertion;
      variableResult.expectedValue = applyCombinationToValue(
        variableResult.expectedValue,
        combination,
      ) as VariableAssertion["expectedValue"];
      variableResult.defaultVariableValue = applyCombinationToValue(
        variableResult.defaultVariableValue,
        combination,
      ) as VariableAssertion["defaultVariableValue"];
      variableResult.expectedEvaluation = applyCombinationToValue(
        variableResult.expectedEvaluation,
        combination,
      ) as VariableAssertion["expectedEvaluation"];
    }
  }

  return result;
}

// A test is not changed once it is read, and its cases are counted, named and shown
const expansions = new WeakMap<Test, ExpandedTestAssertion[]>();

/** How many cases a test comes to, with every combination of a matrix one of its own */
export function countTestCases(test: Test) {
  return (Array.isArray(test.assertions) ? test.assertions : []).reduce(
    (total, { matrix }) =>
      total +
      (matrix
        ? Object.values(matrix).reduce(
            (combinations, values) => combinations * (Array.isArray(values) ? values.length : 1),
            Object.keys(matrix).length > 0 ? 1 : 0,
          )
        : 1),
    0,
  );
}

export function expandTestAssertions(test: Test): ExpandedTestAssertion[] {
  let expanded = expansions.get(test);
  if (!expanded) expansions.set(test, (expanded = computeTestAssertions(test)));
  return expanded;
}

function computeTestAssertions(test: Test): ExpandedTestAssertion[] {
  if (!Array.isArray(test.assertions)) return [];
  return test.assertions.flatMap((assertion, assertionIndex) => {
    const assertionLabel = assertion.key || String(assertionIndex + 1);

    if (!assertion.matrix) {
      return [
        {
          assertion: { ...assertion },
          assertionIndex,
          label: assertionLabel,
        },
      ];
    }

    const combinations = getMatrixCombinations(assertion.matrix);
    return combinations.map((combination, caseIndex) => ({
      assertion: applyCombinationToAssertion(test, assertion, combination),
      assertionIndex,
      caseIndex,
      caseCount: combinations.length,
      label: `${assertionLabel}.${caseIndex + 1}`,
      matrixValues: combination,
    }));
  });
}

export function getTestAssertionPermalink(testKey: string, assertionLabel: string) {
  return `${testKey}:${assertionLabel}`;
}

export type TestCheckPathPart =
  | [type: "key", value: string]
  | [type: "index", value: number]
  | [type: "child", value: number];

export function getTestCheckDisplayLabel(
  check: TestCheck,
  checkIndex: number,
  parentLabel?: string,
): string {
  const label = check.key || String(checkIndex + 1);
  return parentLabel ? `${parentLabel}.${label}` : label;
}

export function getTestCheckPath(
  check: TestCheck,
  checkIndex: number,
  parentPath: TestCheckPathPart[] = [],
): TestCheckPathPart[] {
  const part: TestCheckPathPart =
    typeof check.key === "string" ? ["key", check.key] : ["index", checkIndex];
  return [...parentPath, part];
}

export function getTestCheckPermalink(
  testKey: string,
  assertionLabel: string,
  checkPath: TestCheckPathPart[],
) {
  return `${getTestAssertionPermalink(testKey, assertionLabel)}:check:${JSON.stringify(checkPath)}`;
}
