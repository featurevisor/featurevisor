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
    // nobody has one to switch from while there are none, though everyone loses theirs with them
    expect(codes(feature({}), feature({ variations }))).toEqual([]);
    expect(codes(feature({ variations }), feature({}))).toEqual(["variations_changed"]);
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

  it("says when a feature is turned off, and of nobody who loses one that was", () => {
    const off = { production: [{ conditions: "*", enabled: false }] };
    const rules = (percentage: number) => ({ production: [rule("all", percentage)] });
    expect(
      describeHints("feature", { rules: rules(80) }, { rules: rules(80), force: off }),
    ).toEqual([
      {
        code: "turned_off",
        message: "Turned off in production, so everyone its rules gave it to loses the feature.",
      },
    ]);
    // Nobody had it, or it is on again for fewer than it once was
    expect(codes({ rules: rules(0) }, { rules: rules(0), force: off })).toEqual([]);
    expect(codes({ rules: rules(80), force: off }, { rules: rules(10) })).toEqual([]);
    expect(
      describeHints(
        "feature",
        feature({ variations, rules: rules(80), force: off }),
        feature({ variations, rules: rules(10) }),
      )[0].message,
    ).toBe(
      "Rule all in production goes down from 80% to 10%, so its allocation restarts and users may switch variation.",
    );
    // Forced for some of them only, it is still up to the rules
    const some = { production: [{ conditions: "staff", enabled: false }] };
    expect(codes({ rules: rules(80) }, { rules: rules(80), force: some })).toEqual([]);
  });

  it("says who decides once a rule is gone, where it gave the feature to anyone", () => {
    const [dutch, all] = [rule("dutch", 50), rule("all")];
    const tell = (before: unknown[], after: unknown[]) =>
      describeHints("feature", { rules: before }, { rules: after }).map(({ message }) => message);
    expect(tell([dutch, all], [all])).toEqual([
      "Rule dutch is removed, so the users it matched go on to the rules below it.",
    ]);
    expect(tell([dutch, all], [dutch])).toEqual([
      "Rule all is removed, so users that no other rule matches lose the feature.",
    ]);
    expect(tell([rule("dutch", 0), all], [all])).toEqual([]);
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
    // renamed and changed, with another one above it, it is still the one that has most of it
    const users = (conditions: string) => ({ conditions });
    expect(
      describeHints(
        "feature",
        feature({ variations, rules: [rule("everyone", 25, users("*"))] }),
        feature({
          variations,
          rules: [rule("nl", 5, users("dutch")), rule("all", 50, users("*"))],
        }),
      )[0].message,
    ).toBe(
      "Rule everyone is replaced by all, so the builder treats it as a new rule and allocates its users again.",
    );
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

  it("reads one bucketBy attribute as the same key, alone, in a list or as the only choice", () => {
    for (const written of [["userId"], { or: ["userId"] }]) {
      expect(codes(feature({}), feature({ bucketBy: written }))).toEqual([]);
    }
    expect(codes(feature({}), feature({ bucketBy: { or: ["userId", "deviceId"] } }))).toEqual([
      "bucket_by_changed",
    ]);
  });

  it("says a raised rule with its own weights is allocated again, as the builder does", () => {
    const weights = { variationWeights: { control: 10, treatment: 90 } };
    const before = feature({ variations, rules: [rule("a", 80, weights)] });
    const after = feature({ variations, rules: [rule("a", 90, weights)] });
    expect(describeHints("feature", before, after)).toEqual([
      {
        code: "rule_reallocated",
        message:
          "Rule a goes up from 80% to 90% with its own variation weights, so its users are allocated again and some may switch variation.",
      },
    ]);
    // without its own weights, raising a rule builds on the users it had
    expect(
      codes(
        feature({ variations, rules: [rule("a", 80)] }),
        feature({ variations, rules: [rule("a", 90)] }),
      ),
    ).toEqual([]);
    // a rule that names its variation allocates nobody
    const fixed = { ...weights, variation: "treatment" };
    expect(
      codes(
        feature({ variations, rules: [rule("a", 80, fixed)] }),
        feature({ variations, rules: [rule("a", 90, fixed)] }),
      ),
    ).toEqual([]);
  });

  it("says a rule replaced in place is a new rule, and new to the rules below it", () => {
    const before = feature({ variations, rules: [rule("everyone", 50), rule("rest")] });
    const after = feature({ variations, rules: [rule("all", 60), rule("rest")] });
    expect(describeHints("feature", before, after).map((hint) => hint.message)).toEqual([
      "Rule everyone is replaced by all, so the builder treats it as a new rule and allocates its users again.",
      "Rule all is added above rule rest, so the users it matches no longer reach the rules below it.",
    ]);
  });

  it("says only what a lowered rule moves when it sets enabled or a variation", () => {
    const lowered = (extra: Record<string, unknown>, to = 50, withVariations = true) =>
      describeHints(
        "feature",
        feature({ ...(withVariations ? { variations } : {}), rules: [rule("a", 100, extra)] }),
        feature({ ...(withVariations ? { variations } : {}), rules: [rule("a", to, extra)] }),
      ).map((hint) => hint.message);
    expect(lowered({})).toEqual([
      "Rule a goes down from 100% to 50%, so some matching users lose the feature. Its allocation restarts, so users may switch variation.",
    ]);
    expect(lowered({ enabled: true })).toEqual([
      "Rule a goes down from 100% to 50%, so its allocation restarts and users may switch variation.",
    ]);
    expect(lowered({ variation: "treatment" })).toEqual([
      "Rule a goes down from 100% to 50%, so some matching users lose the feature.",
    ]);
    expect(lowered({ enabled: true, variation: "treatment" })).toEqual([]);
    expect(lowered({ enabled: false })).toEqual([]);
    // at 0% a rule decides nobody has the feature, whatever its enabled says
    expect(lowered({ enabled: true, variation: "treatment" }, 0)).toEqual([
      "Rule a goes down from 100% to 0%, so some matching users lose the feature.",
    ]);
  });

  it("says no tags at all leaves the feature out of every tagged datafile", () => {
    const exposed = (expose: unknown) => feature({ expose });
    expect(describeHints("feature", exposed(true), exposed({ staging: [] }))).toEqual([
      {
        code: "exposure_removed",
        message: "Now exposed to no tags in staging, so every tagged datafile leaves it out.",
      },
    ]);
    expect(codes(exposed({ staging: [] }), exposed({ staging: [] }))).toEqual([]);
  });
});
