import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createFeaturevisor } from "@featurevisor/sdk";

import { getProjectConfig } from "./config";
import { Datasource } from "./datasource";
import { buildTargetDatafile } from "./builder/buildProject";
import { lintProject } from "./linter/lintProject";
import { testProject } from "./tester/testProject";
import { probeConditions } from "./evaluate/probeConditions";

/**
 * A project whose conditions read their other side through valueFrom: it lints, builds with
 * the variables those conditions read, and evaluates and tests as written.
 */
const files: Record<string, string> = {
  "featurevisor.config.js": `module.exports = ${JSON.stringify({
    tags: ["web", "config"],
    conditionExpressions: true,
  })};`,
  "attributes/userId.yml": "description: User\n\ntype: string\n",
  "attributes/country.yml": "description: Country\n\ntype: string\n",
  "attributes/billingCountry.yml": "description: Billing country\n\ntype: string\n",
  "attributes/cartTotal.yml": "description: Cart total in cents\n\ntype: integer\n",
  "attributes/seatsUsed.yml": "description: Seats in use\n\ntype: integer\n",
  "variables/freeShippingThreshold.yml": [
    "description: The cart total from which shipping is free, in cents",
    "",
    "tags:",
    "  - config",
    "",
    "type: integer",
    "",
    "defaultValue: 5000",
    "",
    "overrides:",
    "  - key: nl",
    "    conditions: country == 'nl'",
    "    value: 4000",
    "",
  ].join("\n"),
  "variables/plans.yml": [
    "description: Plans",
    "",
    "tags:",
    "  - config",
    "",
    "type: object",
    "",
    "properties:",
    "  pro:",
    "    type: object",
    "    properties:",
    "      seats:",
    "        type: integer",
    "",
    "defaultValue:",
    "  pro:",
    "    seats: 5",
    "",
  ].join("\n"),
  "segments/shipsAbroad.yml": [
    "description: Orders shipped to another country than the one billed",
    "",
    "conditions: country != billingCountry",
    "",
  ].join("\n"),
  "features/freeShippingBanner.yml": [
    "description: The banner saying an order ships for free",
    "",
    "tags:",
    "  - web",
    "",
    "bucketBy: userId",
    "",
    "rules:",
    "  - key: overThreshold",
    "    conditions: cartTotal >= variable('freeShippingThreshold')",
    "    percentage: 100",
    "",
    "  - key: seatsLeft",
    "    conditions:",
    "      - attribute: seatsUsed",
    "        operator: lessThan",
    "        valueFrom:",
    "          variable: plans",
    "          path: pro.seats",
    "    percentage: 100",
    "",
    "  - key: everyone",
    '    conditions: "*"',
    "    percentage: 0",
    "",
  ].join("\n"),
  "features/customsNotice.yml": [
    "description: A notice about customs for orders shipped abroad",
    "",
    "tags:",
    "  - web",
    "",
    "bucketBy: userId",
    "",
    "rules:",
    "  - key: abroad",
    "    conditions: shipsAbroad",
    "    percentage: 100",
    "",
    "  - key: everyone",
    '    conditions: "*"',
    "    percentage: 0",
    "",
  ].join("\n"),
  "targets/web.yml": "description: Web\n\ntag: web\n",
  "tests/freeShippingBanner.spec.yml": [
    "feature: freeShippingBanner",
    "",
    "assertions:",
    "  - description: Over the threshold",
    "    at: 50",
    "    context:",
    "      userId: user-1",
    "      cartTotal: 5000",
    "      seatsUsed: 9",
    "    expectedToBeEnabled: true",
    "",
    "  - description: Over the threshold for the Netherlands",
    "    at: 50",
    "    context:",
    "      userId: user-1",
    "      country: nl",
    "      cartTotal: 4500",
    "      seatsUsed: 9",
    "    expectedToBeEnabled: true",
    "",
    "  - description: Below it, with no seats left",
    "    at: 50",
    "    context:",
    "      userId: user-1",
    "      cartTotal: 4500",
    "      seatsUsed: 9",
    "    expectedToBeEnabled: false",
    "",
    "  - description: Seats left",
    "    at: 50",
    "    context:",
    "      userId: user-1",
    "      cartTotal: 0",
    "      seatsUsed: 4",
    "    expectedToBeEnabled: true",
    "",
  ].join("\n"),
};

describe("valueFrom in a project", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-value-from-"));
    for (const [file, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), content);
    }
    jest.spyOn(console, "log").mockImplementation(() => undefined);
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  const deps = () => {
    const projectConfig = getProjectConfig(root);
    return {
      rootDirectoryPath: root,
      projectConfig,
      datasource: new Datasource(projectConfig, root),
      options: {},
    };
  };

  const build = async () => {
    const { projectConfig, datasource } = deps();
    return buildTargetDatafile({
      projectConfig,
      datasource,
      target: { key: "web", description: "Web", tag: "web" },
      environment: false,
      existingState: await datasource.readState(false),
      revision: "1",
    });
  };

  it("lints without errors", async () => {
    const result = await lintProject(deps() as any, { json: true });
    expect(result.errors).toEqual([]);
  });

  it("brings the variables the conditions read into the datafile, with compiled paths", async () => {
    const datafile = await build();
    expect(Object.keys(datafile.variables || {}).sort()).toEqual([
      "freeShippingThreshold",
      "plans",
    ]);
    const traffic = datafile.features.freeShippingBanner.traffic;
    const conditions = traffic.map((rule) =>
      typeof rule.conditions === "string" && rule.conditions !== "*"
        ? JSON.parse(rule.conditions)
        : rule.conditions,
    );
    expect(conditions[1]).toEqual([
      {
        attribute: "seatsUsed",
        operator: "lessThan",
        valueFrom: { variable: "plans", path: ["pro", "seats"] },
      },
    ]);
  });

  it("evaluates as written", async () => {
    const f = createFeaturevisor({ datafile: await build(), logLevel: "fatal" });
    const enabled = (context: Record<string, unknown>) =>
      f.isEnabled("freeShippingBanner", { userId: "user-1", seatsUsed: 9, ...context });
    expect(enabled({ cartTotal: 5000 })).toBe(true);
    expect(enabled({ cartTotal: 4500 })).toBe(false);
    expect(enabled({ cartTotal: 4500, country: "nl" })).toBe(true);
    expect(enabled({ cartTotal: 0, seatsUsed: 4 })).toBe(true);
    const abroad = (context: Record<string, unknown>) =>
      f.isEnabled("customsNotice", { userId: "user-1", ...context });
    expect(abroad({ country: "de", billingCountry: "nl" })).toBe(true);
    expect(abroad({ country: "nl", billingCountry: "nl" })).toBe(false);
    expect(abroad({ billingCountry: "nl" })).toBe(false);
  });

  it("changes a feature's hash when a variable it reads changes", async () => {
    const before = (await build()).features.freeShippingBanner.hash;
    fs.writeFileSync(
      path.join(root, "variables/freeShippingThreshold.yml"),
      files["variables/freeShippingThreshold.yml"].replace(
        "defaultValue: 5000",
        "defaultValue: 6000",
      ),
    );
    expect((await build()).features.freeShippingBanner.hash).not.toBe(before);
  });

  it("explains what each side resolved to, and where it came from", async () => {
    const datafile = await build();
    const rule = datafile.features.freeShippingBanner.traffic[0];
    const conditions =
      typeof rule.conditions === "string" ? JSON.parse(rule.conditions) : rule.conditions;
    const leafOf = (probe: ReturnType<typeof probeConditions>) =>
      probe.expression.kind === "leaf" ? probe.expression : probe.expression.children![0];
    expect(
      leafOf(
        probeConditions(datafile, { userId: "user-1", cartTotal: 4500, country: "nl" }, conditions),
      ),
    ).toMatchObject({
      passed: true,
      attribute: "cartTotal",
      operand: 4500,
      operator: "greaterThanOrEquals",
      expected: 4000,
      expectedFrom: "variable freeShippingThreshold, override nl",
    });
    expect(
      leafOf(probeConditions(datafile, { userId: "user-1", cartTotal: 4500 }, conditions)),
    ).toMatchObject({
      passed: false,
      expected: 5000,
      expectedFrom: "variable freeShippingThreshold",
    });
    // A missing side is an answer, not an error, so the explanation stays reliable.
    const missing = probeConditions(datafile, { userId: "user-1" }, conditions);
    expect(leafOf(missing)).toMatchObject({ passed: false, operandPresent: false, reliable: true });
    expect(missing.reliable).toBe(true);
  });

  it("passes its tests", async () => {
    // testProject answers whether any test failed.
    expect(await testProject(deps() as any, {})).toBe(false);
  });
});
