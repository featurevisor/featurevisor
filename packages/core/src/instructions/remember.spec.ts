import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import type { Instruction, InstructionResult } from "@featurevisor/types";
import type { CustomParser } from "@featurevisor/parsers";

import { getProjectConfig } from "../config/projectConfig";
import { Datasource } from "../datasource";
import { lintProject } from "../linter/lintProject";
import { executeInstructions, type InstructionsDependencies } from "./execute";

jest.mock("../linter/lintProject", () => {
  const actual = jest.requireActual("../linter/lintProject");
  return { __esModule: true, ...actual, lintProject: jest.fn(actual.lintProject) };
});

/** What lint, a build or a test run found is kept for as long as it is true, and no longer */
describe("work a caller keeps between requests", () => {
  let root: string;
  let project: InstructionsDependencies;
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  const load = () => {
    const projectConfig = getProjectConfig(root);
    const datasource = new Datasource(projectConfig, root);
    return { rootDirectoryPath: root, projectConfig, datasource };
  };
  const run = async (instructions: Instruction | Instruction[], dryRun = false) => {
    const request = { dryRun, instructions: [instructions].flat() };
    const response = await executeInstructions(project, request);
    expect(response.errors).toEqual([]);
    return response;
  };
  /** How often the whole project was linted, or one definition of it, since this was last asked */
  const linted = () => {
    const { length } = (lintProject as jest.Mock).mock.calls;
    (lintProject as jest.Mock).mockClear();
    return length;
  };
  const describe = (description: string): Instruction => ({
    op: "update",
    attribute: "country",
    patch: [{ op: "add", path: "/description", value: description }],
  });
  const datafile = async () => {
    const response = await run({ op: "datafile", environment: "production" });
    return (response.results[0] as InstructionResult<"datafile">).datafile;
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-remember-"));
    write(
      "featurevisor.config.js",
      'module.exports = { environments: ["production"], tags: ["all"] };',
    );
    write("attributes/country.yml", "description: Country\ntype: string\n");
    write(
      "features/checkout.yml",
      "description: Checkout\ntags:\n  - all\n\nbucketBy: country\n\nvariations:\n  - value: control\n    weight: 50\n  - value: treatment\n    weight: 50\n\nrules:\n  production:\n    - key: everyone\n      conditions: '*'\n      percentage: 100\n",
    );
    project = load();
    linted();
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it("checks a draft once, however often it is tried, and then written", async () => {
    await run(describe("Where they are"), true);
    await run(describe("Where they are"), true);
    expect(linted()).toBe(1);
    expect((await run(describe("Where they are"))).written).toBe(true);
    await run({ op: "lint" });
    expect(linted()).toBe(0);

    await run(describe("Where they live"), true);
    expect(linted()).toBe(1);
    // the project as it is, and as the draft would make it, are both still known
    await run({ op: "lint" });
    await run(describe("Where they live"), true);
    expect(linted()).toBe(0);
  });

  it("checks again when anything it read has changed", async () => {
    const valid = async () => {
      const { results } = await run({ op: "lint" });
      return (results[0] as InstructionResult<"lint">).valid;
    };
    expect(await valid()).toBe(true);
    write("attributes/country.yml", "description: Country\ntype: strin\n");
    expect(await valid()).toBe(false);
    write("attributes/country.yml", "description: Country\ntype: string\n");
    expect(await valid()).toBe(true);
    write("features/broken.yml", "description: 'open\n");
    expect(await valid()).toBe(false);
    fs.rmSync(path.join(root, "features/broken.yml"));
    // lint reports the name of a directory, which no definition tells of
    fs.mkdirSync(path.join(root, "features/check.out"));
    expect(await valid()).toBe(false);
    fs.rmdirSync(path.join(root, "features/check.out"));
    expect(await valid()).toBe(true);
  });

  it("names the file a definition is in now, though its key and content are the same", async () => {
    write("tests/checkout.spec.yml", "feature: missing\nassertions: []\n");
    const files = async () => {
      const { results } = await run({ op: "lint" });
      return (results[0] as InstructionResult<"lint">).errors.map(({ file }) => file);
    };
    expect(new Set(await files())).toEqual(new Set(["tests/checkout.spec.yml"]));
    fs.renameSync(
      path.join(root, "tests/checkout.spec.yml"),
      path.join(root, "tests/checkout.yml"),
    );
    expect(new Set(await files())).toEqual(new Set(["tests/checkout.yml"]));
  });

  it("checks again once a deadline comes, though nothing in the project changed", async () => {
    const by = "2026-03-10T12:00:00Z";
    write(
      "attributes/country.yml",
      `description: Country\ntype: string\n\nmetadata:\n  deadlines:\n    review:\n      by: ${by}\n`,
    );
    const warnings = async (at: string) => {
      const now = jest.spyOn(Date, "now").mockReturnValue(Date.parse(at));
      try {
        return (await run({ op: "lint" })).results.flatMap((result) =>
          (result as InstructionResult<"lint">).warnings.map(({ code }) => code),
        );
      } finally {
        now.mockRestore();
      }
    };
    expect(await warnings("2026-03-01T12:00:00Z")).toEqual([]);
    expect(await warnings("2026-03-02T12:00:00Z")).toEqual([]);
    expect(linted()).toBe(1);
    expect(await warnings("2026-03-10T11:59:59Z")).toEqual(["deadline_due_today"]);
    expect(await warnings("2026-03-10T12:00:00Z")).toEqual(["deadline_overdue"]);
    expect(await warnings("2026-03-20T12:00:00Z")).toEqual(["deadline_overdue"]);
    expect(linted()).toBe(2);
  });

  it("builds again when a definition or the saved allocation changes, and gives each caller a copy", async () => {
    const first = await datafile();
    const before = structuredClone(first);
    first.features = {};
    expect(await datafile()).toEqual(before);

    // users keep the variation they were given, so a build follows what was saved
    const swapped = [
      { variation: "treatment", range: [0, 50000] },
      { variation: "control", range: [50000, 100000] },
    ];
    const [everyone] = before.features.checkout.traffic;
    expect(everyone.allocation).not.toEqual(swapped);
    const { variations } = before.features.checkout;
    const traffic = [{ key: "everyone", percentage: 100000, allocation: swapped }];
    const state = { features: { checkout: { variations, traffic } } };
    write(".featurevisor/existing-state-production.json", JSON.stringify(state));
    expect((await datafile()).features.checkout.traffic[0].allocation).toEqual(swapped);
    fs.rmSync(path.join(root, ".featurevisor"), { recursive: true });
    expect(await datafile()).toEqual(before);

    write("tests/checkout.spec.yml", "feature: checkout\nassertions: []\n");
    const built = jest.spyOn(Datasource.prototype, "readState");
    expect(await datafile()).toEqual(before);
    expect(built).not.toHaveBeenCalled();
    built.mockRestore();
  });

  it("answers the next caller the same, whatever the last one did with its answer", async () => {
    const spec = (expected: string) =>
      `feature: checkout\nassertions:\n  - description: Someone\n    environment: production\n    at: 1\n    context:\n      country: nl\n    expectedToBeEnabled: ${expected}\n`;
    write("tests/checkout.spec.yml", spec("false"));
    write("attributes/country.yml", "description: Country\ntype: strin\n");
    const answers = async () => {
      const { results } = await executeInstructions(project, [{ op: "lint" }, { op: "test" }]);
      return results;
    };
    const spoil = (value: unknown) => {
      if (typeof value !== "object" || value === null) return;
      Object.values(value).forEach(spoil);
      if (Array.isArray(value)) value.push("spoilt");
      else Object.assign(value, { spoilt: true });
    };
    const first = await answers();
    expect(first).toMatchObject([
      { valid: false },
      { passed: false, failures: [{ details: { context: { country: "nl" } } }] },
    ]);
    const before = structuredClone(first);
    spoil(first);
    expect(await answers()).toEqual(before);
  });

  it("forgets what failed", async () => {
    (lintProject as jest.Mock).mockRejectedValueOnce(new Error("Out of memory"));
    const { errors } = await executeInstructions(project, { op: "lint" });
    expect(errors).toMatchObject([{ message: "Out of memory" }]);
    await run({ op: "lint" });
    expect(linted()).toBe(2);
  });

  it("keeps nothing for a project whose parser may read more than one file", async () => {
    const { projectConfig } = project;
    const parser = { ...(projectConfig.parser as CustomParser) };
    const datasource = new Datasource({ ...projectConfig, parser }, root);
    project = { rootDirectoryPath: root, projectConfig: datasource.getConfig(), datasource };
    await run({ op: "lint" });
    await run({ op: "lint" });
    expect(linted()).toBe(2);
  });
});
