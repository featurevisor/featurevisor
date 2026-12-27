import type { Instruction, InstructionsResponse } from "@featurevisor/types";

import { formatReport } from "./report";

describe("the terminal report", () => {
  const color = process.env.NO_COLOR;
  beforeAll(() => {
    process.env.NO_COLOR = "1";
  });
  afterAll(() => {
    if (color === undefined) delete process.env.NO_COLOR;
    else process.env.NO_COLOR = color;
  });

  const response = (extra: Partial<InstructionsResponse>): InstructionsResponse => ({
    version: 1,
    ok: true,
    dryRun: false,
    written: false,
    results: [],
    changes: [],
    errors: [],
    warnings: [],
    ...extra,
  });

  it("shows each instruction, each change as a diff, and what to do next", () => {
    const instructions: Instruction[] = [
      { op: "rename", segment: "beta", to: "betaTesters" },
      { op: "evaluate", feature: "checkout", context: {} },
      { op: "evaluate", variable: "theme", context: {} },
    ];
    const report = formatReport(
      instructions,
      response({
        dryRun: true,
        results: [
          { segment: "betaTesters", from: "beta", hash: "1", updated: [{ feature: "checkout" }] },
          {
            feature: "checkout",
            enabled: true,
            variation: "treatment",
            variables: { title: "Pay now" },
            evaluations: {
              flag: { reason: "rule", ruleKey: "everyone", bucketValue: 41234 },
              variation: { reason: "allocated", ruleKey: "everyone", bucketValue: 41234 },
              variables: { title: { reason: "variable_override_variation" } },
            },
          },
          { variable: "theme", value: "dark", evaluation: { reason: "variable_default" } },
        ],
        changes: [
          {
            segment: "betaTesters",
            change: "rename",
            from: "beta",
            file: "segments/betaTesters.yml",
            previousFile: "segments/beta.yml",
            diff: "--- a/segments/beta.yml\n+++ b/segments/betaTesters.yml\n",
          },
          {
            feature: "checkout",
            change: "update",
            file: "features/checkout.yml",
            diff: "--- a/features/checkout.yml\n+++ b/features/checkout.yml\n@@ -3,1 +3,1 @@\n-    - beta\n+    - betaTesters\n",
          },
        ],
        warnings: [
          {
            code: "pattern_reference",
            message: "Check the pattern.",
            target: "web",
            path: "/includeFeatures/0",
          },
        ],
      }),
    );
    expect(report).toBe(
      [
        "",
        "  ✓ rename     segment beta → betaTesters",
        "      updated feature checkout",
        "  ✓ evaluate   feature checkout",
        "      enabled true  rule everyone · bucket 41234",
        "      variation treatment  allocated · rule everyone · bucket 41234",
        "      variables",
        '        title "Pay now"  variable override variation',
        "  ✓ evaluate   variable theme",
        '      "dark"',
        "      variable default",
        "",
        "  Changes",
        "",
        "  rename  segments/beta.yml → segments/betaTesters.yml",
        "    same content",
        "",
        "  update  features/checkout.yml",
        "    --- a/features/checkout.yml",
        "    +++ b/features/checkout.yml",
        "    @@ -3,1 +3,1 @@",
        "    -    - beta",
        "    +    - betaTesters",
        "",
        "  Warnings",
        "    pattern_reference  target web /includeFeatures/0  Check the pattern.",
        "",
        "  Dry run: 2 files would be written. Run it without --dry-run to write them.",
        "",
      ].join("\n"),
    );
  });

  it("marks the instruction that failed, and those that never ran", () => {
    const report = formatReport(
      [
        { op: "read", segment: "qa" },
        { op: "update", feature: "discount", patch: [] },
        { op: "lint" },
      ],
      response({
        ok: false,
        results: [{ segment: "qa", hash: "15c3", value: { description: "QA" } }],
        errors: [
          { code: "patch_failed", message: "No such rule.", instruction: 1, feature: "discount" },
        ],
      }),
    );
    expect(report).toContain(
      "  ✗ update     feature discount\n      patch_failed  feature discount  No such rule.",
    );
    expect(report).toContain("  · lint\n");
    expect(
      report.trimEnd().endsWith("Nothing was written. Fix the errors above, then run it again."),
    ).toBe(true);
  });
});
