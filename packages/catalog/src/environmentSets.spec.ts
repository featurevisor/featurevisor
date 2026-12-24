import {
  describeDifference,
  describePresence,
  getAbsence,
  getDefinitionIn,
  getDetailIn,
  getDifferingEnvironments,
  getEnvironmentChoices,
  getMovement,
  getSummaryVersions,
  joinWords,
} from "./environmentSets";
import type { EntityDetail, EntitySummary } from "./types";

const environments = ["dev", "staging", "production"];

describe("where a definition is", () => {
  it("joins names as a sentence does", () => {
    expect(joinWords([])).toBe("");
    expect(joinWords(["dev"])).toBe("dev");
    expect(joinWords(["dev", "staging", "qa"])).toBe("dev, staging and qa");
  });

  it("tells a definition on its way from one that is gone", () => {
    expect(getAbsence([1, 1, 0], environments, "production")).toBe("yet");
    expect(getAbsence([0, 1, 1], environments, "dev")).toBe("gone");
    expect(getAbsence([1, -1, 1], environments, "staging")).toBe("removed");
    expect(getAbsence([-1, 1, 1], environments, "dev")).toBe("removed");
    expect(getAbsence([1, 1, 0], environments, "dev")).toBeUndefined();
    expect(getAbsence(undefined, environments, "dev")).toBeUndefined();
    expect(getAbsence([1, 0], undefined, undefined)).toBeUndefined();
  });

  it("names the environments with it or without it, whichever are fewer", () => {
    expect(describePresence([1, 0, 0], environments)).toBe("only in dev");
    expect(describePresence([1, 1, 0], environments)).toBe("not in production");
    expect(describePresence([1, -1, 1], environments)).toBe("removed from staging");
    expect(describePresence([1, -1, 0], environments)).toBe("only in dev");
    expect(describePresence([1, 2, 2], environments)).toBeUndefined();
    expect(describePresence(undefined, environments)).toBeUndefined();
  });

  it("names where it was changed when that is known, and where it differs otherwise", () => {
    const describe = (versions: number[] | undefined, more: Partial<EntitySummary> = {}) =>
      describeDifference({ versions, ...more }, environments);
    expect(describe([1, 1, 2], { underway: ["dev", "staging"] })).toBe(
      "changed in dev and staging",
    );
    expect(describe([1, 1, 2], { undone: ["production"] })).toBe("changed in production");
    expect(describe([1, 2, 1], { undone: ["staging"] })).toBe("changed in staging");
    expect(describe([1, 2, 0], { underway: ["dev", "staging"] })).toBe("changed in dev");
    expect(describe([1, 2, 2], { unsure: true })).toBe("differs in dev");
    // Only its rollout is undone, which its columns show
    expect(describe([1, 2, 2], { underway: ["dev"], undone: ["production"] })).toBe(
      "changed in dev",
    );
    expect(describe([1, 0, 0], { underway: ["dev"] })).toBeUndefined();
    expect(describe(undefined)).toBeUndefined();
  });

  it("compares with the last environment that has it", () => {
    expect(getDifferingEnvironments([1, 2, 2], environments)).toEqual(["dev"]);
    expect(getDifferingEnvironments([1, 2, 0], environments)).toEqual(["dev"]);
    expect(getDifferingEnvironments([1, 1, 1], environments)).toEqual([]);
  });
});

describe("a definition as one environment has it", () => {
  const detail = {
    type: "feature",
    environments,
    sourcePath: "sets/production/a.yml",
    entity: { key: "a", description: "Old", rules: { dev: [], production: [] } },
    perEnvironment: {
      shown: "production",
      versions: [1, 2, 2],
      others: {
        dev: { entity: { key: "a", description: "New" }, sourcePath: "sets/dev/a.yml" },
        staging: { sourcePath: "sets/staging/a.yml" },
      },
    },
  } as unknown as EntityDetail;

  it("swaps the definition and its file, and keeps every environment's rules", () => {
    const inDev = getDetailIn(detail, "dev");
    expect(inDev.entity).toEqual({
      key: "a",
      description: "New",
      rules: { dev: [], production: [] },
    });
    expect(inDev.sourcePath).toBe("sets/dev/a.yml");
    expect(inDev.perEnvironment!.shown).toBe("dev");
    expect(getDefinitionIn(inDev, "production")).toEqual({ key: "a", description: "Old" });
    expect(getDefinitionIn(inDev, "staging")).toEqual({ key: "a", description: "Old" });
    expect(getEnvironmentChoices(inDev)).toEqual(environments);
  });

  it("returns to the same definition after going there and back", () => {
    const back = getDetailIn(getDetailIn(detail, "dev"), "production");
    expect(back.entity).toEqual(detail.entity);
    expect(back.sourcePath).toBe(detail.sourcePath);
    expect(getDefinitionIn(back, "dev")).toEqual({ key: "a", description: "New" });
  });

  it("changes nothing for an environment it does not know, or a project without any", () => {
    expect(getDetailIn(detail, "qa")).toBe(detail);
    expect(getDetailIn(detail, undefined)).toBe(detail);
    const plain = { ...detail, perEnvironment: undefined };
    expect(getDetailIn(plain, "dev")).toBe(plain);
    expect(getEnvironmentChoices(plain)).toEqual([]);
  });

  it("offers no choice where every environment has the same, and leaves out those without", () => {
    const same = {
      ...detail,
      perEnvironment: {
        shown: "production",
        versions: [1, 1, 1],
        others: { dev: { sourcePath: "" }, staging: { sourcePath: "" } },
      },
    } as unknown as EntityDetail;
    expect(getEnvironmentChoices(same)).toEqual([]);
    const missing = {
      ...detail,
      perEnvironment: { ...detail.perEnvironment!, versions: [1, 0, 2] },
    };
    expect(getEnvironmentChoices(missing)).toEqual(["dev", "production"]);
  });
});

describe("getMovement", () => {
  const item = (key: string, more: Partial<EntitySummary> = {}) => ({
    type: "feature" as const,
    entity: { key, href: "", ...more } as EntitySummary,
  });
  const at = (timestamp: string) => ({ lastModified: { commit: "", author: "", timestamp } });

  it("lists what is on its way, the newest change first, and what only differs", () => {
    const { underway, unsure } = getMovement([
      item("same"),
      item("changed", { underway: ["dev"], ...at("2026-12-01T00:00:00Z") }),
      item("new", { underway: ["dev"], ...at("2026-12-05T00:00:00Z") }),
      item("fixed", { versions: [1, 1, 2], undone: ["production"] }),
      item("unknown", { versions: [1, 2, 2], unsure: true }),
      { ...item("spec", { underway: ["dev"] }), type: "test" as const },
    ]);
    expect(underway.map(({ entity }) => entity.key)).toEqual(["new", "changed"]);
    expect(unsure.map(({ entity }) => entity.key)).toEqual(["unknown"]);
  });
});

describe("getSummaryVersions", () => {
  it("reads a summary as each environment has it, and keeps where it exists", () => {
    const entity = {
      key: "cart",
      href: "",
      description: "The cart",
      tags: ["web"],
      environments,
      elsewhere: [{ description: "A new cart", archived: true, environments: ["dev"] }],
    } as EntitySummary;
    const versions = getSummaryVersions(entity);
    expect(versions[0]).toBe(entity);
    expect(versions[1]).toMatchObject({
      key: "cart",
      description: "A new cart",
      archived: true,
      tags: ["web"],
      environments,
    });
    expect(getSummaryVersions(entity)).toBe(versions);
    const plain = { key: "same", href: "" } as EntitySummary;
    expect(getSummaryVersions(plain)).toEqual([plain]);
  });
});
