import type { Conditions, DatafileContent } from "@featurevisor/types";

import { createFeaturevisor } from "./instance";
import type { FeaturevisorModuleApi } from "./modules";

/** Every own property name of every object in a value, deeply, in a stable form. */
function shapeOf(value: unknown): unknown {
  if (Array.isArray(value)) return [Object.getOwnPropertyNames(value), value.map(shapeOf)];
  if (!value || typeof value !== "object") return value;
  return Object.getOwnPropertyNames(value)
    .sort()
    .map((key) => [key, shapeOf((value as Record<string, unknown>)[key])]);
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const key of Object.getOwnPropertyNames(value))
      deepFreeze((value as Record<string, unknown>)[key]);
    Object.freeze(value);
  }
  return value;
}

describe("conditions an application or a package gives the SDK", () => {
  // The SDK keeps what a condition's shape says on trees it owns. These tests hold that it
  // never adds anything to an object it was given, frozen or not.
  const conditions: Conditions = {
    and: [
      "dutch",
      { attribute: "plan", operator: "equals", value: "pro" },
      { not: [{ attribute: "plan", operator: "equals", value: "free" }] },
    ],
  } as Conditions;
  const datafile = (): DatafileContent => ({
    schemaVersion: "4",
    revision: "1",
    segments: { dutch: { conditions: { attribute: "country", operator: "equals", value: "nl" } } },
    features: {
      checkout: {
        bucketBy: "userId",
        traffic: [{ key: "everyone", conditions, percentage: 100000 }],
      },
    },
  });
  const context = { userId: "user-1", country: "nl", plan: "pro" };

  test("datafile conditions given as objects are never changed, even frozen", () => {
    for (const given of [datafile(), deepFreeze(datafile())]) {
      const before = shapeOf(given);
      const f = createFeaturevisor({ datafile: given, logLevel: "fatal" });
      for (let i = 0; i < 3; i++) expect(f.isEnabled("checkout", context)).toBe(true);
      expect(shapeOf(given)).toEqual(before);
      // What the SDK keeps on its own copy is hidden from what reads the definition back.
      expect(JSON.parse(JSON.stringify(f.getFeature("checkout")!.traffic[0].conditions))).toEqual(
        conditions,
      );
      expect(Object.keys(f.getFeature("checkout")!.traffic[0].conditions as object)).toEqual([
        "and",
      ]);
    }
  });

  test("a package's conditions given as objects are never changed", () => {
    let api: FeaturevisorModuleApi | undefined;
    createFeaturevisor({
      datafile: datafile(),
      logLevel: "fatal",
      modules: [{ name: "package", setup: (moduleApi) => (api = moduleApi) }],
    });
    const given = JSON.parse(JSON.stringify(conditions));
    const before = shapeOf(given);
    for (let i = 0; i < 3; i++) {
      expect(api!.matchConditions(given, context, { type: "schema", key: "s" })).toBe(true);
      expect(
        api!.evaluate({ type: "schema", key: "s", context }, (scope) =>
          scope.matchConditions(given),
        ),
      ).toBe(true);
    }
    expect(shapeOf(given)).toEqual(before);
  });
});
