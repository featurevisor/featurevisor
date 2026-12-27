import { HOUSE_STYLE } from "../../../core/src/formatter/style";
import type { Definition } from "./client";
import { followGrammar } from "./grammar";
import { createProject } from "./sourceProject.fixture";
import type { Path } from "./values";

const keysAt = (kind: Definition["kind"], path: Path = [], value: unknown = {}) =>
  Object.keys(followGrammar(createProject(kind).grammar, value, path)?.keys?.() || {});

const RULES = {
  variations: [{ value: "control" }],
  variablesSchema: { title: { type: "string" } },
};

const CONSTRAINTS = ["exclusiveMinimum", "exclusiveMaximum", "multipleOf", "dependentRequired"];
/** What only the rules of a schema file have */
const OF_FILES = ["excluded", "blank", "trim"];

describe("what each file may say", () => {
  const order = HOUSE_STYLE.keyOrder;

  /** The keys fmt puts in order beside those offered, and which of them lint would refuse there */
  const kinds: Array<[string, readonly string[], string[], refused?: string[]]> = [
    ["feature", order.feature, keysAt("feature", [], RULES)],
    ["rule", order.rule, keysAt("feature", ["rules", "production", 0], RULES)],
    ["force", order.force, keysAt("feature", ["force", "production", 0], RULES)],
    ["variation", order.variation, keysAt("feature", ["variations", 0], RULES)],
    [
      "variable of a feature",
      order.variableSchema,
      keysAt("feature", ["variablesSchema", "a"]),
      [...CONSTRAINTS, ...OF_FILES],
    ],
    [
      "override in a feature",
      order.featureVariableOverride,
      keysAt("feature", ["rules", "staging", 0, "variableOverrides", "title", 0], RULES),
    ],
    ["variable", order.variable, keysAt("variable"), OF_FILES],
    ["override", order.variableOverride, keysAt("variable", ["overrides", "staging", 0])],
    ["segment", order.segment, keysAt("segment"), ["deprecated"]],
    [
      "attribute",
      order.attribute,
      keysAt("attribute"),
      ["deprecated", "schema", ...CONSTRAINTS, ...OF_FILES],
    ],
    ["schema", order.schema, keysAt("schema"), ["archived", "deprecated"]],
    [
      "schema within",
      order.schemaNode,
      keysAt("schema", ["properties", "a"]),
      ["archived", "deprecated", "promotable"],
    ],
    ["mutation", order.schemaMutation, keysAt("schema", ["mutations", "staging", 0])],
    ["issue", order.schemaIssue, keysAt("schema", ["issues", "staging", 0])],
    ["target", order.target, keysAt("target")],
  ];
  it.each(kinds)("is offered as fmt orders it: %s", (_, all, keys, refused = []) => {
    expect(keys).toEqual(all.filter((key) => !refused.includes(key)));
  });

  it("goes by what is said already", () => {
    expect(keysAt("attribute", [], { type: "string" })).toContain("pattern");
    expect(keysAt("attribute", [], { type: "string" })).not.toContain("minimum");
    expect(keysAt("variable", [], { compose: {} })).not.toContain("defaultValue");
    expect(keysAt("feature", ["rules", "production", 0])).not.toContain("variation");
    expect(keysAt("target", [], { tag: "web" })).not.toContain("tags");
    expect(keysAt("target", [], { tags: ["web"] })).not.toContain("tag");
    expect(keysAt("test")).toEqual(["feature", "variable", "segment", "schema", "promotable"]);
    expect(keysAt("test", [], { feature: "checkout" })).toEqual([
      "feature",
      "promotable",
      "assertions",
    ]);
  });

  it("follows the project", () => {
    const { grammar } = createProject("feature", { environments: false });
    expect(followGrammar(grammar, {}, ["rules"])?.items).toBeDefined();
    const { conditionExpressions } = { conditionExpressions: false };
    const plain = createProject("segment", { conditionExpressions }).grammar;
    expect(followGrammar(plain, {}, ["conditions"])?.language).toBeUndefined();
    expect(followGrammar(createProject("segment").grammar, {}, ["conditions"])?.language).toBe(
      "expression",
    );
  });
});
