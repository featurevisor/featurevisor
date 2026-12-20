import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { getProjectConfig } from "../config";
import { Datasource } from "../datasource";
import { lintProject } from "../linter/lintProject";
import { findBuiltConstructs, findEngineConstructs, isNewerThan, parseEnginesFloor } from ".";
import { ENGINE_CONSTRUCTS, NEXT_RELEASE } from "./constructs";

const example = path.resolve(__dirname, "../../../../examples/example-targets");

describe("engines: the lowest release a target supports", () => {
  it("reads lower bounds written as Node writes them", () => {
    expect(parseEnginesFloor(">=4.16", "4.16.0")).toEqual({ floor: "4.16" });
    expect(parseEnginesFloor(">= 4.2", "4.16.0")).toEqual({ floor: "4.2" });
    expect(parseEnginesFloor("^4.2", "4.16.0")).toEqual({ floor: "4.2" });
    expect(parseEnginesFloor("4.2.1", "4.16.0")).toEqual({ floor: "4.2.1" });
    expect(parseEnginesFloor(">=v4.3.0", "4.16.0")).toEqual({ floor: "4.3.0" });
    // Without a known CLI release, any floor from 4.0 is accepted.
    expect(parseEnginesFloor(">=4.99", "unknown")).toEqual({ floor: "4.99" });
    // A major alone is its first release, and a prerelease CLI counts as its release.
    expect(parseEnginesFloor(">=4", "4.16.0")).toEqual({ floor: "4.0" });
    expect(parseEnginesFloor(">=4.16", "4.16.0-beta.1")).toEqual({ floor: "4.16" });
  });

  it("says what to write for an exclusive bound and a prerelease", () => {
    expect(parseEnginesFloor(">4.15", "4.16.0")).toEqual({
      error: expect.stringContaining("names a release with >="),
    });
    expect(parseEnginesFloor(">=4.16.0-beta.1", "4.16.0")).toEqual({
      error: expect.stringContaining("not a prerelease"),
    });
  });

  it("refuses upper bounds, other ranges, v3 and releases newer than the CLI", () => {
    for (const range of ["<4.20", "4.15 - 4.18", "~4.15", ">=4.15 <5", "*", "latest", ""])
      expect(parseEnginesFloor(range, "4.16.0")).toEqual({
        error: expect.stringContaining("Upper bounds and other ranges are not supported"),
      });
    expect(parseEnginesFloor(">=3.8", "4.16.0")).toEqual({
      error: expect.stringContaining("starts at 4.0"),
    });
    expect(parseEnginesFloor(">=41.6", "4.16.0")).toEqual({
      error: "engines.featurevisor names 41.6, newer than this Featurevisor CLI (4.16.0).",
    });
  });

  it("compares releases, with unreleased constructs newer than every release", () => {
    expect(isNewerThan("next", "4.99")).toBe(true);
    expect(isNewerThan("4.16", "4.15")).toBe(true);
    expect(isNewerThan("4.16", "4.15.9")).toBe(true);
    expect(isNewerThan("4.16", "4.16")).toBe(false);
    expect(isNewerThan("4.16", "4.16.1")).toBe(false);
    expect(isNewerThan("4.16", "5.0")).toBe(false);
  });

  it("finds valueFrom reads that have a release, on either left side, with their paths", () => {
    const feature = {
      conditions: [
        // An input beside an attribute is new, and two inputs are as old as schemas.
        { attribute: "a", operator: "equals", valueFrom: { input: "b" } },
        { input: "a", operator: "equals", valueFrom: { input: "b" } },
      ],
      rules: {
        production: [
          {
            key: "threshold",
            conditions: {
              not: [
                {
                  attribute: "cartTotal",
                  operator: "lessThan",
                  valueFrom: { variable: "freeShippingThreshold" },
                },
              ],
            },
          },
        ],
      },
      force: [
        {
          conditions: [
            { variable: "maxSeats", operator: "greaterThan", valueFrom: { attribute: "seats" } },
          ],
        },
      ],
    };
    expect(findEngineConstructs("feature", feature)).toEqual([
      { path: ["conditions", 0, "valueFrom"], construct: "valueFrom.input" },
      {
        path: ["rules", "production", 0, "conditions", "not", 0, "valueFrom"],
        construct: "valueFrom.variable",
      },
      { path: ["force", 0, "conditions", 0, "valueFrom"], construct: "valueFrom.attribute" },
    ]);
  });
});

describe("constructs of schemas and dates", () => {
  const found = (definition: unknown) =>
    findEngineConstructs("schema", definition).map(({ construct, path }) => [
      construct,
      path.join("."),
    ]);

  it("finds each keyword, format and param where a file writes it, in nodes and mutations", () => {
    expect(
      found({
        type: "object",
        properties: {
          email: { type: "string" },
          at: { type: "string", format: "date-time" },
          on: { type: "string", format: "date" },
          rooms: { type: "array", items: { type: "integer", multipleOf: 5 } },
        },
        dependentRequired: { email: ["rooms"] },
        mutations: {
          production: [
            {
              key: "strict",
              conditions: "*",
              mutate: {
                "properties.at.format": "date",
                "properties.rooms.items.exclusiveMinimum": 0,
                "properties.day": { type: "string", format: "date" },
                "properties.rooms.items.minimum": 1,
              },
              mutations: [
                {
                  key: "inner",
                  conditions: "*",
                  mutate: { "dependentRequired.email:append": "at" },
                },
              ],
            },
          ],
        },
        issues: [
          {
            key: "group",
            conditions: "*",
            issues: [{ key: "one", conditions: "*", params: { class: "a" }, message: "One" }],
          },
        ],
      }),
    ).toEqual([
      ["schema.dependentRequired", "dependentRequired"],
      ["schema.format.date", "properties.on.format"],
      ["schema.multipleOf", "properties.rooms.items.multipleOf"],
      ["schema.format.date", "mutations.production.0.mutate.properties.at.format"],
      [
        "schema.exclusiveBounds",
        "mutations.production.0.mutate.properties.rooms.items.exclusiveMinimum",
      ],
      ["schema.format.date", "mutations.production.0.mutate.properties.day.format"],
      [
        "schema.dependentRequired",
        "mutations.production.0.mutations.0.mutate.dependentRequired.email:append",
      ],
      ["schema.issueParams", "issues.0.issues.0.params"],
    ]);
  });

  it("finds the same in what a datafile carries", () => {
    const built = {
      type: "object",
      hash: "a",
      properties: { day: { type: "string", format: "date" } },
      mutations: [
        {
          key: "strict",
          conditions: '[{"attribute":"day","operator":"after","value":"2026-12-24"}]',
          operations: [{ op: "set", path: ["properties", "rooms", "multipleOf"], value: 5 }],
        },
      ],
      issues: [{ key: "one", conditions: "*", params: { class: "a" }, message: "One" }],
    };
    expect([...findBuiltConstructs(built, "schema")].sort()).toEqual([
      "condition.date",
      "schema.format.date",
      "schema.issueParams",
      "schema.multipleOf",
    ]);
    // A feature's variable named like a keyword is no construct.
    expect([...findBuiltConstructs({ variables: { multipleOf: 5 } }, "feature")]).toEqual([]);
  });

  it("finds a date alone in before and after only", () => {
    const leaf = (operator: string, value: unknown) => ({
      conditions: [{ attribute: "day", operator, value }],
    });
    expect(findEngineConstructs("segment", leaf("before", "2026-12-24"))).toEqual([
      { construct: "condition.date", path: ["conditions", 0, "value"] },
    ]);
    expect(findEngineConstructs("segment", leaf("before", "2026-12-24T00:00:00Z"))).toEqual([]);
    expect(findEngineConstructs("segment", leaf("equals", "2026-12-24"))).toEqual([]);
  });
});

describe("engines on targets in lint", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-engines-"));
    fs.cpSync(example, root, {
      recursive: true,
      filter: (source) =>
        !/node_modules|datafiles|\.featurevisor/.test(path.relative(example, source)),
    });
    jest.spyOn(console, "log").mockImplementation(() => undefined);
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  const write = (file: string, content: string) => fs.writeFileSync(path.join(root, file), content);
  const lint = () => {
    const projectConfig = getProjectConfig(root);
    return lintProject(
      {
        rootDirectoryPath: root,
        projectConfig,
        datasource: new Datasource(projectConfig, root),
        options: {},
      } as any,
      { json: true },
    );
  };
  const targetErrors = async () =>
    (await lint()).errors
      .filter((error) => error.entityType === "target")
      .map((error) => [error.key, error.message]);

  it("accepts a lower bound up to the running CLI", async () => {
    write(
      "targets/android.yml",
      'description: Android\n\ntag: android\n\nengines:\n  featurevisor: ">=4.0"\n',
    );
    expect(await targetErrors()).toEqual([]);
  });

  it("refuses a construct newer than the floor in what a target delivers, naming it", async () => {
    // Unreleased constructs are newer than every floor, so any engines refuses them.
    write(
      "features/adminDashboard.yml",
      [
        "description: Admin dashboard features",
        "",
        "tags:",
        "  - all",
        "  - web",
        "",
        "bucketBy: userId",
        "",
        "rules:",
        "  staging:",
        "    - key: everyone",
        '      conditions: "*"',
        "      percentage: 100",
        "",
        "  production:",
        "    - key: own",
        "      conditions:",
        "        - attribute: userId",
        "          operator: equals",
        "          valueFrom:",
        "            attribute: deviceId",
        "      percentage: 100",
        "",
      ].join("\n"),
    );
    write(
      "targets/browsers.yml",
      'description: Browsers\n\ntag: web\n\nengines:\n  featurevisor: ">=4.0"\n',
    );
    const errors = (await lint()).errors.filter((error) => error.code === "engines_unsupported");
    // Releasing stamps the construct's `since`, so the wording follows the table, not a release.
    const since: string = ENGINE_CONSTRUCTS["valueFrom.attribute"].since;
    const needs =
      since === NEXT_RELEASE
        ? "needs the next Featurevisor release"
        : `needs Featurevisor ${since}`;
    expect(errors.map((error) => [error.entityType, error.key, error.message])).toEqual([
      [
        "feature",
        "adminDashboard",
        `\`valueFrom\` reading an attribute ${needs}, and target "browsers" supports 4.0 and later (engines.featurevisor). Keep it out of what that target delivers, or raise engines.featurevisor once the applications' SDKs support it.`,
      ],
    ]);
    // A target whose context supplies both sides folds the comparison away, so it needs nothing.
    write(
      "targets/browsers.yml",
      'description: Browsers\n\ntag: web\n\ncontext:\n  userId: user-1\n  deviceId: user-1\n\nengines:\n  featurevisor: ">=4.0"\n',
    );
    const folded = await lint();
    expect(folded.errors).toEqual([]);
    // Without engines, a target delivers it.
    write("targets/browsers.yml", "description: Browsers\n\ntag: web\n");
    expect((await lint()).errors.filter((error) => error.code === "engines_unsupported")).toEqual(
      [],
    );
  });

  it("refuses ranges it cannot honour, unknown keys and schema 2 targets", async () => {
    write(
      "targets/android.yml",
      'description: Android\n\ntag: android\n\nengines:\n  featurevisor: "<4.20"\n',
    );
    write("targets/ios.yml", 'description: iOS\n\ntag: ios\n\nengines:\n  node: ">=20"\n');
    write(
      "targets/chrome.yml",
      'description: Chrome\n\ntag: web\n\nschemaVersion: "2"\n\nengines:\n  featurevisor: ">=4.0"\n',
    );
    const errors = await targetErrors();
    expect(errors).toEqual(
      expect.arrayContaining([
        ["android", expect.stringContaining("Upper bounds and other ranges are not supported")],
        ["ios", expect.stringMatching(/node/)],
        ["chrome", expect.stringContaining('schemaVersion "2" takes no engines')],
      ]),
    );
  });
});
