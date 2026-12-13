import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { buildCatalogQueryData, createQueryPlugin, exportCatalog } from "@featurevisor/catalog";
import type { QueryIO } from "@featurevisor/catalog";

import { getProjectConfig } from "./config";
import { Datasource } from "./datasource";
import { catalogRuntime as runtime } from "./catalogRuntime";
import { formatFeaturevisorCLIError, getFeaturevisorCLIErrorExitCode } from "./error";
import { evaluateFeature } from "./evaluate";

const examples = path.resolve(__dirname, "../../../examples");

function project(name: string) {
  const root = path.join(examples, name);
  const projectConfig = getProjectConfig(root);
  return { root, projectConfig, datasource: new Datasource(projectConfig, root) };
}

/**
 * Runs `featurevisor query` as the CLI would, with what it prints and its exit status. An error
 * goes through the CLI's own formatter onto standard error, as `runCLI` prints it.
 */
async function query(
  name: string,
  parsed: Record<string, unknown>,
  options: { stdin?: string; tty?: boolean; runtime?: typeof runtime } = {},
) {
  let stdout = "";
  let stderr = "";
  const io: QueryIO = {
    stdin: Object.assign(
      (async function* () {
        if (options.stdin !== undefined) yield options.stdin;
      })(),
      { isTTY: options.stdin === undefined },
    ),
    stdout: { isTTY: options.tty, write: (text: string) => (stdout += text) },
    stderr: { write: (text: string) => (stderr += text) },
    env: {},
  };
  const { root, projectConfig, datasource } = project(name);
  try {
    const code = await createQueryPlugin(options.runtime ?? runtime, () => io).handler({
      rootDirectoryPath: root,
      projectConfig,
      datasource,
      parsed: { _: ["query"], ...parsed },
    });
    return { code, stdout, stderr };
  } catch (error) {
    const json = Boolean(parsed.json);
    stderr += formatFeaturevisorCLIError(error, { json }) + "\n";
    return { code: getFeaturevisorCLIErrorExitCode(error), stdout, stderr };
  }
}

const GAPS = "FROM features WHERE owner notExists SELECT key ORDER BY key LIMIT 3";

describe("core: featurevisor query", () => {
  jest.setTimeout(60000);

  let scratch: string;
  beforeAll(() => {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-query-"));
  });
  afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

  it("reads a query from an argument, a file or standard input, alike", async () => {
    const file = path.join(scratch, "gaps.fql");
    fs.writeFileSync(file, GAPS);
    const fromArgument = await query("example-1", { fql: GAPS });
    const fromFile = await query("example-1", { file });
    const fromStdin = await query("example-1", {}, { stdin: GAPS });
    expect(fromArgument.code).toBe(0);
    expect(fromArgument.stdout).toMatch(/^key\n\w+\n\w+\n\w+\n\n3 of \d+ rows\n$/);
    expect(fromFile).toEqual(fromArgument);
    expect(fromStdin).toEqual(fromArgument);
  });

  it("says how to give a query when there is none, or two", async () => {
    const none = await query("example-1", {});
    expect(none.code).toBe(2);
    expect(none.stderr).toContain(
      "Give a query as an argument, with --file, with --key, or on standard input",
    );
    for (const two of [
      { fql: GAPS, file: "gaps.fql" },
      { fql: GAPS, key: "ownerless" },
      { file: "gaps.fql", key: "ownerless" },
    ]) {
      const both = await query("example-1", two);
      expect(both.code).toBe(2);
      expect(both.stderr).toContain("Give the query one way");
    }
    const missing = await query("example-1", { file: "nowhere.fql" });
    expect(missing.code).toBe(2);
    expect(missing.stderr).toContain("No query file at nowhere.fql");
    const empty = await query("example-1", {}, { stdin: "  \n" });
    expect(empty.code).toBe(2);
    expect(empty.stderr).toContain("The query is empty");
  });

  it("runs a query kept in the project by its key, as its FQL runs", async () => {
    const saved = await query("example-1", { key: "rollouts.inProgress", json: true });
    const { datasource } = project("example-1");
    const text = (await datasource.readQuery("rollouts.inProgress")).query;
    expect(saved.code).toBe(0);
    expect(saved).toEqual(await query("example-1", { fql: text, json: true }));
    expect(JSON.parse(saved.stdout).rows.length).toBeGreaterThan(0);

    const unknown = await query("example-1", { key: "nope" });
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain(
      "No query called nope. The project has ownerless, rollouts.inProgress.",
    );
    // a check in CI names the query it ran
    const check = await query("example-1", { key: "ownerless", exitCode: true });
    expect(check.code).toBe(1);
    expect(check.stderr).toMatch(/^ownerless returned \d+ rows, and --exit-code expects none/);
  });

  it("fails a check with --exit-code when rows come back, naming the query", async () => {
    const file = path.join(scratch, "gaps.fql");
    fs.writeFileSync(file, GAPS);
    const failing = await query("example-1", { file, exitCode: true });
    expect(failing.code).toBe(1);
    expect(failing.stdout).toMatch(/\n3 of \d+ rows\n$/);
    expect(failing.stderr).toMatch(
      /gaps\.fql returned 3 of \d+ rows, and --exit-code expects none/,
    );

    const passing = await query("example-1", {
      fql: "FROM features WHERE key = 'nothing'",
      exitCode: true,
    });
    expect(passing).toEqual({ code: 0, stdout: "0 rows\n", stderr: "" });
  });

  it("points at a query that does not parse, and exits apart from failing rows", async () => {
    const result = await query("example-1", { fql: "FROM features\nWHERE ownr notExists" });
    expect(result.code).toBe(2);
    expect(result.stderr).toBe(
      [
        "The query does not parse.",
        "2:7: No property called ownr. Try key, kind, description, tags, owner, owners and more, or metadata.<key>.",
        "  WHERE ownr notExists",
        "        ^^^^",
        "",
      ].join("\n"),
    );

    // With --json the error is the CLI's own shape, with the parse errors in its details
    const json = await query("example-1", {
      fql: "FROM features WHERE ownr notExists",
      json: true,
    });
    expect(json.code).toBe(2);
    expect(json.stdout).toBe("");
    expect(JSON.parse(json.stderr)).toEqual({
      error: {
        code: "query_parse",
        message: expect.stringContaining(
          "The query does not parse.\n1:21: No property called ownr.",
        ),
        details: {
          errors: [{ message: expect.any(String), line: 1, column: 21, start: 20, end: 24 }],
        },
      },
    });
  });

  it("refuses two outputs and an unusable limit before reading the project", async () => {
    const both = await query("example-1", { fql: GAPS, json: true, format: "markdown" });
    expect(both.code).toBe(2);
    expect(JSON.parse(both.stderr).error).toMatchObject({
      code: "query_options",
      message: expect.stringContaining("--json and --format=markdown"),
    });
    const csv = await query("example-1", { fql: GAPS, json: true, format: "csv" });
    expect(csv.code).toBe(2);
    expect(JSON.parse(csv.stderr).error.message).toContain("--json and --format=csv");
    const limit = await query("example-1", { fql: GAPS, maxEvaluations: 0 });
    expect(limit.code).toBe(2);
    expect(limit.stderr).toContain("--max-evaluations takes a whole number above zero");
  });

  it("builds what Targets deliver only for a query that reads targets", async () => {
    // It builds every Target in every environment, the most a large project's query costs
    const counted = {
      ...runtime,
      getCatalogTargetMemberships: jest.fn(runtime.getCatalogTargetMemberships),
    };
    const plain = await query("example-1", { fql: GAPS }, { runtime: counted });
    expect(plain.code).toBe(0);
    const saved = await query("example-1", { key: "ownerless" }, { runtime: counted });
    expect(saved.code).toBe(0);
    expect(counted.getCatalogTargetMemberships).not.toHaveBeenCalled();

    const targeted = await query(
      "example-1",
      { fql: "FROM features WHERE targets notEmpty SELECT key, targets ORDER BY key LIMIT 2" },
      { runtime: counted },
    );
    expect(counted.getCatalogTargetMemberships).toHaveBeenCalledTimes(1);
    expect(targeted.stdout).toContain(
      "allowSignup       all, mutation-conformance, signup-message",
    );
  });

  it("stops at the page's evaluation limit unless raised", async () => {
    const report =
      "FROM features SELECT key, feature(key) FOR EACH country ['nl', 'de'] ENVIRONMENT staging, production";
    const capped = await query("example-1", { fql: report, maxEvaluations: 10 });
    expect(capped.code).toBe(2);
    expect(capped.stderr).toMatch(
      /The query needs (\d+) evaluations, more than the limit of 10\. .* --max-evaluations=\1\./,
    );
    const raised = await query("example-1", { fql: report, maxEvaluations: 100000 });
    expect(raised.code).toBe(0);
  });

  it("prints Markdown, CSV and JSON from the same rows as the table", async () => {
    const report =
      "FROM features WHERE key in ['foo', 'bar', 'qux'] SELECT key, feature(key) ENVIRONMENT staging, production PIVOT BY environment ORDER BY key";
    const markdown = await query("example-1", { fql: report, format: "markdown" });
    expect(markdown.code).toBe(0);
    const lines = markdown.stdout.trimEnd().split("\n");
    expect(lines[0]).toBe("| key | enabled (staging) | enabled (production) |");
    expect(lines[1]).toBe("| --- | ----------------- | -------------------- |");
    expect(lines.slice(2).map((line) => line.split(" | ")[0])).toEqual(["| bar", "| foo", "| qux"]);

    const json = JSON.parse((await query("example-1", { fql: report, json: true })).stdout);
    expect(json.environments).toEqual(["staging", "production"]);
    expect(json.pivot).toBe("environment");
    expect(json.headings).toEqual(["key", "enabled (staging)", "enabled (production)"]);
    expect(json.rows.map((row: any) => row.entity.key)).toEqual(["bar", "foo", "qux"]);
    const csv = await query("example-1", { fql: report, format: "csv" });
    expect(csv.code).toBe(0);
    expect(csv.stdout.split("\n")[0]).toBe("key,enabled (staging),enabled (production)");
    // The table, the Markdown, the CSV and the JSON print the same cells
    const table = (await query("example-1", { fql: report })).stdout;
    for (const row of json.rows) {
      const texts = [row.values[0].text, ...row.values[1].map((cell: any) => cell.text)];
      expect(markdown.stdout).toMatch(new RegExp(`^\\| ${texts.join(" +\\| ")} +\\|$`, "m"));
      expect(csv.stdout).toMatch(new RegExp(`^${texts.join(",")}$`, "m"));
      expect(table).toMatch(new RegExp(`^${texts.join(" +")}$`, "m"));
    }
  });

  it("paints the table only for a terminal", async () => {
    const coloured = await query("example-1", { fql: GAPS }, { tty: true });
    expect(coloured.stdout.startsWith("\x1b[1mkey")).toBe(true);
    expect((await query("example-1", { fql: GAPS })).stdout).not.toContain("\x1b[");
  });

  it("queries one set at a time", async () => {
    const unset = await query("example-sets", { fql: "FROM features SELECT key" });
    expect(unset.code).toBe(2);
    expect(unset.stderr).toContain(
      "Pass --set=<set> to choose a set. Available sets: admin, storefront.",
    );
    const unknown = await query("example-sets", {
      fql: "FROM features SELECT key",
      set: "nope",
    });
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain('Unknown set "nope"');
    const admin = await query("example-sets", { fql: "FROM features SELECT key", set: "admin" });
    expect(admin.code).toBe(0);
    expect(admin.stdout).toContain("promoBanner");
  });

  it("evaluates a project without environments in its one datafile", async () => {
    const result = await query("example-no-environments", {
      fql: "FROM features SELECT key, feature(key) LIMIT 2",
      json: true,
    });
    expect(result.code).toBe(0);
    const json = JSON.parse(result.stdout);
    expect(json.environments).toEqual([null]);
    expect(json.evaluations).toBeGreaterThan(0);
  });

  it("builds the index the export writes, so it answers as the page does", async () => {
    const { root, projectConfig, datasource } = project("example-1");
    const outDir = path.join(scratch, "catalog");
    await exportCatalog(runtime, root, projectConfig, datasource, {
      outDir,
      copyAssets: false,
      compactStorage: false,
      query: true,
    });
    const exported = JSON.parse(
      fs.readFileSync(path.join(outDir, "data", "root", "index.json"), "utf8"),
    );
    const built = await buildCatalogQueryData(runtime, root, projectConfig, datasource);
    expect(JSON.parse(JSON.stringify(built.index))).toEqual(exported);
  });

  it("answers as featurevisor evaluate does", async () => {
    const { root, projectConfig, datasource } = project("example-1");
    const features = ["foo", "bar", "qux", "allowSignup", "baz", "sidebar"];
    const contexts = [
      { country: "nl", userId: "user-1", deviceId: "device-1" },
      { country: "de", userId: "user-2", deviceId: "device-2" },
    ];
    for (const context of contexts) {
      const report = `FROM features WHERE key in [${features.map((key) => `'${key}'`).join(", ")}] SELECT key, feature(key), feature(key).variation CONTEXT ${JSON.stringify(context).replace(/"/g, "'")} ENVIRONMENT staging, production`;
      const json = JSON.parse((await query("example-1", { fql: report, json: true })).stdout);
      expect(json.rows).toHaveLength(features.length * 2);
      for (const row of json.rows) {
        const printed: string[] = [];
        const log = jest.spyOn(console, "log").mockImplementation((text: string) => {
          printed.push(text);
        });
        try {
          await evaluateFeature({ rootDirectoryPath: root, projectConfig, datasource } as any, {
            feature: row.entity.key,
            environment: row.environment,
            context,
            json: true,
          });
        } finally {
          log.mockRestore();
        }
        const evaluated = JSON.parse(printed.join(""));
        // Several environments add an environment column, so cells are found by their heading
        const enabled = row.values[json.headings.indexOf("enabled")];
        const variation = row.values[json.headings.indexOf("variation")];
        expect([row.entity.key, row.environment, enabled.value]).toEqual([
          row.entity.key,
          row.environment,
          evaluated.flag.enabled,
        ]);
        expect([row.entity.key, row.environment, variation.value ?? null]).toEqual([
          row.entity.key,
          row.environment,
          evaluated.flag.enabled ? (evaluated.variation?.variation?.value ?? null) : null,
        ]);
      }
    }
  });
});
