import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { getProjectConfig } from "./config";
import { Datasource } from "./datasource";
import { lintProject } from "./linter/lintProject";
import { listEntities } from "./list";
import { testQuery } from "./tester/testQuery";

/**
 * Queries kept in a project's queries directory: lint checks their FQL against the project,
 * test specs assert their rows, and native runners never receive their specs.
 */
describe("core: queries kept in the project", () => {
  jest.setTimeout(60000);

  let root: string;
  const write = (file: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  };
  const dependencies = () => {
    const projectConfig = getProjectConfig(root);
    return {
      rootDirectoryPath: root,
      projectConfig,
      datasource: new Datasource(projectConfig, root),
    };
  };
  const rules = (percentage: number) =>
    `rules:\n  production:\n    - key: everyone\n      conditions: "*"\n      percentage: ${percentage}\n`;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-saved-queries-"));
    write(
      "featurevisor.config.js",
      'module.exports = { environments: ["production"], requireMetadataIn: ["queries"] };',
    );
    write("attributes/userId.yml", "description: User\ntype: string\n");
    write("features/checkout.yml", `description: Checkout\nbucketBy: userId\n${rules(50)}`);
    write("features/search.yml", `description: Search\nbucketBy: userId\n${rules(100)}`);
    write("features/legacy.yml", `description: Legacy\nbucketBy: userId\n${rules(20)}`);
    write(
      "queries/rollouts/inProgress.yml",
      [
        "description: Partly rolled out, furthest first",
        "",
        "metadata:",
        "  owner: platform-team",
        "",
        "query: |",
        "  FROM features",
        "  WHERE share > 0 and share < 100",
        "  SELECT key, rollout(feature(key)) AS share",
        "  ORDER BY share DESC",
        "",
      ].join("\n"),
    );
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  async function lint(entityType?: string) {
    return lintProject({ ...dependencies(), options: {} } as any, {
      json: true,
      ...(entityType ? { entityType } : {}),
    });
  }

  it("lints a query's shape, its metadata and its FQL against the project", async () => {
    expect((await lint()).errors).toEqual([]);

    write(
      "queries/typo.yml",
      "description: A typo\nmetadata:\n  owner: a\nquery: |\n  FROM features\n  WHERE ownr notExists\n",
    );
    write("queries/bare.yml", "query: FROM features\n");
    write(
      "queries/unknown.yml",
      "description: Unknown\nmetadata:\n  owner: a\nquery: FROM features ENVIRONMENT staging\n",
    );
    const result = await lint("query");
    const errors = result.errors.map(
      ({ key, path: at, message }) => `${key} ${at.join(".")}: ${message}`,
    );
    expect(errors).toEqual([
      expect.stringMatching(/^bare description: Required/),
      "bare metadata: Missing metadata, which this project requires on queries.",
      "typo query: The query does not parse: No property called ownr. Try key, kind, description, tags, owner, owners and more, or metadata.<key>.",
      expect.stringMatching(
        /^unknown query: The query does not parse: No environment called staging\. The project has production\./,
      ),
    ]);
    // At the file's own line and column, inside the block scalar and on one line alike
    const at = (key: string) =>
      result.errors
        .filter((error) => error.key === key)
        .map(({ line, column, endColumn }) => ({
          line,
          column,
          endColumn,
        }));
    expect(at("typo")).toEqual([{ line: 6, column: 9, endColumn: 13 }]);
    expect(at("unknown")).toEqual([{ line: 4, column: 34, endColumn: 41 }]);
  });

  it("lints a query spec's subject and expectations", async () => {
    write(
      "tests/queries/rollouts.spec.yml",
      "query: rollouts.inProgress\nassertions:\n  - expectedRows: 2\n",
    );
    expect((await lint("test")).errors).toEqual([]);

    write(
      "tests/queries/wrong.spec.yml",
      "query: rollouts.inProgres\nassertions:\n  - description: Nothing expected\n  - expectedRows: 2\n    expectedKeys: [checkout]\n",
    );
    const messages = (await lint("test")).errors.map(
      ({ path: at, message }) => `${at.join(".")}: ${message}`,
    );
    expect(messages).toEqual([
      expect.stringMatching(
        /^query: Unknown query "rollouts\.inProgres"\. Did you mean "rollouts\.inProgress"\?/,
      ),
      "assertions.0.expectedRows: Add `expectedRows` or `expectedKeys`.",
      "assertions.1.expectedKeys: 1 keys for 2 rows. Expect as many keys as rows, or one of the two.",
    ]);
  });

  it("runs a query spec once, checking how many rows and which, in order", async () => {
    const { projectConfig, datasource } = dependencies();
    const result = await testQuery(root, projectConfig, datasource, {
      query: "rollouts.inProgress",
      assertions: [
        { description: "Two partly rolled out", expectedRows: 2 },
        { expectedKeys: ["checkout", "legacy"] },
        { expectedKeys: ["legacy", "checkout"] },
        { expectedRows: 3 },
      ],
    });
    expect(result).toMatchObject({ type: "query", key: "rollouts.inProgress", passed: false });
    expect(result.assertions.map(({ description, passed }) => [description, passed])).toEqual([
      ["Two partly rolled out", true],
      ["returns checkout, legacy", true],
      ["returns legacy, checkout", false],
      ["returns 3 rows", false],
    ]);
    expect(result.assertions[2].errors?.[0].message).toBe(
      "Expected rows legacy, checkout, got checkout, legacy.",
    );
    expect(result.assertions[3].errors?.[0].message).toBe("Expected 3 rows, got 2.");

    const missing = await testQuery(root, projectConfig, datasource, {
      query: "nowhere",
      assertions: [{ expectedRows: 0 }],
    });
    expect(missing).toMatchObject({ notFound: true, passed: false });
  });

  it("fails every assertion with the reason when the query does not run", async () => {
    write("queries/typo.yml", "description: A typo\nquery: FROM features WHERE ownr notExists\n");
    const { projectConfig, datasource } = dependencies();
    const result = await testQuery(root, projectConfig, datasource, {
      query: "typo",
      assertions: [{ expectedRows: 0 }, { expectedKeys: [] }],
    });
    expect(result.passed).toBe(false);
    for (const assertion of result.assertions) {
      expect(assertion.errors?.[0].message).toContain("typo:1:21: No property called ownr");
    }
  });

  it("lists query specs for Node's runner, and never for native runners", async () => {
    write(
      "tests/queries/rollouts.spec.yml",
      "query: rollouts.inProgress\nassertions:\n  - expectedRows: 2\n",
    );
    const deps = (options: Record<string, unknown>) => ({ ...dependencies(), options }) as any;
    const [spec] = await listEntities<any>(
      deps({ applyMatrix: true, executionMetadata: true }),
      "test",
    );
    expect(spec.query).toBe("rollouts.inProgress");
    expect(spec._test.entityType).toBe("query");
    expect(spec.assertions[0]._case.id).toBe(
      JSON.stringify([null, "query", "queries.rollouts", 0, null]),
    );
    expect(
      await listEntities(deps({ executionProtocol: true, applyMatrix: true }), "test"),
    ).toEqual([]);
    expect(await listEntities(deps({ entityType: "query" }), "test")).toHaveLength(1);
    expect(await listEntities(deps({ entityType: "feature" }), "test")).toHaveLength(0);
  });

  it("lists queries with what they are for, by owner and key pattern", async () => {
    write(
      "queries/teamless.yml",
      "description: Nobody's\nmetadata:\n  owner: other\nquery: FROM features\n",
    );
    const deps = (options: Record<string, unknown>) => ({ ...dependencies(), options }) as any;
    const all = await listEntities<any>(deps({}), "query");
    expect(all.map(({ key, description }) => [key, description])).toEqual([
      ["rollouts.inProgress", "Partly rolled out, furthest first"],
      ["teamless", "Nobody's"],
    ]);
    const owned = await listEntities<any>(deps({ owner: "platform-team" }), "query");
    expect(owned.map(({ key }) => key)).toEqual(["rollouts.inProgress"]);
    expect(await listEntities<any>(deps({ keyPattern: "^team" }), "query")).toHaveLength(1);
  });

  it("lists, reads and counts queries by key, in a set's own directory", async () => {
    const { datasource, projectConfig } = dependencies();
    expect(projectConfig.queriesDirectoryPath).toBe(path.join(root, "queries"));
    expect(await datasource.listQueries()).toEqual(["rollouts.inProgress"]);
    expect(await datasource.queryExists("rollouts.inProgress")).toBe(true);
    expect((await datasource.readQuery("rollouts.inProgress")).metadata).toEqual({
      owner: "platform-team",
    });
  });
});
