import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { getProjectConfig } from "../config";
import { Datasource } from "../datasource";
import { getProjectSetExecutions } from "../sets";
import { promoteProjectSets } from ".";
import { getForwardFlows, previewPromotions, type PreviewedType } from "./preview";

const LANES = ["dev", "staging", "production"];

/** A feature with one rule for everyone, as a promotion merges it */
const feature = (options: {
  description?: string;
  percentage?: number;
  protected?: boolean;
  lines?: string[];
}) =>
  [
    `description: ${options.description || "Checkout"}`,
    "tags: [all]",
    "bucketBy: userId",
    ...(options.lines || []),
    "rules:",
    "  - key: everyone",
    '    conditions: "*"',
    `    percentage: ${options.percentage ?? 0}`,
    ...(options.protected ? ["    promotable: false"] : []),
    "",
  ].join("\n");

describe("previewPromotions", () => {
  let root: string;
  let day: number;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-promotion-preview-"));
    day = 0;
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  const git = (args: string[], cwd = root, authored = day) => {
    const dateOf = (value: number) => `2026-01-${String(value + 1).padStart(2, "0")}T10:00:00Z`;
    return execFileSync(
      "git",
      ["-c", "user.name=Tests", "-c", "user.email=tests@example.com", ...args],
      {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        env: {
          ...process.env,
          GIT_AUTHOR_DATE: dateOf(authored),
          GIT_COMMITTER_DATE: dateOf(day),
        },
      },
    );
  };
  const write = (file: string, content: string | null) => {
    const target = path.join(root, file);
    if (content === null) return fs.rmSync(target);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  };
  /** Each lane's `checkout` as it is after a day's commit, leaving out lanes that stay as they are */
  const commit = (lanes: Record<string, string | null>, authored = day) => {
    for (const [lane, content] of Object.entries(lanes)) {
      write(`sets/${lane}/features/checkout.yml`, content);
    }
    git(["add", "-A"]);
    git(["commit", "-q", "-m", `Day ${day}`], root, authored);
    day += 1;
  };
  const init = (config = "") => {
    write("featurevisor.config.js", `module.exports = { sets: true, tags: ["all"], ${config} };\n`);
    for (const lane of LANES) {
      write(`sets/${lane}/attributes/userId.yml`, "type: string\ndescription: User ID\n");
    }
    git(["init", "-q"]);
  };

  async function preview(cwd = root, cache = new Map()) {
    const projectConfig = getProjectConfig(cwd);
    const datasource = new Datasource(projectConfig, cwd);
    const executions = await getProjectSetExecutions(projectConfig, datasource);
    const sets = LANES.map((lane) => executions.find(({ set }) => set === lane)!);
    const history = new Map(
      await Promise.all(
        sets.map(async (item) => [item.set, await item.datasource.listHistoryEntries()] as const),
      ),
    );
    return previewPromotions({
      rootDirectoryPath: cwd,
      projectConfig,
      sets,
      getRevisions: (set: string, type: PreviewedType, key: string) =>
        history
          .get(set)!
          .filter((entry) =>
            entry.entities.some((entity) => entity.type === type && entity.key === key),
          ),
      cache,
    });
  }
  /** Each change of `checkout` as `staging description undoes` */
  const read = async (cwd?: string) =>
    ((await preview(cwd))["feature:checkout"] || []).flatMap(({ to, changes }) =>
      changes.map(
        ({ path: at, order, undoes }) =>
          `${to} ${at.join(".") || "all"}${order ? " order" : ""} ${
            undoes === undefined ? "unknown" : undoes ? "undoes" : "brings"
          }`,
      ),
    );

  it("says nothing where every set has the same", async () => {
    init();
    commit({ dev: feature({}), staging: feature({}), production: feature({}) });
    expect(await preview()).toEqual({});
  });

  it("brings what an earlier set changed since the next one had it", async () => {
    init();
    commit({ dev: feature({}), staging: feature({}), production: feature({}) });
    commit({ dev: feature({ description: "A new checkout" }) });
    expect(await read()).toEqual(["staging description brings"]);
    commit({ staging: feature({ description: "A new checkout" }) });
    expect(await read()).toEqual(["production description brings"]);
    commit({ dev: feature({ description: "A newer checkout" }) });
    expect(await read()).toEqual(["staging description brings", "production description brings"]);
  });

  it("undoes a fix made in production alone", async () => {
    init();
    commit({ dev: feature({}), staging: feature({}), production: feature({}) });
    commit({ production: feature({ description: "Fixed in production" }) });
    expect(await read()).toEqual(["production description undoes"]);
    // Once dev and staging have it too, there is nothing left to undo
    commit({
      dev: feature({ description: "Fixed in production" }),
      staging: feature({ description: "Fixed in production" }),
    });
    expect(await read()).toEqual([]);
  });

  it("brings a change from staging to production that dev would undo", async () => {
    init();
    commit({ dev: feature({}), staging: feature({}), production: feature({}) });
    commit({ staging: feature({ description: "Tried in staging" }) });
    expect(await read()).toEqual(["staging description undoes", "production description brings"]);
  });

  it("tells changes in one definition apart", async () => {
    init();
    commit({ dev: feature({}), staging: feature({}), production: feature({}) });
    commit({ staging: feature({ description: "Written for staging" }) });
    commit({ dev: feature({ lines: ["deprecated: true"] }) });
    expect((await read()).filter((line) => line.startsWith("staging"))).toEqual([
      "staging description undoes",
      "staging deprecated brings",
    ]);
  });

  it("undoes a rollout that is on in staging and never was in dev", async () => {
    init();
    commit({ dev: feature({}), staging: feature({}), production: feature({}) });
    commit({ staging: feature({ percentage: 100 }) });
    const promotions = await preview();
    expect(promotions["feature:checkout"]).toEqual([
      {
        from: "dev",
        to: "staging",
        changes: [
          { path: ["rules", "everyone", "percentage"], current: 100, next: 0, undoes: true },
        ],
      },
      {
        from: "staging",
        to: "production",
        changes: [
          { path: ["rules", "everyone", "percentage"], current: 0, next: 100, undoes: false },
        ],
      },
    ]);
    // It says what the command would do
    await promoteProjectSets(getProjectConfig(root), new Datasource(getProjectConfig(root), root), {
      from: "dev",
      to: "staging",
      apply: true,
    });
    expect(
      fs.readFileSync(path.join(root, "sets/staging/features/checkout.yml"), "utf8"),
    ).toContain("percentage: 0");
  });

  it("brings turning a feature off again where dev had it on", async () => {
    init();
    commit({ dev: feature({}), staging: feature({}), production: feature({}) });
    commit({ dev: feature({ percentage: 100 }), staging: feature({ percentage: 100 }) });
    commit({ dev: feature({ percentage: 0 }) });
    expect((await read())[0]).toBe("staging rules.everyone.percentage brings");
  });

  it("brings more of a rollout to where it is behind, whatever its own steps were", async () => {
    init();
    commit({
      dev: feature({ percentage: 100 }),
      staging: feature({ percentage: 100 }),
      production: feature({ percentage: 5 }),
    });
    expect(await read()).toEqual(["production rules.everyone.percentage brings"]);
    commit({ production: feature({ percentage: 25 }) });
    expect(await read()).toEqual(["production rules.everyone.percentage brings"]);
    // Until an incident has it turned down again there
    commit({ production: feature({ percentage: 10 }) });
    expect(await read()).toEqual(["production rules.everyone.percentage undoes"]);
  });

  it("undoes a rollback made after the change arrived", async () => {
    init();
    commit({ dev: feature({}), staging: feature({}), production: feature({}) });
    commit({ dev: feature({ percentage: 100 }), staging: feature({ percentage: 100 }) });
    commit({ production: feature({ percentage: 100 }) });
    commit({ production: feature({ percentage: 0 }) });
    expect(await read()).toEqual(["production rules.everyone.percentage undoes"]);
  });

  it("leaves out what is not promotable", async () => {
    init();
    commit({
      dev: feature({ percentage: 100 }),
      staging: feature({ percentage: 100 }),
      production: feature({ percentage: 5, protected: true }),
    });
    expect(await read()).toEqual([]);
  });

  it("brings a definition the next set never had, and undoes taking one away", async () => {
    init();
    commit({ dev: feature({}) });
    expect(await read()).toEqual(["staging all brings"]);
    commit({ staging: feature({}) });
    commit({ production: feature({}) });
    commit({ production: null });
    // An edit since does not make it new to production
    commit({ dev: feature({ percentage: 50 }), staging: feature({ percentage: 50 }) });
    expect(await read()).toEqual(["production all undoes"]);
  });

  it("knows a change that skipped a set", async () => {
    init(`promotionFlows: [
      { from: "dev", to: "staging" },
      { from: "staging", to: "production" },
      { from: "dev", to: "production" },
      { from: "production", to: "staging" },
    ]`);
    commit({ dev: feature({}), staging: feature({}), production: feature({}) });
    commit({ dev: feature({ description: "Second" }) });
    commit({ production: feature({ description: "Second" }) });
    // Staging is behind, so promoting it would take production back
    expect(await read()).toEqual(["staging description brings", "production description undoes"]);
  });

  it("reads a rule's order, and conditions written either way", async () => {
    init("conditionExpressions: true");
    const rules = (...keys: string[]) =>
      [
        "description: Checkout",
        "tags: [all]",
        "bucketBy: userId",
        "rules:",
        ...keys.flatMap((key) => [
          `  - key: ${key}`,
          key === "nl" ? "    conditions: userId == 'user-1'" : '    conditions: "*"',
          "    percentage: 100",
        ]),
        "",
      ].join("\n");
    commit({
      dev: rules("nl", "all"),
      staging: rules("nl", "all"),
      production: rules("nl", "all"),
    });
    expect(await read()).toEqual([]);
    commit({ production: rules("all", "nl") });
    expect(await read()).toEqual(["production rules order undoes"]);
    // The same condition as a tree is the same condition
    commit({
      production: rules("nl", "all").replace(
        "userId == 'user-1'",
        "{ attribute: userId, operator: equals, value: user-1 }",
      ),
    });
    expect(await read()).toEqual([]);
  });

  it("takes a condition a promotion wrote in its simplest form for the same one", async () => {
    init("simplifyConditions: true");
    const withConditions = (conditions: string) =>
      feature({}).replace('conditions: "*"', `conditions: ${conditions}`);
    commit({ dev: feature({}), staging: feature({}) });
    commit({
      dev: withConditions("[{ attribute: userId, operator: equals, value: user-1 }]"),
    });
    expect(await read()).toEqual([
      "staging rules.everyone.conditions brings",
      "production all brings",
    ]);
    commit({ staging: withConditions("{ attribute: userId, operator: equals, value: user-1 }") });
    expect(await read()).toEqual(["production all brings"]);
  });

  it("goes by the order of commits, whatever their dates say", async () => {
    init();
    commit({ dev: feature({ percentage: 50 }), staging: feature({}) });
    commit({ staging: feature({ percentage: 50 }) });
    // Rolled back after it arrived, in work that began before that and was rebased onto it
    commit({ staging: feature({}) }, 0);
    expect(await read()).toEqual([
      "staging rules.everyone.percentage undoes",
      "production all brings",
    ]);
    // And once more within the same second, as a script commits
    commit({ staging: feature({ percentage: 50 }) });
    day -= 1;
    commit({ staging: feature({}) });
    expect(await read()).toEqual([
      "staging rules.everyone.percentage undoes",
      "production all brings",
    ]);
    // A change made in the same second as the one before it is still later than it
    commit({ dev: feature({ description: "New" }), staging: feature({ description: "Old" }) });
    day -= 1;
    commit({ staging: feature({ description: "Its own" }) });
    expect(await read()).toEqual(["staging description undoes", "production all brings"]);
  });

  it("takes an edit that is not committed yet as the latest", async () => {
    init();
    commit({ dev: feature({}), staging: feature({}), production: feature({}) });
    write("sets/dev/features/checkout.yml", feature({ description: "Being written" }));
    expect(await read()).toEqual(["staging description brings"]);
    write("sets/production/features/checkout.yml", feature({ description: "Being fixed" }));
    expect(await read()).toEqual(["staging description brings", "production description undoes"]);
  });

  it("does not guess where every set came in one commit, until one of them changes", async () => {
    init();
    commit({ dev: feature({ description: "New" }), staging: feature({ description: "Old" }) });
    expect(await read()).toEqual(["staging description unknown", "production all brings"]);
    commit({ dev: feature({ description: "Newer" }) });
    expect(await read()).toEqual(["staging description unknown", "production all brings"]);
    commit({ staging: feature({ description: "Its own" }) });
    expect(await read()).toEqual(["staging description undoes", "production all brings"]);
  });

  it("brings what a set that came later says differently", async () => {
    init();
    commit({ staging: feature({ description: "Old" }) });
    commit({ dev: feature({ description: "New" }) });
    expect(await read()).toEqual(["staging description brings", "production all brings"]);
  });

  it("does not guess without Git, or where a checkout left commits out", async () => {
    init();
    commit({ dev: feature({}), staging: feature({}), production: feature({}) });
    commit({ production: feature({ description: "Fixed in production" }) });
    const shallow = fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-shallow-"));
    try {
      git(["clone", "-q", "--depth=1", `file://${root}`, "copy"], shallow);
      expect(await read(path.join(shallow, "copy"))).toEqual(["production description unknown"]);
    } finally {
      fs.rmSync(shallow, { recursive: true, force: true });
    }
    fs.rmSync(path.join(root, ".git"), { recursive: true });
    expect(await read()).toEqual(["production description unknown"]);
  });

  it("does not take a file nobody can read for a definition without the part", async () => {
    init();
    commit({ dev: feature({}), staging: feature({}), production: feature({}) });
    commit({ production: "description: [unclosed\n" });
    commit({ production: feature({ description: "Fixed in production" }) });
    expect(await read()).toEqual(["production description undoes"]);
  });

  it("reads each commit once for as long as the cache is kept", async () => {
    init();
    commit({ dev: feature({}), staging: feature({}), production: feature({}) });
    commit({ dev: feature({ description: "A new checkout" }) });
    const cache = new Map();
    const first = await preview(root, cache);
    const read = [...cache.values()];
    expect(await preview(root, cache)).toEqual(first);
    expect([...cache.values()]).toEqual(read);
    expect(cache.size).toBeGreaterThan(0);
  });
});

describe("getForwardFlows", () => {
  it("leads from each set to the next without any configured", () => {
    expect(getForwardFlows({}, LANES)).toEqual([
      { from: "dev", to: "staging" },
      { from: "staging", to: "production" },
    ]);
    expect(getForwardFlows({ promotionFlows: [] }, LANES)).toEqual([]);
  });

  it("leaves out flows that lead back, repeat, or name a set that is not there", () => {
    expect(
      getForwardFlows(
        {
          promotionFlows: [
            { from: "dev", to: "production" },
            { from: "dev", to: "production" },
            { from: "production", to: "staging" },
            { from: "qa", to: "production" },
            { from: "dev", to: "dev" },
          ],
        },
        LANES,
      ),
    ).toEqual([{ from: "dev", to: "production" }]);
  });
});
