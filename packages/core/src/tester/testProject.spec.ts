import type { Test, TestFeature, TestVariable } from "@featurevisor/types";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { filterTestForTargets, testProject } from "./testProject";
import { getProjectConfig } from "../config";
import { Datasource } from "../datasource";
import { listProject } from "../list";
import { getProjectSetExecutions } from "../sets";
import { createTestReport } from "./report";

describe("core: unscoped segment assertions in environment projects", () => {
  it.each([
    ["example-json", 7, 3],
    ["example-sets", 8, 4],
  ])(
    "runs the real %s project without requiring an unscoped datafile",
    async (example, total, segments) => {
      const rootDirectoryPath = path.resolve(__dirname, "../../../../examples", example);
      const projectConfig = getProjectConfig(rootDirectoryPath);
      const datasource = new Datasource(projectConfig, rootDirectoryPath);
      const report = createTestReport();
      for (const execution of await getProjectSetExecutions(projectConfig, datasource)) {
        const options = { json: true, quiet: true, report, set: execution.set || null };
        expect(
          await testProject(
            {
              rootDirectoryPath,
              projectConfig: execution.projectConfig,
              datasource: execution.datasource,
              options,
            },
            options,
          ),
        ).toBe(false);
      }
      expect(report.passed).toBe(true);
      expect(report.errors).toEqual([]);
      expect(report.summary.assertions).toEqual({ passed: total, failed: 0 });
      expect(
        report.results
          .filter((result) => result.type === "segment")
          .flatMap((result) => result.cases),
      ).toHaveLength(segments);
    },
  );
});

describe("core: test target selection", () => {
  const featureTest = {
    key: "checkout",
    feature: "checkout",
    assertions: [
      { description: "base", context: {}, expectedToBeEnabled: true },
      { description: "web", target: "web", context: {}, expectedToBeEnabled: true },
      { description: "mobile", target: "mobile", context: {}, expectedToBeEnabled: true },
    ],
  } as TestFeature;

  it("keeps untargeted assertions and assertions for all selected targets", () => {
    const filtered = filterTestForTargets(featureTest, ["web", "mobile"]) as TestFeature;

    expect(filtered.assertions.map((assertion) => assertion.description)).toEqual([
      "base",
      "web",
      "mobile",
    ]);
  });

  it("removes assertions for targets that were not selected", () => {
    const filtered = filterTestForTargets(featureTest, ["web"]) as TestFeature;

    expect(filtered.assertions.map((assertion) => assertion.description)).toEqual(["base", "web"]);
  });

  it("skips a feature test when none of its targeted assertions were selected", () => {
    const targetedOnly = {
      ...featureTest,
      assertions: featureTest.assertions.slice(1),
    } as TestFeature;

    expect(filterTestForTargets(targetedOnly, ["api"])).toBeUndefined();
  });

  it("keeps segment tests without targeted assertions unchanged", () => {
    const segmentTest = {
      key: "everyone",
      segment: "everyone",
      assertions: [],
    } as unknown as Test;

    expect(filterTestForTargets(segmentTest, ["web"])).toBe(segmentTest);
  });

  it("filters explicitly targeted segment assertions before datafile selection", () => {
    const test: Test = {
      segment: "audience",
      assertions: [
        { description: "base", context: {}, expectedToMatch: true },
        { description: "web", target: "web", context: {}, expectedToMatch: true },
        { description: "mobile", target: "mobile", context: {}, expectedToMatch: true },
      ],
    };
    expect(
      filterTestForTargets(test, ["web"])!.assertions.map((assertion) => assertion.description),
    ).toEqual(["base", "web"]);
    expect(
      filterTestForTargets({ ...test, assertions: test.assertions.slice(1) }, ["api"]),
    ).toBeUndefined();
  });

  it("filters variable assertions using the same target rules as features", () => {
    const variableTest: TestVariable = {
      variable: "supportEmail",
      assertions: [
        { environment: "production", expectedValue: "base" },
        { environment: "production", target: "web", expectedValue: "web" },
        { environment: "production", target: "mobile", expectedValue: "mobile" },
      ],
    };

    const filtered = filterTestForTargets(variableTest, ["web"]) as TestVariable;
    expect(filtered.assertions.map((assertion) => assertion.expectedValue)).toEqual([
      "base",
      "web",
    ]);
  });
});

describe("core: specs lint refuses", () => {
  let root: string;
  const write = (file: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  };
  const deps = (options: Record<string, unknown>) => {
    const projectConfig = getProjectConfig(root);
    return {
      rootDirectoryPath: root,
      projectConfig,
      datasource: new Datasource(projectConfig, root),
      options,
    };
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-refused-specs-"));
    write("featurevisor.config.js", "module.exports = { tags: ['web'] };\n");
    write("attributes/plan.yml", "description: Plan\ntype: string\n");
    write(
      "segments/paid.yml",
      "description: Paid\nconditions:\n  - attribute: plan\n    operator: equals\n    value: paid\n",
    );
    write("targets/web.yml", "description: Web\ntag: web\n");
    write(
      "tests/segments/paid.spec.yml",
      "segment: paid\nassertions:\n  - context:\n      plan: paid\n    expectedToMatch: true\n",
    );
    // A matrix of objects cannot be read by property, so `row.plan` is no value of it.
    write(
      "tests/segments/paidMatrix.spec.yml",
      [
        "segment: paid",
        "assertions:",
        "  - matrix:",
        "      row:",
        "        - plan: paid",
        "    description: The ${{ row.plan }} plan",
        "    context:",
        "      plan: paid",
        "    expectedToMatch: true",
        "",
      ].join("\n"),
    );
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it("refuses to run a spec lint refuses, naming its file and what is wrong", async () => {
    const options = { json: true, quiet: true, report: createTestReport() };
    const error = await testProject(deps(options), options).catch((caught) => caught);

    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe("invalid_test_spec");
    expect(error.message).toBe(
      [
        "Lint refuses this spec, so no test ran:",
        '  tests/segments/paidMatrix.spec.yml, assertions.0.description: Unknown matrix value "row.plan"',
        "Fix it as `featurevisor lint` says, then run the tests again.",
      ].join("\n"),
    );
    expect(options.report.results).toEqual([]);
  });

  it("refuses it in the listing native runners read too, and runs the rest without it", async () => {
    const log = jest.spyOn(console, "log").mockImplementation(() => {});
    try {
      await expect(listProject(deps({ tests: true, executionProtocol: true }))).rejects.toThrow(
        "Lint refuses this spec, so no test ran:",
      );
      // The authored listing reads specs as written, and runs nothing.
      await expect(listProject(deps({ tests: true, json: true }))).resolves.toBeUndefined();
    } finally {
      log.mockRestore();
    }
    fs.rmSync(path.join(root, "tests/segments/paidMatrix.spec.yml"));
    const options = { json: true, quiet: true, report: createTestReport() };
    expect(await testProject(deps(options), options)).toBe(false);
    expect(options.report.passed).toBe(true);
  });
});
