import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Context, DatafileContent } from "@featurevisor/types";

import type { ContextSetEventDetails, DatafileSetEventDetails } from "./events";
import { createFeaturevisor } from "./instance";

interface ContextCase {
  name: string;
  context: Context;
  childContext?: Context;
  operations: Array<{
    target: "root" | "child";
    replace: boolean;
    context: Context;
    expect: ContextSetEventDetails;
  }>;
}

interface DatafileCase {
  name: string;
  initial?: { datafile: DatafileContent };
  operations: Array<{
    replace: boolean;
    datafile: DatafileContent;
    expect: DatafileSetEventDetails;
  }>;
}

const fixture = JSON.parse(
  readFileSync(resolve(__dirname, "../../../conformance/sdk-events.json"), "utf8"),
) as {
  kind: string;
  schemaVersion: number;
  contextCases: ContextCase[];
  datafileCases: DatafileCase[];
};

/** The lists in event details compare as unordered, since key order differs across platforms. */
function unordered<T extends object>(details: T): T {
  const copy = { ...details } as Record<string, unknown>;
  for (const field of ["keys", "features", "variables", "segments"]) {
    if (Array.isArray(copy[field])) copy[field] = [...(copy[field] as string[])].sort();
  }
  if (copy.sections && typeof copy.sections === "object") {
    const sections: Record<string, string[]> = {};
    for (const [key, entries] of Object.entries(copy.sections as Record<string, string[]>))
      sections[key] = [...entries].sort();
    copy.sections = sections;
  }
  return copy as T;
}

describe("event details conformance", () => {
  test("uses the versioned portable envelope", () => {
    expect(fixture.kind).toBe("featurevisor.sdk-events");
    expect(fixture.schemaVersion).toBe(1);
    expect(fixture.contextCases.length).toBeGreaterThanOrEqual(6);
    expect(fixture.datafileCases.length).toBeGreaterThanOrEqual(4);
  });

  test.each(fixture.contextCases)("context_set: $name", ({ context, childContext, operations }) => {
    const root = createFeaturevisor({ context, logLevel: "fatal" });
    const child = root.spawn(childContext || {});
    const events: ContextSetEventDetails[] = [];
    root.on("context_set", (details) => events.push({ ...details }));
    child.on("context_set", (details) => events.push({ ...details }));

    for (const operation of operations) {
      events.length = 0;
      const target = operation.target === "child" ? child : root;
      target.setContext(operation.context, operation.replace);

      expect(events.map(unordered)).toEqual([unordered(operation.expect)]);
    }
  });

  test.each(fixture.datafileCases)("datafile_set: $name", ({ initial, operations }) => {
    const f = createFeaturevisor({ datafile: initial?.datafile, logLevel: "fatal" });
    const events: DatafileSetEventDetails[] = [];
    f.on("datafile_set", (details) => events.push(details));

    for (const operation of operations) {
      events.length = 0;
      expect(f.setDatafile(operation.datafile, operation.replace)).toBe(true);

      expect(events.map(unordered)).toEqual([unordered(operation.expect)]);
    }
  });
});
