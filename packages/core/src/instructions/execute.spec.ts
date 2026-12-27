import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import type { InstructionResult, InstructionsResponse } from "@featurevisor/types";
import type { CustomParser } from "@featurevisor/parsers";

import { getProjectConfig } from "../config/projectConfig";
import { Datasource } from "../datasource";
import { formatDefinition } from "../formatter/formatDefinition";
import { lintProject } from "../linter/lintProject";
import { createTestReport } from "../tester/report";
import { testProject } from "../tester/testProject";
import { executeInstructions } from "./execute";
import { entityOf } from "./request";

/** Copies a directory, leaving out what `skip` names. Plain calls, never fs.cpSync, whose native filter callbacks have crashed Jest workers. */
function copyDirectory(from: string, to: string, skip: RegExp) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (skip.test(entry.name)) continue;
    const source = path.join(from, entry.name);
    const destination = path.join(to, entry.name);
    if (entry.isDirectory()) copyDirectory(source, destination, skip);
    else if (entry.isFile()) fs.copyFileSync(source, destination);
  }
}

// each request lints all of an example, which a busy machine takes its time for
jest.setTimeout(30_000);

const EXAMPLES = path.resolve(__dirname, "../../../../examples");

/** A scratch copy of an example project, and ways to run requests against it and read its files */
function project(example: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `featurevisor-instructions-${example}-`));
  copyDirectory(path.join(EXAMPLES, example), root, /^(node_modules|datafiles|catalog)$/);
  const deps = () => {
    const projectConfig = getProjectConfig(root);
    return {
      rootDirectoryPath: root,
      projectConfig,
      datasource: new Datasource(projectConfig, root),
    };
  };
  const files = () => {
    const found: Record<string, string> = {};
    const visit = (directory: string) => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) visit(file);
        else found[path.relative(root, file)] = fs.readFileSync(file, "utf8");
      }
    };
    visit(root);
    return found;
  };
  return {
    root,
    deps,
    files,
    run: (request: unknown, options = {}) => executeInstructions(deps(), request, options),
    read: (file: string) => fs.readFileSync(path.join(root, file), "utf8"),
    write: (file: string, text: string) => fs.writeFileSync(path.join(root, file), text),
    exists: (file: string) => fs.existsSync(path.join(root, file)),
    lint: async () => lintProject({ ...deps(), options: {} }, { json: true }),
    remove: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

/** What an item of a list names, as an instruction names it */
const entityReference = (item: object) => {
  const { type, key } = entityOf(item)!;
  return { [type]: key };
};

const codes = (response: InstructionsResponse) => response.errors.map((issue) => issue.code);

describe("instructions on Example 1", () => {
  let example: ReturnType<typeof project>;
  beforeEach(() => {
    example = project("example-1");
  });
  afterEach(() => example.remove());

  it("describes the project, with a hash that only changes when the project does", async () => {
    const first = await example.run([{ op: "describe" }]);
    const again = await example.run([{ op: "describe" }]);
    expect(first.ok).toBe(true);
    const described = first.results[0] as Record<string, unknown>;
    expect(described).toMatchObject({
      version: 1,
      sets: false,
      extension: "yml",
      atomic: true,
      counts: { feature: 48, segment: 31, scenario: 12 },
    });
    expect((again.results[0] as Record<string, unknown>).hash).toBe(described.hash);

    example.write("segments/qa.yml", `${example.read("segments/qa.yml")}# a comment\n`);
    const changed = await example.run([{ op: "describe" }]);
    expect((changed.results[0] as Record<string, unknown>).hash).not.toBe(described.hash);
  });

  it("lists definitions by kind, glob and value", async () => {
    const response = await example.run([
      { op: "list", type: "segment", keys: "countries.*" },
      {
        op: "list",
        type: ["feature"],
        where: { "/tags": "checkout", "/bucketBy": "userId" },
        values: true,
      },
    ]);
    expect(response.ok).toBe(true);
    const [countries, checkout] = response.results as { items: Record<string, unknown>[] }[];
    expect(countries.items.map((item) => item.segment)).toEqual([
      "countries.germany",
      "countries.netherlands",
      "countries.switzerland",
    ]);
    expect(countries.items[0].hash).toMatch(/^[0-9a-f]{16}$/);
    expect(checkout.items.map((item) => item.feature)).toContain("discount");
    expect(
      checkout.items.every((item) => (item.value as { tags: string[] }).tags.includes("checkout")),
    ).toBe(true);
  });

  it("lists only what pointers find, as the columns of a table", async () => {
    const response = await example.run({
      op: "list",
      type: "feature",
      keys: ["discount", "footer"],
      values: ["/description", "/rules/production/@everyone/percentage", "/archived"],
    });
    expect((response.results[0] as InstructionResult<"list">).items).toEqual([
      {
        feature: "discount",
        hash: expect.any(String),
        values: { "/description": expect.any(String) },
      },
      {
        feature: "footer",
        hash: expect.any(String),
        values: { "/description": expect.any(String) },
      },
    ]);
  });

  it("lists what every definition uses and is used by, as `references` gives it for each", async () => {
    const listed = await example.run({ op: "list", references: true });
    const { items } = listed.results[0] as InstructionResult<"list">;
    const each = await example.run(
      items.map((item) => ({ op: "references", ...entityReference(item) })),
    );
    expect(items).toEqual(
      each.results.map((result) => ({ ...result, hash: expect.stringMatching(/^[0-9a-f]{16}$/) })),
    );
    expect(items.some((item) => item.segment && !item.usedBy!.length)).toBe(true);
  });

  it("reads and writes a file's own text, which takes a change back to the byte", async () => {
    const file = "features/withSchema.yml";
    const original = example.read(file);
    const changed = await example.run([
      { op: "read", feature: "withSchema", source: true },
      {
        op: "update",
        feature: "withSchema",
        patch: [{ op: "remove", path: "/variablesSchema" }],
      },
      { op: "read", feature: "withSchema", source: true },
      { op: "lint", feature: "withSchema" },
    ]);
    const [before, , after] = changed.results as InstructionResult<"read">[];
    expect(before.source).toBe(original);
    expect(after.source).not.toContain("variablesSchema");
    expect(after.value).not.toHaveProperty("variablesSchema");

    const text = `# written by hand\n${original.trimEnd()}`;
    const written = await example.run([
      { op: "replace", feature: "withSchema", source: text, ifMatch: before.hash },
      { op: "create", segment: "copied", source: example.read("segments/qa.yml") },
    ]);
    expect(written).toMatchObject({ ok: true, written: true });
    expect(example.read(file)).toBe(text);
    expect(example.read("segments/copied.yml")).toBe(example.read("segments/qa.yml"));
    const [{ hash }] = written.results as InstructionResult<"replace">[];
    await example.run({
      op: "replace",
      feature: "withSchema",
      source: before.source,
      ifMatch: hash,
    });
    expect(example.read(file)).toBe(original);
  });

  it("reads the text of a file that cannot be parsed, and takes it corrected", async () => {
    const broken = "description: QA\nconditions: [";
    example.write("segments/qa.yml", broken);
    const read = await example.run({ op: "read", segment: "qa", source: true });
    expect(read.ok).toBe(true);
    expect(read.results[0]).toEqual({
      segment: "qa",
      hash: expect.any(String),
      file: "segments/qa.yml",
      source: broken,
    });
    expect(read.warnings).toMatchObject([{ code: "read_failed", segment: "qa" }]);
    // without its text there is nothing to answer with
    expect(await example.run({ op: "read", segment: "qa" })).toMatchObject({
      ok: false,
      errors: [{ code: "read_failed", segment: "qa", file: "segments/qa.yml", line: 2 }],
      warnings: [],
    });

    const replace = (source: string) => example.run({ op: "replace", segment: "qa", source });
    expect((await replace("description: QA\nconditions: *\n")).errors).toMatchObject([
      {
        code: "invalid_value",
        segment: "qa",
        file: "segments/qa.yml",
        message: expect.stringContaining('The source of segment "qa" cannot be parsed: '),
        line: 2,
        column: 13,
      },
    ]);
    expect((await replace("- qa\n")).errors).toMatchObject([
      { message: 'The source of segment "qa" holds a list, not an object.' },
    ]);
    expect(await replace('description: QA\nconditions: "*"\n')).toMatchObject({
      ok: true,
      written: true,
    });
  });

  it("reads a definition as authored, or one value inside it", async () => {
    const response = await example.run([
      { op: "read", feature: "discount", path: "/rules/production/@2/conditions" },
      { op: "read", feature: "discont" },
    ]);
    expect(response.results[0]).toMatchObject({
      feature: "discount",
      file: "features/discount.yml",
      path: "/rules/production/@2/conditions",
      value: ["blackFridayWeekend"],
    });
    expect(response.errors).toEqual([
      {
        code: "not_found",
        message: 'Feature "discont" does not exist. Did you mean "discount"?',
        instruction: 1,
        feature: "discont",
      },
    ]);
    expect(response.ok).toBe(false);
  });

  it("finds what a definition uses and what uses it, with authored paths", async () => {
    const misspelt = await example.run([{ op: "references", feature: "experimentAlocation" }]);
    expect(misspelt.errors[0].message).toBe(
      'Feature "experimentAlocation" does not exist. Did you mean "experimentAllocation"?',
    );
    const response = await example.run([{ op: "references", feature: "experimentAllocation" }]);
    const result = response.results[0] as { uses: unknown[]; usedBy: unknown[] };
    expect(result.usedBy).toEqual(
      expect.arrayContaining([
        { feature: "bar", path: "/conditions/0/feature" },
        { test: "features.bar", path: "/assertions/1/stickyFeatures/experimentAllocation" },
        { feature: "qux", path: "/conditions/0/feature" },
        { test: "features.experimentAllocation", path: "/feature" },
      ]),
    );
    // list items with keys are named by them
    const segment = await example.run([{ op: "references", segment: "blackFridayWeekend" }]);
    expect((segment.results[0] as { usedBy: unknown[] }).usedBy).toContainEqual({
      feature: "discount",
      path: "/rules/production/@2/conditions/@blackFridayWeekend",
    });
  });

  it("previews a change without writing anything, as a diff of the file", async () => {
    const before = example.files();
    const response = await example.run({
      dryRun: true,
      instructions: [
        {
          op: "update",
          feature: "discount",
          patch: [{ op: "replace", path: "/rules/production/@1/percentage", value: 50 }],
        },
      ],
    });
    expect(response).toMatchObject({ ok: true, dryRun: true, written: false });
    expect(example.files()).toEqual(before);
    expect(response.changes).toEqual([
      expect.objectContaining({
        feature: "discount",
        change: "update",
        file: "features/discount.yml",
      }),
    ]);
    expect(response.changes[0].diff).toContain("-      percentage: 0\n+      percentage: 50\n");
    expect(response.changes[0].hash).toBe((response.results[0] as { hash: string }).hash);
  });

  it("writes a change into the file's own lines, keeping comments and layout", async () => {
    const original = example.read("features/withSchema.yml");
    expect(original).toMatch(/^\s*#/m);
    const response = await example.run([
      {
        op: "update",
        feature: "withSchema",
        patch: [{ op: "replace", path: "/description", value: "Changed" }],
      },
    ]);
    expect(response.ok).toBe(true);
    expect(response.written).toBe(true);
    const written = example.read("features/withSchema.yml");
    const changedLines = written.split("\n").filter((line, i) => line !== original.split("\n")[i]);
    expect(changedLines).toEqual(["description: Changed"]);
  });

  it("keeps a formatted file formatted, and writes a new one in the house style", async () => {
    const parser = example.deps().projectConfig.parser as CustomParser;
    const response = await example.run([
      {
        op: "update",
        feature: "discount",
        patch: [
          {
            op: "add",
            path: "/rules/production/0",
            value: { key: "beta", conditions: "*", percentage: 5 },
          },
        ],
      },
      {
        op: "create",
        segment: "betaTesters",
        value: {
          description: "Beta testers",
          conditions: [{ attribute: "userId", operator: "in", value: ["user-1"] }],
        },
      },
    ]);
    expect(response.ok).toBe(true);
    for (const [type, file] of [
      ["feature", "features/discount.yml"],
      ["segment", "segments/betaTesters.yml"],
    ] as const) {
      const text = example.read(file);
      expect(formatDefinition(type, text, parser, path.join(example.root, file)).changed).toBe(
        false,
      );
    }
    expect(example.read("features/discount.yml")).toContain("  production:\n    - key: beta\n");
  });

  it("lets later instructions see earlier ones", async () => {
    const response = await example.run({
      dryRun: true,
      instructions: [
        { op: "create", segment: "betaTesters", value: { description: "Beta", conditions: "*" } },
        { op: "read", segment: "betaTesters" },
        { op: "list", type: "segment", keys: "beta*" },
        { op: "references", segment: "betaTesters" },
        { op: "lint", segment: "betaTesters" },
      ],
    });
    expect(response.ok).toBe(true);
    expect(response.results[1]).toMatchObject({ value: { description: "Beta", conditions: "*" } });
    expect(response.results[2]).toEqual({
      items: [{ segment: "betaTesters", hash: expect.any(String) }],
    });
    expect(response.results[4]).toEqual({ valid: true, errors: [], warnings: [] });
  });

  it("evaluates the project as the request leaves it", async () => {
    const context = { userId: "user-1", country: "de" };
    const response = await example.run({
      dryRun: true,
      instructions: [
        { op: "evaluate", feature: "footer", environment: "production", context },
        {
          op: "update",
          feature: "footer",
          patch: [
            {
              op: "replace",
              path: "/rules/production",
              value: [{ key: "everyone", conditions: "*", percentage: 0 }],
            },
          ],
        },
        { op: "evaluate", feature: "footer", environment: "production", context },
        { op: "evaluate", feature: "footer", context },
      ],
    });
    expect(response.results[0]).toMatchObject({ feature: "footer", enabled: true });
    expect(response.results[2]).toMatchObject({
      feature: "footer",
      enabled: false,
      variation: null,
    });
    expect(response.errors).toEqual([
      expect.objectContaining({
        code: "invalid_request",
        instruction: 3,
        message:
          'This project has environments, so "evaluate" needs one of "staging", "production".',
      }),
    ]);
  });

  it("gives the datafile an application would load, as the request leaves the project", async () => {
    const production = { op: "datafile" as const, environment: "production" };
    const response = await example.run({
      dryRun: true,
      instructions: [
        production,
        production,
        { ...production, target: "checkout" },
        {
          op: "update",
          feature: "footer",
          patch: [{ op: "add", path: "/rules/production/0/description", value: "Not built" }],
        },
        production,
        {
          op: "update",
          feature: "footer",
          patch: [{ op: "replace", path: "/rules/production/0/percentage", value: 0 }],
        },
        production,
        {
          op: "evaluate",
          feature: "footer",
          environment: "production",
          target: "checkout",
          context: { userId: "user-1" },
        },
        { ...production, target: "chekout" },
      ],
    });
    const { results } = response as { results: InstructionResult<"datafile">[] };
    const [first, again, checkout, , described, , changed] = results.map((each) => each.datafile);
    expect(Object.keys(first.features)).toContain("footer");
    // without a Target it holds every schema, as `build` gives it
    const schemas = await example.run({ op: "list", type: "schema" });
    const { items } = schemas.results[0] as InstructionResult<"list">;
    expect(Object.keys(first.schemas!).sort()).toEqual(
      items.map((item) => (item as { schema: string }).schema).sort(),
    );
    expect(first.featurevisorVersion).toBe(checkout.featurevisorVersion);
    expect(Object.keys(checkout.features).length).toBeLessThan(Object.keys(first.features).length);
    // a revision says when an application has something new to load
    expect(again.revision).toBe(first.revision);
    expect(described.revision).toBe(first.revision);
    expect(changed.revision).not.toBe(first.revision);
    // a Target without the feature evaluates it as the application would
    expect(response.results[7]).toMatchObject({ feature: "footer", enabled: false });
    expect(response.errors).toMatchObject([
      { code: "not_found", target: "chekout", instruction: 8 },
    ]);
    expect(await example.run({ op: "datafile" })).toMatchObject({
      errors: [{ message: expect.stringContaining('so "datafile" needs one of "staging"') }],
    });
  });

  it("says why it evaluated as it did, in the SDK's words", async () => {
    const at = (date: string) => ({
      op: "evaluate" as const,
      feature: "discount",
      environment: "production",
      context: { userId: "user-1", date },
    });
    const response = await example.run([
      at("2023-11-25T12:00:00Z"),
      at("2024-01-25T12:00:00Z"),
      {
        op: "evaluate",
        variable: "campaignBanner",
        environment: "production",
        context: { country: "nl" },
      },
    ]);
    const [weekend, january, banner] = response.results;
    expect(weekend).toMatchObject({
      enabled: true,
      evaluations: {
        flag: { reason: "rule", ruleKey: "2", bucketValue: expect.any(Number) },
        variation: { reason: "no_variations" },
        variables: {},
      },
    });
    // the same user, outside the weekend, falls to rule 1 at 0%
    expect(january).toMatchObject({
      enabled: false,
      evaluations: { flag: { reason: "rule", ruleKey: "1" }, variation: { reason: "disabled" } },
    });
    expect(banner).toMatchObject({
      variable: "campaignBanner",
      value: { message: "Welkom" },
      evaluation: { reason: "variable_override_rule" },
    });
    // asking why repeats no diagnostics
    expect(response.warnings).toEqual([]);
  });

  it("warns of deprecations, once each, and of context values unfit for their attributes", async () => {
    const response = await example.run({
      dryRun: true,
      instructions: [
        {
          op: "update",
          feature: "newRedesign",
          patch: [{ op: "add", path: "/deprecated", value: true }],
        },
        {
          op: "evaluate",
          feature: "newRedesign",
          environment: "production",
          context: { userId: "user-1", country: 5 },
        },
      ],
    });
    expect(response.ok).toBe(true);
    // the flag, the variation and both variables are each evaluated twice, and each warns
    expect(response.warnings).toEqual([
      {
        code: "context_value_mismatch",
        message: 'Context value 5 for "country" does not match its attribute type "string".',
        path: "/instructions/1/context/country",
        instruction: 1,
      },
      {
        code: "deprecated_feature",
        message: 'Feature "newRedesign" is deprecated.',
        feature: "newRedesign",
        instruction: 1,
      },
      {
        code: "deprecated_variable",
        message: 'Variable "bar" of feature "newRedesign" is deprecated.',
        feature: "newRedesign",
        instruction: 1,
      },
    ]);
  });

  it("warns when an evaluation reads a feature its datafile leaves out", async () => {
    // legacyExport is not exposed in staging, so staging's datafile has no legacyExport
    const inheriting = project("example-inherit-environments");
    const evaluate = (feature: string) => ({
      op: "evaluate" as const,
      feature,
      environment: "staging",
      context: { userId: "user-1" },
    });
    const response = await inheriting.run({
      dryRun: true,
      instructions: [
        evaluate("legacyExport"),
        {
          op: "update",
          feature: "checkout",
          patch: [
            {
              op: "replace",
              path: "/rules/staging/@everyone/conditions",
              value: [{ feature: "legacyExport" }],
            },
          ],
        },
        evaluate("checkout"),
      ],
    });
    expect(response.results[0]).toMatchObject({
      enabled: false,
      evaluations: { flag: { reason: "feature_not_found" } },
    });
    expect(response.results[2]).toMatchObject({
      enabled: false,
      evaluations: { flag: { reason: "no_match" } },
    });
    // the first result's reason says so already, and the third's does not
    expect(response.warnings).toEqual([
      {
        code: "feature_not_found",
        message:
          'Feature "legacyExport", which this evaluation reads, is not in the datafile built for it.',
        feature: "legacyExport",
        instruction: 2,
      },
    ]);
  });

  it("renames a definition and every reference to it, as one rename", async () => {
    const response = await example.run([
      { op: "rename", feature: "experimentAllocation", to: "allocation" },
    ]);
    expect(codes(response)).toEqual([]);
    expect(response.written).toBe(true);
    expect(response.results[0]).toMatchObject({
      feature: "allocation",
      from: "experimentAllocation",
      updated: expect.arrayContaining([
        { feature: "bar" },
        { test: "features.bar" },
        { test: "features.experimentAllocation" },
        { scenario: "scenarios.experiment-allocation" },
      ]),
    });
    expect(response.changes[0]).toMatchObject({
      feature: "allocation",
      change: "rename",
      from: "experimentAllocation",
      file: "features/allocation.yml",
      previousFile: "features/experimentAllocation.yml",
    });
    expect(response.warnings.map((warning) => warning.code)).toContain("rename_rebuckets");
    expect(example.exists("features/experimentAllocation.yml")).toBe(false);
    expect(example.read("features/bar.yml")).toContain("  - feature: allocation\n");
    expect(example.read("tests/features/bar.spec.yml")).toContain("      allocation:\n");
    expect((await example.lint()).errors).toEqual([]);
  });

  it("says what a change means for users, and where each part of it is", async () => {
    const response = await example.run([
      {
        op: "update",
        feature: "bar",
        patch: [
          { op: "replace", path: "/rules/production/0/percentage", value: 40 },
          { op: "add", path: "/bucketBy", value: "deviceId" },
          { op: "replace", path: "/description", value: "Another one" },
        ],
      },
    ]);
    const [change] = response.changes;
    expect(change.hints?.map(({ code }) => code)).toEqual([
      "bucket_by_changed",
      "rule_percentage_lowered",
    ]);
    expect(change.hints?.[0].message).toBe("Bucket by changed, so every user is bucketed again.");
    expect(change.diff).toMatch(/^@@ -\d+,\d+ \+\d+,\d+ @@$/m);
    expect(change.diff).toMatch(/^@@ [^@]+ @@ \/rules\/production\/@[^/]+$/m);
  });

  it("says nothing of what a change means where that is all there is to see", async () => {
    const response = await example.run([
      {
        op: "update",
        feature: "bar",
        patch: [{ op: "replace", path: "/description", value: "Another one" }],
      },
    ]);
    expect(response.changes[0]).not.toHaveProperty("hints");
  });

  it("renames an attribute in conditions and in the contexts of tests", async () => {
    const response = await example.run([{ op: "rename", attribute: "country", to: "region" }]);
    expect(codes(response)).toEqual([]);
    expect(example.read("segments/countries/germany.yml")).toContain("attribute: region");
    const specs = Object.entries(example.files()).filter(([file]) => file.startsWith("tests/"));
    expect(specs.some(([, text]) => /^\s+country: /m.test(text))).toBe(false);
    expect(specs.some(([, text]) => /^\s+region: /m.test(text))).toBe(true);
    expect((await example.lint()).errors).toEqual([]);
  });

  it("reads what valueFrom compares with as a reference, and renames it", async () => {
    const used = await example.run([{ op: "references", variable: "minimumAppVersion" }]);
    expect((used.results[0] as { usedBy: unknown[] }).usedBy).toEqual(
      expect.arrayContaining([
        {
          feature: "forceUpdate",
          path: "/rules/production/@unsupported/conditions/0/valueFrom/variable",
        },
      ]),
    );
    const response = await example.run([
      { op: "rename", variable: "minimumAppVersion", to: "oldestAppVersion" },
      { op: "rename", attribute: "appVersion", to: "clientVersion" },
      { op: "rename", feature: "expressShipping", to: "express" },
    ]);
    expect(codes(response)).toEqual([]);
    const forceUpdate = example.read("features/forceUpdate.yml");
    expect(forceUpdate).toContain("            variable: oldestAppVersion\n");
    expect(forceUpdate).toContain("            attribute: clientVersion\n");
    expect(forceUpdate).toContain("    # The same comparison written from the variable's side.\n");
    expect(example.read("segments/expressEligible.yml")).toContain("      feature: express\n");
    expect((await example.lint()).errors).toEqual([]);
  });

  it("works on the queries kept in a project like on any definition", async () => {
    const [described, listed, read] = (
      await example.run([
        { op: "describe" },
        { op: "list", type: "query" },
        { op: "read", query: "rollouts.inProgress", path: "/metadata/owner" },
      ])
    ).results as Record<string, any>[];
    expect(described.counts.query).toBe(2);
    expect(listed.items.map((item: { query: string }) => item.query)).toEqual([
      "ownerless",
      "rollouts.inProgress",
    ]);
    expect(read).toMatchObject({
      file: "queries/rollouts/inProgress.yml",
      value: "platform-team",
    });

    const query = [
      "# New checkout, by country",
      "FROM features",
      "WHERE key = 'discount' and segments includes 'blackFridayWeekend'",
      "CONTEXT { userId: 'user-1' }",
      "FOR EACH country ['nl', OTHER]",
      "SELECT feature(key), feature('discount').variation, variable('minimumAppVersion')",
      "",
    ].join("\n");
    const created = await example.run([
      { op: "create", query: "discounts", value: { description: "Discounts", query } },
      { op: "references", feature: "discount" },
      { op: "lint", query: "discounts" },
    ]);
    expect(codes(created)).toEqual([]);
    const file = (text: string) =>
      `description: Discounts\n\nquery: |\n${text.replace(/^(?=.)/gm, "  ")}`;
    expect(example.read("queries/discounts.yml")).toBe(file(query));
    expect((created.results[1] as { usedBy: unknown[] }).usedBy).toContainEqual({
      query: "discounts",
      path: "/query",
    });

    const renamed = await example.run([
      { op: "rename", feature: "discount", to: "sale" },
      { op: "rename", segment: "blackFridayWeekend", to: "saleWeekend" },
      { op: "rename", attribute: "country", to: "nation" },
      { op: "rename", variable: "minimumAppVersion", to: "oldestAppVersion" },
      { op: "rename", query: "discounts", to: "sales" },
    ]);
    expect(codes(renamed)).toEqual([]);
    expect(example.exists("queries/discounts.yml")).toBe(false);
    expect(example.read("queries/sales.yml")).toBe(
      file(
        query
          .replace(/'discount'/g, "'sale'")
          .replace("blackFridayWeekend", "saleWeekend")
          .replace("EACH country", "EACH nation")
          .replace("minimumAppVersion", "oldestAppVersion"),
      ),
    );
    expect((await example.lint()).errors).toEqual([]);

    // a query is project configuration, so it breaks like the rest
    const broken = await example.run([{ op: "delete", variable: "oldestAppVersion" }]);
    expect(broken.written).toBe(false);
    expect(broken.errors).toContainEqual(
      expect.objectContaining({
        code: "dangling_reference",
        query: "sales",
        file: "queries/sales.yml",
        path: "/query",
      }),
    );
  });

  it("warns about a query FQL could not read the new key in", async () => {
    const response = await example.run([
      {
        op: "create",
        query: "byCountry",
        value: {
          description: "By country",
          query: "FROM features\nFOR EACH country ['nl']\nSELECT country, feature(key)\n",
        },
      },
      { op: "rename", attribute: "country", to: "owner" },
    ]);
    expect(response.warnings).toContainEqual({
      code: "dangling_reference",
      message:
        'Query "byCountry" still names attribute "country", which this request renames to "owner".',
      query: "byCountry",
      path: "/query",
      file: "queries/byCountry.yml",
      hint: "Change or delete it in the same request.",
      instruction: 1,
    });
  });

  it("refuses to break what it does not touch, and writes nothing", async () => {
    const before = example.files();
    const response = await example.run([{ op: "delete", segment: "blackFridayWeekend" }]);
    expect(response.ok).toBe(false);
    expect(response.written).toBe(false);
    expect(response.errors).toEqual([
      {
        code: "dangling_reference",
        feature: "discount",
        // keyed, so it still names this condition after rules move, and patches as it is
        path: "/rules/production/@2/conditions/@blackFridayWeekend",
        file: "features/discount.yml",
        message:
          'Feature "discount" still names segment "blackFridayWeekend", which this request deletes.',
        hint: "Change or delete it in the same request.",
        instruction: 0,
      },
    ]);
    expect(response.changes).toEqual([
      expect.objectContaining({ segment: "blackFridayWeekend", change: "delete" }),
    ]);
    expect(example.files()).toEqual(before);
  });

  it("goes on beside errors that were already there, but never leaves a touched definition invalid", async () => {
    example.write(
      "features/footer.yml",
      example.read("features/footer.yml").replace("bucketBy: userId", "bucketBy: [1]"),
    );
    const unrelated = await example.run([
      {
        op: "update",
        feature: "discount",
        patch: [{ op: "replace", path: "/description", value: "Changed" }],
      },
    ]);
    expect(unrelated.ok).toBe(true);
    expect(unrelated.warnings).toContainEqual(
      expect.objectContaining({
        code: "existing_errors",
        details: expect.objectContaining({ files: ["features/footer.yml"] }),
      }),
    );

    const touching = await example.run([
      {
        op: "update",
        feature: "footer",
        patch: [{ op: "replace", path: "/description", value: "Changed" }],
      },
    ]);
    expect(touching.ok).toBe(false);
    expect(touching.errors[0]).toMatchObject({
      feature: "footer",
      instruction: 0,
      path: "/bucketBy/0",
    });
  });

  it("guards definitions and the project with hashes", async () => {
    const [described, read] = (
      await example.run([{ op: "describe" }, { op: "read", segment: "qa" }])
    ).results as {
      hash: string;
    }[];
    const update = (ifMatch: string, request: Record<string, unknown> = {}) =>
      example.run({
        ...request,
        instructions: [
          { op: "replace", segment: "qa", ifMatch, value: { description: "QA", conditions: "*" } },
        ],
      });

    const stale = await update("0000000000000000");
    expect(stale.errors[0]).toMatchObject({
      code: "conflict",
      segment: "qa",
      details: { actual: read.hash },
    });

    const project = await update(read.hash, { ifMatch: "0000000000000000" });
    expect(project.errors[0]).toMatchObject({
      code: "conflict",
      details: { actual: described.hash },
    });

    expect((await update(read.hash, { ifMatch: described.hash })).ok).toBe(true);
    expect((await update(read.hash)).errors[0].code).toBe("conflict");
  });

  it("stops at the first instruction that fails", async () => {
    const response = await example.run([
      { op: "read", segment: "qa" },
      { op: "create", segment: "qa", value: { description: "QA", conditions: "*" } },
      { op: "read", segment: "qa" },
    ]);
    expect(response.results).toHaveLength(1);
    expect(response.errors).toEqual([
      {
        code: "already_exists",
        message: 'Segment "qa" already exists.',
        instruction: 1,
        segment: "qa",
      },
    ]);
    expect(response.changes).toEqual([]);
  });

  it("keeps keys inside the project", async () => {
    for (const key of ["../outside", "a..b", "/absolute", "countries/../../x"]) {
      const response = await example.run([
        { op: "create", segment: key, value: { description: "x", conditions: "*" } },
      ]);
      expect(codes(response)).toEqual(["invalid_key"]);
    }
    const attribute = await example.run([
      { op: "create", attribute: "user.id", value: { type: "string" } },
    ]);
    expect(codes(attribute)).toEqual(["invalid_key"]);
    expect(fs.existsSync(path.join(example.root, "..", "outside.yml"))).toBe(false);
  });

  it("keeps tests and scenarios apart", async () => {
    const scenario = { description: "A scenario", checks: [{ feature: "footer", enabled: true }] };
    const asTest = await example.run([{ op: "create", test: "features.new", value: scenario }]);
    expect(asTest.errors[0]).toMatchObject({ code: "invalid_value" });
    expect(asTest.errors[0].message).toContain('Write it as { "scenario": "features.new" }');

    const taken = await example.run([
      {
        op: "create",
        test: "scenarios.experiment-allocation",
        value: { feature: "footer", assertions: [] },
      },
    ]);
    expect(codes(taken)).toEqual(["already_exists"]);
  });

  it("turns a test into a scenario in its own file", async () => {
    const response = await example.run([
      { op: "delete", test: "features.footer" },
      {
        op: "create",
        scenario: "features.footer",
        value: {
          description: "Footer for everyone",
          environment: "staging",
          context: { userId: "user-1" },
          checks: [{ feature: "footer", enabled: true }],
        },
      },
    ]);
    expect(codes(response)).toEqual([]);
    expect(response.written).toBe(true);
    const files = Object.keys(example.files()).filter((file) =>
      file.startsWith("tests/features/footer"),
    );
    expect(files).toHaveLength(1);
    expect(example.read(files[0])).toContain("checks:");
    const listed = await example.run([{ op: "list", type: "scenario", keys: "features.footer" }]);
    expect((listed.results[0] as { items: unknown[] }).items).toHaveLength(1);
  });

  it("copies a definition, comments and all", async () => {
    const response = await example.run([
      { op: "copy", feature: "withSchema", to: "withSchemaCopy" },
    ]);
    expect(response.ok).toBe(true);
    expect(example.read("features/withSchemaCopy.yml")).toBe(
      example.read("features/withSchema.yml"),
    );
    expect(response.changes[0]).toMatchObject({ feature: "withSchemaCopy", change: "create" });
  });

  it("answers a malformed request with errors, never by throwing", async () => {
    const response = await example.run({ instructions: [{ op: "delet", segment: "qa" }] });
    expect(response).toMatchObject({ ok: false, written: false, results: [] });
    expect(response.errors).toEqual([
      {
        code: "invalid_request",
        path: "/instructions/0/op",
        instruction: 0,
        message: 'Unknown op "delet". Did you mean "delete"?',
      },
    ]);
  });
});

describe("instructions in other projects", () => {
  it("work inside one Set", async () => {
    const example = project("example-sets");
    try {
      const unset = await example.run([{ op: "read", feature: "checkout" }]);
      expect(unset.errors[0]).toMatchObject({ code: "invalid_set" });
      expect(unset.errors[0].message).toContain("This project uses Sets");

      const described = await example.run([{ op: "describe" }]);
      expect(described.ok).toBe(true);
      expect(described.results[0]).toMatchObject({ sets: expect.any(Array) });
      expect(described.results[0]).not.toHaveProperty("hash");

      const sets = (described.results[0] as { sets: string[] }).sets;
      const listed = await example.run({
        set: sets[0],
        instructions: [{ op: "list", type: "feature" }],
      });
      expect(listed.ok).toBe(true);
      expect((listed.results[0] as { items: unknown[] }).items.length).toBeGreaterThan(0);

      const unknown = await example.run({ set: "nope", instructions: [{ op: "describe" }] });
      expect(unknown.errors[0].code).toBe("invalid_set");

      // the command's --set and the request's own never quietly disagree
      const describe = { set: sets[0], instructions: [{ op: "describe" }] };
      const other = await example.run(describe, { set: sets[1] });
      expect(other.errors[0]).toMatchObject({ code: "invalid_set" });
      expect((await example.run(describe, { set: sets[0] })).ok).toBe(true);
    } finally {
      example.remove();
    }
  });

  // lint finds a reference a rename left behind only where it reads one, and specs find the rest
  it.each(["example-1", "example-forms", "example-composition"])(
    "rename everything in %s at once, and leave its specs passing",
    async (name) => {
      const example = project(name);
      const log = jest.spyOn(console, "log").mockImplementation(() => {});
      const test = async () => {
        const report = createTestReport();
        await testProject({ ...example.deps(), options: {} }, { json: true, report });
        return report.summary;
      };
      try {
        const before = await test();
        expect(before.assertions).toMatchObject({ passed: expect.any(Number), failed: 0 });
        const listed = await example.run([{ op: "list" }]);
        const { items } = listed.results[0] as InstructionResult<"list">;
        const response = await example.run(
          items
            .filter((item) => !item.test && !item.scenario)
            // a spec of the forms asserts who a rollout reaches, which a feature's new key changes
            .filter((item) => !(item.feature && name === "example-forms"))
            .map((item) => ({
              op: "rename",
              ...entityReference(item),
              to: `${entityOf(item)!.key}Renamed`,
            })),
        );
        expect(response.errors).toEqual([]);
        expect(await test()).toEqual(before);
      } finally {
        log.mockRestore();
        example.remove();
      }
    },
  );

  it("write JSON definitions in their own layout", async () => {
    const example = project("example-json");
    try {
      const [file] = Object.keys(example.files()).filter((name) => name.startsWith("features/"));
      const key = path.basename(file, ".json");
      const original = example.read(file);
      const response = await example.run([
        {
          op: "update",
          feature: key,
          patch: [{ op: "replace", path: "/description", value: "Changed" }],
        },
      ]);
      expect(codes(response)).toEqual([]);
      const written = example.read(file);
      expect(written.split("\n").length).toBe(original.split("\n").length);
      expect(JSON.parse(written).description).toBe("Changed");
    } finally {
      example.remove();
    }
  });

  it("rewrite renamed segments inside condition expressions, as expressions", async () => {
    const example = project("example-expressions");
    try {
      const response = await example.run([
        { op: "rename", segment: "proAccounts", to: "proCustomers" },
      ]);
      expect(codes(response)).toEqual([]);
      const updated = Object.entries(example.files()).filter(
        ([file, text]) => file.startsWith("features/") && text.includes("proCustomers"),
      );
      expect(updated.length).toBeGreaterThan(0);
      for (const [, text] of updated) {
        expect(text).not.toMatch(/\bproAccounts\b/);
        expect(text).not.toContain("- segment: proCustomers");
      }
      expect((await example.lint()).errors).toEqual([]);
    } finally {
      example.remove();
    }
  });

  it("keep an expression's comments and layout when renaming inside it", async () => {
    const example = project("example-expressions");
    try {
      const nordics = [
        "description: Nordic countries",
        "",
        "conditions: |",
        "  # where we sell",
        "  country in [",
        "    'dk', # Denmark",
        "    'fi',",
        "    'no',",
        "    'se'",
        "  ]",
        "",
      ].join("\n");
      example.write("segments/nordics.yml", nordics);
      const checkout = example.read("features/smartCheckout.yml");
      const response = await example.run([{ op: "rename", attribute: "country", to: "nation" }]);
      expect(codes(response)).toEqual([]);
      expect(example.read("segments/nordics.yml")).toBe(nordics.replace("country in", "nation in"));
      expect(example.read("features/smartCheckout.yml")).toBe(
        checkout.replace("and country exists", "and nation exists"),
      );
      expect(checkout).toContain("  # Never alongside the legacy checkout\n");
      expect((await example.lint()).errors).toEqual([]);
    } finally {
      example.remove();
    }
  });

  it("rename schemas, and what schemas read, wherever a form names them", async () => {
    const example = project("example-forms");
    try {
      const schema = await example.run([{ op: "references", schema: "address" }]);
      expect(schema.results[0]).toMatchObject({
        uses: expect.arrayContaining([
          { schema: "formAnnotations", path: "/annotationsSchema/schema" },
          { schema: "country", path: "/properties/country/schema" },
        ]),
        usedBy: expect.arrayContaining([
          { schema: "checkout", path: "/properties/deliveryAddress/schema" },
          { test: "schemas.address", path: "/schema" },
        ]),
      });

      const signUp = example.read("schemas/signUp.yml");
      const response = await example.run([
        { op: "rename", schema: "address", to: "forms.address" },
        { op: "rename", schema: "formAnnotations", to: "forms.annotations" },
        { op: "rename", attribute: "eighteenYearsAgo", to: "adultSince" },
        { op: "rename", feature: "strictUsernames", to: "longUsernames" },
      ]);
      expect(codes(response)).toEqual([]);
      expect(example.read("schemas/checkout.yml")).toContain("    schema: forms.address\n");
      expect(example.read("tests/schemas/address.spec.yml")).toMatch(/^schema: forms\.address\n/);
      // input('…') reads the value validated, which no rename of an attribute touches
      expect(example.read("schemas/signUp.yml")).toBe(
        signUp
          .replace("schema: formAnnotations", "schema: forms.annotations")
          .replace(/eighteenYearsAgo/g, "adultSince")
          .replace("feature('strictUsernames')", "feature('longUsernames')"),
      );
      expect((await example.lint()).errors).toEqual([]);
    } finally {
      example.remove();
    }
  });

  it("read keys with slashes as their namespace", async () => {
    const example = project("example-namespace-slash");
    try {
      const listed = await example.run([{ op: "list", type: "feature" }]);
      const keys = (listed.results[0] as { items: { feature: string }[] }).items.map(
        (item) => item.feature,
      );
      expect(keys.some((key) => key.includes("/"))).toBe(true);
      const read = await example.run([
        { op: "read", feature: keys.find((key) => key.includes("/"))! },
      ]);
      expect(read.ok).toBe(true);
    } finally {
      example.remove();
    }
  });
});
