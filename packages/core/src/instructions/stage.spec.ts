import { execFileSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import type { InstructionResult, InstructionsResponse } from "@featurevisor/types";
import { parsers } from "@featurevisor/parsers";

import { getProjectConfig } from "../config/projectConfig";
import { Datasource } from "../datasource";
import { lintProject } from "../linter/lintProject";
import { InstructionError } from "./errors";
import { executeInstructions } from "./execute";
import * as writing from "./write";

// as it is, but open to jest.spyOn
jest.mock("./write", () => ({ __esModule: true, ...jest.requireActual("./write") }));

/** A small project of its own files, for what the examples do not have */
const FILES = {
  "attributes/userId.yml": "description: User ID\ntype: string\n",
  "attributes/country.yml": "description: Country\ntype: string\n",
  "segments/countries/nl.yml":
    "description: The Netherlands\nconditions:\n  - attribute: country\n    operator: equals\n    value: nl\n",
  "features/checkout.yml": `description: Checkout
tags:
  - all

bucketBy: userId

rules:
  - key: first
    conditions: &nl # both rules
      - countries.nl
    percentage: 10

  - key: second
    conditions: *nl
    percentage: 20
`,
  "tests/checkout.spec.yml": `feature: checkout
assertions:
  - description: is off for everyone else
    at: 1
    context:
      userId: user-1
      country: de
    expectedToBeEnabled: false
`,
};

describe("a staged project", () => {
  let root: string;
  let config: Record<string, unknown>;
  let kept: Datasource | undefined;
  const at = (file: string) => path.join(root, file);
  const read = (file: string) => fs.readFileSync(at(file), "utf8");
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(at(file)), { recursive: true });
    fs.writeFileSync(at(file), text);
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-stage-"));
    config = {};
    kept = undefined;
    write("featurevisor.config.js", "module.exports = { tags: ['all'] };\n");
    for (const [file, text] of Object.entries(FILES)) write(file, text);
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  function run(request: unknown): Promise<InstructionsResponse> {
    const projectConfig = { ...getProjectConfig(root), ...config };
    const datasource = kept ?? new Datasource(projectConfig, root);
    return executeInstructions({ rootDirectoryPath: root, projectConfig, datasource }, request);
  }
  const problems = async (request: unknown) =>
    (await run(request)).errors.map(({ code, message }) => `${code}: ${message}`);
  const replace = (at: string, value: unknown) => [{ op: "replace", path: at, value }];

  it("changes one use of a YAML anchor without changing the others", async () => {
    const response = await run({
      op: "update",
      feature: "checkout",
      patch: replace("/rules/@first/conditions", "*"),
    });
    expect(response.errors).toEqual([]);
    expect(parsers.yml.parse(read("features/checkout.yml"))).toMatchObject({
      rules: [
        { key: "first", conditions: "*" },
        { key: "second", conditions: ["countries.nl"] },
      ],
    });
  });

  it("writes an object a caller uses twice in full both times, and no undefined fields", async () => {
    const conditions = ["countries.nl"];
    const rule = (key: string) => ({ key, conditions, percentage: 100, description: undefined });
    const value = { description: "New", tags: ["all"], bucketBy: "userId", rules: [rule("a")] };
    const { errors } = await run([
      { op: "create", feature: "fresh", value: { ...value, rules: [rule("a"), rule("b")] } },
      { op: "update", feature: "checkout", patch: replace("/rules", [rule("a"), rule("b")]) },
    ]);
    expect(errors).toEqual([]);
    expect(read("features/fresh.yml")).not.toMatch(/[&*]\w|description:\s*$|null/m);
    for (const file of ["features/fresh.yml", "features/checkout.yml"]) {
      expect(parsers.yml.parse<{ rules: unknown }>(read(file)).rules).toEqual([
        { key: "a", conditions, percentage: 100 },
        { key: "b", conditions, percentage: 100 },
      ]);
    }
  });

  it("keeps anchors a change does not touch", async () => {
    const before = read("features/checkout.yml");
    await run({
      op: "update",
      feature: "checkout",
      patch: replace("/rules/@second/percentage", 25),
    });
    expect(read("features/checkout.yml")).toBe(before.replace("percentage: 20", "percentage: 25"));
  });

  it("keeps every folded text it does not change as it is broken into lines", async () => {
    const text = `description: >-
  A text over
  two lines

type: string
`;
    write("attributes/plan.yml", text);
    write("segments/paying.yml", "description: >-\n  Teams that\n  pay\nconditions: '*'\n");
    const response = await run([
      { op: "update", attribute: "plan", patch: replace("/type", "integer") },
      { op: "update", segment: "paying", patch: replace("/description", "Paying") },
    ]);
    expect(response).toMatchObject({ ok: true, warnings: [] });
    expect(read("attributes/plan.yml")).toBe(text.replace("string", "integer"));
    expect(read("segments/paying.yml")).toBe("description: Paying\nconditions: '*'\n");
  });

  it("refuses a value the project's format cannot hold", async () => {
    // as a TOML parser does, since TOML has no null
    const stringify = (value: unknown) =>
      JSON.stringify(value, (_key, item) => (item === null ? undefined : item), 2);
    config = { parser: { ...parsers.json, extension: "yml", parse: parsers.yml.parse, stringify } };
    expect(
      await problems({
        op: "create",
        attribute: "plan",
        value: { description: "Plan", type: "string", metadata: { team: null } },
      }),
    ).toEqual([
      'invalid_value: Attribute "plan" cannot be written: written as yml, it reads back as another value.',
    ]);
  });

  it("refuses a patch that nests values deeper than a request may", async () => {
    const nested = JSON.parse(`${'{"a":'.repeat(90)}1${"}".repeat(90)}`);
    const patch = Array.from({ length: 50 }, (_, i) => {
      return { op: "add", path: "/a".repeat(90 * i + 1), value: nested };
    });
    expect(await problems([{ op: "update", feature: "checkout", patch }])).toEqual([
      "invalid_value: The patch makes a value that goes over 100 levels deep.",
    ]);
  });

  it("refuses keys whose file would be read as another key", async () => {
    const segment = { description: "Belgium", conditions: "*" };
    expect(await problems({ op: "create", segment: "countries/be", value: segment })).toEqual([
      expect.stringMatching(/^invalid_key: "countries\/be" is not a valid segment key\./),
    ]);
    for (const key of ["__proto__", "a".repeat(201)]) {
      const [problem] = await problems({ op: "create", segment: key, value: segment });
      expect(problem).toMatch(/^invalid_key: .* Keys use up to 200 letters/);
    }
    // one file on macOS and Windows, whichever system this runs on
    for (const key of ["countries.NL", "Countries.be"]) {
      expect(await problems({ op: "create", segment: key, value: segment })).toEqual([
        `already_exists: Segment "countries.nl" already exists, and "${key}" would share its file or directory on macOS and Windows, which ignore capitals. Spell it the same way, or choose another key.`,
      ]);
    }
    expect(await problems({ op: "create", segment: "countries.be", value: segment })).toEqual([]);
  });

  it("renames a key that only changes its capitals", async () => {
    const response = await run([
      { op: "rename", feature: "checkout", to: "Checkout" },
      { op: "rename", segment: "countries.nl", to: "Countries.NL" },
    ]);
    expect(response.errors).toEqual([]);
    expect(fs.readdirSync(at("features"))).toEqual(["Checkout.yml"]);
    expect(fs.readdirSync(at("segments"))).toEqual(["Countries"]);
    expect(fs.readdirSync(at("segments/Countries"))).toEqual(["NL.yml"]);
    expect(read("features/Checkout.yml")).toContain("- Countries.NL");
    expect(read("tests/checkout.spec.yml")).toContain("feature: Checkout");
  });

  it("gives a deleted definition's file to one in other capitals", async () => {
    const value = parsers.yml.parse(FILES["features/checkout.yml"]);
    const request = [
      { op: "delete", feature: "checkout" },
      { op: "delete", test: "checkout" },
      { op: "create", feature: "Checkout", value: { ...(value as object), description: "New" } },
    ];
    expect((await run(request)).errors).toEqual([]);
    expect(fs.readdirSync(at("features"))).toEqual(["Checkout.yml"]);
    expect(read("features/Checkout.yml")).toContain("description: New");
  });

  it("takes nothing from a deleted definition into one given its key", async () => {
    write("segments/old.yml", '# about the old one\ndescription: Old\nconditions: "*"\n');
    write("segments/new.yml", '# about the new one\ndescription: New # kept\nconditions: "*"\n');
    const text = read("segments/new.yml");
    await run([
      { op: "delete", segment: "old" },
      { op: "rename", segment: "new", to: "old" },
    ]);
    expect(fs.existsSync(at("segments/new.yml"))).toBe(false);
    expect(read("segments/old.yml")).toBe(text);
    const value = { description: "Another", conditions: "*" };
    await run([
      { op: "delete", segment: "old" },
      { op: "create", segment: "old", value },
    ]);
    expect(read("segments/old.yml")).toBe('description: Another\n\nconditions: "*"\n');
  });

  it("never lets two requests that are each valid break the project together", async () => {
    write("segments/vip.yml", 'description: VIPs\nconditions: "*"\n');
    kept = new Datasource(getProjectConfig(root), root);
    const patch = replace("/rules/@first/conditions", ["vip"]);
    const responses = await Promise.all([
      run({ op: "delete", segment: "vip" }),
      run({ op: "update", feature: "checkout", patch }),
    ]);
    expect(responses.map(({ ok }) => ok)).toEqual([true, false]);
    expect((await run({ op: "lint" })).results).toMatchObject([{ valid: true }]);
  });

  it("warns of what still names a deleted definition where lint allows it", async () => {
    write(
      "targets/web.yml",
      "description: Web\nincludeFeatures:\n  - checkout\n  - other\ncontext:\n  country: nl\n",
    );
    const response = await run([
      { op: "delete", test: "checkout" },
      { op: "delete", feature: "checkout" },
    ]);
    expect(response.ok).toBe(true);
    expect(response.warnings).toEqual([
      {
        code: "dangling_reference",
        message: `Target "web" still names feature "checkout", which this request deletes.`,
        target: "web",
        path: "/includeFeatures/@checkout",
        file: "targets/web.yml",
        hint: "Change or delete it in the same request.",
        instruction: 1,
      },
    ]);
  });

  it("says a definition still names what is deleted, never what follows from it", async () => {
    write("schemas/plan.yml", "type: string\nenum: [free, pro]\n");
    write("variables/plan.yml", "description: Plan\nschema: plan\ndefaultValue: free\n");
    const response = await run([
      { op: "update", attribute: "userId", patch: replace("/description", "Who it is") },
      { op: "delete", schema: "plan" },
      { op: "delete", feature: "checkout" },
    ]);
    expect(response.errors).toMatchObject([
      { code: "dangling_reference", variable: "plan", path: "/schema", instruction: 1 },
      { code: "dangling_reference", test: "checkout", path: "/feature", instruction: 2 },
    ]);
  });

  it("names the instruction that breaks a definition the request leaves alone", async () => {
    write("schemas/plan.yml", "type: string\nenum: [free, pro]\n");
    write("variables/plan.yml", "description: Plan\nschema: plan\ndefaultValue: free\n");
    const response = await run([
      { op: "update", attribute: "userId", patch: replace("/description", "Who it is") },
      { op: "update", schema: "plan", patch: replace("/enum", ["pro"]) },
      {
        op: "update",
        segment: "countries.nl",
        patch: [{ op: "add", path: "/archived", value: true }],
      },
    ]);
    expect(response.errors).toMatchObject([
      {
        code: "archived_reference",
        path: "/rules/@first/conditions/@countries.nl",
        instruction: 2,
      },
      {
        code: "archived_reference",
        path: "/rules/@second/conditions/@countries.nl",
        instruction: 2,
      },
      { variable: "plan", path: "/defaultValue", instruction: 1 },
    ]);
  });

  it("gives diffs that Git takes back and makes again", async () => {
    write("segments/bare.yml", "description: Bare\r\nconditions: '*'");
    write("segments/old.yml", "description: Old\nconditions: '*'\n");
    const files = () =>
      Object.fromEntries(
        ["segments", "features", "tests"].flatMap((directory) =>
          (fs.readdirSync(at(directory), { recursive: true }) as string[])
            .filter((file) => file.endsWith(".yml"))
            .map((file) => [file, read(path.join(directory, file))]),
        ),
      );
    const before = files();
    const { written, changes } = await run([
      { op: "rename", segment: "countries.nl", to: "dutch" },
      { op: "copy", segment: "dutch", to: "countries.be" },
      { op: "update", segment: "bare", patch: replace("/description", "Changed") },
      { op: "delete", segment: "old" },
    ]);
    const after = files();
    expect(written).toBe(true);
    expect(after).not.toEqual(before);

    const input = changes.map(({ diff }) => diff).join("");
    execFileSync("git", ["apply", "-R", "--whitespace=nowarn", "-"], { cwd: root, input });
    expect(files()).toEqual(before);
    execFileSync("git", ["apply", "--whitespace=nowarn", "-"], { cwd: root, input });
    expect(files()).toEqual(after);
  });

  it("says it wrote when a write that failed part way could not be undone", async () => {
    const left = ["attributes/userId.yml"];
    const failing = jest.spyOn(writing, "writeFiles").mockImplementationOnce(() => {
      throw new InstructionError("write_failed", "The disk is full.", { details: { left } });
    });
    const patch = replace("/description", "Who it is");
    const response = await run({ op: "update", attribute: "userId", patch });
    failing.mockRestore();
    expect(response).toMatchObject({ ok: false, written: true });
    expect(response.errors).toMatchObject([{ code: "write_failed", details: { left } }]);
  });

  it("tells a definition renamed and deleted from another created at its key", async () => {
    const response = await run([
      { op: "delete", test: "checkout" },
      { op: "rename", feature: "checkout", to: "basket" },
      { op: "delete", feature: "basket" },
      {
        op: "create",
        feature: "basket",
        value: { description: "Another", tags: ["all"], bucketBy: "userId", rules: [] },
      },
    ]);
    expect(response.errors).toEqual([]);
    expect(response.changes.map(({ change, feature, test }) => [change, feature ?? test])).toEqual([
      ["delete", "checkout"],
      ["create", "basket"],
      ["delete", "checkout"],
    ]);
  });

  it("writes a linked file where it is, and keeps permissions", async () => {
    write("shared/checkout.yml", FILES["features/checkout.yml"]);
    fs.chmodSync(at("shared/checkout.yml"), 0o664);
    fs.rmSync(at("features/checkout.yml"));
    fs.symlinkSync("../shared/checkout.yml", at("features/checkout.yml"));
    await run({ op: "update", feature: "checkout", patch: replace("/description", "Shared") });
    expect(fs.lstatSync(at("features/checkout.yml")).isSymbolicLink()).toBe(true);
    expect(read("shared/checkout.yml")).toContain("description: Shared");
    expect(fs.statSync(at("shared/checkout.yml")).mode & 0o777).toBe(0o664);
  });

  it("points at a broken expression in the file as the request leaves it", async () => {
    config = { conditionExpressions: true };
    const response = await run({
      op: "update",
      feature: "checkout",
      patch: [
        { op: "add", path: "/rules/0", value: { key: "new", conditions: "*", percentage: 5 } },
        { op: "replace", path: "/rules/@second/conditions", value: "country == " },
      ],
    });
    expect(response.errors).toEqual([
      expect.objectContaining({
        code: "expression_missing_value",
        path: "/rules/@second/conditions",
      }),
    ]);
    // line 14 before a rule of three lines and the blank one below it were added above
    expect(response.errors[0].line).toBe(18);
    expect(response.changes[0].diff).toContain('+    conditions: "country == "');
    expect(response.changes[0].diff).toContain("+    percentage: 5\n+\n   - key: first");
  });

  it("points at an expression in a list by its place, where a patch can replace it", async () => {
    config = { conditionExpressions: true };
    const update = (value: unknown) => ({
      op: "update",
      feature: "checkout",
      patch: replace("/rules/@first/conditions", value),
    });
    const response = await run(update({ or: ["countries.nl", "country == 'be' and plan == 'a'"] }));
    expect(response.errors.map((issue) => issue.path)).toEqual(["/rules/@first/conditions/or/1"]);
  });

  it("reads a file again once it changes, for a caller that keeps its datasource", async () => {
    kept = new Datasource(getProjectConfig(root), root);
    const description = async () => {
      const response = await run({ op: "read", feature: "checkout", path: "/description" });
      return (response.results[0] as InstructionResult<"read">).value;
    };
    expect(await description()).toBe("Checkout");
    await run({ op: "update", feature: "checkout", patch: replace("/description", "Ours") });
    expect(await description()).toBe("Ours");
    write("features/checkout.yml", FILES["features/checkout.yml"].replace("Checkout", "Theirs"));
    expect(await description()).toBe("Theirs");
  });

  it("parses each file once for a caller that keeps its datasource, with Sets as without", async () => {
    for (const sets of [false, true]) {
      if (sets) {
        fs.mkdirSync(at("sets/web"), { recursive: true });
        for (const directory of ["attributes", "features", "segments", "tests"]) {
          fs.renameSync(at(directory), at(`sets/web/${directory}`));
        }
      }
      config = { sets };
      kept = new Datasource({ ...getProjectConfig(root), ...config }, root);
      const parse = jest.spyOn(parsers.yml, "parse");
      try {
        const list = { op: "list", values: true };
        const request = sets ? { set: "web", instructions: [list] } : list;
        const first = await run(request);
        expect(first.errors).toEqual([]);
        const parsed = parse.mock.calls.length;
        expect(parsed).toBeGreaterThan(0);
        expect((await run(request)).results).toEqual(first.results);
        expect(parse.mock.calls.length).toBe(parsed);
      } finally {
        parse.mockRestore();
      }
    }
  });

  it("works on beside a file it cannot read, and warns of it where that matters", async () => {
    write("features/broken.yml", "description: 'open\nrules: countries.nl\n");
    write("features/empty.yml", "");
    // what lint says of it through instructions is what it says of it on disk
    const projectConfig = getProjectConfig(root);
    const datasource = new Datasource(projectConfig, root);
    const deps = { rootDirectoryPath: root, projectConfig, datasource, options: {} };
    const onDisk = await lintProject(deps, { json: true });
    const linted = (await run({ op: "lint" })).results[0] as InstructionResult<"lint">;
    expect(linted.errors.map(({ message }) => message)).toEqual(
      onDisk.errors.map(({ message }) => message),
    );

    const description = replace("/description", "Country, as ISO 3166 has it");
    const unrelated = await run({ op: "update", attribute: "country", patch: description });
    expect(unrelated).toMatchObject({ ok: true, written: true });
    expect(unrelated.warnings.map(({ code }) => code)).toEqual(["existing_errors"]);

    const unread = {
      code: "read_failed",
      message: expect.stringContaining('Feature "broken" could not be read: '),
      feature: "broken",
      file: "features/broken.yml",
      line: 3,
      column: 1,
    };
    const listed = await run([
      { op: "list", type: "segment", references: true },
      { op: "list", type: "feature", values: true },
    ]);
    expect(listed.warnings).toEqual([
      expect.objectContaining(unread),
      expect.objectContaining({
        message: 'Feature "empty" could not be read: The file holds no value.',
      }),
    ]);
    const renamed = await run({ op: "rename", segment: "countries.nl", to: "countries.be" });
    expect(renamed.ok).toBe(true);
    expect(renamed.warnings).toContainEqual(
      expect.objectContaining({
        ...unread,
        hint: 'It may name "countries.nl", so check it by hand.',
      }),
    );
    expect(await problems({ op: "datafile" })).toEqual([
      expect.stringMatching(
        /^build_failed: .*features\/broken\.yml:3:1: .*\. Lint it to see why\.$/,
      ),
    ]);
  });

  it("takes a scenario nothing could read once it is corrected", async () => {
    const scenario =
      "description: Cart\nat: 90\ncontext:\n  userId: user-1\n\nchecks:\n  - feature: checkout\n    enabled: false\n";
    write("tests/cart.spec.yml", `${scenario}zz: 'open\n`);
    // until it can be read, it is listed as a test
    const source = { source: scenario };
    expect(await problems({ op: "replace", test: "cart", ...source })).toEqual([
      'invalid_value: This value has root "checks", so it is a scenario. Delete the test, then create it as { "scenario": "cart" }, in one request.',
    ]);
    const repair = [
      { op: "delete", test: "cart" },
      { op: "create", scenario: "cart", ...source },
    ];
    expect((await run(repair)).errors).toEqual([]);
    expect(read("tests/cart.spec.yml")).toBe(scenario);
  });

  it("answers from the project as each instruction finds it, however often it is asked", async () => {
    const evaluate = {
      op: "evaluate",
      feature: "checkout",
      context: { userId: "user-1", country: "nl" },
    };
    const response = await run([
      evaluate,
      evaluate,
      { op: "lint" },
      {
        op: "update",
        feature: "checkout",
        patch: [
          { op: "replace", path: "/rules/@first/percentage", value: 100 },
          { op: "add", path: "/rules/@first/enabled", value: "yes" },
        ],
      },
      evaluate,
      { op: "lint" },
    ]);
    const [first, second, clean, , changed, broken] = response.results as Record<string, unknown>[];
    expect(second).toEqual(first);
    expect(clean.valid).toBe(true);
    expect(changed.enabled).not.toBe(first.enabled);
    expect(broken.valid).toBe(false);
  });

  it("runs specs against the change, all of them or those of one definition", async () => {
    write(
      "tests/nl.spec.yml",
      "segment: countries.nl\nassertions:\n  - context: { country: nl }\n    expectedToMatch: true\n",
    );
    const everyone = {
      op: "add",
      path: "/rules/-",
      value: { key: "rest", conditions: "*", percentage: 100 },
    };
    const response = await run({
      dryRun: true,
      instructions: [
        { op: "test" },
        { op: "update", feature: "checkout", patch: [everyone] },
        { op: "test", feature: "checkout" },
        { op: "test", test: "checkout" },
        { op: "test", segment: "countries.nl" },
      ],
    });
    const [before, , after, byKey, segment] = response.results;
    expect(before).toEqual({ passed: true, assertions: { passed: 2, failed: 0 }, failures: [] });
    expect(after).toEqual({
      passed: false,
      assertions: { passed: 0, failed: 1 },
      failures: [
        {
          code: "assertion_failed",
          message: expect.stringContaining("is off for everyone else"),
          test: "checkout",
          path: "/assertions/0/expectedToBeEnabled",
          file: "tests/checkout.spec.yml",
          details: { context: { userId: "user-1", country: "de" }, expected: false, actual: true },
        },
      ],
    });
    expect(byKey).toEqual(after);
    expect(segment).toMatchObject({ passed: true, assertions: { passed: 1 } });
    // the change is refused for each test it fails, by the instruction whose result says why
    expect(response.errors.map(({ code, instruction }) => [code, instruction])).toEqual([
      ["tests_failed", 2],
      ["tests_failed", 3],
    ]);
  });

  it("writes only what passes the tests in its request, and reports when nothing changes", async () => {
    const rollout = (percentage: number) => ({
      op: "update",
      feature: "checkout",
      patch: [{ op: "add", path: "/rules/-", value: { key: "rest", conditions: "*", percentage } }],
    });
    const before = read("features/checkout.yml");
    const refused = await run([rollout(100), { op: "test" }]);
    expect(refused).toMatchObject({ ok: false, written: false });
    expect(read("features/checkout.yml")).toBe(before);
    expect(await run([rollout(0), { op: "test" }])).toMatchObject({ ok: true, written: true });

    write("tests/checkout.spec.yml", FILES["tests/checkout.spec.yml"].replace("false", "true"));
    const report = await run({ op: "test" });
    expect(report).toMatchObject({ ok: true, results: [{ passed: false }] });
  });

  it("finds an attribute in the contexts that set it", async () => {
    const [found] = (await run({ op: "references", attribute: "country" })).results;
    expect((found as InstructionResult<"references">).usedBy).toEqual([
      { segment: "countries.nl", path: "/conditions/0/attribute" },
      { test: "checkout", path: "/assertions/0/context/country" },
    ]);
  });

  it("says what a missing key may stand for", async () => {
    const reads = ["feature:chekout", "segment:nl", "feature:country", "feature:unlike"];
    const messages = [];
    for (const read of reads) {
      const [kind, key] = read.split(":");
      messages.push(...(await problems({ op: "read", [kind]: key })));
    }
    expect(messages).toEqual([
      'not_found: Feature "chekout" does not exist. Did you mean "checkout"?',
      'not_found: Segment "nl" does not exist. Did you mean "countries.nl"?',
      'not_found: Feature "country" does not exist. There is an attribute with this key.',
      'not_found: Feature "unlike" does not exist.',
    ]);
  });

  it("finds definitions by what they have, or do not have", async () => {
    write("attributes/plan.yml", "description: Plan\ntype: string\narchived: true\n");
    const list = async (where: object) => {
      const { results } = await run({ op: "list", type: "attribute", where });
      return (results[0] as InstructionResult<"list">).items.map((item) => item.attribute);
    };
    expect(await list({ "/archived": true })).toEqual(["plan"]);
    expect(await list({ "/archived": null })).toEqual(["country", "userId"]);
    expect(await list({ "/metadata/owner": null })).toEqual(["country", "plan", "userId"]);
  });

  it("describes with copies, which a caller may change", async () => {
    kept = new Datasource(getProjectConfig(root), root);
    const first = (await run({ op: "describe" })).results[0] as InstructionResult<"describe">;
    const before = structuredClone(first);
    first.ops.length = 0;
    first.config.tags.push("changed");
    expect((await run({ op: "describe" })).results[0]).toEqual(before);
  });

  it("describes the settings an author has to follow, without paths or code", async () => {
    write(
      "featurevisor.config.js",
      "module.exports = { tags: ['all'], environments: ['dev', 'live'], inheritEnvironments: { live: { from: 'dev' } } };\n",
    );
    const [described] = (await run({ op: "describe" })).results;
    const settings = (described as InstructionResult<"describe">).config;
    expect(settings).toMatchObject({
      environments: ["dev", "live"],
      inheritEnvironments: { live: { from: "dev" } },
      defaultBucketBy: "userId",
      conditionExpressions: false,
    });
    expect(JSON.stringify(described)).not.toContain(root);
  });
});
