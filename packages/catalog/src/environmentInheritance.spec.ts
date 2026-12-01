import {
  getEmbeddedByEnvironment,
  getInheritedEnvironments,
  getInheritedFrom,
  groupEmbeddedByKey,
  withInherited,
  withInheritedEntries,
} from "./environmentInheritance";

const inherit = { dev: { from: "staging" } };

describe("Catalog environment inheritance", () => {
  it("names where a list comes from, only when it is inherited", () => {
    expect(getInheritedFrom({ staging: [] }, "dev", inherit)).toBe("staging");
    expect(getInheritedFrom({ dev: [], staging: [] }, "dev", inherit)).toBeUndefined();
    expect(getInheritedFrom({ production: [] }, "dev", inherit)).toBeUndefined();
    expect(getInheritedFrom({ staging: [] }, "staging", inherit)).toBeUndefined();
    expect(getInheritedFrom({ staging: [] }, "dev", undefined)).toBeUndefined();
    expect(getInheritedFrom([{ key: "flat" }], "dev", inherit)).toBeUndefined();
    expect(getInheritedFrom(undefined, undefined, inherit)).toBeUndefined();
  });

  it("fills in what an environment inherits, and leaves the rest as written", () => {
    const rules = { staging: [{ key: "everyone" }] };
    expect(withInherited(rules, inherit)).toEqual({ staging: rules.staging, dev: rules.staging });
    expect(rules).toEqual({ staging: [{ key: "everyone" }] });

    const own = { dev: [], staging: rules.staging };
    expect(withInherited(own, inherit)).toEqual(own);

    const flat = [{ key: "everyone" }];
    expect(withInherited(flat, inherit)).toBe(flat);
    expect(withInherited(rules, undefined)).toBe(rules);
    expect(withInherited(undefined, inherit)).toBeUndefined();
  });

  it("resolves each key of a definition on its own", () => {
    const entity = {
      description: "Checkout",
      rules: { dev: [], staging: ["rule"] },
      force: { staging: ["force"] },
      expose: { staging: false },
    };
    expect(withInheritedEntries(entity, inherit)).toEqual({
      description: "Checkout",
      rules: { dev: [], staging: ["rule"] },
      force: { dev: ["force"], staging: ["force"] },
      expose: { dev: false, staging: false },
    });
    expect(withInheritedEntries(entity, undefined)).toBe(entity);
    expect(withInheritedEntries({ description: "None" }, inherit)).toEqual({
      description: "None",
    });
  });

  it("lists the environments whose rules or overrides are inherited", () => {
    expect(getInheritedEnvironments({ rules: { staging: [] } }, inherit)).toEqual(["dev"]);
    expect(getInheritedEnvironments({ overrides: { staging: [] } }, inherit)).toEqual(["dev"]);
    expect(getInheritedEnvironments({ rules: { dev: [], staging: [] } }, inherit)).toBeUndefined();
    expect(getInheritedEnvironments({}, inherit)).toBeUndefined();
    expect(getInheritedEnvironments({ rules: { staging: [] } }, undefined)).toBeUndefined();
  });
});

describe("embed by environment", () => {
  test("each environment takes its own entry, or the one it inherits", () => {
    const entries = getEmbeddedByEnvironment(
      { staging: "signUp.v2", production: "signUp.v1" },
      ["dev", "staging", "production", "qa"],
      { dev: { from: "staging" } },
    );
    expect(entries).toEqual([
      { environment: "dev", key: "signUp.v2", inheritedFrom: "staging" },
      { environment: "staging", key: "signUp.v2" },
      { environment: "production", key: "signUp.v1" },
      { environment: "qa" },
    ]);
    expect(groupEmbeddedByKey(entries)).toEqual([
      { key: "signUp.v2", environments: ["dev", "staging"] },
      { key: "signUp.v1", environments: ["production"] },
    ]);
    expect(getEmbeddedByEnvironment("signUp.v1", ["dev"], undefined)).toEqual([]);
  });
});
