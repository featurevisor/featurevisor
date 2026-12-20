import type { JsonFormatOptions, YmlFormatOptions } from "@featurevisor/parsers";

/**
 * Featurevisor's house style for definitions. Every opinion `featurevisor fmt` applies lives
 * here, so a change of style is an edit to this file alone.
 *
 * Anything here is safe to change. Key order only reaches the objects layout.ts places, which
 * the builder rebuilds key by key, so no choice in this file can change a datafile. To change
 * the style:
 *
 * 1. Edit this file.
 * 2. Rebuild Core and run `make fmt-examples` to restyle the examples.
 * 3. Update the expectations in style.spec.ts and the Formatting page in the docs.
 *
 * A change fails users' `fmt --check` once they upgrade, so note it in the release notes.
 *
 * Projects often run Prettier over the same files. Prettier leaves fmt's output as it is today,
 * and the notes below say which values keep it that way.
 */

const LIFECYCLE = ["archived", "deprecated", "promotable"];

const SCHEMA_KEYS = [
  "type",
  "schema",
  "format",
  "enum",
  "const",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "pattern",
  "items",
  "minItems",
  "maxItems",
  "uniqueItems",
  "properties",
  "required",
  "dependentRequired",
  "additionalProperties",
  // After the fields its variants share, which lead up to them.
  "oneOf",
  "excluded",
  "blank",
  "trim",
];

export const HOUSE_STYLE = {
  /** Spaces per level of nesting. Prettier's tabWidth must match. */
  indent: 2,

  /**
   * The line endings fmt writes: "auto" keeps each file's own, judged by its first line break,
   * and "lf" or "crlf" writes every file with that one, as Prettier's endOfLine does.
   */
  endOfLine: "auto" as "auto" | "lf" | "crlf",

  /**
   * Keep a blank line the author wrote between two entries or two items, besides the ones
   * blankLines asks for, as Prettier does. A run of blank lines becomes one, and a blank line
   * moves with the entry below it. false keeps only the ones blankLines asks for.
   */
  keepBlankLines: true,

  /**
   * How expressions in `conditions` are written, in projects with `conditionExpressions: true`: one
   * condition a line, with a group's conditions between its parentheses, indented by `indent`.
   * A single condition stays on one line, unless its list is written one item a line. fmt
   * rewrites an expression only when it reads back to exactly the same tree with every comment,
   * so nothing here can change a datafile either. Comment lines stay above the condition below
   * them, and in a list above or beside the item they were written with.
   */
  expressions: {
    /** End an expression over several lines with a line break, which YAML writes as `|` */
    finalNewline: true,
    /**
     * Most items a list keeps on its condition's line, as `country in ['nl', 'de']` does. A list
     * with more, or with comments, is written one item a line.
     */
    listItemsOnOneLine: 3,
    /**
     * The longest a condition's line may be with its list on it, counting the indent and the
     * `and`, `or` or `not` before it, but not the file's own indent. Past this, the list is
     * written one item a line, however few items it holds.
     */
    listLineWidth: 80,
  },

  /**
   * The order of Featurevisor's own keys in each kind of object. Keys an object has that its
   * list leaves out keep their written order, after the listed ones.
   */
  keyOrder: {
    feature: [
      ...LIFECYCLE,
      "description",
      "tags",
      "metadata",
      "bucketBy",
      "conditions",
      "disabledVariationValue",
      "variablesSchema",
      "variations",
      "force",
      "rules",
      "expose",
    ],
    rule: [
      "key",
      "description",
      "promotable",
      "conditions",
      "percentage",
      "enabled",
      "variation",
      "variationWeights",
      "variables",
      "variableOverrides",
    ],
    force: ["conditions", "enabled", "variation", "variables"],
    variation: ["value", "description", "weight", "variables", "variableOverrides"],
    /** A variable in a feature's variablesSchema */
    variableSchema: [
      "description",
      "deprecated",
      ...SCHEMA_KEYS,
      "defaultValue",
      "disabledValue",
      "useDefaultWhenDisabled",
    ],
    /** An override in a variation's or a rule's variableOverrides */
    featureVariableOverride: ["key", "description", "promotable", "conditions", "value", "mutate"],
    /** A global variable */
    variable: [
      ...LIFECYCLE,
      "description",
      "tags",
      "metadata",
      "compose",
      ...SCHEMA_KEYS,
      "defaultValue",
      "conditions",
      "disabledValue",
      "useDefaultWhenDisabled",
      "overrides",
    ],
    /** An override of a global variable, nested ones too */
    variableOverride: [
      "key",
      "description",
      "promotable",
      "conditions",
      "continue",
      "value",
      "mutate",
      "overrides",
    ],
    segment: [...LIFECYCLE, "description", "metadata", "conditions"],
    attribute: [...LIFECYCLE, "description", "metadata", ...SCHEMA_KEYS],
    /**
     * A schema file's root. Only it has `tags`, `embed` and `annotationsSchema`, and may list
     * its `mutations` and `issues` by environment in a project with environments. A root that
     * embeds has nothing after `embed`. Only schema files have `messages`, `optionSchema`,
     * `annotations`, `mutations` and `issues`, after the rules they word, describe, change and
     * add to.
     */
    schema: [
      ...LIFECYCLE,
      "description",
      "tags",
      "metadata",
      "embed",
      "annotationsSchema",
      "optionSchema",
      ...SCHEMA_KEYS,
      "messages",
      "annotations",
      "mutations",
      "issues",
    ],
    /**
     * Every schema nested in a schema, attribute or variable: the root's order, with
     * `optionSchema` right before `annotations`, since it says what their `options` hold.
     */
    schemaNode: [
      ...LIFECYCLE,
      "description",
      ...SCHEMA_KEYS,
      "messages",
      "optionSchema",
      "annotations",
      "mutations",
      "issues",
    ],
    /** A mutation in a schema's mutations, at any node, with the mutations nested under it last */
    schemaMutation: ["key", "description", "conditions", "mutate", "mutations"],
    /** An entry in a schema's issues, at any object node, with the entries nested under it last */
    schemaIssue: ["key", "description", "conditions", "path", "params", "message", "issues"],
    target: [
      "promotable",
      "description",
      "metadata",
      "tag",
      "tags",
      "includeFeatures",
      "excludeFeatures",
      "includeVariables",
      "excludeVariables",
      "includeSchemas",
      "excludeSchemas",
      "includeAnnotations",
      "context",
      "engines",
      "schemaVersion",
    ],
    /**
     * A deadline in a definition's metadata. The rest of metadata keeps its written order, and
     * so do a deadline type's own fields, after these.
     */
    deadline: ["by", "done", "description"],
    /** A feature, segment, variable or schema test spec */
    test: ["feature", "segment", "variable", "schema", "promotable", "assertions"],
    /** A query kept in the project, its FQL last, as it reads best below what it is for */
    query: ["description", "metadata", "query"],
    /** An assertion, its children, and a scenario spec, which is one assertion */
    assertion: [
      "key",
      "description",
      "promotable",
      "matrix",
      "environment",
      "target",
      "at",
      "context",
      "stickyFeatures",
      "stickyVariables",
      "value",
      "defaultVariationValue",
      "defaultVariableValues",
      "defaultVariableValue",
      "expectedToBeEnabled",
      "expectedToMatch",
      "expectedVariation",
      "expectedVariables",
      "expectedValue",
      "expectedEvaluations",
      "expectedEvaluation",
      "expectedToBeValid",
      "expectedIssues",
      "expectedConstraints",
      "expectedExcluded",
      "checks",
      "children",
    ],
    /** A check, and the checks inside its and, or and not groups */
    check: [
      "feature",
      "segment",
      "variable",
      "key",
      "description",
      "path",
      "operator",
      "value",
      "compareTo",
      "regexFlags",
      "enabled",
      "variation",
      "matches",
      "and",
      "or",
      "not",
    ],
  },

  /** Where a blank line separates the entries of a map or the items of a list */
  blankLines: {
    /** Between the top level keys of every definition and spec */
    topLevelKeys: true,
    /** Between a feature's rules, in a list or under each environment */
    rules: true,
    /** Between the environments that group a feature's rules */
    ruleEnvironments: true,
    /** Between a feature's force entries, in a list or under each environment */
    force: true,
    /** Between the environments that group a feature's force entries */
    forceEnvironments: true,
    /** Between the environments under a feature's expose */
    exposeEnvironments: true,
    /** Between a feature's variations */
    variations: true,
    /** Between the variables of a feature's variablesSchema */
    variablesSchema: false,
    /** Between the overrides in a variation's or a rule's variableOverrides */
    featureVariableOverrides: false,
    /** Between a global variable's overrides, nested ones too */
    variableOverrides: true,
    /** Between the environments that group a global variable's overrides */
    variableOverrideEnvironments: true,
    /** Between the properties of a schema */
    schemaProperties: false,
    /** Between a schema's mutations, in a list or under each environment, as between rules */
    schemaMutations: true,
    /** Between the environments that group a schema's mutations at its root */
    schemaMutationEnvironments: true,
    /** Between the environments that group a schema's issues at its root */
    schemaIssueEnvironments: true,
    /** Between the deadlines in a definition's metadata */
    deadlines: true,
    /** Between a spec's assertions */
    assertions: true,
    /** Between the children of an assertion or a scenario */
    assertionChildren: true,
    /** Between checks, and between the checks in a group */
    checks: false,
  },

  /** Choices only one file format can express, by parser extension. `yaml` uses yml's. */
  formats: {
    yml: {
      /** "single" needs Prettier's singleQuote too */
      quote: "double",
      quoteYaml11Types: true,
      lineWidth: 0,
      /** false fights Prettier, which always indents list items under their key */
      indentSequences: true,
      /** Each alias written out in full, without anchors, so a value reads where it is used */
      expandAliases: true,
    } satisfies YmlFormatOptions,
    json: {
      /** Prettier's printWidth must match */
      lineWidth: 80,
    } satisfies JsonFormatOptions,
  },
};

/** How every writer lays expressions out: fmt, convert and promote alike */
export const EXPRESSION_LAYOUT = {
  indent: HOUSE_STYLE.indent,
  listItemsOnOneLine: HOUSE_STYLE.expressions.listItemsOnOneLine,
  listLineWidth: HOUSE_STYLE.expressions.listLineWidth,
};
