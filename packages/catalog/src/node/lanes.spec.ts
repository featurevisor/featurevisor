import { getReleaseLanes, isSameEverywhere, mergeDefinition, sortSetsByFlows } from "./lanes";

const flow = (text: string) =>
  text.split(", ").map((pair) => {
    const [from, to] = pair.split(" > ");
    return { from, to };
  });

describe("getReleaseLanes", () => {
  it("follows one line of flows through every set, whatever the sets are called", () => {
    expect(
      getReleaseLanes({ promotionFlows: flow("dev > staging, staging > production") }, [
        "production",
        "dev",
        "staging",
      ]),
    ).toEqual(["dev", "staging", "production"]);
    expect(getReleaseLanes({ promotionFlows: flow("blue > green") }, ["green", "blue"])).toEqual([
      "blue",
      "green",
    ]);
  });

  it("takes flows that branch or lead back only between environments' names", () => {
    const branches = flow("dev > staging, dev > production");
    expect(getReleaseLanes({ promotionFlows: branches }, ["production", "staging", "dev"])).toEqual(
      ["dev", "staging", "production"],
    );
    const loop = flow("dev > staging, staging > production, production > staging");
    expect(getReleaseLanes({ promotionFlows: loop }, ["dev", "production", "staging"])).toEqual([
      "dev",
      "staging",
      "production",
    ]);
    expect(
      getReleaseLanes({ promotionFlows: flow("shared > web, shared > admin") }, [
        "shared",
        "web",
        "admin",
      ]),
    ).toBeUndefined();
  });

  it("goes by names where a project has no flows", () => {
    expect(getReleaseLanes({}, ["production", "staging"])).toEqual(["staging", "production"]);
    expect(getReleaseLanes({}, ["storefront", "admin"])).toBeUndefined();
    expect(getReleaseLanes({}, ["staging", "admin"])).toBeUndefined();
  });

  it("keeps sets apart when flows leave one of them out", () => {
    expect(
      getReleaseLanes({ promotionFlows: flow("blue > green") }, ["blue", "green", "admin"]),
    ).toBeUndefined();
    expect(
      getReleaseLanes({ promotionFlows: flow("dev > staging") }, ["dev", "staging", "production"]),
    ).toBeUndefined();
  });

  it("keeps sets apart when they have environments inside, and a set alone", () => {
    const promotionFlows = flow("staging > production");
    expect(
      getReleaseLanes({ environments: ["eu", "us"], promotionFlows }, ["staging", "production"]),
    ).toBeUndefined();
    expect(getReleaseLanes({}, ["production"])).toBeUndefined();
  });

  it("ignores flows of sets that are not there, and from a set to itself", () => {
    expect(getReleaseLanes({ promotionFlows: flow("a > b, b > b, b > gone") }, ["b", "a"])).toEqual(
      ["a", "b"],
    );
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
