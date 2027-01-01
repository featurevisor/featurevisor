import {
  createFeaturevisor,
  type Evaluation,
  type Featurevisor,
  type FeaturevisorChildInstance,
  type FeaturevisorModule,
} from "@featurevisor/sdk";
import type { Context, DatafileContent } from "@featurevisor/types";

import { copyValue, createSignals, createValue, mergeContext, sameValue } from "./index";
import { getEngine } from "./engine";

const everyone = { key: "everyone", conditions: "*" as const, percentage: 100000 };

function datafile(overrides: Partial<DatafileContent> = {}): DatafileContent {
  return {
    schemaVersion: "4",
    revision: "1",
    segments: {
      dutch: { conditions: { attribute: "country", operator: "equals", value: "nl" } },
      pro: { conditions: { attribute: "account.plan", operator: "equals", value: "pro" } },
    },
    features: {
      checkout: { hash: "c1", bucketBy: "userId", traffic: [{ ...everyone, conditions: "dutch" }] },
      reviews: {
        hash: "r1",
        bucketBy: "userId",
        traffic: [{ key: "pro", conditions: "pro", percentage: 100000 }],
        variablesSchema: {
          settings: { type: "object", defaultValue: { currency: "EUR", limits: [1, 2] } },
        },
      },
      wishlist: {
        hash: "w1",
        bucketBy: "userId",
        traffic: [everyone],
        variations: [{ value: "control" }, { value: "treatment" }],
      },
    },
    variables: {
      banner: {
        hash: "b1",
        type: "string",
        defaultValue: "Welcome",
        overrides: [{ key: "dutch", conditions: "dutch", value: "Welkom" }],
      },
    },
    ...overrides,
  };
}

/** Counts evaluations per feature or variable, as an analytics module sees them. */
function counting(): { module: FeaturevisorModule; counts: Record<string, number> } {
  const counts: Record<string, number> = {};
  return {
    counts,
    module: {
      name: "counting",
      afterEvaluation: (evaluation: Evaluation, options) => {
        if (!options.dependencyOf) {
          const key = evaluation.featureKey || evaluation.variableKey || "?";
          counts[key] = (counts[key] || 0) + 1;
        }
        return evaluation;
      },
    } as FeaturevisorModule,
  };
}

function setup(context = {}) {
  const { module, counts } = counting();
  const f = createFeaturevisor({
    datafile: datafile(),
    logLevel: "fatal",
    context: { userId: "user-1", country: "nl", account: { plan: "free" }, ...context },
    modules: [module],
  });
  return { f, counts, signals: createSignals(f) };
}

describe("precise updates", () => {
  test("a value evaluates once, and again only when something it read changes", () => {
    const { f, counts, signals } = setup();
    const checkout = signals.flag("checkout");
    const changes: boolean[] = [];
    const stop = checkout.listen(() => changes.push(checkout.read()));

    expect(checkout.read()).toBe(true);
    expect(checkout.read()).toBe(true);
    expect(counts.checkout).toBe(1);

    // checkout reads country and userId, so a plan change asks nothing.
    f.setContext({ account: { plan: "pro" } });
    expect(counts.checkout).toBe(1);
    expect(changes).toEqual([]);

    f.setContext({ country: "de" });
    expect(changes).toEqual([false]);
    expect(counts.checkout).toBe(2);

    stop();
  });

  test("an equal answer tells nobody", () => {
    const { f, counts, signals } = setup();
    const wishlist = signals.flag("wishlist");
    let told = 0;
    wishlist.listen(() => told++);
    wishlist.read();

    // wishlist reads userId for bucketing, and stays enabled for every user, so
    // it answers again and tells nobody.
    f.setContext({ userId: "user-2" });
    f.setContext({ userId: "user-3" });

    expect(counts.wishlist).toBe(3);
    expect(told).toBe(0);
    expect(wishlist.read()).toBe(true);
    expect(counts.wishlist).toBe(3);
  });

  test("a datafile asks again only for what it changed", () => {
    const { f, counts, signals } = setup();
    const checkout = signals.flag("checkout");
    const wishlist = signals.flag("wishlist");
    checkout.listen(() => {});
    wishlist.listen(() => {});
    checkout.read();
    wishlist.read();

    f.setDatafile({
      schemaVersion: "4",
      revision: "2",
      segments: {},
      features: { wishlist: { bucketBy: "userId", hash: "new", traffic: [everyone] } },
    });
    checkout.read();
    wishlist.read();

    expect(counts).toEqual({ checkout: 1, wishlist: 2 });
  });

  test("a segment changed in a partial datafile asks again for what read it", () => {
    const { f, signals } = setup();
    const checkout = signals.flag("checkout");
    checkout.listen(() => {});
    expect(checkout.read()).toBe(true);

    f.setDatafile({
      schemaVersion: "4",
      revision: "2",
      segments: {
        dutch: { conditions: { attribute: "country", operator: "equals", value: "be" } },
      },
      features: {},
    });

    expect(checkout.read()).toBe(false);
  });

  test("sticky values ask again only for the features they name", () => {
    const { f, counts, signals } = setup();
    const checkout = signals.flag("checkout");
    const wishlist = signals.flag("wishlist");
    checkout.listen(() => {});
    wishlist.listen(() => {});
    checkout.read();
    wishlist.read();

    f.setStickyFeatures({ wishlist: { enabled: false } });

    expect(wishlist.read()).toBe(false);
    expect(checkout.read()).toBe(true);
    expect(counts).toEqual({ checkout: 1, wishlist: 2 });
  });

  test("a module that shapes the context makes every context change ask again", () => {
    const f = createFeaturevisor({
      datafile: datafile(),
      logLevel: "fatal",
      context: { userId: "user-1", ip: "1.1.1.1" },
      modules: [
        {
          name: "geo",
          beforeEvaluation: (options) => ({
            ...options,
            context: {
              ...options.context,
              country: options.context.ip === "1.1.1.1" ? "nl" : "de",
            },
          }),
        },
      ],
    });
    const checkout = createSignals(f).flag("checkout");
    checkout.listen(() => {});
    expect(checkout.read()).toBe(true);

    f.setContext({ ip: "2.2.2.2" });

    expect(checkout.read()).toBe(false);
  });

  test("a global variable follows the segments of its overrides", () => {
    const { f, signals } = setup();
    const banner = signals.variable("banner");
    banner.listen(() => {});
    expect(banner.read()).toBe("Welkom");

    f.setContext({ country: "de" });

    expect(banner.read()).toBe("Welcome");
  });

  test("sticky variables ask again only for the variables they name", () => {
    const { f, counts, signals } = setup();
    const banner = signals.variable("banner");
    const checkout = signals.flag("checkout");
    const told: unknown[] = [];
    banner.listen(() => told.push(banner.read()));
    checkout.listen(() => {});
    checkout.read();

    f.setStickyVariables({ banner: "Hallo" });

    expect(told).toEqual(["Hallo"]);
    expect(counts).toEqual({ banner: 2, checkout: 1 });
  });

  test("an SDK that names no changed keys asks every value that read an attribute", () => {
    const { f, counts, signals } = setup();
    // An SDK from before `keys`, whose context_set details carry only the context.
    const on = f.on.bind(f) as (name: string, callback: (details: unknown) => void) => () => void;
    (f as unknown as { on: typeof on }).on = (name, callback) =>
      on(
        name,
        name === "context_set"
          ? (details) => {
              const { context, replaced } = details as { context: unknown; replaced: boolean };
              callback({ context, replaced });
            }
          : callback,
      );
    const checkout = signals.flag("checkout");
    const wishlist = signals.flag("wishlist");
    checkout.listen(() => {});
    wishlist.listen(() => {});

    f.setContext({ account: { plan: "pro" } });

    expect(counts).toEqual({ checkout: 2, wishlist: 2 });
  });
});

describe("without precision", () => {
  test("precise false follows every context change, as the hooks did", () => {
    const { f, counts } = setup();
    const checkout = createSignals(f, { precise: false }).flag("checkout");
    checkout.listen(() => {});
    checkout.read();

    f.setContext({ account: { plan: "pro" } });
    checkout.read();

    expect(counts.checkout).toBe(2);
  });

  test("a flag follows datafiles naming it, and no others", () => {
    const { f, counts } = setup();
    const checkout = createSignals(f, { precise: false }).flag("checkout");
    checkout.listen(() => {});
    checkout.read();

    f.setDatafile({
      schemaVersion: "4",
      revision: "2",
      segments: {},
      features: { wishlist: { bucketBy: "userId", hash: "new", traffic: [everyone] } },
    });
    checkout.read();
    expect(counts.checkout).toBe(1);

    f.setDatafile({
      schemaVersion: "4",
      revision: "3",
      segments: {},
      features: { checkout: { bucketBy: "userId", hash: "new", traffic: [everyone] } },
    });
    checkout.read();
    expect(counts.checkout).toBe(2);
  });
});

describe("values", () => {
  test("equal objects keep the previous one", () => {
    const { f, signals } = setup({ account: { plan: "pro" } });
    const settings = signals.variable("reviews", "settings");
    settings.listen(() => {});
    const first = settings.read();

    f.setContext({ userId: "user-2" });

    expect(settings.read()).toBe(first);
  });

  test("copies give each value its own object", () => {
    const { f } = setup({ account: { plan: "pro" } });
    const settings = createSignals(f, { copy: true }).variable<{ currency: string }>(
      "reviews",
      "settings",
    );
    const value = settings.read()!;
    value.currency = "USD";

    expect(f.getVariable("reviews", "settings")).toEqual({ currency: "EUR", limits: [1, 2] });
  });

  test("frozen values throw when changed in place", () => {
    const { f } = setup({ account: { plan: "pro" } });
    const settings = createSignals(f, { freeze: true }).variable<{ limits: number[] }>(
      "reviews",
      "settings",
    );

    expect(() => {
      "use strict";
      settings.read()!.limits.push(3);
    }).toThrow();
    expect(f.getVariable("reviews", "settings")).toEqual({ currency: "EUR", limits: [1, 2] });
  });

  test("a context getter asks again when its value changes, compared by value", () => {
    const { counts, signals } = setup();
    let country = "nl";
    const checkout = signals.flag("checkout", () => ({ country }));

    expect(checkout.read()).toBe(true);
    expect(checkout.read()).toBe(true);
    expect(counts.checkout).toBe(1);

    country = "de";
    expect(checkout.read()).toBe(false);
    expect(counts.checkout).toBe(2);
  });

  test("scopes merge from the outermost, under the value's own context", () => {
    const { signals } = setup();
    const outer = signals.scope({ country: "de" });
    const inner = outer.scope({ country: "nl" });

    expect(outer.flag("checkout").read()).toBe(false);
    expect(inner.flag("checkout").read()).toBe(true);
    expect(inner.flag("checkout", { country: "be" }).read()).toBe(false);
  });

  test("from makes any getter precise", () => {
    const { f, signals } = setup();
    let computed = 0;
    const summary = signals.from((context) => {
      computed++;
      return {
        checkout: f.isEnabled("checkout", context),
        banner: f.getVariable("banner", context),
      };
    });
    summary.listen(() => {});

    expect(summary.read()).toEqual({ checkout: true, banner: "Welkom" });
    f.setContext({ account: { plan: "pro" } });
    summary.read();
    expect(computed).toBe(1);

    f.setContext({ country: "de" });
    expect(summary.read()).toEqual({ checkout: false, banner: "Welcome" });
    expect(computed).toBe(2);
  });

  test("everyFlag and someFlag stop at the first answer that decides", () => {
    const { counts, signals } = setup({ country: "de" });

    expect(signals.everyFlag(["checkout", "wishlist"]).read()).toBe(false);
    expect(counts).toEqual({ checkout: 1 });
    expect(signals.someFlag(["wishlist", "checkout"]).read()).toBe(true);
    expect(counts).toEqual({ checkout: 1, wishlist: 1 });
  });

  test("everyFlag and someFlag read every key once when none decides early", () => {
    const { counts, signals } = setup();

    // reviews needs a pro plan, and the user is on the free one.
    expect(signals.everyFlag(["checkout", "wishlist", "checkout"]).read()).toBe(true);
    expect(signals.someFlag(["reviews", "reviews"]).read()).toBe(false);
    expect(counts).toEqual({ checkout: 1, wishlist: 1, reviews: 1 });
    expect(signals.everyFlag([]).read()).toBe(true);
    expect(signals.someFlag([]).read()).toBe(false);
  });

  test("variation follows sticky values, and flags give one value per key", () => {
    const { f, signals } = setup();
    const variation = signals.variation("wishlist");
    const told: unknown[] = [];
    variation.listen(() => told.push(variation.read()));
    expect(variation.read()).toBe(null);

    f.setStickyFeatures({ wishlist: { enabled: true, variation: "treatment" } });
    expect(told).toEqual(["treatment"]);

    const [checkout, wishlist] = signals.flags(["checkout", "wishlist"]);
    expect([checkout.read(), wishlist.read()]).toEqual([true, true]);
    f.setContext({ country: "de" });
    expect([checkout.read(), wishlist.read()]).toEqual([false, true]);
  });

  test("createValue makes a precise value from any function of a context", () => {
    const { f, counts } = setup({ account: { plan: "pro" } });
    let country = "nl";
    const summary = createValue(
      f,
      (context) => ({
        checkout: f.isEnabled("checkout", context),
        settings: f.getVariable("reviews", "settings", context),
      }),
      () => ({ country }),
      { copy: true },
    );
    const told: unknown[] = [];
    summary.listen(() => told.push(summary.read()));
    const first = summary.read();

    // Nothing the answer read changed, so it is not evaluated, and keeps its object.
    f.setContext({ language: "nl" });
    expect(summary.read()).toBe(first);
    expect(counts).toEqual({ checkout: 1, reviews: 1 });

    // Its own copy, so changing it reaches neither the SDK nor the next answer.
    (first.settings as { currency: string }).currency = "USD";
    expect(f.getVariable("reviews", "settings")).toEqual({ currency: "EUR", limits: [1, 2] });

    country = "de";
    expect(summary.read()).toEqual({
      checkout: false,
      settings: { currency: "EUR", limits: [1, 2] },
    });
    expect(told).toEqual([]);
  });

  test("revision follows datafiles that bring another", () => {
    const f = createFeaturevisor({ logLevel: "fatal" });
    const signals = createSignals(f);
    const told: string[] = [];
    signals.revision.listen(() => told.push(`revision ${signals.revision.read()}`));

    expect(signals.revision.read()).toBe("unknown");

    f.setDatafile(datafile());
    f.setDatafile(datafile());

    expect(told).toEqual(["revision 1"]);
  });
});

describe("on a child", () => {
  // As the providers of React and Vue give it, whose readers are typed for an instance.
  const signalsOf = (child: FeaturevisorChildInstance) =>
    createSignals(child as unknown as Featurevisor);

  test("a value follows what its instance's context brings, and only that", async () => {
    const f = createFeaturevisor({ datafile: datafile(), logLevel: "fatal" });
    const child = f.spawn({ userId: "user-1" });
    const checkout = signalsOf(child).flag("checkout");
    const told: boolean[] = [];
    const stop = checkout.listen(() => told.push(checkout.read()));
    expect(checkout.read()).toBe(false);

    f.setContext({ country: "nl" });
    f.setContext({ country: "nl" });
    expect(told).toEqual([true]);

    // The child's own stands over its instance's.
    child.setContext({ country: "de" });
    f.setContext({ country: "be" });
    f.setContext({ country: "nl" });
    expect(told).toEqual([true, false]);

    child.setContext({ userId: "user-1" }, true);
    expect(told).toEqual([true, false, true]);

    stop();
    await Promise.resolve();
    f.setContext({ country: "de" });
    expect(told).toHaveLength(3);
    expect(checkout.read()).toBe(false);
  });

  test("works with a child of an SDK that cannot listen to its instance", () => {
    const f = createFeaturevisor({ datafile: datafile(), logLevel: "fatal" });
    const child = f.spawn({ userId: "user-1" });
    const older: typeof child = Object.create(child, {
      on: { value: child.on.bind(child) },
      onParent: { value: undefined },
    });
    const checkout = signalsOf(older).flag("checkout");
    let told = 0;
    checkout.listen(() => told++);

    child.setContext({ country: "nl" });
    expect(told).toBe(1);
    expect(checkout.read()).toBe(true);
  });
});

describe("listening", () => {
  test("listens to the instance only while something listens, and stops a microtask later", async () => {
    const { f, signals } = setup();
    const engine = getEngine(f);
    const checkout = signals.flag("checkout");
    const stop = checkout.listen(() => {});
    expect(engine.attached).toBe(true);

    stop();
    const again = checkout.listen(() => {});
    again();
    expect(engine.attached).toBe(true);
    await Promise.resolve();
    expect(engine.attached).toBe(false);
  });

  test("a change made while nothing listened is told once listening starts", async () => {
    const { f, signals } = setup();
    const engine = getEngine(f);
    const checkout = signals.flag("checkout");
    const stop = checkout.listen(() => {});
    checkout.read();
    stop();
    await Promise.resolve();
    expect(engine.attached).toBe(false);

    f.setContext({ country: "de" });
    let told = 0;
    checkout.listen(() => told++);
    await Promise.resolve();

    expect(told).toBe(1);
    expect(checkout.read()).toBe(false);
  });

  test("a value listened to before it is read tells only real changes", () => {
    const { f, counts, signals } = setup();
    const checkout = signals.flag("checkout");
    const wishlist = signals.flag("wishlist");
    const told: string[] = [];
    checkout.listen(() => told.push(`checkout ${checkout.read()}`));
    wishlist.listen(() => told.push(`wishlist ${wishlist.read()}`));
    expect(counts).toEqual({ checkout: 1, wishlist: 1 });

    // wishlist reads no country, so the change neither asks it again nor tells its listener.
    f.setContext({ country: "de" });

    expect(told).toEqual(["checkout false"]);
    expect(counts).toEqual({ checkout: 2, wishlist: 1 });
  });

  test("paths sharing a top level key are indexed once, and leave nothing behind", () => {
    const f = createFeaturevisor({
      datafile: datafile({
        segments: {
          proOne: {
            conditions: {
              and: [
                { attribute: "account.plan", operator: "equals", value: "pro" },
                { attribute: "account.id", operator: "equals", value: "1" },
              ],
            },
          },
        },
        features: {
          checkout: {
            hash: "c1",
            bucketBy: "userId",
            traffic: [{ ...everyone, conditions: "proOne" }],
          },
        },
      }),
      logLevel: "fatal",
      context: { userId: "user-1", account: { plan: "pro", id: "1" } },
    });
    const engine = getEngine(f) as unknown as Record<string, Map<string, Set<unknown>>>;
    const filed = () => {
      const names = ["attributes", "segments", "features", "variables"];
      return names.map((name) =>
        [...engine[name].entries()].map(([key, nodes]) => [key, nodes.size]).sort(),
      );
    };
    const checkout = createSignals(f).flag("checkout");
    const stop = checkout.listen(() => {});
    expect(checkout.read()).toBe(true);
    const listening = [
      [
        ["account", 1],
        ["userId", 1],
      ],
      [["proOne", 1]],
      [["checkout", 1]],
      [],
    ];
    expect(filed()).toEqual(listening);

    f.setContext({ account: { plan: "free", id: "1" } });
    expect(checkout.read()).toBe(false);
    f.setContext({ account: { plan: "pro", id: "1" } });
    expect(checkout.read()).toBe(true);
    expect(filed()).toEqual(listening);

    stop();
    expect(filed()).toEqual([[], [], [], []]);
  });

  test("a listener that throws is reported, and the other listeners are still told", () => {
    const { f, signals } = setup();
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    const checkout = signals.flag("checkout");
    const told: boolean[] = [];
    checkout.listen(() => {
      throw new Error("listener failed");
    });
    checkout.listen(() => told.push(checkout.read()));

    f.setContext({ country: "de" });

    expect(told).toEqual([false]);
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ message: "listener failed" }));
    error.mockRestore();
  });

  test("an evaluation that throws while listening throws from read, until it answers again", () => {
    const { f, signals } = setup();
    let fail = false;
    const checkout = signals.from((context) => {
      const enabled = f.isEnabled("checkout", context);
      if (fail) throw new Error("compute failed");
      return enabled;
    });
    let told = 0;
    checkout.listen(() => told++);
    expect(checkout.read()).toBe(true);

    fail = true;
    f.setContext({ country: "de" });
    expect(told).toBe(1);
    expect(() => checkout.read()).toThrow("compute failed");

    fail = false;
    expect(checkout.read()).toBe(false);
  });

  test("one instance has one engine, whatever reads it", () => {
    const { f } = setup();

    expect(getEngine(f)).toBe(getEngine(f));
    createSignals(f).flag("checkout").read();
    createSignals(f).flag("wishlist").read();
    expect(getEngine(f)).toBe(getEngine(f));
    // The engine's own module is frozen and has no hooks, so evaluations skip it.
    expect((f as unknown as { modules: unknown[] }).modules).toHaveLength(1);
  });
});

describe("comparing and copying", () => {
  test("values compare by what they hold, whatever the key order", () => {
    expect(sameValue({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true);
    expect(sameValue({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(sameValue({ a: 1, b: 2 }, { a: 1 })).toBe(false);
    expect(sameValue({ a: undefined }, {})).toBe(false);
    expect(sameValue([1, 2], [1, 2, 3])).toBe(false);
    expect(sameValue(new Date(1), new Date(1))).toBe(true);
    expect(sameValue(new Date(1), { getTime: () => 1 })).toBe(false);
    expect(sameValue(NaN, NaN)).toBe(true);
    expect(sameValue(0, -0)).toBe(false);
    expect(sameValue(new Map(), new Map())).toBe(false);
  });

  test("values that contain themselves end, and the comparison after them starts afresh", () => {
    const first: Record<string, unknown> = { a: 1 };
    first.self = first;
    const second: Record<string, unknown> = { a: 1 };
    second.self = second;

    expect(sameValue(first, second)).toBe(true);
    expect(sameValue({ a: 1 }, { a: 2 })).toBe(false);
    expect(copyValue(first)).toBe(first);
  });

  test("a __proto__ key stays a plain key when merged or copied", () => {
    const hostile = JSON.parse('{ "__proto__": { "polluted": true }, "country": "nl" }');

    const merged = mergeContext({ userId: "user-1" }, hostile);
    expect(Object.getPrototypeOf(merged)).toBe(Object.prototype);
    expect(Object.keys(merged)).toEqual(["__proto__", "userId", "country"]);

    const copied = copyValue(hostile);
    expect(Object.getPrototypeOf(copied)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(copied, "__proto__")).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  test("a context that contains itself is evaluated on every read, never trusted", () => {
    const { counts, signals } = setup();
    const context: Context = { country: "nl" };
    context.self = context as unknown as Context[string];
    const checkout = signals.flag("checkout", context);

    expect(checkout.read()).toBe(true);
    expect(checkout.read()).toBe(true);
    expect(counts.checkout).toBe(2);
  });
});
