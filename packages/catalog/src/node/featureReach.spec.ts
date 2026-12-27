import { allConditionsAreMatched } from "@featurevisor/sdk";
import type { ParsedFeature } from "@featurevisor/types";

import {
  createReachReader,
  createRolloutReader,
  getFeatureEnvironmentStatus,
  getRollouts,
  NO_ENVIRONMENT,
  readConditions,
  type Reach,
} from "./featureReach";

const ENVIRONMENTS = ["staging", "production"];

/** A feature with rules per environment, everything else as authored projects leave it out */
function feature(
  key: string,
  rules: Record<string, Array<{ conditions: unknown; percentage: number }>>,
  extra: Partial<ParsedFeature> = {},
): ParsedFeature {
  return {
    key,
    description: key,
    bucketBy: "userId",
    rules: Object.fromEntries(
      Object.entries(rules).map(([environment, list]) => [
        environment,
        list.map((rule, index) => ({ key: `r${index}`, ...rule })),
      ]),
    ),
    ...extra,
  } as ParsedFeature;
}

function everywhere(conditions: unknown, percentage: number) {
  return {
    staging: [{ conditions, percentage }],
    production: [{ conditions, percentage }],
  };
}

function reachesOf(
  features: ParsedFeature[],
  segments: Record<string, { conditions: unknown }> = {},
  options: { environments?: string[]; inheritEnvironments?: Record<string, { from: string }> } = {},
) {
  const environments = "environments" in options ? options.environments : ENVIRONMENTS;
  const reachOf = createReachReader({
    features: Object.fromEntries(features.map((entry) => [entry.key, entry])),
    segments,
    inheritEnvironments: options.inheritEnvironments,
  });
  // Each feature's reach in every environment, and the status the export gives it
  return Object.fromEntries(
    features.map(({ key }) => {
      const reachIn = (environment: string) => reachOf(key, environment);
      const reach = Object.fromEntries(
        (environments?.length ? environments : [NO_ENVIRONMENT]).map((environment) => [
          environment,
          reachIn(environment),
        ]),
      );
      return [key, { reach, status: getFeatureEnvironmentStatus(reachIn, environments) }];
    }),
  );
}

const liveChatOff = feature("liveChat", {
  staging: [{ conditions: "*", percentage: 100 }],
  production: [{ conditions: "*", percentage: 0 }],
});

describe("feature reach", () => {
  it("turns a feature off in production when its root conditions require a feature off there", () => {
    const reaches = reachesOf([
      liveChatOff,
      feature("chatFileUpload", everywhere("*", 50), { conditions: [{ feature: "liveChat" }] }),
    ]);

    expect(reaches.chatFileUpload.reach.production).toBe("none");
    expect(reaches.chatFileUpload.reach.staging).toBe("some");
    expect(reaches.chatFileUpload.status).toEqual({
      environmentStatus: "other",
      environmentStatusEnvironment: "production",
    });
  });

  it("follows the requirement through a segment, and a segment inside a segment", () => {
    const segments = {
      chatting: { conditions: [{ feature: "liveChat" }] },
      chattingCustomers: { conditions: { and: ["chatting", "*"] } },
    };
    const reaches = reachesOf(
      [
        liveChatOff,
        feature("direct", everywhere("chatting", 100)),
        feature("nested", everywhere(["chattingCustomers"], 100)),
      ],
      segments,
    );

    expect(reaches.direct.reach.production).toBe("none");
    expect(reaches.nested.reach.production).toBe("none");
  });

  it("stays available when another rule above 0% lets users through", () => {
    const reaches = reachesOf([
      liveChatOff,
      feature("chatFileUpload", {
        staging: [{ conditions: "*", percentage: 100 }],
        production: [
          { conditions: [{ feature: "liveChat" }], percentage: 100 },
          {
            conditions: [{ attribute: "country", operator: "equals", value: "nl" }],
            percentage: 20,
          },
        ],
      }),
    ]);

    expect(reaches.chatFileUpload.reach.production).toBe("some");
  });

  it("stays available when an attribute may pass the requirement in an or", () => {
    const reaches = reachesOf([
      liveChatOff,
      feature(
        "chatFileUpload",
        everywhere(
          {
            or: [{ feature: "liveChat" }, { attribute: "plan", operator: "equals", value: "pro" }],
          },
          100,
        ),
      ),
    ]);

    expect(reaches.chatFileUpload.reach.production).toBe("some");
  });

  it("reads enabled: false against a parent on for everyone, and not against a partial one", () => {
    const parentEveryone = feature("experimentA", everywhere("*", 100));
    const parentHalf = feature("experimentB", everywhere("*", 50));
    const reaches = reachesOf([
      parentEveryone,
      parentHalf,
      feature("afterA", everywhere([{ feature: "experimentA", enabled: false }], 100)),
      feature("afterB", everywhere([{ feature: "experimentB", enabled: false }], 100)),
    ]);

    expect(reaches.experimentA.reach.production).toBe("everyone");
    expect(reaches.afterA.reach.production).toBe("none");
    expect(reaches.afterB.reach.production).toBe("some");
  });

  it("does not count a parent at 100% for everyone when a force entry turns it off", () => {
    const reaches = reachesOf([
      feature("experimentA", everywhere("*", 100), {
        force: {
          production: [
            {
              conditions: [{ attribute: "userId", operator: "equals", value: "user-1" }],
              enabled: false,
            },
          ],
        },
      }),
      feature("afterA", everywhere([{ feature: "experimentA", enabled: false }], 100)),
    ]);

    expect(reaches.experimentA.reach.production).toBe("some");
    expect(reaches.experimentA.reach.staging).toBe("everyone");
    expect(reaches.afterA.reach.production).toBe("some");
    expect(reaches.afterA.reach.staging).toBe("none");
  });

  describe("a force entry for everyone", () => {
    const tester = { attribute: "userId", operator: "equals", value: "user-1" } as const;
    const forced = (key: string, force: unknown[], more: Partial<ParsedFeature> = {}) =>
      feature(key, everywhere("*", 100), {
        ...more,
        force: { production: force } as ParsedFeature["force"],
      });
    const off = { conditions: "*", enabled: false };

    it("switches a feature off along with those that need it", () => {
      const reaches = reachesOf([
        forced("checkout", [off]),
        feature("vouchers", everywhere([{ feature: "checkout" }], 100)),
      ]);
      expect(reaches.checkout.reach).toEqual({ staging: "everyone", production: "none" });
      expect(reaches.vouchers.reach).toEqual({ staging: "everyone", production: "none" });
      expect(reaches.checkout.status.environmentStatus).toBe("other");
    });

    it("counts for whoever no entry before it matches", () => {
      const reaches = reachesOf([
        forced("tested", [{ conditions: [tester], enabled: true }, off]),
        forced("unreached", [{ conditions: "*", variation: "treatment" }, off]),
        forced("undecided", [{ conditions: [tester], enabled: false }]),
      ]);
      expect(reaches.tested.reach.production).toBe("none");
      // The first of them matches, and leaves the flag to the rules
      expect(reaches.unreached.reach.production).toBe("everyone");
      expect(reaches.undecided.reach.production).toBe("some");
    });

    it("switches a feature on whatever it requires", () => {
      const on = { conditions: "*", enabled: true };
      const conditions = { feature: "missing" };
      const reaches = reachesOf([
        forced("open", [on], { conditions }),
        forced("mostly", [{ conditions: [tester], enabled: false }, on], { conditions }),
      ]);
      expect(reaches.open.reach).toEqual({ staging: "none", production: "everyone" });
      expect(reaches.mostly.reach.production).toBe("some");
    });
  });

  it("reads archived, missing and unexposed parents as off", () => {
    const reaches = reachesOf([
      feature("archivedParent", everywhere("*", 100), { archived: true }),
      feature("hiddenParent", everywhere("*", 100), { expose: { production: false } }),
      feature("needsArchived", everywhere([{ feature: "archivedParent" }], 100)),
      feature("needsMissing", everywhere([{ feature: "missingParent" }], 100)),
      feature("needsHidden", everywhere([{ feature: "hiddenParent" }], 100)),
      feature("avoidsMissing", everywhere([{ feature: "missingParent", enabled: false }], 100)),
      feature("avoidsHidden", everywhere([{ feature: "hiddenParent", enabled: false }], 100)),
    ]);

    expect(reaches.needsArchived.reach.production).toBe("none");
    expect(reaches.needsMissing.reach.production).toBe("none");
    expect(reaches.needsHidden.reach.production).toBe("none");
    expect(reaches.needsHidden.reach.staging).toBe("everyone");
    expect(reaches.avoidsMissing.reach.production).toBe("everyone");
    expect(reaches.avoidsHidden.reach.production).toBe("everyone");
    expect(reaches.avoidsHidden.reach.staging).toBe("none");
  });

  it("follows a chain of requirements", () => {
    const reaches = reachesOf([
      liveChatOff,
      feature("chatFileUpload", everywhere([{ feature: "liveChat" }], 100)),
      feature("chatImages", everywhere([{ feature: "chatFileUpload" }], 100)),
    ]);

    expect(reaches.chatFileUpload.reach.production).toBe("none");
    expect(reaches.chatImages.reach.production).toBe("none");
    expect(reaches.chatImages.reach.staging).toBe("everyone");
  });

  it("puts a feature whose parent is on in staging only outside production", () => {
    const reaches = reachesOf([
      liveChatOff,
      feature("chatFileUpload", everywhere([{ feature: "liveChat" }], 100)),
    ]);

    expect(reaches.chatFileUpload.status.environmentStatus).toBe("other");
  });

  it("never reaches a rule after one every context matches", () => {
    const reaches = reachesOf([
      feature("paused", {
        staging: [{ conditions: "*", percentage: 100 }],
        production: [
          { conditions: "*", percentage: 0 },
          {
            conditions: [{ attribute: "country", operator: "equals", value: "nl" }],
            percentage: 100,
          },
        ],
      }),
    ]);

    expect(reaches.paused.reach.production).toBe("none");
  });

  it("stops the walk at a 0% rule that a parent on for everyone lets everyone into", () => {
    const reaches = reachesOf([
      feature("beta", everywhere("*", 100)),
      feature("checkout", {
        staging: [{ conditions: "*", percentage: 100 }],
        production: [
          { conditions: [{ feature: "beta" }], percentage: 0 },
          { conditions: "*", percentage: 100 },
        ],
      }),
    ]);

    expect(reaches.checkout.reach.production).toBe("none");
  });

  it("reads rules a production environment inherits from staging", () => {
    const reaches = reachesOf(
      [
        feature("liveChat", { staging: [{ conditions: "*", percentage: 0 }] }),
        feature("chatFileUpload", {
          staging: [{ conditions: [{ feature: "liveChat" }], percentage: 100 }],
        }),
      ],
      {},
      { inheritEnvironments: { production: { from: "staging" } } },
    );

    expect(reaches.chatFileUpload.reach.production).toBe("none");
  });

  it("gives a feature without rules in production a status of its own", () => {
    const reaches = reachesOf([
      feature("stagingOnly", { staging: [{ conditions: "*", percentage: 50 }] }),
      feature("noRules", {}),
    ]);

    expect(reaches.stagingOnly.status.environmentStatus).toBe("other");
    expect(reaches.noRules.status.environmentStatus).toBe("disabled");
  });

  it("reads other environments only when production has no reach", () => {
    const asked: string[] = [];
    const reachIn = (reaches: Record<string, Reach>) => (environment: string) => {
      asked.push(environment);
      return reaches[environment];
    };
    const environments = ["dev", "staging", "production"];

    expect(
      getFeatureEnvironmentStatus(
        reachIn({ dev: "none", staging: "none", production: "some" }),
        environments,
      ).environmentStatus,
    ).toBe("production");
    expect(asked).toEqual(["production"]);

    asked.length = 0;
    expect(
      getFeatureEnvironmentStatus(
        reachIn({ dev: "everyone", staging: "none", production: "none" }),
        environments,
      ).environmentStatus,
    ).toBe("other");
    // The first other environment that reaches anyone settles it
    expect(asked).toEqual(["production", "dev"]);
  });

  it("works without environments", () => {
    const flat = (key: string, rules: unknown[], extra: Partial<ParsedFeature> = {}) =>
      ({ key, description: key, bucketBy: "userId", rules, ...extra }) as ParsedFeature;
    const reaches = reachesOf(
      [
        flat("liveChat", [{ key: "everyone", conditions: "*", percentage: 0 }]),
        flat("chatFileUpload", [
          { key: "everyone", conditions: [{ feature: "liveChat" }], percentage: 100 },
        ]),
      ],
      {},
      { environments: undefined },
    );

    expect(reaches.chatFileUpload.reach[NO_ENVIRONMENT]).toBe("none");
    expect(reaches.chatFileUpload.status).toEqual({
      environmentStatus: "disabled",
    });
    expect(reaches.liveChat.status).toEqual({
      environmentStatus: "disabled",
    });
  });

  it("ends on a cycle with unknown", () => {
    const reaches = reachesOf([
      feature("a", everywhere([{ feature: "b" }], 100)),
      feature("b", everywhere([{ feature: "a" }], 100)),
    ]);

    expect(reaches.a.reach.production).toBe("some");
    expect(reaches.b.reach.production).toBe("some");
  });

  it("reads empty groups as false, not included", () => {
    const lookup = {
      featureReach: () => undefined,
      readSegment: () => undefined,
    };

    for (const conditions of [[], { and: [] }, { or: [] }, { not: [] }]) {
      expect(readConditions(conditions, lookup)).toBe(false);
    }
  });

  it("leaves variable and variation reads unknown", () => {
    const lookup = {
      featureReach: (): Reach => "none",
      readSegment: () => undefined,
    };

    expect(
      readConditions(
        { feature: "liveChat", variable: "label", operator: "equals", value: "x" },
        lookup,
      ),
    ).toBeUndefined();
    expect(readConditions({ variable: "limits", operator: "exists" }, lookup)).toBeUndefined();
    // Off for everyone fails a variation leaf too, since the flag part alone decides it
    expect(readConditions({ feature: "liveChat", variation: "b" }, lookup)).toBe(false);
    expect(
      readConditions(
        { feature: "liveChat", variation: "b" },
        { ...lookup, featureReach: () => "everyone" },
      ),
    ).toBeUndefined();
  });
});

/**
 * Pins the group rules to the runtime: conditions over attributes and feature leaves, each leaf
 * once, read with every combination of the values Catalog cannot know. A known reading must be
 * what the SDK answers for every combination, and an unknown one must have combinations giving
 * each answer.
 */
describe("rollouts", () => {
  function rolloutsOf(features: ParsedFeature[], key: string, environments?: string[]) {
    const rolloutOf = createRolloutReader({
      features: Object.fromEntries(features.map((entry) => [entry.key, entry])),
      segments: {},
    });
    return getRollouts((environment) => rolloutOf(key, environment), environments);
  }
  const inNetherlands = [{ attribute: "country", operator: "equals", value: "nl" }];

  it("tells everyone's share from the largest a narrower rule gives", () => {
    const checkout = feature("checkout", {
      staging: [{ conditions: "*", percentage: 100 }],
      production: [
        { conditions: inNetherlands, percentage: 50 },
        { conditions: "*", percentage: 20 },
      ],
    });
    expect(rolloutsOf([checkout], "checkout", ENVIRONMENTS)).toEqual([
      [100, 100],
      [20, 50],
    ]);
  });

  it("gives everyone nothing when only some contexts can get it", () => {
    const targeted = feature("targeted", {
      staging: [{ conditions: inNetherlands, percentage: 100 }],
      production: [
        { conditions: inNetherlands, percentage: 100 },
        { conditions: "*", percentage: 0 },
      ],
    });
    expect(rolloutsOf([targeted], "targeted", ENVIRONMENTS)).toEqual([
      [0, 100],
      [0, 100],
    ]);
  });

  it("counts what a required feature lets through", () => {
    const parent = feature("parent", everywhere("*", 20));
    const child = feature("child", everywhere("*", 100), {
      conditions: { feature: "parent" },
    } as Partial<ParsedFeature>);
    expect(rolloutsOf([parent, child], "child", ["production"])).toEqual([[0, 100]]);
    expect(rolloutsOf([liveChatOff, child], "child", ["production"])).toEqual([[0, 0]]);
  });

  it("gives one rollout without environments, and none to an archived feature", () => {
    const flat = {
      ...feature("flat", {}),
      rules: [{ key: "everyone", conditions: "*", percentage: 30 }],
    } as unknown as ParsedFeature;
    expect(rolloutsOf([flat], "flat")).toEqual([[30, 30]]);
    expect(rolloutsOf([{ ...flat, archived: true }], "flat")).toEqual([[0, 0]]);
  });
});

describe("feature reach against the SDK", () => {
  const ATTRIBUTES = ["a1", "a2", "a3"];
  const FEATURES = ["f1", "f2", "f3"];

  function random(seed: number) {
    let state = seed;
    return () => {
      state = (state * 1103515245 + 12345) % 2147483648;
      return state / 2147483648;
    };
  }

  type Leaf = { attribute: string } | { feature: string; enabled: boolean };

  function generate(next: () => number): { tree: unknown; leaves: Leaf[] } {
    const pool: Leaf[] = [
      ...ATTRIBUTES.map((attribute) => ({ attribute })),
      ...FEATURES.map((key) => ({ feature: key, enabled: next() < 0.6 })),
    ].sort(() => next() - 0.5);
    const leaves: Leaf[] = [];

    const build = (depth: number): unknown => {
      // Each leaf once, so three values decide exactly what two would. Out of leaves deep down,
      // everyone matches.
      if (!pool.length && depth >= 3) return "*";
      if (pool.length && (depth >= 3 || next() < 0.35)) {
        const leaf = pool.pop()!;
        leaves.push(leaf);
        return "attribute" in leaf
          ? { attribute: leaf.attribute, operator: "equals", value: true }
          : leaf.enabled
            ? { feature: leaf.feature }
            : { feature: leaf.feature, enabled: false };
      }
      const size = next() < 0.08 ? 0 : 1 + Math.floor(next() * 3);
      const entries = Array.from({ length: size }, () => build(depth + 1)).filter(
        (entry) => entry !== undefined,
      );
      const kind = next();
      if (kind < 0.3) return entries;
      if (kind < 0.55) return { and: entries };
      if (kind < 0.8) return { or: entries };
      return { not: entries };
    };

    return { tree: build(0), leaves };
  }

  /** The same tree as the SDK reads it, each feature leaf an attribute holding the flag */
  function forSdk(tree: unknown): unknown {
    if (typeof tree === "string") return tree;
    if (Array.isArray(tree)) return tree.map(forSdk);
    const record = tree as Record<string, unknown>;
    for (const group of ["and", "or", "not"]) {
      if (Array.isArray(record[group]))
        return { [group]: (record[group] as unknown[]).map(forSdk) };
    }
    if ("feature" in record)
      return { attribute: record.feature, operator: "equals", value: record.enabled !== false };
    return record;
  }

  function combinations(names: string[]): Array<Record<string, boolean>> {
    return names.reduce<Array<Record<string, boolean>>>(
      (all, name) =>
        all.flatMap((partial) => [
          { ...partial, [name]: true },
          { ...partial, [name]: false },
        ]),
      [{}],
    );
  }

  it("agrees on 2,000 generated conditions", () => {
    const next = random(20261215);
    const reachChoices: Reach[] = ["none", "some", "everyone"];
    let known = 0;

    for (let round = 0; round < 2000; round++) {
      const { tree } = generate(next);
      const reaches: Record<string, Reach> = Object.fromEntries(
        FEATURES.map((key) => [key, reachChoices[Math.floor(next() * 3)]]),
      );
      const reading = readConditions(tree, {
        featureReach: (key) => reaches[key],
        readSegment: () => undefined,
      });

      const unknownNames = [...ATTRIBUTES, ...FEATURES.filter((key) => reaches[key] === "some")];
      const fixed = Object.fromEntries(
        FEATURES.filter((key) => reaches[key] !== "some").map((key) => [
          key,
          reaches[key] === "everyone",
        ]),
      );
      const answers = new Set(
        combinations(unknownNames).map((values) =>
          allConditionsAreMatched(forSdk(tree) as never, { ...fixed, ...values } as never),
        ),
      );

      if (reading === undefined) {
        expect({ tree, reaches, answers: [...answers] }).toEqual({
          tree,
          reaches,
          answers: expect.arrayContaining([true, false]),
        });
      } else {
        known++;
        expect({ tree, reaches, answers: [...answers] }).toEqual({
          tree,
          reaches,
          answers: [reading],
        });
      }
    }

    // Enough of them decided without a context to mean something
    expect(known).toBeGreaterThan(400);
  });
});
