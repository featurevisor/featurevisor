import type { TestQuery, TestResult, TestResultAssertion } from "@featurevisor/types";

import type { ProjectConfig } from "../config";
import type { Datasource } from "../datasource";
import { catalogRuntime } from "../catalogRuntime";
import type { TestProjectOptions } from "./testProject";

type Catalog = typeof import("@featurevisor/catalog");
type QueryData = Awaited<ReturnType<Catalog["loadQueryData"]>>;

/** Each set's index, built once a run however many query specs read it */
const loaded = new WeakMap<Datasource, Promise<QueryData>>();

/** A row's key, or a group's title, as `expectedKeys` lists them */
function keysOf(rows: Array<{ entity?: { summary: { key: string } }; title: string }>) {
  return rows.map((row) => row.entity?.summary.key ?? row.title);
}

/**
 * Runs a query kept in the project once, as `featurevisor query --key` runs it, and checks
 * each assertion against its rows: how many, and which, in the query's order.
 */
export async function testQuery(
  rootDirectoryPath: string,
  projectConfig: ProjectConfig,
  datasource: Datasource,
  test: TestQuery,
  options: TestProjectOptions = {},
): Promise<TestResult> {
  const startTime = Date.now();
  const testResult: TestResult = {
    type: "query",
    key: test.query,
    notFound: false,
    duration: 0,
    passed: true,
    assertions: [],
  };
  if (!(await datasource.queryExists(test.query))) {
    testResult.notFound = true;
    testResult.passed = false;
    return testResult;
  }

  // Loaded only for a project with query specs, so other test runs never pay for it
  const catalog: Catalog = await import("@featurevisor/catalog");
  let rows: Array<{ entity?: { summary: { key: string } }; title: string }> = [];
  let total = 0;
  let failure: string | undefined;
  try {
    // The set this run tests, as the test command already resolved it
    const set = typeof options.set === "string" ? options.set : "";
    const runtime = {
      ...catalogRuntime,
      getProjectSetExecutions: async () => [{ set, projectConfig, datasource }],
    };
    if (!loaded.has(datasource)) {
      loaded.set(
        datasource,
        catalog.loadQueryData(runtime, rootDirectoryPath, projectConfig, datasource),
      );
    }
    const data = await loaded.get(datasource)!;
    const saved = await catalog.readSavedQuery(data, test.query);
    const { result } = await catalog.runQuery(runtime, data, saved.text, {
      source: saved.source,
    });
    rows = result.rows;
    total = result.total;
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  }

  test.assertions.forEach((assertion, index) => {
    const result: TestResultAssertion = {
      description:
        assertion.description ||
        (assertion.expectedKeys
          ? `returns ${assertion.expectedKeys.join(", ") || "no rows"}`
          : `returns ${assertion.expectedRows} ${assertion.expectedRows === 1 ? "row" : "rows"}`) ||
        `assertion ${index + 1}`,
      duration: 0,
      passed: true,
      errors: [],
    };
    if (failure !== undefined) {
      result.errors!.push({ type: "query", expected: "rows", actual: failure, message: failure });
    } else {
      if (assertion.expectedRows !== undefined && assertion.expectedRows !== total) {
        result.errors!.push({
          type: "query",
          expected: assertion.expectedRows,
          actual: total,
          message: `Expected ${assertion.expectedRows} rows, got ${total}.`,
        });
      }
      const keys = keysOf(rows);
      if (
        assertion.expectedKeys &&
        JSON.stringify(assertion.expectedKeys) !== JSON.stringify(keys)
      ) {
        result.errors!.push({
          type: "query",
          expected: assertion.expectedKeys,
          actual: keys,
          message: `Expected rows ${assertion.expectedKeys.join(", ") || "none"}, got ${keys.join(", ") || "none"}.`,
        });
      }
    }
    result.passed = result.errors!.length === 0;
    if (!result.passed) testResult.passed = false;
    testResult.assertions.push(result);
  });

  testResult.duration = Date.now() - startTime;
  return testResult;
}
