import { parseFql } from "./fql";
import { searchToFql } from "./fromSearch";

describe("searchToFql", () => {
  it("writes a list's filters and words as WHERE, keeping their case", () => {
    expect(searchToFql("feature", "tag:web owner:Growth-Team deadline:overdue checkout")).toBe(
      [
        "FROM features",
        "WHERE tags includes 'web'",
        "  and owners includes 'Growth-Team'",
        "  and deadlineStatus = 'overdue'",
        "  and (key contains 'checkout' or description contains 'checkout')",
      ].join("\n"),
    );
  });

  it("knows with, without, metadata and deadline types", () => {
    expect(
      searchToFql(
        "segment",
        "without:usage with:owner metadata:jira=FV-12 metadata:team deadline:remove",
      ),
    ).toBe(
      [
        "FROM segments",
        "WHERE usedBy = 0",
        "  and owner exists",
        "  and metadata.jira = 'FV-12'",
        "  and metadata.team exists",
        "  and deadlineType = 'remove'",
      ].join("\n"),
    );
  });

  it("reads Targets for every kind of definition FQL has", () => {
    for (const subject of ["feature", "variable", "segment", "attribute"] as const) {
      const inOne = searchToFql(subject, "target:web");
      expect(inOne).toBe(`FROM ${subject}s\nWHERE targets includes 'web'`);
      expect(parseFql(inOne, { environments: [] }).errors).toEqual([]);
      const inNone = searchToFql(subject, "without:targets");
      expect(inNone).toBe(`FROM ${subject}s\nWHERE targets empty`);
      expect(parseFql(inNone, { environments: [] }).errors).toEqual([]);
    }
  });

  it("writes true or false filters as the name alone, or with not", () => {
    const fql = searchToFql("feature", "with:tests without:drift deprecated:false archived:true");
    expect(fql).toBe(
      [
        "FROM features",
        "WHERE tested",
        "  and not differs",
        "  and not deprecated",
        "  and archived",
      ].join("\n"),
    );
    expect(parseFql(fql, { environments: [] }).errors).toEqual([]);
  });

  it("leaves what FQL has no property for as a comment, and opens a bare list as FROM", () => {
    expect(searchToFql("feature", "uses:segment:netherlands in:production")).toBe(
      [
        "# Not in FQL: uses:segment:netherlands",
        "FROM features",
        "WHERE environments includes 'production'",
      ].join("\n"),
    );
    expect(searchToFql("attribute", "")).toBe("FROM attributes");
  });

  it("keeps a list's order, with who is behind the date it goes by", () => {
    const created = searchToFql("feature", "tag:web", "created");
    expect(created).toBe(
      [
        "FROM features",
        "WHERE tags includes 'web'",
        "SELECT key, createdBy, created",
        "ORDER BY created DESC",
      ].join("\n"),
    );
    expect(parseFql(created, { environments: [] }).errors).toEqual([]);
    expect(searchToFql("segment", "", "modified")).toBe(
      "FROM segments\nSELECT key, updatedBy, updated\nORDER BY updated DESC",
    );
    expect(searchToFql("segment", "", "-name")).toBe("FROM segments\nORDER BY key DESC");
    expect(searchToFql("segment", "", "name")).toBe("FROM segments");
  });

  it("names what a list found where FQL has no property for its filter", () => {
    const fql = searchToFql("feature", "tag:web rollout:production=partial", "created", [
      "darkMode",
      "liveChat",
    ]);
    expect(fql).toBe(
      [
        "# What rollout:production=partial finds today",
        "FROM features",
        "WHERE key in ['darkMode', 'liveChat']",
        "SELECT key, createdBy, created",
        "ORDER BY created DESC",
      ].join("\n"),
    );
    expect(parseFql(fql, { environments: [] }).errors).toEqual([]);

    const keys = Array.from({ length: 12 }, (_, index) => `checkout.feature-${index}`);
    const several = searchToFql("feature", "rollout:off", "name", keys);
    expect(Math.max(...several.split("\n").map((line) => line.length))).toBeLessThan(84);
    expect(parseFql(several, { environments: [] }).errors).toEqual([]);
    for (const key of keys) expect(several).toContain(`'${key}'`);

    // More than an address should carry stays a comment
    const many = Array.from({ length: 201 }, (_, index) => `feature-${index}`);
    expect(searchToFql("feature", "rollout:off", "name", many)).toBe(
      "# Not in FQL: rollout:off\nFROM features",
    );
  });

  it("asks for what an environment is without only of what is written by environment", () => {
    const fql = searchToFql("variable", "missing:production");
    expect(fql).toBe("FROM variables\nWHERE not environments includes 'production'");
    expect(parseFql(fql, { environments: ["production"] }).errors).toEqual([]);
    expect(searchToFql("segment", "missing:production with:drift")).toBe(
      "# Not in FQL: missing:production with:drift\nFROM segments",
    );
  });
});
