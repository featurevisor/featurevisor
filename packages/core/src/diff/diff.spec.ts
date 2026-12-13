import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getProjectConfig } from "../config";
import { compareValues } from "./compare";
import { DiffGit } from "./git";
import {
  describeSummary,
  diffDefinitions,
  diffPlugin,
  formatDefinitionDiff,
  type EntityChange,
} from "./index";
import { diffStyle, textStyle } from "./style";

/** Every line a diff code block holds is blank, or starts with a marker a highlighter knows. */
const expectDiffLines = (output: string) => {
  for (const line of output.split("\n")) {
    expect(line).not.toContain("\x1b");
    expect(line).not.toMatch(/^(--- |\+\+\+ )/);
    expect(line).toMatch(/^($|[+\-!#] | |@@ .* @@$)/);
  }
};

describe("core: definition diff", () => {
  let root: string;
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: os.devNull },
      stdio: ["pipe", "pipe", "pipe"],
    }).trim();
  const write = (file: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  };
  const commit = () => {
    git("add", ".");
    git("-c", "core.hooksPath=/dev/null", "commit", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  };
  /** A report with its commit hashes masked, which change on every run */
  const masked = (text: string) =>
    text
      .replace(/\(([0-9a-f]{7})\)/g, "(#######)")
      .replace(/--from=[0-9a-f]{7}\b/g, "--from=#######");
  // Every case's result also has to read as a diff code block.
  const diff = (options = {}) => {
    const result = diffDefinitions(root, getProjectConfig(root), options);
    expectDiffLines(formatDefinitionDiff(result, diffStyle));
    return result;
  };

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-diff-")));
    git("init", "-b", "main");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.com");
    git("config", "commit.gpgsign", "false");
    write("featurevisor.config.js", "module.exports = {};\n");
    write("features/checkout.yml", "description: Checkout\nbucketBy: userId\n");
    commit();
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it("reports no changes on clean main, even if a remote tip differs", () => {
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("remote", "add", "origin", "https://example.invalid/project.git");
    git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    write("features/checkout.yml", "description: Updated\n");
    commit();
    expect(diff()).toMatchObject({ reason: "primary", changes: [] });
    expect(formatDefinitionDiff(diff())).toBe(
      "Nothing to compare on main. Pass --from to compare with an earlier commit.",
    );
  });

  it("compares a clean branch from where it left main, as a pull request does", () => {
    const base = git("rev-parse", "HEAD").trim();
    git("switch", "-c", "work");
    write("features/checkout.yml", "description: Branch\n");
    commit();
    git("switch", "main");
    // main moves on after the branch left it, which is not the branch's change
    write("features/checkout.yml", "description: Primary\n");
    write("features/search.yml", "description: Only on main\n");
    commit();
    git("switch", "work");
    const result = diff();
    expect(result).toMatchObject({
      reason: "branch",
      mergeBase: base,
      from: { ref: "refs/heads/main", commit: base },
    });
    expect(result.changes.map((change) => change.key)).toEqual(["checkout"]);
    expect(result.changes[0].changes).toContainEqual(
      expect.objectContaining({ path: "/description", after: "Branch" }),
    );
    expect(masked(formatDefinitionDiff(result)).split("\n")[0]).toBe(
      "Changes on work since it branched from main (#######)",
    );
    // naming main compares with its tip, exactly as given
    expect(diff({ from: "main", to: "HEAD" }).changes.map((change) => change.key)).toEqual([
      "checkout",
      "search",
    ]);
  });

  it("compares unpushed commits on main with its upstream, and nothing once they are pushed", () => {
    const pushed = git("rev-parse", "HEAD").trim();
    git("remote", "add", "origin", root);
    git("update-ref", "refs/remotes/origin/main", pushed);
    git("config", "branch.main.remote", "origin");
    git("config", "branch.main.merge", "refs/heads/main");
    expect(diff()).toMatchObject({ reason: "primary" });
    write("features/checkout.yml", "description: Not pushed\n");
    commit();
    const result = diff();
    expect(result).toMatchObject({
      reason: "upstream",
      upstream: "origin/main",
      mergeBase: pushed,
      from: { ref: "refs/remotes/origin/main", commit: pushed },
      changes: [{ key: "checkout" }],
    });
    expect(masked(formatDefinitionDiff(result)).split("\n")[0]).toBe(
      "Unpushed changes on main, compared with origin/main (#######)",
    );
    git("update-ref", "refs/remotes/origin/main", git("rev-parse", "HEAD").trim());
    expect(diff()).toMatchObject({ reason: "primary" });
  });

  it.each(["main", "work"])("prioritizes uncommitted changes on %s", (branch) => {
    if (branch !== "main") git("switch", "-c", branch);
    write("features/checkout.yml", "description: Committed\n");
    commit();
    write("features/checkout.yml", "description: Local\n");
    expect(diff()).toMatchObject({
      reason: "uncommitted",
      from: { ref: "HEAD" },
      to: { ref: "working-tree" },
      changes: [{ changes: [{ before: "Committed", after: "Local" }] }],
    });
  });

  it("includes staged changes, untracked definitions, and deletions but not ignored files", () => {
    write(".gitignore", "variables/ignored.yml\n");
    write("variables/staged.yml", "type: string\ndefaultValue: staged\n");
    git("add", "variables/staged.yml");
    write("variables/new.yml", "type: boolean\ndefaultValue: true\n");
    write("variables/ignored.yml", "broken: [\n");
    fs.unlinkSync(path.join(root, "features/checkout.yml"));
    const result = diff();
    expect(result.summary).toEqual({ added: 2, removed: 1, changed: 0, renamed: 0, errors: 0 });
    expect(result.changes.map((change) => change.key)).toEqual(["checkout", "new", "staged"]);
  });

  it("uses final working files rather than intermediate index content", () => {
    write("features/checkout.yml", "description: Staged\n");
    git("add", ".");
    write("features/checkout.yml", "description: Checkout\nbucketBy: userId\n");
    expect(diff()).toMatchObject({ reason: "uncommitted", changes: [] });
  });

  it("explicit references override dirty defaults and support tags and single endpoints", () => {
    const old = git("rev-parse", "HEAD");
    git("tag", "v1.0.0");
    write("features/checkout.yml", "description: Second\nbucketBy: userId\n");
    commit();
    write("features/checkout.yml", "broken: [\n");
    expect(diff({ from: "v1.0.0", to: "HEAD" })).toMatchObject({
      reason: "explicit",
      from: { commit: old },
      changes: [{ changes: [{ before: "Checkout", after: "Second" }] }],
    });
    expect(diff({ to: "v1.0.0" }).changes[0].changes[0].after).toBe("Checkout");
    write("features/checkout.yml", "description: Third\nbucketBy: userId\n");
    expect(diff({ from: "v1.0.0" }).to.ref).toBe("working-tree");
    expect(diff({ from: "working-tree", to: "HEAD" }).changes[0].changes[0].before).toBe("Third");
  });

  it("recognizes master and configured primary branches", () => {
    git("branch", "-m", "master");
    expect(diff().reason).toBe("primary");
    git("branch", "-m", "trunk");
    git("config", "init.defaultBranch", "trunk");
    expect(diff().reason).toBe("primary");
  });

  it("uses remote HEAD to discover a custom primary, even without a local branch", () => {
    git("remote", "add", "origin", "https://example.invalid/project.git");
    git("update-ref", "refs/remotes/origin/trunk", "HEAD");
    git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
    git("branch", "-m", "work");
    expect(diff().from.ref).toBe("refs/remotes/origin/trunk");
  });

  it("falls back to a remote main when remote HEAD and local main are absent", () => {
    git("remote", "add", "origin", "https://example.invalid/project.git");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("branch", "-m", "review");
    expect(diff().from.ref).toBe("refs/remotes/origin/main");
  });

  it("prefers the configured upstream remote's default branch", () => {
    git("remote", "add", "origin", "https://example.invalid/fork.git");
    git("remote", "add", "upstream", "https://example.invalid/upstream.git");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("update-ref", "refs/remotes/upstream/trunk", "HEAD");
    git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    git("symbolic-ref", "refs/remotes/upstream/HEAD", "refs/remotes/upstream/trunk");
    git("switch", "-c", "review");
    git("config", "branch.review.remote", "upstream");
    expect(diff().from.ref).toBe("refs/remotes/upstream/trunk");
  });

  it("rejects working tree conflicts without blocking explicit commit comparisons", () => {
    git("switch", "-c", "work");
    write("features/checkout.yml", "description: Work\n");
    commit();
    git("switch", "main");
    write("features/checkout.yml", "description: Main\n");
    commit();
    expect(() => git("merge", "work")).toThrow();
    expect(() => diff()).toThrow("Resolve Git merge conflicts");
    expect(diff({ from: "main", to: "work" }).changes).toHaveLength(1);
  });

  it("reads UTF8 blobs and unusual filenames using byte lengths and NUL delimiters", () => {
    write("variables/café\nname.yml", "defaultValue: Héllo 🌍\n");
    const from = commit();
    write("variables/café\nname.yml", "defaultValue: Bonjour 🌍\n");
    const to = commit();
    expect(diff({ from, to }).changes[0]).toMatchObject({
      key: "café\nname",
      changes: [{ before: "Héllo 🌍", after: "Bonjour 🌍" }],
    });
  });

  it("supports detached HEAD, and explains missing history or primary branches", () => {
    git("switch", "--detach");
    expect(diff().reason).toBe("branch");
    git("branch", "-D", "main");
    expect(() => diff()).toThrow("Cannot identify the primary branch");
    expect(diff({ from: "HEAD", to: "HEAD" }).changes).toEqual([]);
    expect(() => diff({ from: "missing", to: "HEAD" })).toThrow("Cannot resolve Git reference");
    expect(() => diff({ from: "--help" })).toThrow("Cannot resolve Git reference");
    expect(() => diff({ from: "" })).toThrow("must not be empty");
  });

  it("ignores comments, mapping order, and YAML formatting but preserves array order", () => {
    write("features/checkout.yml", "# comment\nbucketBy: userId\ndescription: 'Checkout'\n");
    expect(diff().changes).toEqual([]);
    expect(compareValues({ a: 1, b: 2 }, { b: 2, a: 1 })).toEqual([]);
    expect(compareValues({ rules: ["one", "two"] }, { rules: ["two", "one"] })).toHaveLength(2);
  });

  it("handles null, empty collections, removals, and escaped JSON Pointer names", () => {
    expect(compareValues({ a: null }, { a: {} })).toEqual([
      { path: "/a", kind: "changed", before: null, after: {} },
    ]);
    expect(compareValues({}, [])).toHaveLength(1);
    expect(compareValues({ "a/b~c": 1 }, { "a/b~c": 2 })[0].path).toBe("/a~1b~0c");
    expect(compareValues([null, 1], [null])).toEqual([{ path: "/1", kind: "removed", before: 1 }]);
    expect(compareValues({}, { value: null })).toEqual([
      { path: "/value", kind: "added", after: null },
    ]);
  });

  it("covers all authored entity types and namespaced keys", () => {
    for (const directory of [
      "variables",
      "segments",
      "attributes",
      "schemas",
      "targets",
      "tests",
    ]) {
      write(`${directory}/nested/example.yml`, "description: New entity\n");
    }
    write(
      "tests/scenarios/nested/example.spec.yml",
      "description: New scenario\nchecks:\n  - variable: settings\n    operator: exists\n",
    );
    const result = diff();
    expect(result.changes).toHaveLength(7);
    expect(result.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ entity: "test", key: "nested.example" }),
        expect.objectContaining({ entity: "scenario", key: "scenarios.nested.example.spec" }),
      ]),
    );
    expect(result.changes.filter((entity) => entity.file.includes("tests/scenarios"))).toHaveLength(
      1,
    );
    const config = getProjectConfig(root);
    config.namespaceCharacter = "/";
    expect(diffDefinitions(root, config).changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ entity: "test", key: "nested/example" }),
        expect.objectContaining({ entity: "scenario", key: "scenarios/nested/example.spec" }),
      ]),
    );
  });

  it("classifies changed and removed scenarios by content rather than their directory", () => {
    const file = "tests/journeys/checkout.spec.yml";
    const scenario = "checks:\n  - feature: checkout\n    enabled: true\n";
    const entity = "feature: checkout\nassertions: []\n";
    write(file, scenario);
    const initial = commit();
    write(file, entity);
    const changed = commit();
    expect(diff({ from: initial, to: changed }).changes).toEqual([
      expect.objectContaining({ entity: "test", key: "journeys.checkout.spec", kind: "changed" }),
    ]);
    expect(diff({ from: changed, to: initial }).changes).toEqual([
      expect.objectContaining({
        entity: "scenario",
        key: "journeys.checkout.spec",
        kind: "changed",
      }),
    ]);
    write(file, scenario);
    commit();
    fs.unlinkSync(path.join(root, file));
    expect(diff().changes).toEqual([
      expect.objectContaining({
        entity: "scenario",
        key: "journeys.checkout.spec",
        kind: "removed",
      }),
    ]);
  });

  it("compares sets from both snapshots, including removed sets", () => {
    const config = { ...getProjectConfig(root), sets: true };
    write("sets/production/variables/config.yml", "defaultValue: 1\n");
    commit();
    fs.rmSync(path.join(root, "sets"), { recursive: true });
    write("sets/staging/variables/config.yml", "defaultValue: 2\n");
    const result = diffDefinitions(root, config);
    expect(result.changes.map((change) => [change.set, change.kind])).toEqual([
      ["production", "removed"],
      ["staging", "added"],
    ]);
    expect(diffDefinitions(root, config, { set: "production" }).changes).toHaveLength(1);
    expect(() => diffDefinitions(root, config, { set: "unknown" })).toThrow("does not exist");
    expect(() => diff({ set: "production" })).toThrow("does not use sets");
  });

  it("supports JSON/custom directory configuration and nested project roots", () => {
    write(
      "project/featurevisor.config.js",
      "module.exports = { parser: 'json', variablesDirectoryPath: '<rootDir>/settings' };\n",
    );
    commit();
    write("project/settings/a b.json", '{"defaultValue":false}');
    write("variables/other.yml", "defaultValue: 1\n");
    const project = path.join(root, "project");
    expect(diffDefinitions(project, getProjectConfig(project)).changes).toMatchObject([
      { entity: "variable", key: "a b", file: "project/settings/a b.json" },
    ]);
  });

  it("warns about historical config without executing it, including equal old endpoints", () => {
    write("featurevisor.config.js", "throw new Error('must not execute');\n");
    const historical = commit();
    write("featurevisor.config.js", "module.exports = {};\n");
    commit();
    expect(diff({ from: historical, to: "HEAD" }).warnings).toHaveLength(1);
    expect(diff({ from: historical, to: historical }).warnings).toHaveLength(1);
  });

  it("reports a definition that does not parse in its place, with the rest, and fails", async () => {
    write("variables/broken.yml", "defaultValue: [\n");
    write("features/checkout.yml", "description: Changed\nbucketBy: userId\n");
    const result = diff();
    expect(result.summary).toMatchObject({ changed: 1, errors: 1 });
    expect(result.changes.find((change) => change.kind === "error")).toMatchObject({
      entity: "variable",
      key: "broken",
      error: expect.stringContaining("Cannot parse variables/broken.yml in the working tree: "),
    });
    expect(formatDefinitionDiff(result)).toContain(
      "! Variable broken\n  Cannot parse variables/broken.yml in the working tree",
    );
    expect(formatDefinitionDiff(result)).toContain(
      "1 feature changed. 1 variable could not be compared.",
    );
    for (const content of ["null\n", "self: &a { self: *a }\n"]) {
      write("variables/broken.yml", content);
      expect(diff().changes[1]).toMatchObject({
        kind: "error",
        error: expect.stringContaining("Cannot parse"),
      });
    }
    const handler = diffPlugin.handler({
      rootDirectoryPath: root,
      projectConfig: getProjectConfig(root),
      parsed: {},
    } as never);
    jest.spyOn(console, "log").mockImplementation(() => {});
    await expect(handler).resolves.toBe(2);
    jest.restoreAllMocks();
  });

  it("rejects symlinks in both working tree and commits without following them", () => {
    fs.mkdirSync(path.join(root, "variables"));
    fs.symlinkSync("../features/checkout.yml", path.join(root, "variables/link.yml"));
    expect(() => diff()).toThrow("symbolic link");
    const linked = commit();
    expect(() => diff({ from: linked, to: linked })).toThrow("nonregular definition");
  });

  it("rejects symlinked definition directories instead of silently omitting their contents", () => {
    fs.symlinkSync("features", path.join(root, "variables"));
    expect(() => diff()).toThrow("symbolic link");
    const linked = commit();
    expect(() => diff({ from: linked, to: linked })).toThrow("nonregular definition");
  });

  it("reports a moved definition as renamed, and nested rule changes by position", () => {
    const from = git("rev-parse", "HEAD");
    git("mv", "features/checkout.yml", "features/checkoutNew.yml");
    const renamed = diff();
    expect(renamed.summary).toEqual({ added: 0, removed: 0, changed: 0, renamed: 1, errors: 0 });
    expect(renamed.changes[0]).toMatchObject({
      kind: "renamed",
      key: "checkoutNew",
      previousKey: "checkout",
      file: "features/checkoutNew.yml",
      previousFile: "features/checkout.yml",
      hints: [{ code: "feature_renamed" }],
    });
    expect(formatDefinitionDiff(renamed)).toContain(
      "→ Feature checkout renamed to checkoutNew\n  ! A feature key is part of its bucket key",
    );
    write(
      "features/checkoutNew.yml",
      "rules:\n  production:\n    - key: all\n      percentage: 10\n",
    );
    const rulesFrom = commit();
    write(
      "features/checkoutNew.yml",
      "rules:\n  production:\n    - key: all\n      percentage: 50\n",
    );
    expect(diff({ from: rulesFrom }).changes[0].changes).toEqual([
      { path: "/rules/production/0/percentage", kind: "changed", before: 10, after: 50 },
    ]);
    // a definition moved and changed is one removed and one added
    expect(diff({ from, to: rulesFrom }).summary).toMatchObject({
      added: 1,
      removed: 1,
      renamed: 0,
    });
  });

  it("rejects directories outside Git and unsupported adapters", () => {
    const config = getProjectConfig(root);
    expect(() =>
      diffDefinitions(root, { ...config, featuresDirectoryPath: path.dirname(root) }),
    ).toThrow("inside the Git");
    expect(() => diffDefinitions(root, { ...config, adapter: class {} })).toThrow(
      "filesystem datasource",
    );
  });

  it("does not modify index, worktree, branch, or state and does not need a remote", () => {
    write("variables/new.yml", "defaultValue: 1\n");
    const index = fs.readFileSync(path.join(root, ".git/index"));
    const head = git("rev-parse", "HEAD");
    const status = git("status", "--porcelain=v1");
    const result = diff();
    expect(fs.readFileSync(path.join(root, ".git/index"))).toEqual(index);
    expect(git("rev-parse", "HEAD")).toBe(head);
    expect(git("status", "--porcelain=v1")).toBe(status);
    expect(fs.existsSync(path.join(root, ".featurevisor"))).toBe(false);
    expect(formatDefinitionDiff(result)).toContain("+ Variable new");
    expect(formatDefinitionDiff(result)).not.toContain("\x1b[");
    expect(formatDefinitionDiff(result, textStyle(true))).toContain("\x1b[32m");
  });

  describe("as a diff code block", () => {
    const bar = (production: string, color: string) =>
      `description: Bar\nbucketBy: userId\nvariablesSchema:\n  color:\n    type: string\n    defaultValue: ${color}\nrules:\n  production:\n${production}`;
    const allocated = (percentage: number) =>
      `    - key: allocated\n      conditions: "*"\n      percentage: ${percentage}\n`;
    const segment = (countries: string[]) =>
      `description: EU\nconditions:\n  - attribute: country\n    operator: in\n    value: [${countries.join(", ")}]\n`;

    beforeEach(() => {
      write("features/bar.yml", bar(allocated(100), "red"));
      write("features/baz.yml", "description: Baz\nbucketBy: userId\n");
      write("segments/eu.yml", segment(["gb"]));
      commit();
      git("switch", "-c", "work");
      write(
        "features/bar.yml",
        bar(
          `    - key: nl\n      segments: netherlands\n      percentage: 100\n${allocated(80)}`,
          "blue",
        ),
      );
      write("segments/eu.yml", segment(["gb", "ch"]));
      write("features/newBanner.yml", "description: New banner\nbucketBy: userId\n");
      fs.unlinkSync(path.join(root, "features/baz.yml"));
      commit();
    });

    it("writes the same change as text and as lines a highlighter colours", () => {
      const result = diff({ from: "main", to: "HEAD" });
      expect(masked(formatDefinitionDiff(result))).toBe(
        [
          "Changes from main (#######) to HEAD (#######)",
          "",
          "~ Feature bar",
          "  Variable color updated",
          '    Default value: "red" → "blue"',
          "  Rules in production",
          "    Rule nl added (position 1): 100% of netherlands",
          "    Rule allocated updated",
          "      Rollout: 100% → 80%",
          "  ! Rule nl is added above rule allocated in production, so the users it matches no longer reach the rules below it.",
          "  ! Rule allocated in production goes down from 100% to 80%, so some matching users lose the feature.",
          "",
          "− Feature baz: Baz",
          "",
          "+ Feature newBanner: New banner",
          "  Bucket by: userId",
          "",
          "~ Segment eu",
          '  Conditions: country in ["gb"] → country in ["gb", "ch"]',
          "",
          "1 feature added, 1 changed and 1 removed. 1 segment changed.",
        ].join("\n"),
      );
      expect(masked(formatDefinitionDiff(result, diffStyle))).toBe(
        [
          "@@ Changes from main (#######) to HEAD (#######) @@",
          "",
          "@@ Changed feature bar @@",
          "   Variable color updated",
          '-    Default value: "red"',
          '+    Default value: "blue"',
          "   Rules in production",
          "+    Rule nl added (position 1): 100% of netherlands",
          "     Rule allocated updated",
          "-      Rollout: 100%",
          "+      Rollout: 80%",
          "!  Rule nl is added above rule allocated in production, so the users it matches no longer reach the rules below it.",
          "!  Rule allocated in production goes down from 100% to 80%, so some matching users lose the feature.",
          "",
          "@@ Removed feature baz: Baz @@",
          "",
          "@@ Added feature newBanner: New banner @@",
          "+  Bucket by: userId",
          "",
          "@@ Changed segment eu @@",
          '-  Conditions: country in ["gb"]',
          '+  Conditions: country in ["gb", "ch"]',
          "",
          " 1 feature added, 1 changed and 1 removed. 1 segment changed.",
        ].join("\n"),
      );
    });

    it("marks warnings and notes, and says when nothing changed", () => {
      const result = diff({ from: "main", to: "HEAD" });
      const lines = masked(
        formatDefinitionDiff(
          { ...result, changes: [], warnings: ["Look here"], rewritten: ["segments/eu.yml"] },
          diffStyle,
        ),
      ).split("\n");
      expect(lines).toEqual([
        "@@ Changes from main (#######) to HEAD (#######) @@",
        "! Warning: Look here",
        "# Conditions written another way that evaluates the same, in 1 file: segments/eu.yml",
        " No definition changes. Comments, formatting and key order are not compared.",
      ]);
    });

    it("fails with --json, which names a different output", async () => {
      const handler = (parsed: Record<string, unknown>) =>
        diffPlugin.handler({
          rootDirectoryPath: root,
          projectConfig: getProjectConfig(root),
          parsed,
        } as never);
      const error = jest.spyOn(console, "error").mockImplementation(() => undefined);
      try {
        await expect(handler({ format: "diff", json: true })).resolves.toBe(2);
        expect(JSON.parse(error.mock.calls[0][0]).error.message).toContain("--format=diff");
      } finally {
        error.mockRestore();
      }
    });
  });

  describe("environments that inherit", () => {
    const feature = (rules: Record<string, unknown>) =>
      JSON.stringify({ description: "Checkout", bucketBy: "userId", rules });
    const rule = (percentage: number) => [{ key: "everyone", conditions: "*", percentage }];
    const inheritance = () => diff({ from: "HEAD", to: "working-tree" }).changes[0].inheritance;

    beforeEach(() => {
      write(
        "featurevisor.config.js",
        'module.exports = { environments: ["dev", "staging"], inheritEnvironments: { dev: { from: "staging" } } };\n',
      );
      write("features/checkout.yml", feature({ staging: rule(50) }));
      commit();
    });

    it("says a change to a list also reaches what inherits it", () => {
      write("features/checkout.yml", feature({ staging: rule(80) }));
      expect(inheritance()).toEqual([
        { environment: "dev", from: "staging", key: "rules", change: "reaches" },
      ]);
      expect(formatDefinitionDiff(diff({ from: "HEAD", to: "working-tree" }))).toContain(
        "Also reaches dev, which inherits rules from staging.",
      );
    });

    it("says when an environment stops inheriting, and starts again", () => {
      write("features/checkout.yml", feature({ dev: rule(100), staging: rule(50) }));
      expect(inheritance()).toEqual([
        { environment: "dev", from: "staging", key: "rules", change: "stops" },
      ]);
      expect(formatDefinitionDiff(diff({ from: "HEAD", to: "working-tree" }))).toContain(
        "dev stops inheriting rules from staging.",
      );

      commit();
      write("features/checkout.yml", feature({ staging: rule(50) }));
      expect(inheritance()).toEqual([
        { environment: "dev", from: "staging", key: "rules", change: "starts" },
      ]);
      expect(formatDefinitionDiff(diff({ from: "HEAD", to: "working-tree" }))).toContain(
        "dev now inherits rules from staging.",
      );
    });

    it("says a new definition reaches what inherits it, unless it has its own list", () => {
      write("features/added.yml", feature({ staging: rule(100) }));
      write("features/own.yml", feature({ dev: [], staging: rule(100) }));
      const report = diff({ from: "HEAD", to: "working-tree" });
      const of = (key: string) => report.changes.find((change) => change.key === key)?.inheritance;

      expect(of("added")).toEqual([
        { environment: "dev", from: "staging", key: "rules", change: "reaches" },
      ]);
      expect(of("own")).toBeUndefined();
      expect(formatDefinitionDiff(report)).toContain(
        "Also reaches dev, which inherits rules from staging.",
      );
    });

    it("says nothing when a definition is removed", () => {
      fs.rmSync(path.join(root, "features/checkout.yml"));
      expect(inheritance()).toBeUndefined();
    });

    it("says nothing once an environment has its own list", () => {
      write("features/checkout.yml", feature({ dev: rule(100), staging: rule(50) }));
      commit();
      write("features/checkout.yml", feature({ dev: rule(100), staging: rule(80) }));
      expect(inheritance()).toBeUndefined();
    });

    it("reads a global variable's overrides", () => {
      const variable = (value: string) =>
        JSON.stringify({
          description: "Support email",
          type: "string",
          defaultValue: "a",
          overrides: { staging: [{ key: "everyone", conditions: "*", value }] },
        });
      write("variables/supportEmail.yml", variable("b"));
      commit();
      write("variables/supportEmail.yml", variable("c"));
      expect(inheritance()).toEqual([
        { environment: "dev", from: "staging", key: "overrides", change: "reaches" },
      ]);
    });
  });

  describe("projects of every layout", () => {
    it("compares the branch when a file outside the project changed, as in a monorepo", () => {
      fs.renameSync(path.join(root, "features"), path.join(root, "flags-features"));
      fs.rmSync(path.join(root, "featurevisor.config.js"));
      write("apps/flags/featurevisor.config.js", "module.exports = {};\n");
      write("apps/flags/features/checkout.yml", "description: Checkout\nbucketBy: userId\n");
      write("README.md", "Monorepo\n");
      commit();
      git("switch", "-c", "work");
      write("apps/flags/features/checkout.yml", "description: Branch\nbucketBy: userId\n");
      commit();
      write("README.md", "Edited elsewhere\n");
      write("NOTES.txt", "untracked\n");
      const project = path.join(root, "apps/flags");
      const result = diffDefinitions(project, getProjectConfig(project));
      expect(result).toMatchObject({ reason: "branch", branch: "work", defaultBranch: "main" });
      expect(result.changes).toHaveLength(1);
      // the project's own uncommitted change wins, and says what else the branch holds
      write("apps/flags/features/checkout.yml", "description: Local\nbucketBy: userId\n");
      const local = diffDefinitions(project, getProjectConfig(project));
      expect(local).toMatchObject({ reason: "uncommitted", aheadOfDefault: 1 });
      expect(masked(formatDefinitionDiff(local)).split("\n").slice(0, 2)).toEqual([
        "Uncommitted changes, compared with HEAD (#######)",
        "This branch also has 1 commit since main. Run featurevisor diff --from=####### to include them.",
      ]);
    });

    it("notes only commits that change the project, and leaves stray files out", () => {
      git("switch", "-c", "work");
      write("features/checkout.yml", "description: Branch\nbucketBy: userId\n");
      commit();
      write("README.md", "Only the readme\n");
      commit();
      // a backup a merge tool leaves behind is not a change to the project
      write("features/checkout.yml.orig", "description: Old\n");
      expect(diff()).toMatchObject({ reason: "branch", changes: [{ key: "checkout" }] });
      write("features/checkout.yml", "description: Local\nbucketBy: userId\n");
      expect(diff()).toMatchObject({ reason: "uncommitted", aheadOfDefault: 1 });
    });

    it("reads a configuration checked out with Windows line endings by what changed", () => {
      write("featurevisor.config.js", "module.exports = {\n  tags: [],\n};\n");
      commit();
      // checked out again as Git for Windows checks out, with its line endings
      git("config", "core.autocrlf", "true");
      fs.rmSync(path.join(root, "featurevisor.config.js"));
      git("checkout", "--", "featurevisor.config.js");
      expect(fs.readFileSync(path.join(root, "featurevisor.config.js"), "utf8")).toContain("\r\n");
      expect(git("status", "--porcelain")).toBe("");
      write("features/checkout.yml", "description: Local\nbucketBy: userId\n");
      const result = diff();
      expect(result.changes.map((change) => change.entity)).toEqual(["feature"]);
      expect(result.warnings).toEqual([]);
      write(
        "featurevisor.config.js",
        "module.exports = {\r\n  tags: [],\r\n  environments: [],\r\n};\r\n",
      );
      const config = diff().changes.find((change) => change.entity === "config")!;
      expect(config.details[0].lines!.filter((line) => line.kind !== " ")).toEqual([
        { kind: "+", text: "  environments: []," },
      ]);
    });

    it("reads an attribute whose mutation conditions are only written another way as rewritten", () => {
      const attribute = (conditions: string) =>
        `type: string\nmutations:\n  - conditions:\n${conditions}    mutate: {}\n`;
      write(
        "attributes/country.yml",
        attribute("      - attribute: plan\n        operator: equals\n        value: pro\n"),
      );
      commit();
      write(
        "attributes/country.yml",
        attribute("      attribute: plan\n      operator: equals\n      value: pro\n"),
      );
      expect(diff()).toMatchObject({ changes: [], rewritten: ["attributes/country.yml"] });
    });

    it("finds a project reached through a symbolic link", () => {
      const link = path.join(os.tmpdir(), `featurevisor-diff-link-${process.pid}-${Date.now()}`);
      fs.symlinkSync(root, link);
      try {
        write("features/checkout.yml", "description: Local\nbucketBy: userId\n");
        expect(diffDefinitions(link, getProjectConfig(link))).toMatchObject({
          reason: "uncommitted",
          changes: [{ key: "checkout", file: "features/checkout.yml" }],
        });
      } finally {
        fs.unlinkSync(link);
      }
    });

    it("reads a test spec renamed with its feature as following it", () => {
      const spec = (feature: string) =>
        `feature: ${feature}\nassertions:\n  - at: 40\n    expectedToBeEnabled: false\n`;
      write("tests/features/checkout.spec.yml", spec("checkout"));
      commit();
      fs.renameSync(
        path.join(root, "features/checkout.yml"),
        path.join(root, "features/payment.yml"),
      );
      fs.rmSync(path.join(root, "tests/features/checkout.spec.yml"));
      write("tests/features/payment.spec.yml", spec("payment"));
      const result = diff();
      expect(result.summary).toMatchObject({ renamed: 2, added: 0, removed: 0 });
      expect(result.changes.find((change) => change.entity === "test")).toMatchObject({
        kind: "renamed",
        key: "features.payment.spec",
        previousKey: "features.checkout.spec",
        subject: { entity: "feature", key: "payment" },
        previousSubject: { entity: "feature", key: "checkout" },
      });
      expect(formatDefinitionDiff(result)).toContain(
        "→ Test spec for feature checkout renamed to payment",
      );
      // a spec whose files are not named after its feature is named by its files
      fs.renameSync(
        path.join(root, "tests/features/payment.spec.yml"),
        path.join(root, "tests/features/payment-extra.spec.yml"),
      );
      expect(formatDefinitionDiff(diff())).toContain(
        "→ Test spec features.checkout.spec renamed to features.payment-extra.spec",
      );
      fs.renameSync(
        path.join(root, "tests/features/payment-extra.spec.yml"),
        path.join(root, "tests/features/payment.spec.yml"),
      );
      // a spec that changed in more than its subject stays removed and added
      write("tests/features/payment.spec.yml", spec("payment").replace("40", "60"));
      expect(diff().summary).toMatchObject({ renamed: 1, added: 1, removed: 1 });
    });

    it("cuts a long description in a heading between characters, never inside one", () => {
      const description = `${"a".repeat(78)}😀 and more`;
      write("features/long.yml", `description: "${description}"\nbucketBy: userId\n`);
      const heading = formatDefinitionDiff(diff())
        .split("\n")
        .find((line) => line.includes("long"));
      expect(heading).toBe(`+ Feature long: ${"a".repeat(78)}😀…`);
    });

    it("reads queries kept in the project, and their specs, in words", () => {
      const query = (select: string) =>
        `description: Features nobody owns\n\nquery: |\n  FROM features\n  WHERE owner notExists\n  SELECT ${select}\n`;
      const spec = (rows: number, keys: string[]) =>
        `query: ownerless\n\nassertions:\n  - expectedRows: ${rows}\n    expectedKeys:\n${keys.map((key) => `      - ${key}\n`).join("")}`;
      write("queries/ownerless.yml", query("key"));
      write("tests/queries/ownerless.spec.yml", spec(1, ["checkout"]));
      commit();
      write("queries/ownerless.yml", query("key, description"));
      write("tests/queries/ownerless.spec.yml", spec(2, ["checkout", "search"]));
      write("queries/rollouts.yml", "description: Rollouts in progress\n\nquery: FROM features\n");
      const result = diff();
      expect(result.changes.map((change) => [change.entity, change.key, change.kind])).toEqual([
        ["query", "ownerless", "changed"],
        ["query", "rollouts", "added"],
        ["test", "queries.ownerless.spec", "changed"],
      ]);
      const report = formatDefinitionDiff(result).split("\n");
      expect(report.slice(2, 13)).toEqual([
        "~ Query ownerless",
        "  Query",
        "      FROM features",
        "      WHERE owner notExists",
        "    − SELECT key",
        "    + SELECT key, description",
        "",
        "+ Query rollouts: Rollouts in progress",
        '  Query: "FROM features"',
        "",
        "~ Test spec for query ownerless",
      ]);
      expect(report[report.length - 1]).toBe("1 query added and 1 changed. 1 test spec changed.");
    });

    it("reads only the definitions that changed between two commits", () => {
      for (let index = 0; index < 30; index++) {
        write(`features/feature${index}.yml`, `description: Feature ${index}\nbucketBy: userId\n`);
      }
      const from = commit();
      write("features/feature7.yml", "description: Changed\nbucketBy: userId\n");
      const to = commit();
      const contents = jest.spyOn(DiffGit.prototype, "contents");
      expect(diff({ from, to }).changes.map((change) => change.key)).toEqual(["feature7"]);
      const read = contents.mock.calls.flatMap(([files]) => files.map((file) => file.path));
      contents.mockRestore();
      expect(read.filter((file) => file.startsWith("features/"))).toEqual([
        "features/feature7.yml",
        "features/feature7.yml",
      ]);
    });

    it("reads a definition moved to another set as renamed, and equal copies as added", () => {
      write("featurevisor.config.js", "module.exports = { sets: true };\n");
      fs.rmSync(path.join(root, "features"), { recursive: true });
      write(
        "sets/web/segments/nl.yml",
        "conditions:\n  - attribute: country\n    operator: equals\n    value: nl\n",
      );
      write("sets/ios/features/x.yml", "description: X\nbucketBy: userId\n");
      commit();
      fs.renameSync(path.join(root, "sets/web/segments"), path.join(root, "sets/ios/segments"));
      const moved = diff();
      expect(moved.changes).toEqual([
        expect.objectContaining({
          kind: "renamed",
          key: "nl",
          set: "ios",
          previousKey: "nl",
          previousSet: "web",
        }),
      ]);
      expect(moved.changes[0].hints).toBeUndefined();
      expect(formatDefinitionDiff(moved)).toContain(
        "→ Segment nl (set web) renamed to nl (set ios)",
      );
      write(
        "sets/web/segments/nl.yml",
        fs.readFileSync(path.join(root, "sets/ios/segments/nl.yml"), "utf8"),
      );
      write(
        "sets/mobile/segments/nl.yml",
        fs.readFileSync(path.join(root, "sets/ios/segments/nl.yml"), "utf8"),
      );
      // two copies match the one removed, so nothing is called a rename
      expect(diff().summary).toMatchObject({ added: 2, renamed: 0, removed: 0 });
    });

    it("counts only the chosen set's files as uncommitted changes with --set", () => {
      write("featurevisor.config.js", "module.exports = { sets: true };\n");
      fs.rmSync(path.join(root, "features"), { recursive: true });
      write("sets/web/features/x.yml", "description: X\nbucketBy: userId\n");
      write("sets/ios/features/y.yml", "description: Y\nbucketBy: userId\n");
      commit();
      git("switch", "-c", "work");
      write("sets/ios/features/y.yml", "description: Changed\nbucketBy: userId\n");
      commit();
      write("sets/web/features/x.yml", "description: Local\nbucketBy: userId\n");
      expect(diff({ set: "ios" })).toMatchObject({
        reason: "branch",
        changes: [{ key: "y", set: "ios" }],
      });
      expect(diff()).toMatchObject({ reason: "uncommitted", changes: [{ key: "x", set: "web" }] });
    });

    it("shows a configuration change as the lines that changed", () => {
      write("featurevisor.config.js", 'module.exports = {\n  tags: ["all"],\n};\n');
      const result = diff();
      expect(formatDefinitionDiff(result).split("\n").slice(-7)).toEqual([
        "~ Configuration featurevisor.config.js",
        "  − module.exports = {};",
        "  + module.exports = {",
        '  +   tags: ["all"],',
        "  + };",
        "",
        "1 configuration changed.",
      ]);
    });
  });

  it("counts what changed by type and kind, in words", () => {
    const change = (entity: string, kind: string) => ({ entity, kind }) as EntityChange;
    expect(
      describeSummary([
        change("feature", "changed"),
        change("feature", "changed"),
        change("feature", "renamed"),
        change("feature", "removed"),
        change("segment", "changed"),
        change("target", "changed"),
        change("test", "added"),
        change("variable", "error"),
      ]),
    ).toBe(
      "2 features changed, 1 renamed and 1 removed. 1 variable could not be compared. 1 segment and 1 target changed. 1 test spec added.",
    );
  });

  it("reports repositories without commits and directories outside Git clearly", () => {
    const empty = path.join(root, "empty");
    fs.mkdirSync(empty);
    execFileSync("git", ["init", "-b", "main"], { cwd: empty, stdio: "pipe" });
    expect(() => new DiffGit(empty).select(undefined, undefined, ["."])).toThrow(
      "Cannot resolve Git reference",
    );
    expect(() => new DiffGit(os.tmpdir())).toThrow("requires a Featurevisor project");
  });
});
