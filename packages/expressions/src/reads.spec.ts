import type { ReadKind } from "@featurevisor/types";

import { getComparisonReads, READ_KIND_ORDER } from "./reads";

describe("expressions: getComparisonReads", () => {
  it("tries every kind of read", () => {
    const kinds: Record<ReadKind, true> = {
      attribute: true,
      variable: true,
      feature: true,
      input: true,
    };
    expect([...READ_KIND_ORDER].sort()).toEqual(Object.keys(kinds).sort());
  });

  it("reads the left side of each kind of comparison", () => {
    expect(getComparisonReads({ attribute: "country", operator: "equals", value: "nl" })).toEqual([
      { kind: "attribute", side: "left", key: "country" },
    ]);
    expect(
      getComparisonReads({ variable: "plans", path: "pro.seats", operator: "equals", value: 5 }),
    ).toEqual([{ kind: "variable", side: "left", key: "plans", path: "pro.seats" }]);
    expect(
      getComparisonReads({ feature: "plan", variable: "seats", operator: "equals", value: 5 }),
    ).toEqual([{ kind: "feature", side: "left", key: "plan", variable: "seats" }]);
    expect(getComparisonReads({ feature: "checkout" })).toEqual([
      { kind: "feature", side: "left", key: "checkout" },
    ]);
    expect(getComparisonReads({ input: "email", operator: "exists" })).toEqual([
      { kind: "input", side: "left", key: "email" },
    ]);
  });

  it("reads the other side through valueFrom", () => {
    expect(
      getComparisonReads({
        attribute: "shippingCountry",
        operator: "notEquals",
        valueFrom: { attribute: "billingCountry" },
      }),
    ).toEqual([
      { kind: "attribute", side: "left", key: "shippingCountry" },
      { kind: "attribute", side: "other", key: "billingCountry" },
    ]);
    expect(
      getComparisonReads({
        attribute: "seats",
        operator: "lessThan",
        valueFrom: { feature: "plan", variable: "limits", path: ["seats"] },
      }),
    ).toEqual([
      { kind: "attribute", side: "left", key: "seats" },
      { kind: "feature", side: "other", key: "plan", variable: "limits", path: ["seats"] },
    ]);
    expect(
      getComparisonReads({
        input: "confirmEmail",
        operator: "equals",
        valueFrom: { input: "email" },
      }),
    ).toEqual([
      { kind: "input", side: "left", key: "confirmEmail" },
      { kind: "input", side: "other", key: "email" },
    ]);
  });

  it("reads nothing from segment keys, groups and unknown shapes", () => {
    expect(getComparisonReads("eligible")).toEqual([]);
    expect(getComparisonReads({ and: [{ attribute: "a", operator: "exists" }] })).toEqual([]);
    expect(getComparisonReads({ unknown: "x" })).toEqual([]);
    expect(getComparisonReads({ attribute: "a", operator: "equals", valueFrom: "b" })).toEqual([
      { kind: "attribute", side: "left", key: "a" },
    ]);
  });
});
