import { sameConditions, withBuiltConditions, type ConditionsView } from "./conditions";
import { describeDefinitionChanges, formatDetails } from "./details";

const rule = (key: string, percentage = 100) => ({ key, conditions: "*", percentage });
const feature = (rules: unknown) => ({ rules });
const report = (before: unknown, after: unknown, entity = "feature") =>
  formatDetails(describeDefinitionChanges(entity, before, after)).join("\n");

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
      expect(output).toContain('Deadline "review"');
      expect(output).toContain("Done");
      expect(output).toContain('Deadline "deprecate"');
      expect(output).toContain('Deadline "remove"');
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
    expect(output).toContain('Mutation at position 2: {"items:append":"b"} → {"items:append":"c"}');
    expect(output).toContain("Mutation at position 3 added");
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
        'Mutation at position 1: {"count":1} → {"count":2}',
      );
    }
    const nested = (value: number) => ({
      overrides: { production: [{ conditions: "*", key: "parent", overrides: overrides(value) }] },
    });
    expect(report(nested(1), nested(2), "variable")).toContain(
      'Mutation at position 1: {"count":1} → {"count":2}',
    );
  });

  it("keeps arbitrary payload fields named mutate outside authored mutation handling", () => {
    const output = report(
      { defaultValue: { mutate: { count: 1 } } },
      { defaultValue: { mutate: [{ count: 1 }] } },
      "variable",
    );
    expect(output).not.toContain("Form:");
    expect(output).toContain('"mutate":');
    expect(report({}, mutated([]), "variable")).not.toBe("");
  });

  it("identifies updated rules by key within their environment", () => {
    const output = report(
      feature({ production: [rule("rollout", 10)] }),
      feature({ production: [rule("rollout", 50)] }),
    );
    expect(output).toBe(
      [
        '  Rules ("production")',
        '    Rule "rollout" updated',
        "      Rollout percentage: 10 → 50",
      ].join("\n"),
    );
    expect(output).not.toContain("/rules/");
  });

  it("reports insertions without pretending subsequent rules changed", () => {
    const output = report(feature([rule("existing")]), feature([rule("new"), rule("existing")]));
    expect(output).toContain('Rule "new" added (position 1)');
    expect(output).not.toContain('Rule "existing"');
    expect(output).not.toContain("reordered");
  });

  it("reports removals without positional updates to remaining rules", () => {
    const output = report(
      feature([rule("removed"), rule("existing")]),
      feature([rule("existing")]),
    );
    expect(output).toContain('Rule "removed" removed');
    expect(output).not.toContain('Rule "existing"');
    expect(output).not.toContain("reordered");
  });

  it("reports a real reorder separately, including concurrent updates", () => {
    const output = report(feature([rule("a"), rule("b")]), feature([rule("b", 50), rule("a")]));
    expect(output).toContain('Rule "b" updated');
    expect(output).not.toContain('Rule "a" updated');
    expect(output).toContain('Rule order (reordered): ["a","b"] → ["b","a"]');
  });

  it("treats a renamed key as removal and addition", () => {
    const output = report(feature([rule("old")]), feature([rule("new")]));
    expect(output).toContain('Rule "old" removed');
    expect(output).toContain('Rule "new" added');
    expect(output).not.toContain("updated");
  });

  it("handles environment addition and removal and direct rule lists", () => {
    const output = report(
      feature({ staging: [rule("all")] }),
      feature({ production: [rule("all")] }),
    );
    expect(output).toContain('Rules ("staging")');
    expect(output).toContain('Rule "all" removed');
    expect(output).toContain('Rules ("production")');
    expect(output).toContain('Rule "all" added');
    expect(report({}, feature([rule("all")]))).toContain('Rule "all" added');
    expect(report(feature([rule("all")]), {})).toContain('Rule "all" removed');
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
    expect(output).toContain('Overrides ("production")');
    expect(output).toContain('Override "netherlands" updated');
    expect(output).toContain('Override "amsterdam" updated');
    expect(output).toContain('"cta.title": "Learn more" → "Explore"');
    expect(output).toContain("Mutations");
  });

  it("reports global override additions, removals and reordering", () => {
    const override = (key: string) => ({ key, conditions: "*", value: key });
    const output = report(
      { overrides: [override("a"), override("b"), override("c")] },
      { overrides: [override("c"), override("new"), override("a")] },
      "variable",
    );
    expect(output).toContain('Override "b" removed');
    expect(output).toContain('Override "new" added (position 2)');
    expect(output).toContain("Override order (reordered)");
    expect(output).not.toContain('Override "c" updated');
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
    expect(output).toContain('Variation "test" added');
    expect(output).toContain('Variation "control" updated');
    expect(output).toContain('Variable "banner" updated');
    expect(output).toContain('Override "mobile" updated');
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
    expect(report(rules(1), rules(2))).toContain('Override "mobile" updated');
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
    expect(output).toContain('Variable "retries" updated');
    expect(output).toContain('"defaultValue": 1 → 3');
    expect(output).toContain('Variable "banner" added');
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
    expect(output).toContain('"rules":');
    expect(output).not.toContain('Rule "');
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
    const written = (view?: ConditionsView) => (before: unknown, after: unknown) =>
      formatDetails(
        describeDefinitionChanges("segment", { conditions: before }, { conditions: after }, view),
      ).join("\n");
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
      expect(written()(tree, changed)).toBe(
        '  Conditions: [{"attribute":"plan","operator":"in","value":["paid","enterprise"]}] → [{"attribute":"plan","operator":"in","value":["paid"]}]',
      );
      expect(written(expressions)(tree, changed)).toBe(
        "  Conditions: plan in ['paid', 'enterprise'] → plan in ['paid']",
      );
      expect(written()("# paying\nplan == 'paid'\nand seats >= 5\n", ["age >= 21"])).toBe(
        "  Conditions: plan == 'paid' and seats >= 5 → age >= 21",
      );
    });
  });

  it("has no detail changes for mapping reordering and renders added definitions as blocks", () => {
    expect(describeDefinitionChanges("feature", { a: 1, b: 2 }, { b: 2, a: 1 })).toEqual([]);
    expect(report(undefined, { defaultValue: 3 }, "variable")).toContain(
      'Definition added\n    {\n      "defaultValue": 3\n    }',
    );
  });
});
