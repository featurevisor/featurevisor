import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
  Conditions,
  Context,
  DatafileContent,
  StickyFeatures,
  StickyVariables,
} from "@featurevisor/types";

import { createFeaturevisor } from "./index";
import type { FeaturevisorChildInstance } from "./child";
import type { ExtensionRead, FeaturevisorModuleApi } from "./modules";

/** `root`, or the name a case spawned a child under. */
type On = string;

type Step =
  | {
      op: "spawn";
      as: On;
      context?: Context;
      stickyFeatures?: StickyFeatures;
      stickyVariables?: StickyVariables;
    }
  | { op: "match"; on: On; conditions: Conditions; context?: Context; expected: boolean }
  | { op: "read"; on: On; source: ExtensionRead; context?: Context; expected: unknown }
  | { op: "setContext"; on: On; value: Context }
  | { op: "setStickyFeatures"; on: On; value: StickyFeatures }
  | { op: "setStickyVariables"; on: On; value: StickyVariables }
  | { op: "register"; as: string; on: On; replace?: boolean; forChild?: boolean }
  | { op: "release"; as: string }
  /** The one found by name, the nth one made from another for a child, or none. */
  | { op: "get"; on: On; found: string | { madeFrom: string; time: number } | null }
  /** Closes a child, which closes the ones made from these for it. */
  | { op: "close"; on: On; closes: string[] }
  /** Runs steps while the next `duplicate_extension` is being reported. */
  | { op: "whenTold"; steps: Step[] };

const fixture = JSON.parse(
  readFileSync(resolve(__dirname, "../../../conformance/sdk-extensions.json"), "utf8"),
) as {
  kind: string;
  schemaVersion: number;
  datafile: DatafileContent;
  context: Context;
  cases: Array<{ name: string; steps: Step[]; diagnostics: string[] }>;
};

describe("portable extensions", () => {
  test("is the version this runner knows", () => {
    expect(fixture.kind).toBe("featurevisor.sdk-extensions");
    expect(fixture.schemaVersion).toBe(1);
    expect(fixture.cases.length).toBeGreaterThan(0);
  });

  test.each(fixture.cases)("$name", ({ steps, diagnostics }) => {
    const reported: string[] = [];
    let whenTold: Step[] = [];
    const f = createFeaturevisor({
      datafile: fixture.datafile,
      context: fixture.context,
      logLevel: "warn",
      onDiagnostic: (diagnostic) => {
        reported.push(diagnostic.code);
        const next = whenTold;
        whenTold = [];
        next.forEach(run);
      },
    });
    let api!: FeaturevisorModuleApi;
    f.addModule({ name: "extension", setup: (moduleApi) => void (api = moduleApi) });

    const children: Record<On, FeaturevisorChildInstance> = {};
    const target = (on: On) => (on === "root" ? f : children[on]);
    const extensions: Record<string, object> = {};
    const releases: Record<string, () => void> = {};
    const made: Record<string, object[]> = {};
    let closed: string[] = [];

    function run(step: Step) {
      if (step.op === "spawn") {
        const { context, stickyFeatures, stickyVariables } = step;
        children[step.as] = f.spawn(context, { stickyFeatures, stickyVariables });
      } else if (step.op === "match") {
        const { conditions, context, expected } = step;
        const child = children[step.on];
        const request = { type: "schema", key: "subject", context, child } as const;
        expect(api.read(request, (scope) => scope.matchConditions(conditions))).toBe(expected);
        // As conditions outside an evaluation answer, and in one that modules see.
        expect(api.matchConditions(conditions, context || {}, { child })).toBe(expected);
        const { details } = api.evaluate(request, (scope) => ({
          reason: "answered",
          details: scope.matchConditions(conditions),
        }));
        expect(details).toBe(expected);
      } else if (step.op === "read") {
        const { source, context, expected } = step;
        const request = { type: "schema", key: "subject", context, child: children[step.on] };
        expect(api.read(request as never, (scope) => scope.read(source))).toEqual(expected);
      } else if (step.op === "setContext") target(step.on).setContext(step.value);
      else if (step.op === "setStickyFeatures") target(step.on).setStickyFeatures(step.value);
      else if (step.op === "setStickyVariables") target(step.on).setStickyVariables(step.value);
      else if (step.op === "register") {
        const { as, replace } = step;
        extensions[as] = { as };
        made[as] = [];
        releases[as] = api.registerExtension("anything", extensions[as], {
          child: children[step.on],
          replace,
          forChild: step.forChild
            ? () => {
                const instance = { close: () => void closed.push(as) };
                made[as].push(instance);
                return instance;
              }
            : undefined,
        });
      } else if (step.op === "release") releases[step.as]();
      else if (step.op === "get") {
        const { found } = step;
        const instance = target(step.on).getExtension("anything" as never);
        if (found === null) expect(instance).toBeUndefined();
        else if (typeof found === "string") expect(instance).toBe(extensions[found]);
        else {
          expect(made[found.madeFrom]).toHaveLength(found.time);
          expect(instance).toBe(made[found.madeFrom][found.time - 1]);
        }
      } else if (step.op === "whenTold") whenTold = step.steps;
      else {
        closed = [];
        children[step.on].close();
        expect(closed).toEqual(step.closes);
      }
    }
    steps.forEach(run);
    // Every step that waited to be told ran.
    expect(whenTold).toEqual([]);
    expect(reported).toEqual(diagnostics);
  });
});
