import type {
  ExpectedSchemaIssue,
  TestResult,
  TestResultAssertion,
  TestSchema,
} from "@featurevisor/types";
import { createFeaturevisor } from "@featurevisor/sdk";
import { createSchemas, type SchemaIssue } from "@featurevisor/schemas";

import { Datasource } from "../datasource";
import type { DatafileContentByKey, TestProjectOptions } from "./testProject";
import { getMissingDatafileMessage, getTestDatafileKey } from "./datafileKey";

/** The constraints a spec can expect, in the order a failure lists them. */
const CONSTRAINT_ORDER = [
  "required",
  "minLength",
  "maxLength",
  "min",
  "max",
  "step",
  "multiple",
  "minItems",
  "maxItems",
];

/** Whether an issue has every field an expected issue gives. */
function matchesIssue(expected: ExpectedSchemaIssue, actual: SchemaIssue): boolean {
  if (expected.path && JSON.stringify(expected.path) !== JSON.stringify(actual.path)) return false;
  if (expected.code !== undefined && expected.code !== actual.code) return false;
  if (expected.mutation !== undefined && expected.mutation !== actual.mutation) return false;
  if (expected.message !== undefined && expected.message !== actual.message) return false;
  for (const [name, value] of Object.entries(expected.params || {})) {
    if (JSON.stringify(actual.params[name]) !== JSON.stringify(value)) return false;
  }
  return true;
}

/** An issue as a test result shows it, without the schema key every issue repeats. */
function describeIssue(issue: SchemaIssue) {
  return {
    path: issue.path,
    code: issue.code,
    ...(issue.mutation !== undefined ? { mutation: issue.mutation } : {}),
    message: issue.message,
    params: issue.params,
  };
}

/** Why an assertion's datafile lacks the schema it tests, for each way it can. */
function getUndeliveredSchemaMessage(
  schemaKey: string,
  environment: string | false | null | undefined,
  target: string | null | undefined,
  datafile: { schemaVersion?: string },
): string {
  if (target && datafile.schemaVersion === "2") {
    return `Target "${target}" builds datafiles with schema "2", which carry no schemas. Test schema "${schemaKey}" without a target, or with one that builds schema "4".`;
  }
  if (target) {
    return `Target "${target}" does not deliver schema "${schemaKey}". Tag the schema for it, or list it in its includeSchemas.`;
  }
  // A datafile without a target carries every schema, so this one could not be read.
  return `The datafile${environment ? ` for environment "${environment}"` : ""} lacks schema "${schemaKey}", since its file could not be read. Run lint to see why.`;
}

/** The parts of a handle `constraintsAt` reads, each a step further into the value. */
interface ConstraintsWalker {
  readonly constraints: unknown;
  readonly renderAs: unknown;
  field(path: string): ConstraintsWalker;
  child(key: string): ConstraintsWalker;
}

/** The parts of a handle `namesField` reads. */
interface NamedWalker {
  readonly renderAs: unknown;
  fieldKeys(): ReadonlyArray<string>;
  field(path: string): NamedWalker;
  child(key: string): NamedWalker;
}

/**
 * Whether each step of a path leads somewhere, so a misspelt one does not read
 * as a field with no constraints. Text is a key the value holds, a field the
 * object lists, or a key whose values the schema describes. A number is a row
 * the value holds, or any row of a list, since a form can add it.
 */
function namesField(
  view: NamedWalker,
  value: unknown,
  path: ReadonlyArray<string | number>,
): boolean {
  let at = view;
  let held = value;
  for (const step of path) {
    const isRow = typeof step === "number";
    const container =
      typeof held === "object" && held !== null && Array.isArray(held) === isRow ? held : undefined;
    const holds = container !== undefined && Object.prototype.hasOwnProperty.call(container, step);
    if (isRow && !holds) {
      const list = at.renderAs === "list" || at.renderAs === "multiselect";
      if (!list || !Number.isInteger(step) || step < 0) return false;
    }
    const next = isRow ? at.field(String(step)) : at.child(String(step));
    if (!isRow && !holds && !at.fieldKeys().includes(String(step)) && next.renderAs === undefined)
      return false;
    held = holds ? (container as Record<string | number, unknown>)[step] : undefined;
    at = next;
  }
  return true;
}

/**
 * A field's constraints as a form reads them from a view: the object holding
 * it lists them by key, so a row's field reads its row's, and the value
 * itself has its own. The object is reached a step at a time, a row by its
 * index and a field by its key, so a key a path would read otherwise, such as
 * `member.joined`, is that one key.
 */
function constraintsAt(
  view: ConstraintsWalker,
  path: ReadonlyArray<string | number>,
): Record<string, unknown> {
  // The value itself, which an object's constraints, listed by field, are not about.
  if (path.length === 0)
    return view.renderAs === "object" ? {} : (view.constraints as Record<string, unknown>) || {};
  const last = path[path.length - 1];
  if (typeof last === "number") return {};
  const parent = path
    .slice(0, -1)
    .reduce<ConstraintsWalker>(
      (at, step) => (typeof step === "number" ? at.field(String(step)) : at.child(String(step))),
      view,
    );
  const byKey = parent.constraints as Record<string, unknown> | undefined;
  const found =
    byKey && Object.prototype.hasOwnProperty.call(byKey, last) ? byKey[last] : undefined;
  return found && typeof found === "object" ? (found as Record<string, unknown>) : {};
}

interface ExcludedWalker {
  readonly excluded: boolean;
  readonly renderAs: unknown;
  fieldKeys(): ReadonlyArray<string>;
  child(key: string): ExcludedWalker;
  field(path: string): ExcludedWalker;
}

/**
 * The fields a view leaves out, as `expectedExcluded` lists them: every field
 * of each object the value holds, the root included, and each key it holds
 * besides, such as one of another variant, and each row of each list it holds.
 * An excluded field is listed, and nothing inside it. A field the value lacks
 * is listed when excluded, but an object or a list it lacks is not walked.
 */
function excludedIn(
  handle: ExcludedWalker,
  value: unknown,
  path: Array<string | number> = [],
  found: Array<Array<string | number>> = [],
): Array<Array<string | number>> {
  const isObject = typeof value === "object" && value !== null && !Array.isArray(value);
  if (Array.isArray(value) && handle.renderAs === "list")
    value.forEach((row, index) => {
      if (typeof row === "object" && row !== null)
        excludedIn(handle.field(String(index)), row, [...path, index], found);
    });
  else if (isObject || path.length === 0) {
    const keys = [...handle.fieldKeys()];
    if (isObject)
      for (const key of Object.keys(value as object)) if (!keys.includes(key)) keys.push(key);
    for (const key of keys) {
      const child = handle.child(key);
      const own = isObject ? (value as Record<string, unknown>)[key] : undefined;
      if (child.excluded) found.push([...path, key]);
      else if (typeof own === "object" && own !== null)
        excludedIn(child, own, [...path, key], found);
    }
  }
  return found;
}

/**
 * Runs a schema's spec: each assertion validates its value with
 * `@featurevisor/schemas`, against the datafile its environment, and target
 * when given, build, under its context and sticky
 * values, so a test proves what applications see.
 */
export async function testSchema(
  datasource: Datasource,
  test: TestSchema,
  options: TestProjectOptions = {},
  datafiles?: DatafileContentByKey,
): Promise<TestResult> {
  void options;
  const testStartTime = Date.now();
  const testResult: TestResult = {
    type: "schema",
    key: test.schema,
    notFound: false,
    duration: 0,
    passed: true,
    assertions: [],
  };

  if (!(await datasource.schemaExists(test.schema))) {
    testResult.notFound = true;
    testResult.passed = false;
    return testResult;
  }

  for (const assertion of test.assertions) {
    const assertionStartTime = Date.now();
    const result: TestResultAssertion = {
      description: assertion.description as string,
      duration: 0,
      passed: true,
      errors: [],
    };
    /** `details` has the field of the assertion it is about, where it is one of them. */
    const fail = (
      message: string,
      expected: unknown,
      actual: unknown,
      details?: Record<string, unknown>,
    ) => {
      testResult.passed = result.passed = false;
      result.errors!.push({
        type: "schema",
        expected,
        actual,
        message,
        ...(details ? { details } : {}),
      });
    };

    // What a form reads at each expected field, through `withInput`, compared once validated.
    let constraintsFound: Array<Record<string, unknown>> = [];
    // The expected entries whose path names no field, by their place in the list.
    const unnamed: boolean[] = [];
    // The fields the view leaves out, compared once validated.
    let excludedFound: Array<Array<string | number>> = [];

    const datafile = datafiles?.get(getTestDatafileKey(assertion.environment, assertion.target));
    if (!datafile) {
      fail(
        getMissingDatafileMessage(assertion.environment, assertion.target),
        "datafile",
        undefined,
      );
    } else if (
      !datafile.schemas ||
      !Object.prototype.hasOwnProperty.call(datafile.schemas, test.schema)
    ) {
      fail(
        getUndeliveredSchemaMessage(test.schema, assertion.environment, assertion.target, datafile),
        test.schema,
        undefined,
      );
    } else {
      const f = createFeaturevisor({
        datafile,
        context: assertion.context || {},
        stickyFeatures: assertion.stickyFeatures,
        stickyVariables: assertion.stickyVariables,
        logLevel: "fatal",
      });
      const s = createSchemas(f);
      const validation = s.validate(test.schema, assertion.value);
      const issues = validation.issues || [];
      const view =
        assertion.expectedConstraints || assertion.expectedExcluded
          ? s.get(test.schema).withInput(assertion.value)
          : undefined;
      if (view && assertion.expectedConstraints) {
        constraintsFound = assertion.expectedConstraints.map((expected, index) => {
          // Lint says so too, for a spec run before it.
          if (!Array.isArray(expected.path))
            throw new Error(
              `A \`path\` in expectedConstraints is a list, such as [address, city], not ${JSON.stringify(expected.path)}.`,
            );
          unnamed[index] = !namesField(
            view as unknown as NamedWalker,
            assertion.value,
            expected.path,
          );
          return unnamed[index]
            ? {}
            : constraintsAt(view as unknown as ConstraintsWalker, expected.path);
        });
      }
      if (view && assertion.expectedExcluded)
        excludedFound = excludedIn(view as unknown as ExcludedWalker, assertion.value);
      s.close();
      await f.close();

      const valid = issues.length === 0;
      if (assertion.expectedToBeValid !== undefined && assertion.expectedToBeValid !== valid) {
        fail(
          valid
            ? "Expected the value to be invalid, and it is valid."
            : `Expected the value to be valid, and it has ${issues.length === 1 ? "an issue" : `${issues.length} issues`}:\n${issues
                .map((issue) => `       ${JSON.stringify(describeIssue(issue))}`)
                .join("\n")}`,
          assertion.expectedToBeValid,
          valid,
          { field: "expectedToBeValid", issues: issues.map(describeIssue) },
        );
      }

      if (assertion.expectedIssues) {
        // Each expected issue pairs with one issue found, and every issue found must be expected.
        const left = [...issues];
        const missing: ExpectedSchemaIssue[] = [];
        for (const expected of assertion.expectedIssues) {
          const index = left.findIndex((actual) => matchesIssue(expected, actual));
          if (index === -1) missing.push(expected);
          else left.splice(index, 1);
        }
        if (missing.length > 0 || left.length > 0) {
          const lines = [
            ...missing.map((issue) => `       missing: ${JSON.stringify(issue)}`),
            ...left.map((issue) => `       unexpected: ${JSON.stringify(describeIssue(issue))}`),
          ];
          fail(
            `The issues differ from expectedIssues:\n${lines.join("\n")}`,
            assertion.expectedIssues,
            issues.map(describeIssue),
            { field: "expectedIssues" },
          );
        }
      }
    }

    if (datafile && assertion.expectedConstraints) {
      const lines: string[] = [];
      assertion.expectedConstraints.forEach((expected, index) => {
        if (unnamed[index]) {
          lines.push(`       ${JSON.stringify(expected.path)} names no field`);
          return;
        }
        const actual = constraintsFound[index] || {};
        // In one order, whatever order the spec wrote them in, so every runner says the same.
        for (const member of CONSTRAINT_ORDER) {
          if (!Object.prototype.hasOwnProperty.call(expected, member)) continue;
          const want = (expected as unknown as Record<string, unknown>)[member];
          let got = (actual as Record<string, unknown>)[member];
          if (member === "required" && got === undefined) got = false;
          if (got !== want)
            lines.push(
              `       ${JSON.stringify(expected.path)} ${member}: expected ${JSON.stringify(want)}, found ${JSON.stringify(got)}`,
            );
        }
      });
      if (lines.length > 0)
        fail(
          `The constraints differ from expectedConstraints:\n${lines.join("\n")}`,
          assertion.expectedConstraints,
          constraintsFound,
          { field: "expectedConstraints" },
        );
    }

    if (datafile && assertion.expectedExcluded) {
      // Every field listed, and no other, in any order.
      const text = (path: unknown) => JSON.stringify(path);
      const found = excludedFound.map(text);
      const expected = (
        Array.isArray(assertion.expectedExcluded) ? assertion.expectedExcluded : []
      ).map(text);
      const lines = [
        ...expected
          .filter((path) => !found.includes(path))
          .map((path) => `       missing: ${path}`),
        ...found
          .filter((path) => !expected.includes(path))
          .map((path) => `       unexpected: ${path}`),
      ];
      if (lines.length > 0)
        fail(
          `The excluded fields differ from expectedExcluded:\n${lines.join("\n")}`,
          assertion.expectedExcluded,
          excludedFound,
          { field: "expectedExcluded" },
        );
    }

    result.duration = Date.now() - assertionStartTime;
    testResult.assertions.push(result);
  }

  testResult.duration = Date.now() - testStartTime;
  return testResult;
}
