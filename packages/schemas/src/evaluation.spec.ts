import { createFeaturevisor, type FeaturevisorModule } from "@featurevisor/sdk";
import type { DatafileContent, DatafileSchema } from "@featurevisor/types";

import { createSchemas, type SchemaEvaluation } from "./index";

const signUp = {
  hash: "s1",
  type: "object",
  properties: {
    email: { type: "string", minLength: 3 },
    country: { type: "string" },
    state: { type: "string" },
  },
  required: ["email"],
  messages: { email: { minLength: "At least {minLength} characters" } },
  mutations: [
    {
      key: "unitedStates",
      conditions: [{ input: "country", operator: "equals", value: "US" }],
      operations: [{ op: "set", path: ["required"], value: ["email", "state"] }],
    },
    {
      key: "loops",
      conditions: [{ feature: "loop" }],
      operations: [{ op: "set", path: ["required"], value: ["email", "country"] }],
    },
  ],
} as unknown as DatafileSchema;

function datafile(): DatafileContent {
  return {
    schemaVersion: "4",
    revision: "1",
    segments: {},
    features: {
      loop: {
        hash: "f1",
        bucketBy: "userId",
        traffic: [{ key: "self", conditions: [{ feature: "loop" }], percentage: 100000 }],
      },
    },
    variables: {},
    // A copy each time, since a test may drop a mutation.
    schemas: { signUp: JSON.parse(JSON.stringify(signUp)) },
  } as unknown as DatafileContent;
}

function setup(module: FeaturevisorModule = {}, cyclic = false) {
  const diagnostics: string[] = [];
  const data = datafile();
  if (!cyclic) (data.schemas!.signUp as { mutations: unknown[] }).mutations.pop();
  const f = createFeaturevisor({
    datafile: data,
    logLevel: "error",
    context: { userId: "user-1" },
    onDiagnostic: (diagnostic) => diagnostics.push(diagnostic.code),
  });
  f.addModule(module);
  return { f, s: createSchemas(f), diagnostics };
}

describe("a schema's evaluation", () => {
  test("modules observe validations with their reason and details, never values or messages", () => {
    const seen: SchemaEvaluation[] = [];
    const { s } = setup({
      name: "audit",
      observeEvaluation: (evaluation) => {
        if (evaluation.type === "schema") seen.push(evaluation);
      },
    });

    expect(s.get("signUp").validate({ email: "ada@example.com" })).toEqual({
      value: { email: "ada@example.com" },
    });
    s.get("signUp").validate({ email: "a", country: "US" });
    s.get("missing").validate({});

    expect(seen).toEqual([
      {
        type: "schema",
        key: "signUp",
        reason: "valid",
        details: { valid: true, hash: "s1", issues: [] },
      },
      {
        type: "schema",
        key: "signUp",
        reason: "invalid",
        details: {
          valid: false,
          hash: "s1",
          issues: [
            { path: ["state"], code: "required", mutation: "unitedStates" },
            { path: ["email"], code: "minLength" },
          ],
        },
      },
      {
        type: "schema",
        key: "missing",
        reason: "schema_not_found",
        details: { valid: false, hash: undefined, issues: [{ path: [], code: "schemaNotFound" }] },
      },
    ]);
    expect(JSON.stringify(seen)).not.toMatch(/ada@example.com|At least/);
  });

  test("describing a field is a read, not an answer, so nothing is observed", () => {
    const seen: unknown[] = [];
    const { s } = setup({
      name: "audit",
      observeEvaluation: (evaluation) => void seen.push(evaluation),
    });

    expect(s.get("signUp").withInput({ country: "US" }).field("state").constraints).toMatchObject({
      required: true,
    });

    expect(seen).toEqual([]);
  });

  test("answers from what afterEvaluation returns: valid drops the issues, invalid with none fails closed", () => {
    let turn: "valid" | "invalid" | undefined;
    const { s } = setup({
      name: "override",
      afterEvaluation: (evaluation) =>
        evaluation.type === "schema" && turn ? { ...evaluation, reason: turn } : evaluation,
    });

    turn = "valid";
    expect(s.get("signUp").validate({ email: "a" })).toEqual({ value: { email: "a" } });

    turn = "invalid";
    expect(s.get("signUp").validate({ email: "ada@example.com" })).toMatchObject({
      issues: [{ path: [], code: "refineError" }],
    });
  });

  test("a mutation whose condition fails, such as a dependency cycle, fails the value closed, reported once", () => {
    const seen: string[] = [];
    const { s, diagnostics } = setup(
      { name: "audit", observeEvaluation: (evaluation) => void seen.push(evaluation.reason) },
      true,
    );

    expect(s.get("signUp").validate({ email: "ada@example.com" })).toMatchObject({
      issues: [{ path: [], code: "refineError" }],
    });
    expect(diagnostics.filter((code) => code === "evaluation_error")).toHaveLength(1);
    expect(seen).toEqual(["error"]);
  });

  test("words the issue of a value failed closed through the application's translator, as every other", () => {
    const f = createFeaturevisor({ datafile: datafile(), logLevel: "fatal" });
    const s = createSchemas(f, { translate: (issue) => `translated ${issue.code}` });

    expect(s.get("signUp").validate({ email: "ada@example.com" })).toMatchObject({
      issues: [{ path: [], code: "refineError", message: "translated refineError" }],
    });
  });

  test("words nothing the caller never gets once a condition failed, in a view too", () => {
    const worded: string[] = [];
    const f = createFeaturevisor({ datafile: datafile(), logLevel: "fatal" });
    const s = createSchemas(f, {
      translate: (issue) => {
        worded.push(issue.code);
        if (issue.code !== "refineError") throw new Error("translator broke");
        return undefined;
      },
    });

    // The field's own issue is not worded once the cycle failed the evaluation, in a view
    // where a mutation's condition is matched while the field is located.
    expect(s.get("signUp").withInput({ country: "NL" }).field("email").validate("a")).toMatchObject(
      { issues: [{ path: [], code: "refineError" }] },
    );
    expect(worded).toEqual(["refineError"]);
  });

  test("an error of the application's own reaches the caller, once modules saw the evaluation fail", () => {
    const seen: string[] = [];
    const data = datafile();
    // Without the mutation that reads a cycle, so the rules reach the translator.
    (data.schemas!.signUp as { mutations: unknown[] }).mutations.pop();
    const f = createFeaturevisor({ datafile: data, logLevel: "fatal" });
    f.addModule({
      name: "audit",
      observeEvaluation: (evaluation) => void seen.push(evaluation.reason),
    });
    const s = createSchemas(f, {
      translate: () => {
        throw new Error("translator broke");
      },
    });

    // `required` on email has no message of the schema's own, so the translator words it.
    expect(() => s.get("signUp").validate({})).toThrow("translator broke");
    expect(seen).toEqual(["error"]);
  });
});
