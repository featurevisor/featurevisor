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
  | { op: "setContext"; on: string; value: Context }
  | { op: "setStickyFeatures"; on: string; value: StickyFeatures }
  | { op: "setStickyVariables"; on: string; value: StickyVariables }
  | { op: "setDatafile"; datafile: DatafileContent };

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

    for (const step of steps) {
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
      } else if (step.op === "setDatafile") f.setDatafile(step.datafile);
      else if (step.op === "setContext") target(step.on).setContext(step.value);
      else if (step.op === "setStickyFeatures") target(step.on).setStickyFeatures(step.value);
      else target(step.on).setStickyVariables(step.value);
    }
    expect(reported).toEqual(diagnostics);
  });
});
