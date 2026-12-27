import { DEFAULTS, EXPECTED, takePart, WHOLE, withPart } from "./assertionParts";

const ORDER = ["description", "context", "expectedToBeEnabled", "expectedVariation", "checks"];

describe("a part of an assertion", () => {
  test("has shorter names for what is expected, and none for what is not", () => {
    const assertion = { context: {}, expectedToBeEnabled: false, expectedVariables: { a: 1 } };
    expect(takePart(assertion, EXPECTED)).toEqual({ enabled: false, variables: { a: 1 } });
    expect(takePart(assertion, DEFAULTS)).toEqual({});
    expect(takePart(assertion, "context")).toEqual({});
    expect(takePart(assertion, "value")).toBeUndefined();
  });

  test("is written where the file would have it, and leaves the rest alone", () => {
    const assertion = { description: "One", context: {}, checks: [] };
    const next = withPart(assertion, EXPECTED, { enabled: true, variation: "a" }, ORDER);
    expect(Object.keys(next)).toEqual([
      "description",
      "context",
      "expectedToBeEnabled",
      "expectedVariation",
      "checks",
    ]);
    expect(withPart(next, EXPECTED, { variation: "b" }, ORDER)).toEqual({
      ...assertion,
      expectedVariation: "b",
    });
    expect(withPart(next, "context", undefined, ORDER)).not.toHaveProperty("context");
  });

  test("has paths in one piece, and as names again in the file", () => {
    const paths = [["address", "city"], ["guests", 0, "name"], ["labels", "a.b", "7"], []];
    const assertion = {
      expectedIssues: paths.map((path) => ({ path, code: "required" })),
      expectedExcluded: paths,
    };
    const part = takePart(assertion, EXPECTED) as { excluded: string[]; issues: object[] };
    expect(part.excluded).toEqual(["address.city", "guests.0.name", 'labels["a.b"]["7"]', WHOLE]);
    // Written anew only where something is another, and to the same then
    const more = withPart(
      assertion,
      EXPECTED,
      { issues: [...part.issues, { path: "x.1" }], excluded: [...part.excluded, "y"] },
      ORDER,
    );
    expect(more).toEqual({
      expectedIssues: [...assertion.expectedIssues, { path: ["x", 1] }],
      expectedExcluded: [...paths, ["y"]],
    });
    expect(withPart(assertion, EXPECTED, part, ORDER).expectedIssues).toBe(
      assertion.expectedIssues,
    );
  });

  test("leaves what a matrix fills in as it is", () => {
    const assertion = { expectedIssues: "${{ issues }}", expectedExcluded: ["${{ field }}"] };
    const part = takePart(assertion, EXPECTED) as Record<string, unknown>;
    expect(part).toEqual({ issues: "${{ issues }}", excluded: ["${{ field }}"] });
    expect(
      withPart(assertion, EXPECTED, { ...part, excluded: ["${{ field }}", "a"] }, ORDER),
    ).toEqual({ ...assertion, expectedExcluded: ["${{ field }}", ["a"]] });
  });
});
