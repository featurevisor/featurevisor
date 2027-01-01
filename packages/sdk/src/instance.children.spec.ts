import { createFeaturevisor } from "./index";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  createComplexDatafile,
  createDatafile,
  createFeature,
  deterministicBucketModule,
} from "./instance.test-fixtures";

const conformance = JSON.parse(
  readFileSync(resolve(__dirname, "../../../conformance/sdk-v3.json"), "utf8"),
);

describe("Featurevisor public API: child instances", () => {
  it("layers parent, child, and call context without mutating any layer", () => {
    const parent = createFeaturevisor({
      context: { parentOnly: true, shared: "parent" },
      logLevel: "fatal",
    });
    const child = parent.spawn({ childOnly: true, shared: "child" });

    expect(child.getContext()).toEqual({ parentOnly: true, childOnly: true, shared: "child" });
    expect(child.getContext({ callOnly: true, shared: "call" })).toEqual({
      parentOnly: true,
      childOnly: true,
      callOnly: true,
      shared: "call",
    });
    expect(parent.getContext()).toEqual({ parentOnly: true, shared: "parent" });
    expect(child.getContext()).toEqual({ parentOnly: true, childOnly: true, shared: "child" });
  });

  it("snapshots existing parent context while inheriting newly introduced parent keys", () => {
    const parent = createFeaturevisor({ context: { country: "nl", plan: "free" } });
    const child = parent.spawn({ country: "de" });

    parent.setContext({ plan: "pro", locale: "de-DE" });

    expect(child.getContext()).toEqual({ country: "de", plan: "free", locale: "de-DE" });
  });

  it("merges and replaces child context with local events only", () => {
    const parentEvents: unknown[] = [];
    const childEvents: unknown[] = [];
    const parent = createFeaturevisor({ logLevel: "fatal" });
    const child = parent.spawn({ a: 1 });
    parent.on("context_set", (event) => parentEvents.push(event));
    child.on("context_set", (event) => childEvents.push(event));

    child.setContext({ b: 2 });
    child.setContext({ c: 3 }, true);

    expect(parentEvents).toEqual([]);
    expect(childEvents).toEqual([
      { context: { a: 1, b: 2 }, replaced: false, keys: ["b"] },
      { context: { c: 3 }, replaced: true, keys: ["a", "b", "c"] },
    ]);
  });

  it("isolates sticky state between siblings and ignores per-call sticky values", () => {
    const parent = createFeaturevisor({
      logLevel: "fatal",
      datafile: createDatafile({ features: { flag: createFeature() } }),
      stickyFeatures: { flag: { enabled: true } },
    });
    const offChild = parent.spawn({}, { stickyFeatures: { flag: { enabled: false } } });
    const childWithoutSticky = parent.spawn();

    expect(parent.isEnabled("flag")).toBe(true);
    expect(offChild.isEnabled("flag")).toBe(false);
    expect(childWithoutSticky.isEnabled("flag")).toBe(true);
    expect(offChild.isEnabled("flag")).toBe(false);
  });

  it("does not inherit parent sticky state when child sticky options are omitted", () => {
    const testCase = conformance.childInstances.stickyCase;
    const parent = createFeaturevisor({
      datafile: testCase.datafile,
      stickyFeatures: testCase.parentStickyFeatures,
      stickyVariables: testCase.parentStickyVariables,
      logLevel: "fatal",
    });
    const child = parent.spawn();

    expect({
      flag: parent.isEnabled("flag"),
      setting: parent.getVariable("setting"),
    }).toEqual(testCase.expectedParent);
    expect({
      flag: child.isEnabled("flag"),
      setting: child.getVariable("setting"),
    }).toEqual(testCase.expectedChildWithoutStickyOptions);
  });

  it("emits child sticky feature events with merge and replacement semantics", () => {
    const events: any[] = [];
    const child = createFeaturevisor({ logLevel: "fatal" }).spawn(
      {},
      {
        stickyFeatures: { a: { enabled: true } },
      },
    );
    child.on("sticky_features_set", (event) => events.push(event));

    child.setStickyFeatures({ b: { enabled: false } });
    child.setStickyFeatures({ c: { enabled: true } }, true);

    expect(events).toEqual([
      { features: ["a", "b"], replaced: false },
      { features: ["a", "b", "c"], replaced: true },
    ]);
  });

  it("forwards parent datafile and error events but keeps local events local", () => {
    const parent = createFeaturevisor({ logLevel: "fatal" });
    const child = parent.spawn();
    const datafiles: any[] = [];
    const errors: any[] = [];
    child.on("datafile_set", (event) => datafiles.push(event));
    child.on("error", (event) => errors.push(event));

    parent.setDatafile(createDatafile({ revision: "child-visible" }));
    parent.setDatafile("{");

    expect(datafiles).toHaveLength(1);
    expect(datafiles[0].revision).toBe("child-visible");
    expect(errors[0].diagnostic.code).toBe("invalid_datafile");
  });

  it("closing a child clears local and delegated listeners without closing its parent", () => {
    const local: unknown[] = [];
    const forwarded: unknown[] = [];
    const parent = createFeaturevisor({ logLevel: "fatal" });
    const child = parent.spawn();
    child.on("context_set", (event) => local.push(event));
    child.on("datafile_set", (event) => forwarded.push(event));

    child.close();
    child.setContext({ afterClose: true });
    parent.setDatafile(createDatafile({ revision: "still-open" }));

    expect(local).toEqual([]);
    expect(forwarded).toEqual([]);
    expect(parent.getRevision()).toBe("still-open");
  });

  it("removes delegated listeners idempotently through unsubscribe and close", () => {
    const parent = createFeaturevisor({ logLevel: "fatal" });
    const child = parent.spawn();
    const forwarded: unknown[] = [];
    const unsubscribe = child.on("datafile_set", (event) => forwarded.push(event));

    unsubscribe();
    unsubscribe();
    child.close();
    child.close();
    parent.setDatafile(createDatafile({ revision: "still-open" }));

    expect(forwarded).toEqual([]);
  });

  it("tells of its own context only, and lets Featurevisor's packages follow its instance's", () => {
    const parent = createFeaturevisor({ logLevel: "fatal" });
    const child = parent.spawn({ country: "nl" });
    const own: unknown[] = [];
    const inherited: unknown[] = [];
    child.on("context_set", (event) => own.push(event.context));
    const stop = child.onParent("context_set", (event) => inherited.push(event.context));

    parent.setContext({ plan: "pro" });
    child.setContext({ country: "de" });
    expect(own).toEqual([{ country: "de" }]);
    expect(inherited).toEqual([{ plan: "pro" }]);
    expect(child.getContext()).toEqual({ plan: "pro", country: "de" });

    stop();
    stop();
    parent.setContext({ plan: "free" });
    child.onParent("context_set", (event) => inherited.push(event.context));
    child.close();
    parent.setContext({ plan: "pro" });
    expect(inherited).toHaveLength(1);
  });

  it("delegates typed getters and aggregate evaluations with child context", () => {
    const parent = createFeaturevisor({
      logLevel: "fatal",
      datafile: createComplexDatafile(),
      modules: [deterministicBucketModule()],
    });
    const child = parent.spawn({ userId: "child", bucket: 75000 });

    expect(child.isEnabled("experiment")).toBe(true);
    expect(child.getVariation("experiment")).toBe("treatment");
    expect(child.getVariable("experiment", "greeting")).toBe("Welcome");
    expect(child.getVariableString("experiment", "greeting")).toBe("Welcome");
    expect(child.getVariableInteger("experiment", "count")).toBe(2);
    expect(child.getVariableNumber("experiment", "ratio")).toBe(2.5);
    expect(child.getVariableBoolean("experiment", "enabledCopy")).toBe(true);
    expect(child.getVariableArray("experiment", "items")).toEqual(["default"]);
    expect(child.getVariableObject("experiment", "config")).toEqual({ source: "default" });
    expect(child.getVariableJSON("experiment", "jsonConfig")).toEqual({ source: "json" });
    expect(child.getFeatureEvaluations({}, ["experiment"]).experiment).toEqual(
      expect.objectContaining({ enabled: true, variation: "treatment" }),
    );
  });

  it("delegates every global variable getter and child sticky variable operation", () => {
    const parent = createFeaturevisor({
      logLevel: "fatal",
      datafile: createDatafile({
        variables: {
          message: {
            type: "string",
            defaultValue: "default",
            overrides: [
              {
                key: "germany",
                conditions: { attribute: "country", operator: "equals", value: "de" },
                value: "Hallo",
              },
            ],
          },
          enabled: { type: "boolean", defaultValue: true },
          count: { type: "integer", defaultValue: 2 },
          ratio: { type: "double", defaultValue: 2.5 },
          items: { type: "array", defaultValue: ["one", "two"] },
          config: { type: "object", defaultValue: { colour: "blue" } },
          json: { type: "json", defaultValue: '{"colour":"green"}' },
        },
      }),
    });
    const child = parent.spawn({ country: "de" }, { stickyVariables: { message: "sticky" } });
    const stickyEvents: unknown[] = [];
    child.on("sticky_variables_set", (event) => stickyEvents.push(event));

    expect(child.evaluateVariable("message")).toEqual(
      expect.objectContaining({ reason: "sticky", variableValue: "sticky" }),
    );
    child.setStickyVariables({}, true);

    expect(child.getVariableString("message")).toBe("Hallo");
    expect(child.getVariableBoolean("enabled")).toBe(true);
    expect(child.getVariableInteger("count")).toBe(2);
    expect(child.getVariableNumber("ratio")).toBe(2.5);
    expect(child.getVariableArray("items")).toEqual(["one", "two"]);
    expect(child.getVariableObject("config")).toEqual({ colour: "blue" });
    expect(child.getVariableJSON("json")).toEqual({ colour: "green" });
    expect(child.getVariableEvaluations({}, ["message", "count"])).toEqual({
      message: "Hallo",
      count: 2,
    });
    expect(stickyEvents).toEqual([{ variables: ["message"], replaced: true }]);
  });

  it("conformance: normalizes global JSON values through child instances", () => {
    const testCase = conformance.childInstances.globalJsonCase;
    const child = createFeaturevisor({ datafile: testCase.datafile, logLevel: "fatal" }).spawn();

    expect(child.getVariableJSON(testCase.variableKey)).toEqual(testCase.expected);
  });

  it("uses parent datafile updates immediately", () => {
    const parent = createFeaturevisor({
      logLevel: "fatal",
      datafile: createDatafile({ features: { flag: createFeature() } }),
    });
    const child = parent.spawn();

    expect(child.isEnabled("flag")).toBe(true);
    parent.setDatafile(
      createDatafile({
        revision: "off",
        features: {
          flag: createFeature({
            traffic: [{ key: "off", segments: "*", percentage: 0, allocation: [] }],
          }),
        },
      }),
    );
    expect(child.isEnabled("flag")).toBe(false);
  });
});
