import type { CatalogEntityType, EntityPromotion } from "../types";
import {
  getReleaseLanes,
  isSameEverywhere,
  mergeDefinition,
  readPromotions,
  sortSetsByFlows,
} from "./lanes";

const flow = (text: string) =>
  text.split(", ").map((pair) => {
    const [from, to] = pair.split(" > ");
    return { from, to };
  });

describe("getReleaseLanes", () => {
  const lanesOf = (sets: string[], flows?: string) =>
    getReleaseLanes(
      { catalogSetsAsEnvironments: true, promotionFlows: flows ? flow(flows) : undefined },
      sets,
    );

  it("keeps every project's sets apart unless it asks for environments", () => {
    const promotionFlows = flow("dev > staging, staging > production");
    const sets = ["dev", "production", "staging"];
    expect(getReleaseLanes({ promotionFlows }, sets)).toBeUndefined();
    expect(getReleaseLanes({}, sets)).toBeUndefined();
    expect(
      getReleaseLanes({ catalogSetsAsEnvironments: false, promotionFlows }, sets),
    ).toBeUndefined();
  });

  it("follows the flows, whatever the sets are called", () => {
    expect(
      lanesOf(["production", "dev", "staging"], "dev > staging, staging > production"),
    ).toEqual(["dev", "staging", "production"]);
    expect(lanesOf(["green", "blue"], "blue > green")).toEqual(["blue", "green"]);
    // Names never overrule them
    expect(lanesOf(["prod-canary", "stable"], "prod-canary > stable")).toEqual([
      "prod-canary",
      "stable",
    ]);
  });

  it("goes by names where flows branch, lead back or leave a set out", () => {
    const sets = ["production", "staging", "dev"];
    const expected = ["dev", "staging", "production"];
    expect(lanesOf(sets, "dev > staging, dev > production")).toEqual(expected);
    expect(lanesOf(sets, "dev > staging, staging > production, production > staging")).toEqual(
      expected,
    );
    expect(lanesOf(sets, "dev > staging")).toEqual(expected);
    expect(lanesOf(["web", "admin", "shared"], "shared > web, shared > admin")).toEqual([
      "shared",
      "admin",
      "web",
    ]);
  });

  it("goes by names alone in a project without flows, and takes a set alone", () => {
    expect(lanesOf(["production", "staging", "qa"])).toEqual(["qa", "staging", "production"]);
    expect(lanesOf(["production"])).toEqual(["production"]);
    expect(lanesOf([])).toBeUndefined();
  });

  it("ignores flows of sets that are not there, and from a set to itself", () => {
    expect(lanesOf(["b", "a"], "a > b, b > b, b > gone")).toEqual(["a", "b"]);
  });
});

describe("readPromotions", () => {
  const environments = ["dev", "staging", "production"];
  const read = (
    versions: number[],
    promotions?: EntityPromotion[],
    type: CatalogEntityType = "feature",
  ) => JSON.parse(JSON.stringify(readPromotions(type, { environments, versions }, promotions)));
  const change = (undoes?: boolean, path = ["description"]) => ({ path, undoes });
  const promote = (from: string, to: string, ...changes: EntityPromotion["changes"]) => ({
    from,
    to,
    changes,
  });

  it("follows a change to the environment it has come to", () => {
    expect(read([1, 1, 2], [promote("staging", "production", change(false))])).toEqual({
      versions: [1, 1, 2],
      underway: ["dev", "staging"],
    });
    expect(read([1, 2, 2], [promote("dev", "staging", change(false))])).toEqual({
      versions: [1, 2, 2],
      underway: ["dev"],
    });
    expect(read([1, 0, 0], [promote("dev", "staging", change(false, []))])).toEqual({
      versions: [1, 0, 0],
      underway: ["dev"],
    });
  });

  it("has it wherever it has come to, also where flows lead past an environment", () => {
    expect(
      read([1, 1, 2], [promote("dev", "staging"), promote("dev", "production", change(false))])
        .underway,
    ).toEqual(["dev", "staging"]);
  });

  it("takes a hotfix in production for its own change, and nothing as on its way", () => {
    expect(read([1, 1, 2], [promote("staging", "production", change(true))])).toEqual({
      versions: [1, 1, 2],
      undone: ["production"],
    });
  });

  it("reports both where an environment changed one thing and waits for another", () => {
    expect(
      read(
        [1, 2, 3],
        [
          promote("dev", "staging", change(true)),
          promote("staging", "production", change(false), change(true, ["tags"])),
        ],
      ),
    ).toEqual({ versions: [1, 2, 3], underway: ["staging"], undone: ["staging", "production"] });
  });

  it("counts a rollout as undone, but never as on its way", () => {
    const rollout = ["rules", "everyone", "percentage"];
    expect(read([1, 1, 1], [promote("dev", "staging", change(true, rollout))])).toEqual({
      versions: [1, 1, 1],
      undone: ["staging"],
    });
    expect(read([1, 2, 2], [promote("dev", "staging", change(false, rollout))])).toEqual({
      versions: [1, 2, 2],
    });
    // Rules mean nothing in a definition that has none by environment
    expect(
      read([1, 2, 2], [promote("dev", "staging", change(false, ["rules"]))], "attribute").underway,
    ).toEqual(["dev"]);
  });

  it("tells one taken out from one that never was there", () => {
    expect(read([1, 0, 1], [promote("dev", "staging", change(true, []))])).toEqual({
      versions: [1, -1, 1],
      undone: ["staging"],
    });
  });

  it("only knows that it differs without a preview, or without enough history", () => {
    expect(read([1, 2, 2])).toEqual({ versions: [1, 2, 2], unsure: true });
    expect(read([1, 1, 1])).toEqual({ versions: [1, 1, 1] });
    expect(read([1, 2, 2], [promote("dev", "staging", change())])).toEqual({
      versions: [1, 2, 2],
      unsure: true,
    });
    // What no promotion carries, as it is not promotable, stays where it is on purpose
    expect(read([1, 2, 2], [])).toEqual({ versions: [1, 2, 2] });
  });
});

describe("sortSetsByFlows", () => {
  it("orders sets kept apart by their flows, and leaves the rest to their names", () => {
    expect(
      sortSetsByFlows({ promotionFlows: flow("shared > web, shared > admin") }, [
        "admin",
        "shared",
        "web",
      ]),
    ).toEqual(["shared", "admin", "web"]);
    expect(sortSetsByFlows({}, ["b", "a"])).toBeUndefined();
  });
});

describe("mergeDefinition", () => {
  const lanes = ["dev", "staging", "production"];

  it("takes rules from every environment and the rest from the last one", () => {
    const { definition, versions } = mergeDefinition<any>("feature", lanes, [
      { key: "a", description: "New", rules: [{ key: "dev" }] },
      { description: "Old", key: "a", rules: [{ key: "staging" }], force: [{ enabled: true }] },
      { key: "a", description: "Old", rules: [{ key: "production" }] },
    ]);
    expect(definition).toEqual({
      key: "a",
      description: "Old",
      rules: {
        dev: [{ key: "dev" }],
        staging: [{ key: "staging" }],
        production: [{ key: "production" }],
      },
      force: { staging: [{ enabled: true }] },
    });
    // The order properties are written in is no difference, and neither are rules
    expect(versions.versions).toEqual([1, 2, 2]);
    expect(versions.shown).toBe("production");
    expect(versions.definitions.dev).toEqual({ key: "a", description: "New" });
  });

  it("shows the last environment that has it, and marks those without", () => {
    const { definition, versions } = mergeDefinition<any>("segment", lanes, [
      { key: "a", conditions: "*" },
      undefined,
      undefined,
    ]);
    expect(definition).toEqual({ key: "a", conditions: "*" });
    expect(versions).toMatchObject({ shown: "dev", versions: [1, 0, 0] });
    expect(isSameEverywhere(versions.versions)).toBe(false);
    expect(isSameEverywhere([1, 1, 1])).toBe(true);
  });

  it("leaves rules of its own to a type that has none by environment", () => {
    const { definition, versions } = mergeDefinition<any>("attribute", lanes, [
      { key: "a", rules: 1 },
      { key: "a", rules: 1 },
      { key: "a", rules: 2 },
    ]);
    expect(definition).toEqual({ key: "a", rules: 2 });
    expect(versions.versions).toEqual([1, 1, 2]);
  });
});
