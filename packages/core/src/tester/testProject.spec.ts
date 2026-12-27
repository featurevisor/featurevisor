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

  it("fails a spec lint refuses on its own, evaluating nothing for it, and runs the rest", async () => {
    write("attributes/userId.yml", "description: User\ntype: string\n");
    for (const feature of ["checkout", "banner"])
      write(
        `features/${feature}.yml`,
        `description: ${feature}\nbucketBy: userId\nrules:\n  - key: all\n    conditions: "*"\n    percentage: 100\n`,
      );
    write(
      "tests/features/banner.spec.yml",
      "feature: banner\nassertions:\n  - at: 10\n    context: {}\n    expectedToBeEnabled: true\n",
    );
    // A feature without variations has no variation to expect.
    write(
      "tests/features/checkout.spec.yml",
      "feature: checkout\nassertions:\n  - at: 10\n    context: {}\n    expectedVariation: control\n",
    );
    const evaluated: string[] = [];
    const options = {
      json: true,
      quiet: true,
      report: createTestReport(),
      onEvaluation: (evaluation: { featureKey?: string }) => {
        if (evaluation.featureKey) evaluated.push(evaluation.featureKey);
      },
    };

    expect(await testProject(deps(options), options)).toBe(true);
    const { report } = options;
    expect(report.passed).toBe(false);
    const bySource = Object.fromEntries(report.results.map((spec) => [spec.source, spec]));
    expect(bySource["tests/segments/paid.spec.yml"].passed).toBe(true);
    expect(bySource["tests/features/banner.spec.yml"].passed).toBe(true);
    expect(bySource["tests/segments/paidMatrix.spec.yml"].cases).toEqual([
      expect.objectContaining({
        passed: false,
        errors: [
          expect.objectContaining({
            type: "spec",
            message:
              'tests/segments/paidMatrix.spec.yml, assertions.0.description: Unknown matrix value "row.plan"',
            path: ["assertions", 0, "description"],
            details: { code: "invalid_test_spec", specPath: ["assertions", 0, "description"] },
          }),
        ],
      }),
    ]);
    expect(bySource["tests/features/checkout.spec.yml"].cases[0].errors[0].message).toBe(
      'tests/features/checkout.spec.yml, assertions.0.expectedVariation: Feature "checkout" has no variations. Use expectedToBeEnabled to test its flag.',
    );
    expect(evaluated).toContain("banner");
    expect(evaluated).not.toContain("checkout");
    expect(report.errors).toEqual([]);
  });

  it("builds what selected specs look up, and everything only when they all run", async () => {
    write("featurevisor.config.js", "module.exports = { environments: ['staging', 'live'] };\n");
    fs.rmSync(path.join(root, "tests"), { recursive: true });
    const feature = (key: string, looksUp: string) => {
      write(
        `features/${key}.yml`,
        `description: ${key}\ntags:\n  - web\nbucketBy: plan\nrules:\n  staging: []\n  live: []\n`,
      );
      write(
        `tests/features/${key}.spec.yml`,
        `feature: ${key}\nassertions:\n  - at: 1\n    context: {}\n    ${looksUp}\n    expectedToBeEnabled: false\n`,
      );
    };
    feature("banner", "environment: staging");
    feature("checkout", "environment: live\n    target: web");
    const run = async (selection: Record<string, unknown>) => {
      // What a report is made from reads everything as well
      const options = {
        json: true,
        quiet: true,
        provenance: false,
        report: createTestReport(),
        ...selection,
      };
      const dependencies = deps(options);
      const targets = jest.spyOn(dependencies.datasource, "readTarget");
      await testProject(dependencies, options);
      expect(options.report.passed).toBe(true);
      return [options.report.results.length, targets.mock.calls.length];
    };
    expect(await run({ keyPattern: "^banner$" })).toEqual([1, 0]);
    expect(await run({ keyPattern: "^checkout$" })).toEqual([1, 1]);
    expect(await run({ keyPattern: "^nothing$" })).toEqual([0, 0]);
    expect(await run({})).toEqual([2, 2]);
  });

  it("gives native runners each refusal in the listing, beside the specs that run", async () => {
    const log = jest.spyOn(console, "log").mockImplementation(() => {});
    try {
      await listProject(deps({ tests: true, executionProtocol: true }));
      const { tests } = JSON.parse(log.mock.calls[0][0]);
      const bySource = Object.fromEntries(
        tests.map((test: { _test: { source: string } }) => [test._test.source, test]),
      );
      expect(bySource["tests/segments/paid.spec.yml"]._test).not.toHaveProperty("refusal");
      expect(bySource["tests/segments/paidMatrix.spec.yml"]._test.refusal).toEqual([
        { path: ["assertions", 0, "description"], message: 'Unknown matrix value "row.plan"' },
      ]);
      // Its cases are listed as any spec's are, to fail one by one.
      expect(bySource["tests/segments/paidMatrix.spec.yml"].assertions[0]._case.id).toEqual(
        expect.any(String),
      );
      log.mockClear();
      // The authored listing reads specs as written, and says nothing of lint.
      await listProject(deps({ tests: true, json: true }));
      expect(log.mock.calls[0][0]).not.toContain("refusal");
    } finally {
      log.mockRestore();
    }
  });

  describe("a refusal belongs to its own assertion", () => {
    // Assertion 0 has a typo, assertion 1 is fine and assertion 2 names a segment's matrix value it lacks.
    const spec = [
      "segment: paid",
      "assertions:",
      "  - context:",
      "      plan: paid",
      "    expectedToMatch: true",
      "    expectedToMath: true",
      "  - context:",
      "      plan: free",
      "    expectedToMatch: false",
      "  - matrix:",
      "      plan:",
      "        - paid",
      "        - enterprise",
      "    description: The ${{ tier }} plan",
      "    context:",
      "      plan: ${{ plan }}",
      "    expectedToMatch: true",
      "",
    ].join("\n");
    const typo = { path: ["assertions", 0], message: 'Unrecognized key: "expectedToMath"' };
    const matrix = {
      path: ["assertions", 2, "description"],
      message: 'Unknown matrix value "tier"',
    };

    it("lists each case with the refusals of its own assertion, or says where the others are", async () => {
      write("tests/segments/paidTypos.spec.yml", spec);
      const log = jest.spyOn(console, "log").mockImplementation(() => {});
      try {
        await listProject(deps({ tests: true, executionProtocol: true }));
        const { tests } = JSON.parse(log.mock.calls[0][0]);
        const refused = tests.find(
          (test: { _test: { source: string } }) =>
            test._test.source === "tests/segments/paidTypos.spec.yml",
        );
        expect(refused._test.refusal).toEqual([typo, matrix]);
        expect(
          refused.assertions.map(
            (assertion: { _case: { assertionIndex: number; refusal?: unknown } }) => [
              assertion._case.assertionIndex,
              assertion._case.refusal,
            ],
          ),
        ).toEqual([
          [0, [typo]],
          [
            1,
            [
              {
                path: ["assertions", 1],
                message:
                  "Not run, since lint refuses this spec at assertions.0 and assertions.2.description",
              },
            ],
          ],
          [2, [matrix]],
          [2, [matrix]],
        ]);
      } finally {
        log.mockRestore();
      }
    });

    it("fails each case with the refusals of its own assertion", async () => {
      write("tests/segments/paidTypos.spec.yml", spec);
      const options = { json: true, quiet: true, report: createTestReport() };

      expect(await testProject(deps(options), options)).toBe(true);
      const cases = options.report.results.find(
        (each) => each.source === "tests/segments/paidTypos.spec.yml",
      )!.cases;
      expect(cases.map(({ errors }) => errors.map(({ message }) => message))).toEqual([
        ['tests/segments/paidTypos.spec.yml, assertions.0: Unrecognized key: "expectedToMath"'],
        [
          "tests/segments/paidTypos.spec.yml, assertions.1: Not run, since lint refuses this spec at assertions.0 and assertions.2.description",
        ],
        [
          'tests/segments/paidTypos.spec.yml, assertions.2.description: Unknown matrix value "tier"',
        ],
        [
          'tests/segments/paidTypos.spec.yml, assertions.2.description: Unknown matrix value "tier"',
        ],
      ]);
      expect(cases[1].errors[0]).toEqual(
        expect.objectContaining({
          type: "spec",
          path: ["assertions", 1],
          details: { code: "invalid_test_spec", specPath: ["assertions", 1] },
        }),
      );
    });

    it("fails every case with what lint says of the spec itself", async () => {
      write(
        "tests/segments/paidTypos.spec.yml",
        spec.replace("segment: paid", "segment: paid\nunexpected: true"),
      );
      const options = { json: true, quiet: true, report: createTestReport() };

      expect(await testProject(deps(options), options)).toBe(true);
      const cases = options.report.results.find(
        (each) => each.source === "tests/segments/paidTypos.spec.yml",
      )!.cases;
      expect(cases.map(({ errors }) => errors.map(({ details }) => details!.specPath))).toEqual([
        [["assertions", 0], []],
        [[]],
        [["assertions", 2, "description"], []],
        [["assertions", 2, "description"], []],
      ]);
    });
  });
});
