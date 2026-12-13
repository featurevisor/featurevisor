import { describeHints, describeRenameHints } from "./hints";

const rule = (key: string, percentage = 100, extra = {}) => ({
  key,
  conditions: "*",
  percentage,
  ...extra,
});
const variations = [
  { value: "control", weight: 50 },
  { value: "treatment", weight: 50 },
];
const feature = (fields: Record<string, unknown>) => ({ bucketBy: "userId", ...fields });
const codes = (before: unknown, after: unknown, entity = "feature") =>
  describeHints(entity, before, after).map((hint) => hint.code);

describe("core: diff review hints", () => {
  it("says when every user is bucketed again", () => {
    expect(codes(feature({}), feature({ bucketBy: ["userId", "deviceId"] }))).toEqual([
      "bucket_by_changed",
    ]);
    // writing out the project's default changes nothing
    expect(describeHints("feature", {}, { bucketBy: "userId" }, "userId")).toEqual([]);
    expect(describeRenameHints("feature")).toEqual([
      expect.objectContaining({ code: "feature_renamed" }),
    ]);
    expect(describeRenameHints("segment")).toEqual([]);
  });

  it("says when variations change, which restarts allocation, but not when they stay", () => {
    const changed = [
      { ...variations[0], weight: 40 },
      { ...variations[1], weight: 60 },
    ];
    expect(codes(feature({ variations }), feature({ variations: changed }))).toEqual([
      "variations_changed",
    ]);
    const described = [{ ...variations[0], description: "Now described" }, variations[1]];
    expect(codes(feature({ variations }), feature({ variations: described }))).toEqual([]);
  });

  it("says when a rule goes down, but not up, and when its allocation restarts", () => {
    const rules = (percentage: number) => ({ production: [rule("all", percentage)] });
    const [down] = describeHints(
      "feature",
      feature({ variations, rules: rules(80) }),
      feature({ variations, rules: rules(50) }),
    );
    expect(down).toEqual({
      code: "rule_percentage_lowered",
      message:
        "Rule all in production goes down from 80% to 50%, so some matching users lose the feature. Its allocation restarts, so users may switch variation.",
    });
    expect(codes(feature({ rules: rules(50) }), feature({ rules: rules(80) }))).toEqual([]);
    // a project without environments names none
    expect(
      describeHints(
        "feature",
        feature({ rules: [rule("all", 80)] }),
        feature({ rules: [rule("all", 50)] }),
      )[0].message,
    ).toBe("Rule all goes down from 80% to 50%, so some matching users lose the feature.");
  });

  it("says when a rule sets its own weights, is renamed, added above another, or reordered", () => {
    const weights = { variationWeights: { control: 10, treatment: 90 } };
    expect(
      codes(feature({ rules: [rule("a")] }), feature({ rules: [rule("a", 100, weights)] })),
    ).toEqual(["rule_weights_set"]);
    // a rule's key decides an allocation only when the feature has variations
    expect(
      codes(
        feature({ variations, rules: [rule("a")] }),
        feature({ variations, rules: [rule("b")] }),
      ),
    ).toEqual(["rule_renamed"]);
    expect(codes(feature({ rules: [rule("a")] }), feature({ rules: [rule("b")] }))).toEqual([]);
    expect(
      codes(feature({ rules: [rule("a")] }), feature({ rules: [rule("new"), rule("a")] })),
    ).toEqual(["rule_added_above"]);
    // added below every existing rule, it takes nobody's users
    expect(
      codes(feature({ rules: [rule("a")] }), feature({ rules: [rule("a"), rule("new")] })),
    ).toEqual([]);
    expect(
      codes(feature({ rules: [rule("a"), rule("b")] }), feature({ rules: [rule("b"), rule("a")] })),
    ).toEqual(["rules_reordered"]);
  });

  it("says when a definition leaves datafiles: archived, or exposed to fewer", () => {
    expect(codes({}, { archived: true }, "variable")).toEqual(["archived"]);
    // attributes and schemas never reach a datafile, so archiving one leaves nothing out
    expect(codes({}, { archived: true }, "attribute")).toEqual([]);
    expect(codes({ archived: true }, { archived: false }, "variable")).toEqual([]);
    const exposed = (expose: unknown) => feature({ expose });
    expect(codes(exposed(undefined), exposed({ production: false }))).toEqual(["exposure_removed"]);
    expect(codes(exposed(["web", "ios"]), exposed(["web"]))).toEqual(["exposure_removed"]);
    expect(
      describeHints("feature", exposed(true), exposed({ production: ["web"] }))[0].message,
    ).toBe("Now exposed only to tag web in production, so other datafiles leave it out.");
    expect(codes(exposed({ production: false }), exposed(undefined))).toEqual([]);
    expect(codes(exposed(["web"]), exposed(["web", "ios"]))).toEqual([]);
    expect(codes(exposed({ production: false }), exposed({ production: ["web"] }))).toEqual([]);
  });
});
