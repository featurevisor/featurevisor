import type { Instruction, InstructionResult, InstructionsResponse } from "@featurevisor/types";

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
            diff: "diff --git a/segments/beta.yml b/segments/betaTesters.yml\nrename from segments/beta.yml\nrename to segments/betaTesters.yml\n",
          },
          {
            feature: "checkout",
            change: "update",
            file: "features/checkout.yml",
            hints: [{ code: "bucket_by_changed", message: "Every user is bucketed again." }],
            diff: "diff --git a/features/checkout.yml b/features/checkout.yml\n--- a/features/checkout.yml\n+++ b/features/checkout.yml\n@@ -3,1 +3,1 @@ /rules\n-    - beta\n+    - betaTesters\n",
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
        "    Every user is bucketed again.",
        "    @@ -3,1 +3,1 @@ /rules",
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

  it("keeps to what a person can read of long results", () => {
    const hash = "1";
    const checkout = { segment: "nl", path: "/rules/production/@nl/conditions" };
    const datafile = {
      schemaVersion: "4",
      revision: "aBc",
      features: { checkout: {} },
      segments: {},
    };
    const report = formatReport(
      [
        { op: "list", type: "feature", values: ["/archived"], references: true },
        { op: "read", segment: "nl", source: true },
        { op: "datafile", environment: "production" },
      ],
      response({
        results: [
          {
            items: [
              {
                feature: "checkout",
                hash,
                values: { "/archived": true },
                uses: [checkout],
                usedBy: [],
              },
            ],
          },
          { segment: "nl", hash, file: "segments/nl.yml", source: "# Dutch\nconditions: nl\n" },
          { datafile } as unknown as InstructionResult<"datafile">,
        ],
      }),
    );
    expect(report).toBe(
      [
        "",
        "  ✓ list",
        "      feature checkout  1  uses 1  used by 0",
        "        {",
        '          "/archived": true',
        "        }",
        "  ✓ read       segment nl",
        "      hash 1  segments/nl.yml",
        "      # Dutch",
        "      conditions: nl",
        "",
        "  ✓ datafile",
        "      revision aBc  features 1  global variables 0  segments 0  bytes 79",
        "",
        "  Done. Nothing changed.",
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

  it("puts each problem of a malformed request below its instruction, whatever that is", () => {
    const given = [null, { op: "lst" }, { op: ["read"], feature: 1 }, { op: "lint" }];
    const issue = (instruction: number, message: string) => ({
      code: "invalid_request",
      message,
      path: `/instructions/${instruction}`,
      instruction,
    });
    const report = formatReport(
      given as unknown as Instruction[],
      response({
        ok: false,
        errors: [
          issue(0, "Not an object."),
          issue(1, "Unknown op."),
          issue(2, "No op."),
          { code: "invalid_request", message: "Unknown field.", path: "/dryrun" },
        ],
      }),
    );
    expect(report).toBe(
      [
        "",
        "  ✗ ?",
        "      invalid_request  /instructions/0  Not an object.",
        "  ✗ lst",
        "      invalid_request  /instructions/1  Unknown op.",
        "  ✗ ?",
        "      invalid_request  /instructions/2  No op.",
        "  · lint",
        "",
        "  Errors",
        "    invalid_request  /dryrun  Unknown field.",
        "",
        "  Nothing was written. Fix the errors above, then run it again.",
        "",
      ].join("\n"),
    );
  });

  it("never says nothing was written when a write failed part way", () => {
    const report = formatReport(
      [{ op: "delete", segment: "qa" }],
      response({
        ok: false,
        written: true,
        results: [{ segment: "qa" }],
        errors: [{ code: "write_failed", message: "Only some changes were written." }],
      }),
    );
    expect(report).toContain("Written in part. See the errors above.");
    expect(report).not.toContain("Nothing was written");
  });
});
