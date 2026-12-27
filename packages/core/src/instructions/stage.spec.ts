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
      for (const instruction of [{ op: "create", value: segment }, { op: "read" }]) {
        const [problem] = await problems({ ...instruction, segment: key });
        expect(problem).toMatch(/^invalid_key: .* Keys use up to 200 letters/);
      }
    }
    // one file on macOS and Windows, whichever system this runs on
    for (const key of ["countries.NL", "Countries.be"]) {
      expect(await problems({ op: "create", segment: key, value: segment })).toEqual([
        `already_exists: Segment "countries.nl" already exists, and "${key}" would share its file or directory on macOS and Windows, which ignore capitals. Spell it the same way, or choose another key.`,
      ]);
    }
    // a file and a directory may share a name, and new keys are listed in their place
    const { errors, results } = await run([
      { op: "create", segment: "countries.be", value: segment },
      { op: "create", segment: "countries", value: segment },
      { op: "create", segment: "countries.be.brussels", value: segment },
      { op: "list", type: "segment" },
    ]);
    expect(errors).toEqual([]);
    const { items } = results[3] as InstructionResult<"list">;
    expect(items.map((item) => item.segment)).toEqual([
      "countries",
      "countries.be",
      "countries.be.brussels",
      "countries.nl",
    ]);
  });

  it("compares the capitals of tests with those of scenarios, which share their directory", async () => {
    write("tests/flows/first.spec.yml", FILES["tests/checkout.spec.yml"]);
    const checks = [{ feature: "checkout", expectedToBeEnabled: true }];
    const value = { description: "All", assertions: [{ context: {}, at: 1, checks }] };
    for (const [key, taken] of [
      ["Checkout", "checkout"],
      ["Flows.second", "flows.first"],
    ]) {
      expect(await problems({ op: "create", scenario: key, value })).toEqual([
        expect.stringContaining(`already_exists: Test "${taken}" already exists, and "${key}"`),
      ]);
    }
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

  it("changes no definition through a link to its file, nor takes away what a link leads to", async () => {
    fs.symlinkSync("checkout.yml", at("features/linked.yml"));
    const patch = replace("/description", "Changed");
    const before = read("features/checkout.yml");
    expect(await run({ op: "update", feature: "linked", patch })).toMatchObject({
      written: false,
      errors: [
        {
          code: "linked_file",
          message:
            "features/linked.yml is a link to features/checkout.yml, so changing it would change that definition too.",
          feature: "linked",
          file: "features/linked.yml",
          instruction: 0,
        },
      ],
    });
    const away = [
      { op: "delete", test: "checkout" },
      { op: "delete", feature: "checkout" },
    ];
    expect(await problems(away)).toContain(
      "linked_file: features/linked.yml is a link to features/checkout.yml, which this request deletes.",
    );
    expect(await problems({ op: "rename", feature: "checkout", to: "purchase" })).toContain(
      "linked_file: features/linked.yml is a link to features/checkout.yml, which this request renames.",
    );
    expect(read("features/checkout.yml")).toBe(before);

    // the link itself is a definition like any other, which goes along with the one it leads to
    expect(await run({ op: "update", feature: "checkout", patch })).toMatchObject({
      errors: [],
      warnings: [
        {
          code: "linked_file",
          message: "features/linked.yml is a link to features/checkout.yml, so it changes too.",
        },
      ],
    });
    expect(read("features/linked.yml")).toContain("description: Changed");
    expect(await problems([...away, { op: "delete", feature: "linked" }])).toEqual([]);
    expect(fs.readdirSync(at("features"))).toEqual([]);
  });

  it("changes no file that is two definitions, whatever leads to it", async () => {
    const describe = (attribute: string, description: string) => ({
      op: "update",
      attribute,
      patch: [{ op: "add", path: "/description", value: description }],
    });
    write("shared.yml", "description: Shared\ntype: string\n");
    for (const name of ["one", "two"])
      fs.symlinkSync("../shared.yml", at(`attributes/${name}.yml`));
    fs.symlinkSync("two.yml", at("attributes/three.yml"));
    const isShared = (one: string, other: string) =>
      `linked_file: attributes/${one}.yml is a link to the same file as attributes/${other}.yml, so changing it would change that definition too.`;
    for (const dryRun of [true, false]) {
      const instructions = [describe("one", "First"), describe("two", "Second")];
      expect(await problems({ dryRun, instructions })).toEqual([
        isShared("one", "three"),
        isShared("two", "one"),
      ]);
    }
    expect(await problems(describe("one", "First"))).toEqual([isShared("one", "three")]);
    expect(read("shared.yml")).toContain("description: Shared");

    // a link goes without what others lead to, unless they lead to it
    expect(await problems({ op: "delete", attribute: "two" })).toEqual([
      "linked_file: attributes/three.yml is a link to attributes/two.yml, which this request deletes.",
    ]);
    const two = { op: "delete", attribute: "two" };
    expect(await problems([two, { op: "delete", attribute: "three" }])).toEqual([]);
    expect(read("attributes/one.yml")).toContain("description: Shared");
    // and one that is all there is of a file is changed where that is
    expect(await problems(describe("one", "Mine"))).toEqual([]);
    expect(read("shared.yml")).toContain("description: Mine");
    expect(fs.lstatSync(at("attributes/one.yml")).isSymbolicLink()).toBe(true);
  });

  it("changes nothing in another Set through a link", async () => {
    write("featurevisor.config.js", "module.exports = { sets: true, tags: ['all'] };\n");
    for (const key of ["country", "city"]) {
      write(`sets/dev/attributes/${key}.yml`, "description: Where\ntype: string\n");
    }
    fs.mkdirSync(at("sets/production/attributes"), { recursive: true });
    const link = "sets/production/attributes/country.yml";
    fs.symlinkSync("../../dev/attributes/country.yml", at(link));
    const patch = replace("/description", "Changed");
    const update = { op: "update", attribute: "country", patch };
    expect(await problems({ set: "production", instructions: [update] })).toEqual([
      `linked_file: ${link} is a link to sets/dev/attributes/country.yml, so changing it would change that definition too.`,
    ]);
    const remove = (attribute: string) => ({
      set: "dev",
      instructions: [{ op: "delete", attribute }],
    });
    expect(await problems(remove("country"))).toEqual([
      `linked_file: ${link} is a link to sets/dev/attributes/country.yml, which this request deletes.`,
    ]);
    expect(await problems(remove("city"))).toEqual([]);
    expect(await run({ set: "dev", instructions: [update] })).toMatchObject({
      written: true,
      warnings: [
        { message: `${link} is a link to sets/dev/attributes/country.yml, so it changes too.` },
      ],
    });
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

    // of all that a definition names, only what the request changes can have broken it
    const variables = "\nvariablesSchema:\n  plan:\n    schema: plan\n    defaultValue: free\n";
    write("features/checkout.yml", FILES["features/checkout.yml"] + variables);
    fs.rmSync(at("variables/plan.yml"));
    const broken = await run([
      { op: "update", attribute: "country", patch: replace("/description", "Where it is") },
      { op: "update", schema: "plan", patch: replace("/enum", ["pro"]) },
    ]);
    expect(broken.errors).toMatchObject([{ feature: "checkout", instruction: 1 }]);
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
    // and what an old error suggests may change with what there is
    write("features/old.yml", FILES["features/checkout.yml"].replace(/countries\.nl/g, "germany"));
    const segment = { description: "German", conditions: "*" };
    const german = await run({ op: "create", segment: "german", value: segment });
    expect(german).toMatchObject({ ok: true, warnings: [{ code: "existing_errors" }] });
    fs.rmSync(at("features/old.yml"));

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

  // root may read anything
  (process.getuid?.() === 0 ? it.skip : it)("works on beside a file it may not open", async () => {
    fs.chmodSync(at("features/checkout.yml"), 0);
    const denied = {
      code: "read_failed",
      message: expect.stringMatching(/^Feature "checkout" could not be read: .*EACCES: /),
      file: "features/checkout.yml",
    };
    const listed = await run([{ op: "describe" }, { op: "list", type: "feature", values: true }]);
    expect(listed).toMatchObject({ ok: true, warnings: [denied] });
    const description = replace("/description", "Country, as ISO 3166 has it");
    const unrelated = await run({ op: "update", attribute: "country", patch: description });
    expect(unrelated).toMatchObject({ ok: true, warnings: [{ code: "existing_errors" }] });
    // what cannot be seen cannot be shown as changed, or taken back
    for (const instruction of [
      { op: "read", feature: "checkout", source: true },
      { op: "replace", feature: "checkout", value: { description: "New" } },
      { op: "delete", feature: "checkout" },
    ]) {
      const refused = await run(instruction);
      expect(refused).toMatchObject({ ok: false, errors: [denied], warnings: [], changes: [] });
    }
  });

  it("passes over a definition that goes while the request runs, as when Git checks out another branch", async () => {
    kept = new Datasource(getProjectConfig(root), root);
    const adapter = kept.getAdapter();
    const list = adapter.listEntities.bind(adapter);
    jest.spyOn(adapter, "listEntities").mockImplementation(async (type) => {
      const keys = await list(type);
      if (type === "attribute") fs.rmSync(at("attributes/country.yml"), { force: true });
      return keys;
    });
    const { results, errors } = await run([
      { op: "list", type: "attribute" },
      { op: "references", attribute: "userId" },
    ]);
    expect(errors).toEqual([]);
    expect(results).toMatchObject([
      { items: [{ attribute: "userId" }] },
      { usedBy: [{ feature: "checkout" }, { test: "checkout" }] },
    ]);
  });

  it("gives the project a hash that changes with the settings its definitions follow", async () => {
    const hash = async () =>
      ((await run({ op: "describe" })).results[0] as InstructionResult<"describe">).hash!;
    const before = await hash();
    expect(await hash()).toBe(before);
    config = { tags: ["all", "web"] };
    expect(await hash()).not.toBe(before);
    const guarded = { ifMatch: before, instructions: [{ op: "lint" }] };
    expect(await problems(guarded)).toEqual([expect.stringMatching(/^conflict: The project /)]);
  });

  it("never loses characters of a file that is not UTF-8", async () => {
    const latin1 = Buffer.from("description: Caf\u00e9\ntype: string\n", "latin1");
    fs.writeFileSync(at("attributes/country.yml"), latin1);
    const description = replace("/type", "integer");
    for (const instruction of [
      { op: "update", attribute: "country", patch: description },
      { op: "copy", attribute: "country", to: "region" },
    ]) {
      expect(await problems(instruction)).toEqual([
        expect.stringMatching(
          /^invalid_value: .* cannot be written: the file of attribute "country" is not UTF-8/,
        ),
      ]);
    }
    expect(fs.readFileSync(at("attributes/country.yml"))).toEqual(latin1);
    const source = "description: Caf\u00e9\ntype: string\n";
    expect((await run({ op: "replace", attribute: "country", source })).written).toBe(true);
    expect(read("attributes/country.yml")).toBe(source);
  });

  it("guards a definition by the hash it was read with, under the key it is renamed to too", async () => {
    const { hash } = (await run({ op: "read", feature: "checkout" })).results[0] as {
      hash: string;
    };
    const request = (ifMatch: string) => ({
      dryRun: true,
      instructions: [
        { op: "rename", feature: "checkout", to: "till", ifMatch: hash },
        { op: "rename", feature: "till", to: "basket", ifMatch: hash },
        { op: "update", feature: "basket", ifMatch, patch: replace("/description", "Basket") },
      ],
    });
    expect((await run(request(hash))).ok).toBe(true);
    expect(await problems(request("0123456789abcdef"))).toEqual([
      expect.stringMatching(/^conflict: Feature "basket" changed since it was read/),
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
          details: {
            case: expect.stringContaining("is off for everyone else"),
            context: { userId: "user-1", country: "de" },
            expected: false,
            actual: true,
          },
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

  it("never puts a definition in the place of another, or tests one that is not there", async () => {
    for (const op of ["rename", "copy"]) {
      expect(await problems({ op, attribute: "country", to: "userId" })).toEqual([
        'already_exists: Attribute "userId" already exists.',
      ]);
    }
    expect(read("attributes/userId.yml")).toBe(FILES["attributes/userId.yml"]);
    expect(await problems({ op: "test", feature: "chekout" })).toEqual([
      expect.stringMatching(/^not_found: .*"checkout"/),
    ]);
    expect(await problems({ op: "update", feature: "checkout", patch: replace("", "x") })).toEqual([
      expect.stringMatching(/^invalid_value: A definition's value is an object/),
    ]);
  });

  it("says what is wrong with a change that leaves nothing to build or test", async () => {
    config = { conditionExpressions: true };
    const patch = replace("/rules/@first/conditions", "countries.nl and");
    const update = { op: "update", feature: "checkout", patch };
    const evaluate = { op: "evaluate", feature: "checkout", context: {} };
    for (const last of [{ op: "test" }, evaluate]) {
      const { results, changes, errors } = await run([update, last]);
      expect([results.length, changes.length]).toEqual([1, 1]);
      expect(errors).toMatchObject([
        {
          code: "expression_missing_condition",
          feature: "checkout",
          path: "/rules/@first/conditions",
          instruction: 0,
        },
      ]);
    }
  });

  it("runs one of the specs of a definition by its own key", async () => {
    const spec = FILES["tests/checkout.spec.yml"];
    write("tests/wrong.spec.yml", spec.replace("expectedToBeEnabled: false", "expected: 1"));
    const { results } = await run([
      { op: "test", feature: "checkout" },
      { op: "test", test: "checkout" },
      { op: "test", test: "wrong" },
    ]);
    expect(results).toMatchObject([
      { passed: false, assertions: { passed: 1, failed: 1 } },
      { passed: true, assertions: { passed: 1, failed: 0 }, failures: [] },
      { passed: false, failures: [{ code: "invalid_test_spec", test: "wrong" }] },
    ]);
  });

  it("previews and reads while another request writes", async () => {
    const requests = [{ op: "describe" }, { op: "delete", test: "checkout" }].map(
      (instruction) => ({
        dryRun: instruction.op === "delete",
        instructions: [instruction],
      }),
    );
    const answers = await writing.withLock(root, () => Promise.all(requests.map(run)));
    expect(answers).toMatchObject([{ ok: true }, { ok: true, changes: [{ change: "delete" }] }]);
  });

  it("says when a file was written whole, since nothing of its layout could be kept", async () => {
    config = { parser: parsers.json };
    write("attributes/plan.json", '{"description":"Plan","type":"string"}\n');
    const response = await run({
      op: "update",
      attribute: "plan",
      patch: replace("/description", "What they pay for"),
    });
    expect(response).toMatchObject({
      written: true,
      warnings: [{ code: "file_rewritten", attribute: "plan", file: "attributes/plan.json" }],
    });
    expect(read("attributes/plan.json")).toBe(
      '{\n  "description": "What they pay for",\n  "type": "string"\n}\n',
    );
  });

  it("says when a value that is shared in a file is no longer the same everywhere", async () => {
    const shared = "description: Plan\ntype: object\nproperties:\n  one: &text\n    type: string\n";
    write("attributes/plan.yml", `${shared}  two: *text\n`);
    const update = (patch: unknown[]) => run({ op: "update", attribute: "plan", patch } as never);
    expect((await update(replace("/description", "Plans"))).warnings).toEqual([]);
    expect(await update(replace("/properties/one/type", "integer"))).toMatchObject({
      written: true,
      warnings: [{ code: "alias_written_out", attribute: "plan", file: "attributes/plan.yml" }],
    });
    expect(read("attributes/plan.yml")).toContain("  two:\n    type: string\n");
  });

  it("leaves references to the request when it is told to", async () => {
    const rename = {
      op: "rename",
      segment: "countries.nl",
      to: "countries.be",
      updateReferences: false,
    };
    expect(await run(rename)).toMatchObject({ ok: false, written: false });
    expect(await problems(rename)).toContain(
      'dangling_reference: Feature "checkout" still names segment "countries.nl", which this request renames to "countries.be".',
    );
    const both = ["first", "second"].map((key) => ({
      op: "replace",
      path: `/rules/@${key}/conditions`,
      value: ["countries.be"],
    }));
    const response = await run([rename, { op: "update", feature: "checkout", patch: both }]);
    expect(response).toMatchObject({ ok: true, results: [{ updated: [] }, {}] });
  });

  it("warns of a query whose key may be a feature's or a global variable's", async () => {
    const query = "FROM features, variables WHERE key = 'checkout'";
    write("queries/either.yml", `description: Either\nquery: ${query}\n`);
    const [uses, renamed] = [
      await run({ op: "references", query: "either" }),
      await run({ op: "rename", feature: "checkout", to: "purchase" }),
    ];
    // there is no global variable of that key
    expect(uses.results).toMatchObject([{ uses: [{ feature: "checkout", path: "/query" }] }]);
    expect(renamed).toMatchObject({ ok: true, written: true });
    expect(renamed.warnings.map(({ code, message }) => `${code}: ${message}`)).toEqual([
      expect.stringMatching(/^rename_rebuckets: /),
      'dangling_reference: Query "either" still names feature "checkout", which this request renames to "purchase".',
    ]);
    expect(read("queries/either.yml")).toContain(query);
  });

  it("never loses a value that has the new name of a renamed attribute already", async () => {
    write(
      "tests/checkout.spec.yml",
      "feature: checkout\nassertions:\n  - at: 1\n    context: { country: nl, region: eu }\n    expectedToBeEnabled: true\n",
    );
    expect(await run({ op: "rename", attribute: "country", to: "region" })).toMatchObject({
      written: false,
      errors: [
        {
          code: "already_exists",
          message:
            'Test "checkout" has both "country" and "region" at /assertions/0/context, so renaming one would lose the other. Remove one of them first.',
          test: "checkout",
          path: "/assertions/0/context",
          instruction: 0,
        },
      ],
    });
  });

  it("warns of each place that may still mean the old key after a rename, and no other", async () => {
    const pattern = (kind: string, ...patterns: string[]) =>
      `description: Web\n${kind}: ${JSON.stringify(patterns)}\n`;
    write("targets/web.yml", pattern("includeFeatures", "*", "sign*", "check*", "checkout"));
    write("queries/words.yml", `description: Words\nquery: FROM features WHERE key = 'checkout'\n`);
    const assertion = (matrix: string, text: string) =>
      `  - description: ${text}\n    at: 1\n    matrix: ${matrix}\n    context: { userId: user-1 }\n    expectedToBeEnabled: false\n`;
    write(
      "tests/matrix.spec.yml",
      `feature: checkout\nassertions:\n${assertion("{ of: [checkout, signup] }", "${{ of }}")}`,
    );
    write(
      "tests/other.spec.yml",
      `feature: checkout\nassertions:\n${assertion("{ of: [checkouts] }", "checkout ${{ of }}")}`,
    );
    const response = await run({ op: "rename", feature: "checkout", to: "purchase" });
    expect(response.errors).toEqual([]);
    expect(response.warnings).toMatchObject([
      { code: "matrix_reference", test: "matrix" },
      {
        code: "pattern_reference",
        message:
          'The pattern at /includeFeatures/@check* of target "web" matches "checkout" and not "purchase", so what the target has changes. Change the pattern if that is not meant.',
        target: "web",
        path: "/includeFeatures/@check*",
      },
      { code: "rename_rebuckets", feature: "purchase" },
    ]);
  });

  it("never counts a definition as used by itself", async () => {
    write(
      "schemas/tree.yml",
      "type: object\nproperties:\n  children: { type: array, items: { schema: tree } }\n",
    );
    const { results } = await run([
      { op: "references", schema: "tree" },
      { op: "list", type: "schema", references: true },
    ]);
    const uses = [{ schema: "tree", path: "/properties/children/items/schema" }];
    expect(results).toMatchObject([{ uses, usedBy: [] }, { items: [{ uses, usedBy: [] }] }]);
  });

  it("finds a reference that the project's own format spells in another way", async () => {
    const parse = (text: string) => parsers.yml.parse(text.replace(/\$1/g, "country"));
    config = { parser: { ...parsers.yml, parse } };
    const segment = FILES["segments/countries/nl.yml"];
    write("segments/countries/nl.yml", segment.replace("attribute: country", "attribute: $1"));
    const { results } = await run({ op: "references", attribute: "country" });
    expect(results[0]).toMatchObject({
      usedBy: [{ segment: "countries.nl" }, { test: "checkout" }],
    });
  });

  it("finds an attribute in the contexts that set it", async () => {
    const [found] = (await run({ op: "references", attribute: "country" })).results;
    expect((found as InstructionResult<"references">).usedBy).toEqual([
      { segment: "countries.nl", path: "/conditions/0/attribute" },
      { test: "checkout", path: "/assertions/0/context/country" },
    ]);
  });

  it("says what a missing key may stand for", async () => {
    const reads = [
      "feature:chekout",
      "segment:nl",
      "feature:country",
      "feature:unlike",
      "test:features/checkout",
      "attribute:a/b",
    ];
    const messages = [];
    for (const read of reads) {
      const [kind, key] = read.split(":");
      messages.push(...(await problems({ op: "read", [kind]: key })));
    }
    expect(messages).toEqual([
      'not_found: Feature "chekout" does not exist. Did you mean "checkout"?',
      'not_found: Segment "nl" does not exist. Did you mean "countries.nl"?',
      'not_found: Feature "country" does not exist. There is an attribute with this key.',
      expect.stringMatching(/^not_found: Feature "unlike" does not exist\. The project has "/),
      // As its file is named, rather than its key
      expect.stringMatching(/^invalid_key: .* Did you mean "features\.checkout"\?$/),
      expect.not.stringContaining("Did you mean"),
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

  it("warns of a path that nothing has, where one almost like it is there", async () => {
    write("attributes/plan.yml", "description: Plan\ntype: string\nmetadata:\n  owner: web\n");
    const warnings = async (where: object) =>
      (await run({ op: "list", type: "attribute", where })).warnings;
    expect(await warnings({ "/metadata/ownr": "web" })).toEqual([
      {
        code: "unknown_path",
        message: '"/metadata/ownr" does not exist. Did you mean "owner"?',
        path: "/metadata/ownr",
        instruction: 0,
      },
    ]);
    // Everything matches this one, which is as wrong
    expect(await warnings({ "/metadata/ownr": null })).toHaveLength(1);
    expect(await warnings({ "/metadata/owner": "ios" })).toEqual([]);
    expect(await warnings({ "/deprecated": true })).toEqual([]);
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
