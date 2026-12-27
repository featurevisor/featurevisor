import type { DatafileContent } from "@featurevisor/types";

import type { DatafileSetEventDetails } from "./events";
import type { FeaturevisorDiagnostic } from "./diagnostics";
import { createFeaturevisor, type Featurevisor } from "./instance";
import type { FeaturevisorModuleApi } from "./modules";
import { createFeature } from "./instance.test-fixtures";

/**
 * `datafile_set` details are worked out only when a listener or an info
 * diagnostic receiver reads them (datafile-set-details spec).
 */
function datafile(revision: string, country = "nl", extra: Partial<DatafileContent> = {}) {
  return {
    schemaVersion: "4",
    revision,
    segments: {
      netherlands: { conditions: { attribute: "country", operator: "equals", value: country } },
      benelux: { conditions: ["netherlands"] },
    },
    features: {
      checkout: createFeature({ hash: "checkout-1", conditions: "benelux" }),
      payments: createFeature({ hash: "payments-1", conditions: { feature: "checkout" } }),
      simple: createFeature({ hash: "simple-1" }),
    },
    variables: {},
    ...extra,
  } as unknown as DatafileContent;
}

const sorted = (details: DatafileSetEventDetails) => ({
  ...details,
  features: [...details.features].sort(),
  variables: [...details.variables].sort(),
  segments: [...details.segments].sort(),
});

/** Whether the instance kept a dependency index, the work a skipped update leaves out. */
const keepsIndex = (f: Featurevisor) =>
  (f as unknown as { dependencyIndex?: unknown }).dependencyIndex !== undefined;

function moduleApi(f: Featurevisor): FeaturevisorModuleApi {
  let api: FeaturevisorModuleApi | undefined;
  f.addModule({ name: "details-test", setup: (moduleApi) => (api = moduleApi) });
  return api!;
}

describe("datafile_set details only when someone receives them", () => {
  test("an update nobody reads still applies, and reports nothing", () => {
    const diagnostics: FeaturevisorDiagnostic[] = [];
    const f = createFeaturevisor({
      datafile: datafile("1"),
      logLevel: "warn",
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    });
    const context = { userId: "user-4", country: "be" };
    expect(f.isEnabled("payments", context)).toBe(false);

    expect(f.setDatafile(datafile("2", "be"))).toBe(true);
    expect(f.setDatafile({ ...datafile("3", "be"), features: {} } as DatafileContent)).toBe(true);

    expect(f.isEnabled("payments", context)).toBe(true);
    expect(f.getRevision()).toBe("3");
    expect(diagnostics).toEqual([]);
    expect(keepsIndex(f)).toBe(false);
  });

  test("a listener added after skipped updates receives what a fresh instance would", () => {
    const quiet = createFeaturevisor({ datafile: datafile("1"), logLevel: "fatal" });
    const listening = createFeaturevisor({ datafile: datafile("1"), logLevel: "fatal" });
    const always: DatafileSetEventDetails[] = [];
    listening.on("datafile_set", (details) => always.push(details));

    for (const f of [quiet, listening]) {
      f.setDatafile(datafile("2", "de"));
      f.setDatafile(datafile("3", "be"), true);
      f.setDatafile({ ...datafile("4", "be"), segments: {}, features: {} } as DatafileContent);
    }
    const late: DatafileSetEventDetails[] = [];
    quiet.on("datafile_set", (details) => late.push(details));
    for (const f of [quiet, listening]) f.setDatafile(datafile("5", "lu"));

    expect(late).toHaveLength(1);
    expect(sorted(late[0])).toEqual(sorted(always[always.length - 1]));
    expect(sorted(late[0])).toMatchObject({
      features: ["checkout", "payments"],
      segments: ["netherlands"],
    });
  });

  test("setLogLevel to info brings the diagnostic back with full details", () => {
    const diagnostics: FeaturevisorDiagnostic[] = [];
    const f = createFeaturevisor({
      datafile: datafile("1"),
      logLevel: "warn",
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    });
    f.setDatafile(datafile("2", "de"));
    f.setLogLevel("info");
    f.setDatafile(datafile("3", "be"));

    expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual(["datafile_set"]);
    expect(sorted(diagnostics[0].details as unknown as DatafileSetEventDetails)).toMatchObject({
      revision: "3",
      previousRevision: "2",
      features: ["checkout", "payments"],
      segments: ["netherlands"],
    });
  });

  test("a child's listener counts as a listener on its parent", () => {
    const f = createFeaturevisor({ datafile: datafile("1"), logLevel: "fatal" });
    const child = f.spawn({ country: "be" });
    const events: DatafileSetEventDetails[] = [];
    const stop = child.on("datafile_set", (details) => events.push(details));

    f.setDatafile(datafile("2", "be"));
    expect(sorted(events[0]).features).toEqual(["checkout", "payments"]);
    expect(keepsIndex(f)).toBe(true);

    stop();
    f.setDatafile(datafile("3", "de"));
    expect(events).toHaveLength(1);
    expect(keepsIndex(f)).toBe(false);
  });

  test("a module's diagnostic handler at info counts, and one at warn does not", () => {
    const f = createFeaturevisor({ datafile: datafile("1"), logLevel: "fatal" });
    const api = moduleApi(f);
    const warn: FeaturevisorDiagnostic[] = [];
    const stopWarn = api.onDiagnostic((diagnostic) => warn.push(diagnostic), { logLevel: "warn" });
    f.setDatafile(datafile("2", "be"));
    expect(warn).toEqual([]);
    expect(keepsIndex(f)).toBe(false);

    const info: FeaturevisorDiagnostic[] = [];
    const stopInfo = api.onDiagnostic((diagnostic) => info.push(diagnostic), { logLevel: "info" });
    f.setDatafile(datafile("3", "de"));
    expect(info.map((diagnostic) => diagnostic.code)).toEqual(["datafile_set"]);
    expect(keepsIndex(f)).toBe(true);

    stopInfo();
    stopWarn();
    f.setDatafile(datafile("4", "be"));
    expect(info).toHaveLength(1);
    expect(keepsIndex(f)).toBe(false);
  });

  test("the default level still prints the console line with its details", () => {
    const spies = (["log", "info", "debug"] as const).map((method) =>
      jest.spyOn(console, method).mockImplementation(() => undefined),
    );
    try {
      const f = createFeaturevisor({ datafile: datafile("1") });
      spies.forEach((spy) => spy.mockClear());
      f.setDatafile(datafile("2", "be"));
      const line = spies
        .flatMap((spy) => spy.mock.calls)
        .find((call) => call.includes("Datafile set"));
      expect(line).toBeDefined();
      expect(JSON.stringify(line)).toContain("netherlands");
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });
});

describe("a failure in the dependency work never rejects the datafile", () => {
  const broken = (revision: string) =>
    ({
      ...datafile(revision),
      segments: { ...datafile(revision).segments, broken: null },
    }) as unknown as DatafileContent;

  test.each([true, false])("accepted with a listener %s", (listens) => {
    const diagnostics: FeaturevisorDiagnostic[] = [];
    const received: DatafileSetEventDetails[] = [];
    const f = createFeaturevisor({
      datafile: datafile("1"),
      logLevel: "warn",
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    });
    if (listens) f.on("datafile_set", (details) => received.push(details));

    expect(f.setDatafile(broken("2"))).toBe(true);
    expect(f.getRevision()).toBe("2");
    expect(keepsIndex(f)).toBe(false);
    if (listens) {
      expect(received).toHaveLength(1);
      expect(received[0].segments).toEqual(["broken"]);
      expect(received[0].revision).toBe("2");
    }
    expect(diagnostics.map((d) => d.code)).not.toContain("invalid_datafile");
    // The next update builds what the failure dropped, once the datafile is sound again.
    expect(f.setDatafile({ ...datafile("3"), segments: {} } as DatafileContent, true)).toBe(true);
    expect(f.getRevision()).toBe("3");
  });
});
