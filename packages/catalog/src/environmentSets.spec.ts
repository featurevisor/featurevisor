import {
  describePresence,
  getAbsence,
  getDefinitionIn,
  getDetailIn,
  getDifferingEnvironments,
  getEnvironmentChoices,
  getUnderway,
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
    expect(getAbsence([1, 1, 0], environments, "dev")).toBeUndefined();
    expect(getAbsence(undefined, environments, "dev")).toBeUndefined();
    expect(getAbsence([1, 0], undefined, undefined)).toBeUndefined();
  });

  it("names the environments with it or without it, whichever are fewer", () => {
    expect(describePresence([1, 0, 0], environments)).toBe("only in dev");
    expect(describePresence([1, 1, 0], environments)).toBe("not in production");
    expect(describePresence([1, 2, 2], environments)).toBeUndefined();
    expect(describePresence(undefined, environments)).toBeUndefined();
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

describe("getUnderway", () => {
  const item = (key: string, versions?: number[], more: Partial<EntitySummary> = {}) => ({
    type: "feature" as const,
    entity: { key, href: "", versions, ...more } as EntitySummary,
  });

  it("lists what the last environment is to get, the newest change first", () => {
    const at = (timestamp: string) => ({ lastModified: { commit: "", author: "", timestamp } });
    const underway = getUnderway([
      item("same"),
      item("changed", [1, 2, 2], at("2026-12-01T00:00:00Z")),
      item("new", [1, 0, 0], at("2026-12-05T00:00:00Z")),
      item("goneFromDev", [0, 1, 1]),
      item("neverPromoted", [1, 2, 2], { promotable: false }),
      { ...item("spec", [1, 2, 2]), type: "test" as const },
    ]);
    expect(underway.map(({ entity }) => entity.key)).toEqual(["new", "changed"]);
  });
});
