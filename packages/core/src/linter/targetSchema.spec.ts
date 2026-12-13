import type { ProjectConfig } from "../config";
import { getTargetZodSchema } from "./targetSchema";

function minimalProjectConfig(overrides: Partial<ProjectConfig> = {}): ProjectConfig {
  return {
    featuresDirectoryPath: "",
    segmentsDirectoryPath: "",
    attributesDirectoryPath: "",
    schemasDirectoryPath: "",
    targetsDirectoryPath: "",
    variablesDirectoryPath: "",
    testsDirectoryPath: "",
    queriesDirectoryPath: "",
    stateDirectoryPath: "",
    datafilesDirectoryPath: "",
    datafileNamePattern: "",
    revisionFileName: "",
    catalogDirectoryPath: "",
    setsDirectoryPath: "",
    environments: ["staging", "production"],
    sets: false,
    namespaceCharacter: ".",
    tags: ["all", "web", "mobile"],
    adapter: {},
    plugins: [],
    defaultBucketBy: "userId",
    parser: "yml",
    prettyState: true,
    prettyDatafile: false,
    stringify: true,
    ...overrides,
  };
}

function parseTarget(input: unknown) {
  return getTargetZodSchema(minimalProjectConfig()).safeParse(input);
}

describe("targetSchema.ts :: getTargetZodSchema", () => {
  it("accepts a valid target", () => {
    const result = parseTarget({
      description: "Web target",
      tags: { and: ["all", "web"] },
      context: { device: "desktop" },
      promotable: true,
    });

    expect(result.success).toBe(true);
  });

  it("accepts a single tag", () => {
    const result = parseTarget({
      description: "Web target",
      tag: "web",
    });

    expect(result.success).toBe(true);
  });

  it("accepts feature and variable patterns with the direct wildcard", () => {
    expect(
      parseTarget({
        description: "Selected features",
        includeFeatures: ["checkout*", "account.profile"],
        excludeFeatures: ["checkout.internal*"],
      }).success,
    ).toBe(true);

    expect(
      parseTarget({
        description: "All entities",
        includeFeatures: "*",
        includeVariables: ["checkout*", "support.email"],
        excludeVariables: "*",
      }).success,
    ).toBe(true);
  });

  it("rejects non-wildcard scalar feature selectors and empty pattern arrays", () => {
    expect(
      parseTarget({ description: "Scalar feature", includeFeatures: "checkout" }).success,
    ).toBe(false);
    expect(parseTarget({ description: "Empty include", includeFeatures: [] }).success).toBe(false);
    expect(parseTarget({ description: "Empty exclude", excludeFeatures: [] }).success).toBe(false);
    expect(parseTarget({ description: "Empty variables", includeVariables: [] }).success).toBe(
      false,
    );
    expect(parseTarget({ description: "Empty variables", excludeVariables: [] }).success).toBe(
      false,
    );
  });

  it("rejects empty tag selectors", () => {
    expect(parseTarget({ description: "Empty tags", tags: [] }).success).toBe(false);
    expect(parseTarget({ description: "Empty or", tags: { or: [] } }).success).toBe(false);
    expect(parseTarget({ description: "Empty and", tags: { and: [] } }).success).toBe(false);
  });

  it("rejects malformed feature glob patterns", () => {
    expect(parseTarget({ description: "Empty pattern", includeFeatures: [""] }).success).toBe(
      false,
    );
    expect(parseTarget({ description: "Spaces", includeFeatures: [" checkout*"] }).success).toBe(
      false,
    );
    expect(
      parseTarget({ description: "Double wildcard", includeFeatures: ["checkout**"] }).success,
    ).toBe(false);
    expect(
      parseTarget({ description: "Variable spaces", includeVariables: [" checkout*"] }).success,
    ).toBe(false);
  });

  it("rejects unknown single tag", () => {
    const result = parseTarget({ description: "Unknown tag", tag: "unknown" });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.message).join(" ")).toContain(
        'Unknown tag "unknown"',
      );
    }
  });

  it("rejects tag and tags together", () => {
    const result = parseTarget({
      description: "Too many tag selectors",
      tag: "web",
      tags: ["mobile"],
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.message).join(" ")).toContain(
        'Only one of "tag" or "tags" can be defined',
      );
    }
  });

  it("requires description", () => {
    const result = parseTarget({ tags: ["all"] });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.message).join(" ")).toContain("Required");
    }
  });

  it("rejects unknown tags", () => {
    const result = parseTarget({ description: "Unknown tag", tags: ["unknown"] });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.message).join(" ")).toContain(
        'Unknown tag "unknown"',
      );
    }
  });

  it("rejects invalid tag shapes", () => {
    const result = parseTarget({ description: "Invalid tags", tags: { xor: ["web"] } });

    expect(result.success).toBe(false);
  });

  it("rejects non-boolean promotable", () => {
    const result = parseTarget({ description: "Bad promotable", promotable: "no" });

    expect(result.success).toBe(false);
  });
});
