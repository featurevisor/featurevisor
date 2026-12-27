import { sameConditions, withBuiltConditions, type ConditionsView } from "./conditions";
import {
  describeDefinition,
  describeDefinitionChanges,
  formatDefinition,
  formatDetails,
} from "./details";
import { diffStyle } from "./style";
/** Every line a diff code block holds is blank, or starts with a marker a highlighter knows. */
const expectDiffLines = (output: string) => {
  for (const line of output.split("\n")) {
    expect(line).not.toContain("\x1b");
    expect(line).not.toMatch(/^(--- |\+\+\+ )/);
    expect(line).toMatch(/^($|[+\-!#] | |@@ .* @@$)/);
  }
};

const rule = (key: string, percentage = 100) => ({ key, conditions: "*", percentage });
const feature = (rules: unknown) => ({ rules });
const report = (before: unknown, after: unknown, entity = "feature") => {
  const details = describeDefinitionChanges(entity, before, after);
  expectDiffLines(formatDetails(details, diffStyle).join("\n"));
  return formatDetails(details).join("\n");
};

describe("core: diff reads a flipped comparison of two reads as the same", () => {
  const view: ConditionsView = { options: {}, expressions: false };
  it("orders the sides, flipping the operator", () => {
    const before = {
      attribute: "seatsUsed",
      operator: "lessThan",
      valueFrom: { variable: "maxSeats" },
    };
    const after = {
      variable: "maxSeats",
      operator: "greaterThan",
      valueFrom: { attribute: "seatsUsed" },
    };
    expect(sameConditions(before, after, view)).toBe(true);
    expect(sameConditions(before, { ...after, operator: "lessThan" }, view)).toBe(false);
    expect(
      sameConditions(
        { attribute: "a", operator: "before", valueFrom: { attribute: "b" } },
        { attribute: "b", operator: "after", valueFrom: { attribute: "a" } },
        view,
      ),
    ).toBe(true);
    // A comparison that has no flipped form keeps its sides.
    expect(
      sameConditions(
        { attribute: "a", operator: "contains", valueFrom: { attribute: "b" } },
        { attribute: "b", operator: "contains", valueFrom: { attribute: "a" } },
        view,
      ),
    ).toBe(false);
    // A negative operator answers differently with a side missing, so flipped it is a change.
    expect(
      sameConditions(
        { attribute: "country", operator: "notEquals", valueFrom: { attribute: "homeCountry" } },
        { attribute: "homeCountry", operator: "notEquals", valueFrom: { attribute: "country" } },
        view,
      ),
    ).toBe(false);
    // The order a read's keys are written in changes nothing.
    expect(
      sameConditions(
        { variable: "m", path: "x", operator: "lessThan", valueFrom: { variable: "a" } },
        { path: "x", variable: "m", operator: "lessThan", valueFrom: { variable: "a" } },
        view,
      ),
    ).toBe(true);
    expect(
      sameConditions(
        { feature: "f", variable: "v", operator: "lessThan", valueFrom: { attribute: "a" } },
        { variable: "v", feature: "f", operator: "lessThan", valueFrom: { attribute: "a" } },
        view,
      ),
    ).toBe(true);
  });
});

describe("core: Featurevisor diff details", () => {
  it("reports metadata by owner, each deadline by its type, then the project's keys", () => {
    const before = {
      metadata: {
        owner: "checkout-team",
        jira: "CHECKOUT-1",
        deadlines: {
          review: { by: "2027-01-15T09:00:00Z" },
          deprecate: { by: "2027-02-01T09:00:00Z" },
        },
      },
    };
    const after = {
      metadata: {
        owner: ["checkout-team", "payments-team"],
        jira: "CHECKOUT-2",
        deadlines: {
          review: { by: "2027-01-15T09:00:00Z", done: "2027-01-10T16:00:00Z" },
          remove: { by: "2027-03-01T09:00:00Z", ticket: "CHECKOUT-3" },
        },
      },
    };
    for (const entity of ["feature", "variable", "segment", "attribute", "target", "schema"]) {
      const output = report(before, after, entity);
      expect(output).toContain("Metadata");
      expect(output).toContain("Owner");
      expect(output).toContain("Deadline review");
      expect(output).toContain("Done");
      expect(output).toContain("Deadline deprecate");
      expect(output).toContain("Deadline remove");
      expect(output).toContain('"jira"');
    }
    expect(report({}, before)).toContain("Metadata");
    expect(report(before, before)).toBe("");
  });

  it("reports exact alias source changes and switches between alias and member forms", () => {
    const before = { compose: "policy/eu.current" };
    const after = { compose: "policy/us.current" };
    const output = report(before, after, "variable");
    expect(output).toContain("Compose");
    expect(output).toContain('"policy/eu.current"');
    expect(output).toContain('"policy/us.current"');
    const map = { compose: { policy: { variable: "policy/eu.current" } } };
    expect(report(before, map, "variable")).toContain("Compose");
    expect(report(map, before, "variable")).toContain("Compose");
    expect(report(before, before, "variable")).toBe("");
    expect(output).not.toContain("defaultValue");
  });
  it("reports changed composition references without inventing defaults", () => {
    const output = report(
      { compose: { enabled: { feature: "old" } } },
      { compose: { enabled: { feature: "new" }, policy: { variable: "policy" } } },
      "variable",
    );
    expect(output).toContain("Compose");
    expect(output).toContain("old");
    expect(output).toContain("new");
    expect(output).toContain("policy");
    expect(output).not.toContain("defaultValue");
  });
  const mutated = (mutate: unknown) => ({ overrides: [{ conditions: "*", key: "all", mutate }] });

  it("reports ordered mutation item changes, additions and removals by position", () => {
    const before = mutated([{ "items:append": "a" }, { "items:append": "b" }]);
    const output = report(
      before,
      mutated([{ "items:append": "a" }, { "items:append": "c" }, { count: 1 }]),
      "variable",
    );
    expect(output).toContain(
      'Mutation at position 2: { "items:append": "b" } → { "items:append": "c" }',
    );
    expect(output).toContain("Mutation at position 3 added: { count: 1 }");
    expect(output).not.toContain("position 1");
    expect(report(mutated([{ count: 1 }]), mutated([]), "variable")).toContain(
      "Mutation at position 1 removed",
    );
  });

  it("detects a mutation reorder including repeated paths and identical repeated items", () => {
    const before = mutated([
      { "items:append": "a" },
      { "items:append": "b" },
      { "items:append": "a" },
    ]);
    const after = mutated([
      { "items:append": "a" },
      { "items:append": "a" },
      { "items:append": "b" },
    ]);
    expect(report(before, after, "variable")).toContain("Item order (reordered)");
    expect(report(before, before, "variable")).toBe("");
  });

  it.each([
    [{ count: 1 }, [{ count: 1 }]],
    [[], {}],
  ])("identifies mutation form switches explicitly: %j", (before, after) => {
    expect(report(mutated(before), mutated(after), "variable")).toContain("Form:");
    expect(report(mutated(before), mutated(after), "variable")).toContain("Entries:");
  });

  it("reports list mutations in feature rule and variation overrides and nested global overrides", () => {
    const overrides = (value: number) => [
      { conditions: "*", key: "all", mutate: [{ count: value }] },
    ];
    for (const field of ["rules", "variations"]) {
      const definition = (value: number) => ({
        [field]: [
          {
            conditions: "*",
            key: "all",
            value: "control",
            variableOverrides: { payload: overrides(value) },
          },
        ],
      });
      expect(report(definition(1), definition(2))).toContain(
        "Mutation at position 1: { count: 1 } → { count: 2 }",
      );
    }
    const nested = (value: number) => ({
      overrides: { production: [{ conditions: "*", key: "parent", overrides: overrides(value) }] },
    });
    expect(report(nested(1), nested(2), "variable")).toContain(
      "Mutation at position 1: { count: 1 } → { count: 2 }",
    );
  });

  it("keeps arbitrary payload fields named mutate outside authored mutation handling", () => {
    const output = report(
      { defaultValue: { mutate: { count: 1 } } },
      { defaultValue: { mutate: [{ count: 1 }] } },
      "variable",
    );
    expect(output).not.toContain("Form:");
    expect(output).toBe("  Default value: { mutate: { count: 1 } } → { mutate: [{ count: 1 }] }");
    expect(report({}, mutated([]), "variable")).not.toBe("");
  });

  it("identifies updated rules by key within their environment", () => {
    const output = report(
      feature({ production: [rule("rollout", 10)] }),
      feature({ production: [rule("rollout", 50)] }),
    );
    expect(output).toBe(
      ["  Rules in production", "    Rule rollout updated", "      Rollout: 10% → 50%"].join("\n"),
    );
    expect(output).not.toContain("/rules/");
  });

  it("reports insertions without pretending subsequent rules changed", () => {
    const output = report(feature([rule("existing")]), feature([rule("new"), rule("existing")]));
    expect(output).toContain("Rule new added (position 1): 100% of everyone");
    expect(output).not.toContain("Rule existing");
    expect(output).not.toContain("reordered");
  });

  it("reports removals without positional updates to remaining rules", () => {
    const output = report(
      feature([rule("removed"), rule("existing")]),
      feature([rule("existing")]),
    );
    expect(output).toContain("Rule removed removed: 100% of everyone");
    expect(output).not.toContain("Rule existing");
    expect(output).not.toContain("reordered");
  });

  it("reports a real reorder separately, including concurrent updates", () => {
    const output = report(feature([rule("a"), rule("b")]), feature([rule("b", 50), rule("a")]));
    expect(output).toContain("Rule b updated");
    expect(output).not.toContain("Rule a updated");
    expect(output).toContain("Rule order (reordered): a, b → b, a");
  });

  it("reads a key renamed in place as a rename, and a moved or changed one as removed and added", () => {
    expect(report(feature([rule("old")]), feature([rule("new")]))).toBe(
      ["  Rules", "    Rule renamed: old → new"].join("\n"),
    );
    const changed = report(feature([rule("old")]), feature([rule("new", 50)]));
    expect(changed).toContain("Rule old removed: 100% of everyone");
    expect(changed).toContain("Rule new added (position 1): 50% of everyone");
    expect(changed).not.toContain("renamed");
    const moved = report(feature([rule("old"), rule("b")]), feature([rule("b"), rule("new")]));
    expect(moved).not.toContain("renamed");
  });

  it("handles environment addition and removal and direct rule lists", () => {
    const output = report(
      feature({ staging: [rule("all")] }),
      feature({ production: [rule("all")] }),
    );
    expect(output).toContain("Rules in staging removed\n    Rule all: 100% of everyone");
    expect(output).toContain("Rules in production added\n    Rule all: 100% of everyone");
    expect(report({}, feature([rule("all")]))).toContain("Rules added\n    Rule all");
    expect(report(feature([rule("all")]), {})).toContain("Rules removed\n    Rule all");
  });

  it("keeps nested global overrides under their named parents", () => {
    const variable = (title: string) => ({
      overrides: {
        production: [
          {
            conditions: "*",
            key: "netherlands",
            value: {},
            overrides: [{ conditions: "*", key: "amsterdam", mutate: { "cta.title": title } }],
          },
        ],
      },
    });
    const output = report(variable("Learn more"), variable("Explore"), "variable");
    expect(output).toContain("Overrides in production");
    expect(output).toContain("Override netherlands updated");
    expect(output).toContain("Override amsterdam updated");
    expect(output).toContain('cta.title: "Learn more" → "Explore"');
    expect(output).toContain("Mutations");
  });

  it("reports global override additions, removals and reordering", () => {
    const override = (key: string) => ({ key, conditions: "*", value: key });
    const output = report(
      { overrides: [override("a"), override("b"), override("c")] },
      { overrides: [override("c"), override("new"), override("a")] },
      "variable",
    );
    expect(output).toContain('Override b removed: "b" when everyone');
    expect(output).toContain('Override new added (position 2): "new" when everyone');
    expect(output).toContain("Override order (reordered): a, b, c → c, new, a");
    expect(output).not.toContain("Override c updated");
  });

  it("matches variations by value and their variable overrides by key", () => {
    const variation = (value: string, text: string) => ({
      value,
      variableOverrides: {
        banner: [{ key: "mobile", conditions: "mobile", value: text }],
      },
    });
    const output = report(
      { variations: [variation("control", "Original")] },
      { variations: [variation("test", "Test"), variation("control", "Updated")] },
    );
    expect(output).toContain("Variation test added (position 1)");
    expect(output).toContain("Variation control updated");
    expect(output).toContain("Overrides of variable banner updated");
    expect(output).toContain("Override mobile updated");
    expect(output).toContain('Value: "Original" → "Updated"');
  });

  it("handles variable overrides inside rules", () => {
    const rules = (value: number) =>
      feature([
        {
          ...rule("all"),
          variableOverrides: {
            retries: [{ key: "mobile", conditions: "mobile", value }],
          },
        },
      ]);
    expect(report(rules(1), rules(2))).toContain("Override mobile updated\n          Value: 1 → 2");
  });

  it("identifies feature variables by their schema map keys", () => {
    const output = report(
      { variablesSchema: { retries: { type: "integer", defaultValue: 1 } } },
      {
        variablesSchema: {
          retries: { type: "integer", defaultValue: 3 },
          banner: { type: "string", defaultValue: "Hello" },
        },
      },
    );
    expect(output).toBe(
      [
        "  Variable retries updated",
        "    Default value: 1 → 3",
        '  Variable banner added: string, default "Hello"',
      ].join("\n"),
    );
  });

  it.each([
    [{ value: 1 }, { value: 2 }],
    [
      { conditions: "*", key: "duplicate", value: 1 },
      { conditions: "*", key: "duplicate", value: 2 },
    ],
  ])("uses an explicit positional fallback for missing or duplicate keys: %j", (...items) => {
    const before = { overrides: items };
    const after = { overrides: [...items].reverse() };
    const output = report(before, after, "variable");
    expect(output).toContain("compared by position: missing or duplicate identities");
    expect(output).toContain("Override at position 1");
    expect(output).not.toContain("reordered");
  });

  it("never treats fields in arbitrary variable payloads as authored rules or overrides", () => {
    const output = report(
      { defaultValue: { rules: [rule("a"), rule("b")] } },
      { defaultValue: { rules: [rule("b"), rule("a")] } },
      "variable",
    );
    // a payload is a value, compared line by line however its fields are named
    expect(output).toContain("Default value\n");
    expect(output).not.toContain("Rule ");
    expect(output).not.toContain("reordered");
  });

  it("preserves empty collections, null, and type changes", () => {
    for (const [before, after] of [
      [{}, { rules: [] }],
      [{ rules: [] }, {}],
      [{ rules: {} }, {}],
      [{ rules: [] }, { rules: {} }],
    ]) {
      expect(report(before, after)).not.toBe("");
    }
    expect(report({ defaultValue: null }, { defaultValue: {} }, "variable")).toContain("null → {}");
  });

  it("handles special keys without interpreting them as paths or object prototypes", () => {
    const output = report(feature([rule("__proto__/a~b")]), feature([rule("__proto__/a~b", 25)]));
    expect(output).toContain('Rule "__proto__/a~b" updated');
  });

  describe("conditions", () => {
    const tree = [{ attribute: "plan", operator: "in", value: ["paid", "enterprise"] }];
    const written = (view?: ConditionsView) => (before: unknown, after: unknown) => {
      const details = describeDefinitionChanges(
        "segment",
        { conditions: before },
        { conditions: after },
        view,
      );
      expectDiffLines(formatDetails(details, diffStyle).join("\n"));
      return formatDetails(details).join("\n");
    };
    const expressions: ConditionsView = { options: {}, expressions: true };

    it("are unchanged when written as an expression building the same tree", () => {
      expect(written()(tree, ["plan in ['paid', 'enterprise']"])).toBe("");
      expect(
        written()(
          { variable: "policy", path: "routing.enabled", operator: "equals", value: true },
          "variable('policy').routing.enabled == true",
        ),
      ).toBe("");
      expect(withBuiltConditions("segment", { conditions: "plan == 'paid'" }, expressions)).toEqual(
        { conditions: { attribute: "plan", operator: "equals", value: "paid" } },
      );
    });

    it("show on one line each, as expressions in a project that writes them", () => {
      const changed = [{ attribute: "plan", operator: "in", value: ["paid"] }];
      // in words in a project that writes trees, as Catalog writes them
      expect(written()(tree, changed)).toBe(
        '  Conditions: plan in ["paid", "enterprise"] → plan in ["paid"]',
      );
      expect(written(expressions)(tree, changed)).toBe(
        "  Conditions: plan in ['paid', 'enterprise'] → plan in ['paid']",
      );
      expect(written()("# paying\nplan == 'paid'\nand seats >= 5\n", ["age >= 21"])).toBe(
        "  Conditions: plan == 'paid' and seats >= 5 → age >= 21",
      );
    });
  });

  it("has no detail changes for mapping reordering and writes added definitions field by field", () => {
    expect(describeDefinitionChanges("feature", { a: 1, b: 2 }, { b: 2, a: 1 })).toEqual([]);
    const added = describeDefinitionChanges("variable", undefined, {
      description: "Shown in the heading",
      type: "integer",
      defaultValue: 3,
    });
    expect(formatDefinition(added, "added")).toEqual(["  Type: integer", "  Default value: 3"]);
  });

  describe("in a diff code block", () => {
    const changedRule = describeDefinitionChanges(
      "feature",
      { rules: { production: [rule("allocated", 100)] } },
      { rules: { production: [rule("allocated", 80)] } },
    );

    it("writes a changed value as a removed line and an added line", () => {
      expect(formatDetails(changedRule, diffStyle)).toEqual([
        "   Rules in production",
        "     Rule allocated updated",
        "-      Rollout: 100%",
        "+      Rollout: 80%",
      ]);
      expect(formatDetails(changedRule)).toEqual([
        "  Rules in production",
        "    Rule allocated updated",
        "      Rollout: 100% → 80%",
      ]);
    });

    it("marks every line of an added or removed value", () => {
      const lines = formatDefinition(
        describeDefinitionChanges("variable", undefined, {
          defaultValue: { title: "A title long enough to be written as a block of lines" },
        }),
        "added",
        diffStyle,
      );
      expect(lines).toEqual([
        "+  Default value",
        "+    {",
        '+      "title": "A title long enough to be written as a block of lines"',
        "+    }",
      ]);
      const removed = formatDetails(
        describeDefinitionChanges(
          "feature",
          { rules: [{ key: "a", conditions: "*", percentage: 5, variables: { x: 1 } }] },
          { rules: [] },
        ),
        diffStyle,
      );
      expect(removed).toEqual([
        "   Rules",
        "-    Rule a removed",
        "-      Conditions: everyone",
        "-      Rollout: 5%",
        "-      Variable x: 1",
      ]);
    });

    it("writes conditions on one line each side", () => {
      const lines = formatDetails(
        describeDefinitionChanges(
          "segment",
          { conditions: [{ attribute: "plan", operator: "equals", value: "a" }] },
          { conditions: [{ attribute: "plan", operator: "equals", value: "b" }] },
        ),
        diffStyle,
      );
      expect(lines).toHaveLength(2);
      expect(lines[0]).toMatch(/^-  Conditions: /);
      expect(lines[1]).toMatch(/^\+  Conditions: /);
    });

    it("marks a reordered list on both sides", () => {
      const lines = formatDetails(
        describeDefinitionChanges(
          "feature",
          { rules: { production: [rule("a"), rule("b")] } },
          { rules: { production: [rule("b"), rule("a")] } },
        ),
        diffStyle,
      );
      expect(lines).toContain("-    Rule order (reordered): a, b");
      expect(lines).toContain("+    Rule order (reordered): b, a");
    });
  });

  describe("in words, for every entity type", () => {
    const lines = (entity: string, before: unknown, after: unknown) =>
      report(before, after, entity).split("\n");

    it("reads names as added and removed, switches as on and off, and shares as percentages", () => {
      expect(
        lines(
          "feature",
          { tags: ["all", "web"], expose: { production: true } },
          { tags: ["all", "ios"], archived: true, expose: { production: false } },
        ),
      ).toEqual([
        "  Archived: off → on",
        "  Tags: + ios, − web",
        "  Expose in production: on → off",
      ]);
      // a switch left out means what its absence means, on for expose and promotable
      expect(lines("feature", {}, { expose: { production: false }, promotable: false })).toEqual([
        "  Promotable: on → off",
        "  Expose in production: on → off",
      ]);
      expect(lines("feature", { expose: false }, {})).toEqual(["  Expose: off → on"]);
      expect(
        lines("target", { includeFeatures: ["a*"] }, { includeFeatures: ["b*", "a*"] }),
      ).toEqual(["  Include features: + b*"]);
      expect(lines("target", { tags: ["a", "b"] }, { tags: ["b", "a"] })).toEqual([
        "  Tags (reordered): a, b → b, a",
      ]);
    });

    it("shows what changed however small: a switch written out, a final line break, a type", () => {
      expect(lines("feature", {}, { archived: false })).toEqual(["  Archived added: off"]);
      expect(lines("variable", { defaultValue: "a\n" }, { defaultValue: "a" })).toEqual([
        '  Default value: "a\\n" → "a"',
      ]);
      expect(lines("schema", { enum: [1, 2] }, { enum: ["1", 2] })).toEqual(['  Enum: + "1", − 1']);
      expect(lines("feature", { tags: ["a", "a"] }, { tags: ["a"] })).toEqual(["  Tags: a, a → a"]);
    });

    it("reads conditions as the SDK answers them, and a variable as one", () => {
      const segment = (conditions: unknown) => ({ conditions });
      expect(lines("segment", segment({ not: [] }), segment("*"))).toEqual([
        "  Conditions: no match (empty group) → everyone",
      ]);
      expect(lines("segment", segment([]), segment(["a", "b"]))).toEqual([
        "  Conditions",
        "    − no match (empty group)",
        "    + a",
        "    + b",
      ]);
      expect(
        lines(
          "segment",
          segment({ variable: "maxSeats", operator: "exists" }),
          segment({
            attribute: "seats",
            operator: "lessThan",
            valueFrom: { variable: "maxSeats" },
          }),
        ),
      ).toEqual(["  Conditions: variable maxSeats exists → seats lessThan variable maxSeats"]);
    });

    it("reads force entries by environment, by position, in brief when they fit", () => {
      const force = (value: string) => ({
        force: {
          production: [
            { conditions: { attribute: "userId", operator: "equals", value }, variation: "b" },
          ],
        },
      });
      expect(lines("feature", force("1"), force("2"))).toEqual([
        "  Force in production",
        "    Force entry 1 updated",
        '      Conditions: userId equals "1" → userId equals "2"',
      ]);
      expect(lines("feature", {}, force("1"))).toEqual([
        "  Force in production added",
        '    Force entry 1: variation b when userId equals "1"',
      ]);
    });

    it("pairs items without identities as a text diff does, so one removed moves no other", () => {
      const assertion = (at: number, country: string) => ({
        environment: "staging",
        at,
        context: { country },
        expectedToBeEnabled: true,
      });
      const before = {
        assertions: [assertion(10, "nl"), assertion(20, "de"), assertion(30, "ch")],
      };
      const after = { assertions: [assertion(10, "nl"), { ...assertion(30, "ch"), at: 35 }] };
      expect(lines("test", before, after)).toEqual([
        "  Assertions",
        "    Assertion 2 (staging, at 20) removed",
        "      Environment: staging",
        "      At: 20",
        "      Context",
        '        country: "de"',
        "      Expected to be enabled: true",
        "    Assertion 3, now 2 (staging, at 35) updated",
        "      At: 30 → 35",
      ]);
    });

    it("writes conditions in words, and a change to several as an outline of what changed", () => {
      const conditions = (countries: string[]) => ({
        conditions: [
          { attribute: "continent", operator: "equals", value: "europe" },
          { or: ["mobile", { attribute: "country", operator: "notIn", value: countries }] },
        ],
      });
      expect(lines("segment", conditions(["gb"]), conditions(["gb", "ch"]))).toEqual([
        "  Conditions",
        '      continent equals "europe"',
        "      any of",
        "        mobile",
        '    −   country notIn ["gb"]',
        '    +   country notIn ["gb", "ch"]',
      ]);
      expect(
        lines(
          "feature",
          { conditions: { feature: "checkout" } },
          { conditions: { not: [{ feature: "checkout", variation: "b" }] } },
        ),
      ).toEqual(['  Conditions: checkout is enabled → not checkout has variation "b"']);
    });

    it("writes a long value as a line diff of blocks, with a little around what changed", () => {
      const value = (last: string) => ({
        defaultValue: { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7, h: 8, last },
      });
      expect(lines("variable", value("before"), value("after"))).toEqual([
        "  Default value",
        "      ⋯",
        '        "f": 6,',
        '        "g": 7,',
        '        "h": 8,',
        '    −   "last": "before"',
        '    +   "last": "after"',
        "      }",
      ]);
      expect(lines("feature", { description: "One line" }, { description: "Two\nlines" })).toEqual([
        "  Description",
        "    − One line",
        "    + Two",
        "    + lines",
      ]);
    });

    it("reads schemas, attributes and targets by their own keys, and properties by name", () => {
      expect(
        lines(
          "schema",
          { type: "object", properties: { title: { type: "string" } }, required: ["title"] },
          {
            type: "object",
            properties: {
              title: { type: "string", maxLength: 80 },
              alignment: { type: "string", enum: ["left"] },
            },
            required: [],
          },
        ),
      ).toEqual([
        "  Property title updated",
        "    Max length added: 80",
        "  Property alignment added: string, one of left",
        "  Required: − title",
      ]);
      expect(lines("attribute", { type: "string" }, { type: "integer", deprecated: true })).toEqual(
        ["  Deprecated: off → on", "  Type: string → integer"],
      );
    });

    it("writes a definition added field by field, without its description or what labels name", () => {
      const added = describeDefinitionChanges("feature", undefined, {
        description: "Heads the definition",
        bucketBy: "userId",
        variations: [{ value: "control", weight: 100, description: "Control" }],
        rules: { production: [{ key: "all", conditions: "*", percentage: 10 }] },
      });
      expect(formatDefinition(added, "added")).toEqual([
        "  Bucket by: userId",
        "  Variations",
        "    Variation control",
        '      Description: "Control"',
        "      Weight: 100%",
        "  Rules in production",
        "    Rule all: 10% of everyone",
      ]);
      const spec = describeDefinitionChanges("test", undefined, {
        feature: "foo",
        assertions: Array.from({ length: 7 }, (_, index) => ({ description: `Case ${index}` })),
      });
      expect(formatDefinition(spec, "added")).toEqual([
        "  7 assertions",
        '    Assertion "Case 0"',
        '    Assertion "Case 1"',
        '    Assertion "Case 2"',
        '    Assertion "Case 3"',
        '    Assertion "Case 4"',
        "    and 2 more",
      ]);
    });

    it("reads a scenario's checks by key, or in brief by what each is about", () => {
      expect(
        lines(
          "scenario",
          { checks: [{ key: "signup", feature: "foo", enabled: true }] },
          { checks: [{ key: "signup", feature: "foo", enabled: false }] },
        ),
      ).toEqual(["  Checks", "    Check signup updated", "      Enabled: true → false"]);
      expect(
        lines(
          "scenario",
          {},
          {
            checks: [{ variable: "policy", path: "limit", operator: "greaterThan", value: 3 }],
          },
        ),
      ).toEqual(["  Checks added", "    Check 1 (variable policy): limit greaterThan 3"]);
      expect(
        lines(
          "scenario",
          { checks: [{ segment: "eu", matches: true }] },
          {
            checks: [
              { segment: "eu", matches: true },
              { feature: "foo", variation: "b" },
            ],
          },
        ),
      ).toEqual(["  Checks", '    Check 2 (feature foo) added (position 2): has variation "b"']);
    });
  });
});

describe("core: diff reads values written another way for what they mean", () => {
  it("writes values a format reads alike as written, such as one bucketBy attribute", () => {
    expect(report({ bucketBy: "userId" }, { bucketBy: ["userId"] })).toBe(
      '  Bucket by: "userId" → ["userId"]',
    );
  });

  it("pairs force entries whose conditions are only written another way", () => {
    const entry = (conditions: unknown, variation = "treatment") => ({ conditions, variation });
    const userId = { attribute: "userId", operator: "equals", value: "test-force-id" };
    const before = { force: [entry([userId]), entry("*", "control")] };
    const after = { force: [entry(userId), entry("*", "treatment")] };
    expect(report(before, after)).toBe(
      ["  Force", "    Force entry 2 updated", "      Variation: control → treatment"].join("\n"),
    );
  });

  it("names assertions that read alike by what they test with, when they are added", () => {
    const assertion = (country: string) => ({
      environment: "staging",
      at: 40,
      context: { country },
      expectedToBeEnabled: true,
    });
    const lines = formatDefinition(
      describeDefinition(
        "test",
        { feature: "footer", assertions: [assertion("de"), assertion("ch")] },
        "added",
      ),
      "added",
    );
    expect(lines).toEqual([
      "  2 assertions",
      '    Assertion 1 (staging, at 40): country "de"',
      '    Assertion 2 (staging, at 40): country "ch"',
    ]);
  });

  it("writes conditions that read alike, such as two malformed groups, as written", () => {
    expect(report({ conditions: { and: "x" } }, { conditions: { or: 5 } })).toBe(
      '  Conditions: { and: "x" } → { or: 5 }',
    );
  });
});
