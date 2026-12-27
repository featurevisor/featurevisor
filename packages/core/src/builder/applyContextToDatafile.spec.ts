import type { DatafileContent } from "@featurevisor/types";
import { createFeaturevisor } from "@featurevisor/sdk";
import { createSchemas } from "@featurevisor/schemas";

import { applyContextToDatafile } from "./applyContextToDatafile";
import { createDatafileHasher } from "./hashes";
import { buildSchemasSection } from "./schemas";

describe("core: applyContextToDatafile", function () {
  test("applyContextToDatafile is a function", function () {
    expect(applyContextToDatafile).toBeInstanceOf(Function);
  });

  describe("basic functionality", function () {
    test("empty datafile", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {},
        features: {},
      };

      const result = applyContextToDatafile(datafile, {});

      expect(result).toEqual(datafile);
    });

    test("datafile with no segments", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {},
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [
              {
                key: "rule1",
                conditions: "*",
                percentage: 100000,
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, {});

      expect(result.segments).toEqual({});
      expect(result.features.feature1).toBeDefined();
    });

    test("datafile with no features", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
        },
        features: {},
      };

      const result = applyContextToDatafile(datafile, { platform: "web" });

      expect(result.segments).toEqual({});
      expect(result.features).toEqual({});
    });
  });

  describe("segments processing", function () {
    test("segment with matching condition becomes * and is removed", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
        },
        features: {},
      };

      const result = applyContextToDatafile(datafile, { platform: "web" });

      expect(result.segments).toEqual({});
    });

    test("segment with non-matching condition remains", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
        },
        features: {},
      };

      const result = applyContextToDatafile(datafile, { platform: "mobile" });

      expect(result.segments.web).toBeDefined();
      expect(result.segments.web.conditions).toEqual({ or: [] });
    });

    test("segment with * condition is removed", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          all: {
            conditions: "*",
          },
        },
        features: {},
      };

      const result = applyContextToDatafile(datafile, {});

      expect(result.segments).toEqual({});
    });

    test("multiple segments - some match, some don't", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
          mobile: {
            conditions: [{ attribute: "platform", operator: "equals", value: "mobile" }],
          },
          chrome: {
            conditions: [{ attribute: "browser", operator: "equals", value: "chrome" }],
          },
        },
        features: {},
      };

      const result = applyContextToDatafile(datafile, { platform: "web", browser: "chrome" });

      expect(result.segments.web).toBeUndefined();
      expect(result.segments.mobile).toBeDefined();
      expect(result.segments.chrome).toBeUndefined();
    });

    test("segment with AND conditions - all match", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          premium: {
            conditions: {
              and: [
                { attribute: "tier", operator: "equals", value: "premium" },
                { attribute: "status", operator: "equals", value: "active" },
              ],
            },
          },
        },
        features: {},
      };

      const result = applyContextToDatafile(datafile, { tier: "premium", status: "active" });

      expect(result.segments).toEqual({});
    });

    test("segment with AND conditions - partial match", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          premium: {
            conditions: {
              and: [
                { attribute: "tier", operator: "equals", value: "premium" },
                { attribute: "status", operator: "equals", value: "active" },
              ],
            },
          },
        },
        features: {},
      };

      const result = applyContextToDatafile(datafile, { tier: "premium" });

      expect(result.segments.premium).toBeDefined();
      expect(result.segments.premium.conditions).toEqual({
        and: [{ attribute: "status", operator: "equals", value: "active" }],
      });
    });

    test("segment with OR conditions - one matches", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          browser: {
            conditions: {
              or: [
                { attribute: "browser", operator: "equals", value: "chrome" },
                { attribute: "browser", operator: "equals", value: "firefox" },
              ],
            },
          },
        },
        features: {},
      };

      const result = applyContextToDatafile(datafile, { browser: "chrome" });

      expect(result.segments).toEqual({});
    });

    test("segment with array of conditions - all match", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          combined: {
            conditions: [
              { attribute: "platform", operator: "equals", value: "web" },
              { attribute: "browser", operator: "equals", value: "chrome" },
            ],
          },
        },
        features: {},
      };

      const result = applyContextToDatafile(datafile, { platform: "web", browser: "chrome" });

      expect(result.segments).toEqual({});
    });

    test("segment with array of conditions - partial match", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          combined: {
            conditions: [
              { attribute: "platform", operator: "equals", value: "web" },
              { attribute: "browser", operator: "equals", value: "chrome" },
            ],
          },
        },
        features: {},
      };

      const result = applyContextToDatafile(datafile, { platform: "web" });

      expect(result.segments.combined).toBeDefined();
      expect(result.segments.combined.conditions).toEqual([
        { attribute: "browser", operator: "equals", value: "chrome" },
      ]);
    });
  });

  describe("features with force entries", function () {
    test("force with matching segments becomes *", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [],
            force: [
              {
                conditions: "web",
                variation: "treatment",
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web" });

      expect(result.features.feature1.force?.[0].conditions).toEqual("*");
    });

    test("force with non-matching segments remains", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [],
            force: [
              {
                conditions: "web",
                variation: "treatment",
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "mobile" });

      expect(result.features.feature1.force?.[0].conditions).toEqual({ or: [] });
    });

    test("force with matching conditions becomes *", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {},
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [],
            force: [
              {
                conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
                variation: "treatment",
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web" });

      expect(result.features.feature1.force?.[0].conditions).toEqual("*");
    });

    test("force with non-matching conditions remains", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {},
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [],
            force: [
              {
                conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
                variation: "treatment",
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "mobile" });

      expect(result.features.feature1.force?.[0].conditions).toEqual({ or: [] });
    });

    test("force with array of segments - all match", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
          chrome: {
            conditions: [{ attribute: "browser", operator: "equals", value: "chrome" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [],
            force: [
              {
                conditions: ["web", "chrome"],
                variation: "treatment",
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web", browser: "chrome" });

      expect(result.features.feature1.force?.[0].conditions).toEqual("*");
    });

    test("force with array of segments - partial match", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
          chrome: {
            conditions: [{ attribute: "browser", operator: "equals", value: "chrome" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [],
            force: [
              {
                conditions: ["web", "chrome"],
                variation: "treatment",
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web" });

      expect(result.features.feature1.force?.[0].conditions).toEqual(["chrome"]);
    });

    test("force with AND group segments", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
          chrome: {
            conditions: [{ attribute: "browser", operator: "equals", value: "chrome" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [],
            force: [
              {
                conditions: { and: ["web", "chrome"] },
                variation: "treatment",
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web", browser: "chrome" });

      expect(result.features.feature1.force?.[0].conditions).toEqual("*");
    });

    test("force with OR group segments", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
          mobile: {
            conditions: [{ attribute: "platform", operator: "equals", value: "mobile" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [],
            force: [
              {
                conditions: { or: ["web", "mobile"] },
                variation: "treatment",
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web" });

      expect(result.features.feature1.force?.[0].conditions).toEqual("*");
    });

    test("force with AND conditions", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {},
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [],
            force: [
              {
                conditions: {
                  and: [
                    { attribute: "platform", operator: "equals", value: "web" },
                    { attribute: "browser", operator: "equals", value: "chrome" },
                  ],
                },
                variation: "treatment",
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web", browser: "chrome" });

      expect(result.features.feature1.force?.[0].conditions).toEqual("*");
    });

    test("force with OR conditions", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {},
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [],
            force: [
              {
                conditions: {
                  or: [
                    { attribute: "platform", operator: "equals", value: "web" },
                    { attribute: "platform", operator: "equals", value: "mobile" },
                  ],
                },
                variation: "treatment",
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web" });

      expect(result.features.feature1.force?.[0].conditions).toEqual("*");
    });

    test("multiple force entries", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
          mobile: {
            conditions: [{ attribute: "platform", operator: "equals", value: "mobile" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [],
            force: [
              {
                conditions: "web",
                variation: "treatment",
              },
              {
                conditions: "mobile",
                variation: "control",
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web" });

      expect(result.features.feature1.force?.[0].conditions).toEqual("*");
      expect(result.features.feature1.force?.[1].conditions).toEqual({ or: [] });
    });
  });

  describe("features with traffic entries", function () {
    test("traffic with matching segments becomes *", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [
              {
                key: "rule1",
                conditions: "web",
                percentage: 100000,
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web" });

      expect(result.features.feature1.traffic[0].conditions).toEqual("*");
    });

    test("traffic with non-matching segments remains", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [
              {
                key: "rule1",
                conditions: "web",
                percentage: 100000,
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "mobile" });

      expect(result.features.feature1.traffic[0].conditions).toEqual({ or: [] });
    });

    test("traffic with array of segments - all match", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
          chrome: {
            conditions: [{ attribute: "browser", operator: "equals", value: "chrome" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [
              {
                key: "rule1",
                conditions: ["web", "chrome"],
                percentage: 100000,
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web", browser: "chrome" });

      expect(result.features.feature1.traffic[0].conditions).toEqual("*");
    });

    test("traffic with array of segments - partial match", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
          chrome: {
            conditions: [{ attribute: "browser", operator: "equals", value: "chrome" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [
              {
                key: "rule1",
                conditions: ["web", "chrome"],
                percentage: 100000,
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web" });

      expect(result.features.feature1.traffic[0].conditions).toEqual(["chrome"]);
    });

    test("traffic with AND group segments", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
          chrome: {
            conditions: [{ attribute: "browser", operator: "equals", value: "chrome" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [
              {
                key: "rule1",
                conditions: { and: ["web", "chrome"] },
                percentage: 100000,
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web", browser: "chrome" });

      expect(result.features.feature1.traffic[0].conditions).toEqual("*");
    });

    test("traffic with OR group segments", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
          mobile: {
            conditions: [{ attribute: "platform", operator: "equals", value: "mobile" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [
              {
                key: "rule1",
                conditions: { or: ["web", "mobile"] },
                percentage: 100000,
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web" });

      expect(result.features.feature1.traffic[0].conditions).toEqual("*");
    });

    test("multiple traffic entries", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
          mobile: {
            conditions: [{ attribute: "platform", operator: "equals", value: "mobile" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [
              {
                key: "rule1",
                conditions: "web",
                percentage: 50000,
              },
              {
                key: "rule2",
                conditions: "mobile",
                percentage: 50000,
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web" });

      expect(result.features.feature1.traffic[0].conditions).toEqual("*");
      expect(result.features.feature1.traffic[1].conditions).toEqual({ or: [] });
    });

    test("consecutive traffic entries with * segments - second is removed", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [
              {
                key: "rule1",
                conditions: "*",
                percentage: 50000,
              },
              {
                key: "rule2",
                conditions: "*",
                percentage: 50000,
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, {});

      expect(result.features.feature1.traffic).toHaveLength(1);
      expect(result.features.feature1.traffic[0].key).toEqual("rule1");
    });

    test("consecutive traffic entries with * segments - multiple consecutive removed", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [
              {
                key: "rule1",
                conditions: "*",
                percentage: 25000,
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web" });

      expect(result.features.feature1.traffic).toHaveLength(1);
      expect(result.features.feature1.traffic[0].key).toEqual("rule1");
      expect(result.features.feature1.traffic[0].conditions).toEqual("*");
    });

    test("non-consecutive traffic entries with * segments - both remain", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
          mobile: {
            conditions: [{ attribute: "platform", operator: "equals", value: "mobile" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [
              {
                key: "rule1",
                conditions: "*",
                percentage: 33333,
              },
              {
                key: "rule2",
                conditions: "mobile",
                percentage: 33333,
              },
              {
                key: "rule3",
                conditions: "*",
                percentage: 33334,
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, {});

      expect(result.features.feature1.traffic).toHaveLength(3);
    });

    test("traffic entry that becomes * after scoping - consecutive removal works", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [
              {
                key: "rule1",
                conditions: "*",
                percentage: 50000,
              },
              {
                key: "rule2",
                conditions: "web",
                percentage: 50000,
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web" });

      expect(result.features.feature1.traffic).toHaveLength(1);
      expect(result.features.feature1.traffic[0].key).toEqual("rule1");
    });
  });

  describe("features with traffic and variableOverrides", function () {
    test("traffic variableOverride with matching segments becomes *", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          mobile: {
            conditions: [{ attribute: "device", operator: "equals", value: "mobile" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [
              {
                key: "rule1",
                conditions: "*",
                percentage: 100000,
                variableOverrides: {
                  config: [{ conditions: "mobile", value: { source: "mobile" } }],
                },
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { device: "mobile" });

      expect(result.features.feature1.traffic[0].variableOverrides?.config[0].conditions).toEqual(
        "*",
      );
    });

    test("traffic variableOverride with non-matching segments remains", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          mobile: {
            conditions: [{ attribute: "device", operator: "equals", value: "mobile" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [
              {
                key: "rule1",
                conditions: "*",
                percentage: 100000,
                variableOverrides: {
                  config: [{ conditions: "mobile", value: { source: "mobile" } }],
                },
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { device: "desktop" });

      expect(result.features.feature1.traffic[0].variableOverrides?.config[0].conditions).toEqual({
        or: [],
      });
    });

    test("traffic variableOverride with matching conditions becomes *", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {},
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [
              {
                key: "rule1",
                conditions: "*",
                percentage: 100000,
                variableOverrides: {
                  config: [
                    {
                      conditions: [{ attribute: "country", operator: "equals", value: "nl" }],
                      value: { source: "nl" },
                    },
                  ],
                },
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { country: "nl" });

      expect(result.features.feature1.traffic[0].variableOverrides?.config[0].conditions).toEqual(
        "*",
      );
    });

    test("traffic variableOverride with non-matching conditions remains", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {},
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [
              {
                key: "rule1",
                conditions: "*",
                percentage: 100000,
                variableOverrides: {
                  config: [
                    {
                      conditions: [{ attribute: "country", operator: "equals", value: "nl" }],
                      value: { source: "nl" },
                    },
                  ],
                },
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { country: "de" });

      expect(result.features.feature1.traffic[0].variableOverrides?.config[0].conditions).toEqual({
        or: [],
      });
    });

    test("traffic variableOverride supports array/group segments and conditions", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          mobile: {
            conditions: [{ attribute: "device", operator: "equals", value: "mobile" }],
          },
          touch: {
            conditions: [{ attribute: "touch", operator: "equals", value: true }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [
              {
                key: "rule1",
                conditions: "*",
                percentage: 100000,
                variableOverrides: {
                  config: [
                    {
                      conditions: { and: ["mobile", "touch"] },
                      value: { source: "group-segments" },
                    },
                    {
                      conditions: {
                        and: [
                          { attribute: "country", operator: "equals", value: "nl" },
                          { attribute: "tier", operator: "equals", value: "premium" },
                        ],
                      },
                      value: { source: "group-conditions" },
                    },
                  ],
                },
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, {
        device: "mobile",
        touch: true,
        country: "nl",
        tier: "premium",
      });

      expect(result.features.feature1.traffic[0].variableOverrides?.config[0].conditions).toEqual(
        "*",
      );
      expect(result.features.feature1.traffic[0].variableOverrides?.config[1].conditions).toEqual(
        "*",
      );
    });

    test("traffic variableOverride supports stringified segments and conditions", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          mobile: {
            conditions: [{ attribute: "device", operator: "equals", value: "mobile" }],
          },
          touch: {
            conditions: [{ attribute: "touch", operator: "equals", value: true }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [
              {
                key: "rule1",
                conditions: "*",
                percentage: 100000,
                variableOverrides: {
                  config: [
                    {
                      conditions: JSON.stringify({ and: ["mobile", "touch"] }),
                      value: { source: "stringified-segments" },
                    },
                    {
                      conditions: JSON.stringify([
                        { attribute: "country", operator: "equals", value: "nl" },
                      ]),
                      value: { source: "stringified-conditions" },
                    },
                  ],
                },
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, {
        device: "mobile",
        touch: true,
        country: "nl",
      });

      expect(result.features.feature1.traffic[0].variableOverrides?.config[0].conditions).toEqual(
        "*",
      );
      expect(result.features.feature1.traffic[0].variableOverrides?.config[1].conditions).toEqual(
        "*",
      );
    });

    test("multiple traffic entries still apply consecutive * dedupe", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
          mobile: {
            conditions: [{ attribute: "device", operator: "equals", value: "mobile" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [
              {
                key: "rule1",
                conditions: "web",
                percentage: 50000,
                variableOverrides: {
                  config: [{ conditions: "mobile", value: { source: "rule1" } }],
                },
              },
              {
                key: "rule2",
                conditions: "web",
                percentage: 50000,
                variableOverrides: {
                  config: [{ conditions: "mobile", value: { source: "rule2" } }],
                },
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, {
        platform: "web",
        device: "mobile",
      });

      expect(result.features.feature1.traffic).toHaveLength(1);
      expect(result.features.feature1.traffic[0].key).toEqual("rule1");
      expect(result.features.feature1.traffic[0].variableOverrides?.config[0].conditions).toEqual(
        "*",
      );
    });

    test("does not mutate original datafile traffic variableOverrides", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          mobile: {
            conditions: [{ attribute: "device", operator: "equals", value: "mobile" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [
              {
                key: "rule1",
                conditions: "*",
                percentage: 100000,
                variableOverrides: {
                  config: [{ conditions: "mobile", value: { source: "mobile" } }],
                },
              },
            ],
          },
        },
      };

      const original = JSON.stringify(datafile);

      applyContextToDatafile(datafile, { device: "mobile" });

      expect(JSON.stringify(datafile)).toEqual(original);
    });
  });

  describe("features with variations and variableOverrides", function () {
    test("variableOverride with matching segments becomes *", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [],
            variations: [
              {
                value: "control",
                variableOverrides: {
                  color: [
                    {
                      value: "red",
                      conditions: "web",
                    },
                  ],
                },
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web" });

      expect(
        result.features.feature1.variations?.[0].variableOverrides?.color[0].conditions,
      ).toEqual("*");
    });

    test("variableOverride with non-matching segments remains", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [],
            variations: [
              {
                value: "control",
                variableOverrides: {
                  color: [
                    {
                      value: "red",
                      conditions: "web",
                    },
                  ],
                },
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "mobile" });

      expect(
        result.features.feature1.variations?.[0].variableOverrides?.color[0].conditions,
      ).toEqual({ or: [] });
    });

    test("variableOverride with matching conditions becomes *", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {},
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [],
            variations: [
              {
                value: "control",
                variableOverrides: {
                  color: [
                    {
                      value: "red",
                      conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
                    },
                  ],
                },
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web" });

      expect(
        result.features.feature1.variations?.[0].variableOverrides?.color[0].conditions,
      ).toEqual("*");
    });

    test("variableOverride with non-matching conditions remains", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {},
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [],
            variations: [
              {
                value: "control",
                variableOverrides: {
                  color: [
                    {
                      value: "red",
                      conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
                    },
                  ],
                },
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "mobile" });

      expect(
        result.features.feature1.variations?.[0].variableOverrides?.color[0].conditions,
      ).toEqual({ or: [] });
    });

    test("variableOverride with array of segments", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
          chrome: {
            conditions: [{ attribute: "browser", operator: "equals", value: "chrome" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [],
            variations: [
              {
                value: "control",
                variableOverrides: {
                  color: [
                    {
                      value: "red",
                      conditions: ["web", "chrome"],
                    },
                  ],
                },
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web", browser: "chrome" });

      expect(
        result.features.feature1.variations?.[0].variableOverrides?.color[0].conditions,
      ).toEqual("*");
    });

    test("variableOverride with AND group segments", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
          chrome: {
            conditions: [{ attribute: "browser", operator: "equals", value: "chrome" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [],
            variations: [
              {
                value: "control",
                variableOverrides: {
                  color: [
                    {
                      value: "red",
                      conditions: { and: ["web", "chrome"] },
                    },
                  ],
                },
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web", browser: "chrome" });

      expect(
        result.features.feature1.variations?.[0].variableOverrides?.color[0].conditions,
      ).toEqual("*");
    });

    test("variableOverride with OR group segments", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
          mobile: {
            conditions: [{ attribute: "platform", operator: "equals", value: "mobile" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [],
            variations: [
              {
                value: "control",
                variableOverrides: {
                  color: [
                    {
                      value: "red",
                      conditions: { or: ["web", "mobile"] },
                    },
                  ],
                },
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web" });

      expect(
        result.features.feature1.variations?.[0].variableOverrides?.color[0].conditions,
      ).toEqual("*");
    });

    test("variableOverride with AND conditions", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {},
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [],
            variations: [
              {
                value: "control",
                variableOverrides: {
                  color: [
                    {
                      value: "red",
                      conditions: {
                        and: [
                          { attribute: "platform", operator: "equals", value: "web" },
                          { attribute: "browser", operator: "equals", value: "chrome" },
                        ],
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web", browser: "chrome" });

      expect(
        result.features.feature1.variations?.[0].variableOverrides?.color[0].conditions,
      ).toEqual("*");
    });

    test("variableOverride with OR conditions", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {},
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [],
            variations: [
              {
                value: "control",
                variableOverrides: {
                  color: [
                    {
                      value: "red",
                      conditions: {
                        or: [
                          { attribute: "platform", operator: "equals", value: "web" },
                          { attribute: "platform", operator: "equals", value: "mobile" },
                        ],
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web" });

      expect(
        result.features.feature1.variations?.[0].variableOverrides?.color[0].conditions,
      ).toEqual("*");
    });

    test("multiple variableOverrides for same variable", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
          mobile: {
            conditions: [{ attribute: "platform", operator: "equals", value: "mobile" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [],
            variations: [
              {
                value: "control",
                variableOverrides: {
                  color: [
                    {
                      value: "red",
                      conditions: "web",
                    },
                    {
                      value: "blue",
                      conditions: "mobile",
                    },
                  ],
                },
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web" });

      expect(
        result.features.feature1.variations?.[0].variableOverrides?.color[0].conditions,
      ).toEqual("*");
      expect(
        result.features.feature1.variations?.[0].variableOverrides?.color[1].conditions,
      ).toEqual({ or: [] });
    });

    test("multiple variables with variableOverrides", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [],
            variations: [
              {
                value: "control",
                variableOverrides: {
                  color: [
                    {
                      value: "red",
                      conditions: "web",
                    },
                  ],
                  size: [
                    {
                      value: "large",
                      conditions: "web",
                    },
                  ],
                },
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web" });

      expect(
        result.features.feature1.variations?.[0].variableOverrides?.color[0].conditions,
      ).toEqual("*");
      expect(
        result.features.feature1.variations?.[0].variableOverrides?.size[0].conditions,
      ).toEqual("*");
    });

    test("multiple variations with variableOverrides", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
          mobile: {
            conditions: [{ attribute: "platform", operator: "equals", value: "mobile" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [],
            variations: [
              {
                value: "control",
                variableOverrides: {
                  color: [
                    {
                      value: "red",
                      conditions: "web",
                    },
                  ],
                },
              },
              {
                value: "treatment",
                variableOverrides: {
                  color: [
                    {
                      value: "blue",
                      conditions: "mobile",
                    },
                  ],
                },
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web" });

      expect(
        result.features.feature1.variations?.[0].variableOverrides?.color[0].conditions,
      ).toEqual("*");
      expect(
        result.features.feature1.variations?.[1].variableOverrides?.color[0].conditions,
      ).toEqual({ or: [] });
    });
  });

  describe("complex nested scenarios", function () {
    test("feature with force, traffic, and variations", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
          chrome: {
            conditions: [{ attribute: "browser", operator: "equals", value: "chrome" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [
              {
                key: "rule1",
                conditions: "web",
                percentage: 100000,
              },
            ],
            force: [
              {
                conditions: "chrome",
                variation: "treatment",
              },
            ],
            variations: [
              {
                value: "control",
                variableOverrides: {
                  color: [
                    {
                      value: "red",
                      conditions: "web",
                    },
                  ],
                },
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web", browser: "chrome" });

      expect(result.features.feature1.traffic[0].conditions).toEqual("*");
      expect(result.features.feature1.force?.[0].conditions).toEqual("*");
      expect(
        result.features.feature1.variations?.[0].variableOverrides?.color[0].conditions,
      ).toEqual("*");
    });

    test("multiple features with different scoping results", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
          mobile: {
            conditions: [{ attribute: "platform", operator: "equals", value: "mobile" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [
              {
                key: "rule1",
                conditions: "web",
                percentage: 100000,
              },
            ],
          },
          feature2: {
            bucketBy: ["userId"],
            traffic: [
              {
                key: "rule1",
                conditions: "mobile",
                percentage: 100000,
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web" });

      expect(result.features.feature1.traffic[0].conditions).toEqual("*");
      expect(result.features.feature2.traffic[0].conditions).toEqual({ or: [] });
    });

    test("segment used in multiple places - context applied everywhere", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [
              {
                key: "rule1",
                conditions: "web",
                percentage: 100000,
              },
            ],
            force: [
              {
                conditions: "web",
                variation: "treatment",
              },
            ],
            variations: [
              {
                value: "control",
                variableOverrides: {
                  color: [
                    {
                      value: "red",
                      conditions: "web",
                    },
                  ],
                },
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web" });

      expect(result.segments).toEqual({});
      expect(result.features.feature1.traffic[0].conditions).toEqual("*");
      expect(result.features.feature1.force?.[0].conditions).toEqual("*");
      expect(
        result.features.feature1.variations?.[0].variableOverrides?.color[0].conditions,
      ).toEqual("*");
    });

    test("nested AND/OR segments in force and traffic", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
          chrome: {
            conditions: [{ attribute: "browser", operator: "equals", value: "chrome" }],
          },
          mobile: {
            conditions: [{ attribute: "platform", operator: "equals", value: "mobile" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [
              {
                key: "rule1",
                conditions: {
                  and: ["web", "chrome"],
                },
                percentage: 100000,
              },
            ],
            force: [
              {
                conditions: {
                  or: ["web", "mobile"],
                },
                variation: "treatment",
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web", browser: "chrome" });

      expect(result.features.feature1.traffic[0].conditions).toEqual("*");
      expect(result.features.feature1.force?.[0].conditions).toEqual("*");
    });

    test("nested AND/OR conditions in force and variableOverrides", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {},
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [],
            force: [
              {
                conditions: {
                  and: [
                    { attribute: "platform", operator: "equals", value: "web" },
                    { attribute: "browser", operator: "equals", value: "chrome" },
                  ],
                },
                variation: "treatment",
              },
            ],
            variations: [
              {
                value: "control",
                variableOverrides: {
                  color: [
                    {
                      value: "red",
                      conditions: {
                        or: [
                          { attribute: "platform", operator: "equals", value: "web" },
                          { attribute: "platform", operator: "equals", value: "mobile" },
                        ],
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web", browser: "chrome" });

      expect(result.features.feature1.force?.[0].conditions).toEqual("*");
      expect(
        result.features.feature1.variations?.[0].variableOverrides?.color[0].conditions,
      ).toEqual("*");
    });
  });

  describe("edge cases", function () {
    test("feature without force, traffic, or variations", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {},
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [],
          },
        },
      };

      const result = applyContextToDatafile(datafile, {});

      expect(result.features.feature1).toBeDefined();
      expect(result.features.feature1.traffic).toEqual([]);
    });

    test("feature with empty force array", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {},
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [],
            force: [],
          },
        },
      };

      const result = applyContextToDatafile(datafile, {});

      expect(result.features.feature1.force).toEqual([]);
    });

    test("feature with empty variations array", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {},
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [],
            variations: [],
          },
        },
      };

      const result = applyContextToDatafile(datafile, {});

      expect(result.features.feature1.variations).toEqual([]);
    });

    test("variation without variableOverrides", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {},
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [],
            variations: [
              {
                value: "control",
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, {});

      expect(result.features.feature1.variations?.[0].variableOverrides).toBeUndefined();
    });

    test("variation with empty variableOverrides object", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {},
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [],
            variations: [
              {
                value: "control",
                variableOverrides: {},
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, {});

      expect(result.features.feature1.variations?.[0].variableOverrides).toEqual({});
    });

    test("variableOverride with empty segments array", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {},
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [],
            variations: [
              {
                value: "control",
                variableOverrides: {
                  color: [
                    {
                      value: "red",
                      conditions: [],
                    },
                  ],
                },
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, {});

      expect(
        result.features.feature1.variations?.[0].variableOverrides?.color[0].conditions,
      ).toEqual({ or: [] });
    });

    test("force combines segment and attribute conditions with AND", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [],
            force: [
              {
                conditions: ["web", { attribute: "browser", operator: "equals", value: "chrome" }],

                variation: "treatment",
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web" });

      expect(result.features.feature1.force?.[0].conditions).toEqual([
        { attribute: "browser", operator: "equals", value: "chrome" },
      ]);
    });

    test("traffic with * segments initially - consecutive removal still works", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {},
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [
              {
                key: "rule1",
                conditions: "*",
                percentage: 50000,
              },
              {
                key: "rule2",
                conditions: "*",
                percentage: 50000,
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, {});

      expect(result.features.feature1.traffic).toHaveLength(1);
    });

    test("segment that becomes * is removed even if referenced elsewhere", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [
              {
                key: "rule1",
                conditions: "web",
                percentage: 100000,
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web" });

      expect(result.segments).toEqual({});
      expect(result.features.feature1.traffic[0].conditions).toEqual("*");
    });

    test("context with extra attributes not in segments", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
        },
        features: {},
      };

      const result = applyContextToDatafile(datafile, {
        platform: "web",
        extraAttribute: "extraValue",
      });

      expect(result.segments).toEqual({});
    });

    test("datafile with all segments matching context", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
          chrome: {
            conditions: [{ attribute: "browser", operator: "equals", value: "chrome" }],
          },
        },
        features: {},
      };

      const result = applyContextToDatafile(datafile, { platform: "web", browser: "chrome" });

      expect(result.segments).toEqual({});
    });

    test("datafile with no segments matching context", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
          chrome: {
            conditions: [{ attribute: "browser", operator: "equals", value: "chrome" }],
          },
        },
        features: {},
      };

      const result = applyContextToDatafile(datafile, {
        platform: "mobile",
        browser: "safari",
      });

      expect(result.segments.web).toBeDefined();
      expect(result.segments.chrome).toBeDefined();
    });

    test("feature with multiple traffic entries becoming * consecutively", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [
              {
                key: "rule1",
                conditions: "web",
                percentage: 25000,
              },
              {
                key: "rule2",
                conditions: "web",
                percentage: 25000,
              },
              {
                key: "rule3",
                conditions: "web",
                percentage: 25000,
              },
              {
                key: "rule4",
                conditions: "web",
                percentage: 25000,
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web" });

      expect(result.features.feature1.traffic).toHaveLength(1);
      expect(result.features.feature1.traffic[0].key).toEqual("rule1");
    });

    test("variableOverride with segments that become * after segment removal", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [],
            variations: [
              {
                value: "control",
                variableOverrides: {
                  color: [
                    {
                      value: "red",
                      conditions: "web",
                    },
                  ],
                },
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web" });

      expect(result.segments).toEqual({});
      expect(
        result.features.feature1.variations?.[0].variableOverrides?.color[0].conditions,
      ).toEqual("*");
    });
  });

  describe("integration scenarios", function () {
    test("complete datafile with all feature types", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
          chrome: {
            conditions: [{ attribute: "browser", operator: "equals", value: "chrome" }],
          },
          mobile: {
            conditions: [{ attribute: "platform", operator: "equals", value: "mobile" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [
              {
                key: "rule1",
                conditions: "web",
                percentage: 100000,
              },
            ],
            force: [
              {
                conditions: "chrome",
                variation: "treatment",
              },
            ],
            variations: [
              {
                value: "control",
                variableOverrides: {
                  color: [
                    {
                      value: "red",
                      conditions: "web",
                    },
                  ],
                },
              },
            ],
          },
          feature2: {
            bucketBy: ["userId"],
            traffic: [
              {
                key: "rule1",
                conditions: "mobile",
                percentage: 100000,
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web", browser: "chrome" });

      expect(result.segments.web).toBeUndefined();
      expect(result.segments.chrome).toBeUndefined();
      expect(result.segments.mobile).toBeDefined();

      expect(result.features.feature1.traffic[0].conditions).toEqual("*");
      expect(result.features.feature1.force?.[0].conditions).toEqual("*");
      expect(
        result.features.feature1.variations?.[0].variableOverrides?.color[0].conditions,
      ).toEqual("*");

      expect(result.features.feature2.traffic[0].conditions).toEqual({ or: [] });
    });

    test("datafile with deeply nested conditions and segments", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
          chrome: {
            conditions: [{ attribute: "browser", operator: "equals", value: "chrome" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [
              {
                key: "rule1",
                conditions: {
                  and: [
                    "web",
                    {
                      or: ["chrome", "web"],
                    },
                  ],
                },
                percentage: 100000,
              },
            ],
            force: [
              {
                conditions: {
                  and: [
                    { attribute: "platform", operator: "equals", value: "web" },
                    {
                      or: [
                        { attribute: "browser", operator: "equals", value: "chrome" },
                        { attribute: "browser", operator: "equals", value: "firefox" },
                      ],
                    },
                  ],
                },
                variation: "treatment",
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, { platform: "web", browser: "chrome" });

      expect(result.features.feature1.traffic[0].conditions).toEqual("*");
      expect(result.features.feature1.force?.[0].conditions).toEqual("*");
    });

    test("datafile specialization preserves NOT rules as non-broadening expressions", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
          chrome: {
            conditions: [{ attribute: "browser", operator: "equals", value: "chrome" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [
              {
                key: "not-web",
                conditions: {
                  not: ["web"],
                },
                percentage: 100000,
              },
              {
                key: "not-web-and-chrome",
                conditions: {
                  not: ["web", "chrome"],
                },
                percentage: 100000,
              },
            ],
          },
        },
      };

      const webResult = applyContextToDatafile(datafile, { platform: "web" });

      expect(webResult.features.feature1.traffic[0].conditions).toEqual({ or: [] });
      expect(webResult.features.feature1.traffic[1].conditions).toEqual({
        not: ["chrome"],
      });

      const webChromeResult = applyContextToDatafile(datafile, {
        platform: "web",
        browser: "chrome",
      });

      expect(webChromeResult.features.feature1.traffic[0].conditions).toEqual({
        or: [],
      });
      expect(webChromeResult.features.feature1.traffic[1].conditions).toEqual({
        or: [],
      });
    });

    test("datafile immutability - original not modified", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          web: {
            conditions: [{ attribute: "platform", operator: "equals", value: "web" }],
          },
        },
        features: {
          feature1: {
            bucketBy: ["userId"],
            traffic: [
              {
                key: "rule1",
                conditions: "web",
                percentage: 100000,
              },
            ],
          },
        },
      };

      const originalSegments = JSON.stringify(datafile.segments);
      const originalTraffic = JSON.stringify(datafile.features.feature1.traffic);

      applyContextToDatafile(datafile, { platform: "web" });

      expect(JSON.stringify(datafile.segments)).toEqual(originalSegments);
      expect(JSON.stringify(datafile.features.feature1.traffic)).toEqual(originalTraffic);
    });

    test("refreshes feature and global variable hashes after specialization", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {},
        features: {
          feature1: {
            bucketBy: "userId",
            hash: "source-feature",
            force: [
              {
                conditions: [{ attribute: "country", operator: "equals", value: "nl" }],
                enabled: true,
              },
            ],
            traffic: [],
          },
        },
        variables: {
          message: {
            type: "string",
            defaultValue: "default",
            hash: "source-variable",
            overrides: [
              {
                key: "nl",
                conditions: [{ attribute: "country", operator: "equals", value: "nl" }],
                value: "Hallo",
              },
            ],
          },
        },
      };

      const nl = applyContextToDatafile(datafile, { country: "nl" });
      const nlAgain = applyContextToDatafile(nl, { country: "nl" });
      const de = applyContextToDatafile(datafile, { country: "de" });

      expect(nl.features.feature1.hash).not.toBe("source-feature");
      expect(nl.variables?.message.hash).not.toBe("source-variable");
      expect(nl.features.feature1.hash).not.toBe(de.features.feature1.hash);
      expect(nl.variables?.message.hash).not.toBe(de.variables?.message.hash);
      expect(nlAgain.features.feature1.hash).toBe(nl.features.feature1.hash);
      expect(nlAgain.variables?.message.hash).toBe(nl.variables?.message.hash);
    });

    test("specializes both selectors on a flattened nested global variable override", function () {
      const datafile: DatafileContent = {
        schemaVersion: "2",
        revision: "unknown",
        segments: {
          mobile: {
            conditions: [{ attribute: "device", operator: "equals", value: "mobile" }],
          },
        },
        features: {},
        variables: {
          banner: {
            type: "string",
            defaultValue: "default",
            overrides: [
              {
                key: "mobile",
                keyPath: ["netherlands", "mobile"],
                conditions: [{ attribute: "country", operator: "equals", value: "nl" }, "mobile"],

                value: "Welkom",
              },
            ],
          },
        },
      };

      const result = applyContextToDatafile(datafile, {
        country: "nl",
        device: "mobile",
      });
      const override = result.variables?.banner.overrides?.[0];

      expect(override?.conditions).toBe("*");
      expect(override?.conditions).toBe("*");
      expect(override?.keyPath).toEqual(["netherlands", "mobile"]);
    });
  });

  describe("schemas", function () {
    const operation = (field: string, maxLength: number) => ({
      op: "set",
      path: ["properties", field, "maxLength"],
      value: maxLength,
    });
    function datafile(): DatafileContent {
      const content = {
        schemaVersion: "4",
        revision: "1",
        segments: {
          netherlands: { conditions: [{ attribute: "country", operator: "equals", value: "nl" }] },
          paying: { conditions: [{ attribute: "plan", operator: "equals", value: "paid" }] },
        },
        features: {},
      } as DatafileContent;
      content.schemas = buildSchemasSection(
        ["form", "plain"],
        {
          form: {
            type: "object",
            properties: { name: { type: "string" }, code: { type: "string" } },
            mutations: [
              {
                key: "dutch",
                conditions: "netherlands",
                mutate: { "properties.name.maxLength": 2 },
              },
              { key: "paying", conditions: "paying", mutate: { "properties.code.maxLength": 4 } },
            ],
          },
          plain: { type: "string", maxLength: 8 },
        },
        { stringify: true },
        createDatafileHasher(content),
      );
      return content;
    }

    test("a segment only a schema reads is specialised, and kept while the schema still reads it", function () {
      const original = datafile();
      const result = applyContextToDatafile(original, { country: "nl" });

      // Every Dutch value matches here, so the schema no longer reads netherlands. It still reads paying.
      expect(Object.keys(result.segments)).toEqual(["paying"]);
      expect(result.schemas!.form.mutations).toEqual([
        { key: "dutch", conditions: "*", operations: [operation("name", 2)] },
        { key: "paying", conditions: "paying", operations: [operation("code", 4)] },
      ]);

      // Applications of this target need not pass the country the target already has.
      const codes = (context: Record<string, string>, value: unknown) =>
        (
          createSchemas(
            createFeaturevisor({ datafile: result, context, logLevel: "fatal" }),
          ).validate("form", value).issues || []
        ).map((issue) => `${issue.path.join(".")} ${issue.code}`);
      expect(codes({}, { name: "abcd" })).toEqual(["name maxLength"]);
      expect(codes({ plan: "paid" }, { name: "ab", code: "abcde" })).toEqual(["code maxLength"]);
      expect(codes({}, { name: "ab", code: "abcde" })).toEqual([]);

      // Hashes follow the conditions, and a schema without any keeps its own.
      expect(result.schemas!.form.hash).not.toBe(original.schemas!.form.hash);
      expect(result.schemas!.plain).toEqual(original.schemas!.plain);
    });
  });
});
