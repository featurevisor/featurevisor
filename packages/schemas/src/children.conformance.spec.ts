import { readFileSync } from "fs";
import { resolve } from "path";

import { createFeaturevisor, type FeaturevisorChildInstance } from "@featurevisor/sdk";
import type {
  Context,
  DatafileContent,
  StickyFeatures,
  StickyVariables,
} from "@featurevisor/types";

import { createSchemas } from "./index";

interface Issue {
  path: Array<string | number>;
  code: string;
  mutation?: string;
}

type Step =
  | {
      op: "spawn";
      as: string;
      context?: Context;
      stickyFeatures?: StickyFeatures;
      stickyVariables?: StickyVariables;
    }
  | {
      op: "validate";
      on: string;
      schema: string;
      value: unknown;
      context?: Context;
      issues: Issue[];
    }
  | { op: "setContext"; on: string; value: Context; replace?: boolean }
  | { op: "setStickyFeatures"; on: string; value: StickyFeatures }
  | { op: "setStickyVariables"; on: string; value: StickyVariables }
  | { op: "setDatafile"; datafile: DatafileContent }
  | { op: "subscribe"; on: string; schema: string }
  | { op: "unsubscribe"; on: string; schema: string }
  /** How often a subscription was called back since the last step that asked. */
  | { op: "heard"; on: string; schema: string; times: number }
  | { op: "close"; on: string };

const fixture = JSON.parse(
  readFileSync(resolve(__dirname, "../../../conformance/schemas-children.json"), "utf8"),
) as {
  kind: string;
  schemaVersion: number;
  datafile: DatafileContent;
  context: Context;
  cases: Array<{ name: string; steps: Step[]; diagnostics: string[] }>;
};

const inOrder = (issues: Issue[]) => issues.map((issue) => JSON.stringify(issue)).sort();

describe("portable schemas on children", () => {
  test("is the version this runner knows", () => {
    expect(fixture.kind).toBe("featurevisor.schemas-children");
    expect(fixture.schemaVersion).toBe(1);
    expect(fixture.cases.length).toBeGreaterThan(0);
  });

  // Asking a child for the instance's schemas and making its own answer alike.
  test.each(
    fixture.cases.flatMap((testCase) => [
      { ...testCase, how: "asked for" },
      { ...testCase, how: "made on it" },
    ]),
  )("$name, $how", ({ steps, diagnostics, how }) => {
    const reported: string[] = [];
    const f = createFeaturevisor({
      datafile: fixture.datafile,
      context: fixture.context,
      logLevel: "warn",
      onDiagnostic: (diagnostic) => void reported.push(diagnostic.code),
    });
    createSchemas(f);
    const children: Record<string, FeaturevisorChildInstance> = {};
    const target = (on: string) => (on === "root" ? f : children[on]);
    const subscriptions: Record<string, { heard: number; stop: () => void }> = {};

    for (const [index, step] of steps.entries()) {
      if (step.op === "spawn") {
        const { context, stickyFeatures, stickyVariables } = step;
        const child = f.spawn(context, { stickyFeatures, stickyVariables });
        children[step.as] = child;
        if (how === "made on it") createSchemas(child);
      } else if (step.op === "validate") {
        const { schema, value, context } = step;
        const s = target(step.on).getExtension("schemas")!;
        const { issues = [] } = s.validate(schema, value, context && { context });
        const found = issues.map(({ path, code, mutation }) => ({
          path: [...path],
          code,
          ...(mutation ? { mutation } : {}),
        }));
        expect(inOrder(found)).toEqual(inOrder(step.issues));
      } else if (step.op === "subscribe") {
        const subscription = { heard: 0, stop: () => {} };
        const handle = target(step.on).getExtension("schemas")!.get(step.schema);
        subscription.stop = handle.subscribe(() => void subscription.heard++);
        subscriptions[`${step.on} ${step.schema}`] = subscription;
      } else if (step.op === "unsubscribe") subscriptions[`${step.on} ${step.schema}`].stop();
      else if (step.op === "heard") {
        const subscription = subscriptions[`${step.on} ${step.schema}`];
        expect([index, subscription.heard]).toEqual([index, step.times]);
        subscription.heard = 0;
      } else if (step.op === "close") children[step.on].close();
      else if (step.op === "setDatafile") f.setDatafile(step.datafile);
      else if (step.op === "setContext") target(step.on).setContext(step.value, step.replace);
      else if (step.op === "setStickyFeatures") target(step.on).setStickyFeatures(step.value);
      else target(step.on).setStickyVariables(step.value);
    }
    expect(reported).toEqual(diagnostics);
  });
});
