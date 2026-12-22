import {
  createFeaturevisor,
  type FeaturevisorDiagnostic,
  type FeaturevisorModule,
} from "@featurevisor/sdk";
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

describe("what a validation tells an application", () => {
  const always = (key: string, ...operations: unknown[]) => ({ key, conditions: "*", operations });
  const withForm = (
    form: Record<string, unknown>,
    more: Partial<DatafileContent> = {},
    context = {},
  ) => {
    const diagnostics: FeaturevisorDiagnostic[] = [];
    const f = createFeaturevisor({
      datafile: {
        schemaVersion: "4",
        revision: "1",
        segments: {},
        features: {},
        schemas: { form: { hash: "form", ...form } },
        ...more,
      } as unknown as DatafileContent,
      context,
      logLevel: "debug",
      onDiagnostic: (diagnostic) => void diagnostics.push(diagnostic),
    });
    return { f, s: createSchemas(f), diagnostics };
  };
  const text = { type: "string" };

  test("modules see which entry and which mutation an issue is of", () => {
    const { f, s } = withForm({
      type: "object",
      properties: { from: text, until: text },
      mutations: [
        always("short", { op: "set", path: ["properties", "from", "maxLength"], value: 2 }),
      ],
      issues: [{ key: "same", conditions: "*", path: "until", message: "The same" }],
    });
    const seen: SchemaEvaluation[] = [];
    f.addModule({
      name: "audit",
      observeEvaluation: (evaluation) =>
        void (evaluation.type === "schema" && seen.push(evaluation)),
    });

    s.validate("form", { from: "abc" });
    expect(seen[0].details!.issues).toEqual([
      { path: ["from"], code: "maxLength", mutation: "short" },
      { path: ["until"], code: "refine", refine: "same" },
    ]);
  });

  test("a check words an item by its list's title, however deep lists nest and whatever set it", () => {
    const { s } = withForm({
      type: "object",
      properties: {
        grid: {
          type: "array",
          annotations: { title: "Grid" },
          items: { type: "array", items: text },
        },
        tags: { type: "array", items: text },
      },
      mutations: [
        always("titled", {
          op: "set",
          path: ["properties", "tags", "annotations"],
          value: { title: "Tags" },
        }),
      ],
    });
    const refuse = (path: string) => ({
      key: path,
      path,
      check: () => false,
      message: "{title} is refused",
    });
    const handle = s.get("form", { refine: [refuse("grid[][]"), refuse("tags[]")] });
    const value = { grid: [["a"]], tags: ["a"] };
    const said = (issues: any) => issues.map(({ message }: { message: string }) => message);

    expect(said((handle.validate(value) as any).issues)).toEqual([
      "Grid is refused",
      "Tags is refused",
    ]);
    const view = handle.withInput(value);
    expect(said((view.field("grid.0.0").validate("a") as any).issues)).toEqual(["Grid is refused"]);
    expect(said((view.field("tags.0").validate("a") as any).issues)).toEqual(["Tags is refused"]);
  });

  test("rules, entries and checks name a list's item and an open object's value alike", () => {
    const whole = (name: string) => ({
      type: "object",
      properties: { by: text },
      issues: [
        {
          key: "entry",
          conditions: [{ input: "by", operator: "equals", value: "entry" }],
          message: `${name}, entry`,
        },
      ],
    });
    const { s } = withForm({
      type: "object",
      properties: {
        rows: { type: "array", annotations: { title: "Rows" }, items: whole("{title}") },
        labels: { type: "object", additionalProperties: whole("{key}") },
      },
    });
    const handle = s.get("form", {
      refine: [
        { key: "row", path: "rows[]", check: () => false, message: "{title}, check" },
        { key: "label", path: "labels.*", check: () => false, message: "{key}, check" },
      ],
      messages: { "rows[]": { type: "{title}, rule" }, "labels.*": { type: "{key}, rule" } },
    });

    // An issue at a place holds back the checks of it, so each place has one.
    const value = {
      rows: [1, { by: "entry" }, {}],
      labels: { nl: 1, "a.b": { by: "entry" }, de: {} },
    };
    const { issues } = handle.validate(value) as { issues: { message: string }[] };
    expect(issues.map(({ message }) => message)).toEqual([
      "Rows, rule",
      "Rows, entry",
      "nl, rule",
      "a.b, entry",
      "Rows, check",
      "de, check",
    ]);
  });

  test.each([
    [
      "schema_pattern_unsupported",
      { type: "string", pattern: "(" },
      {},
      'Pattern "(" does not compile',
      { pattern: "(" },
    ],
    [
      "schema_mutation_error",
      { ...text, mutations: [always("lost", { op: "remove", path: ["pattern"] })] },
      {},
      'A mutation of schema "form" cannot be applied',
      { schemaKey: "form" },
    ],
    [
      "schema_reference_depth",
      { schema: "form" },
      {},
      'Schema "form" fails the value closed, since its references nest more than',
      { schemaKey: "form" },
    ],
    [
      "schema_check_error",
      text,
      {
        refine: [
          {
            key: "broken",
            check: () => {
              throw new Error("offline");
            },
          },
        ],
      },
      'Check "broken" of schema "form" threw or rejected',
      { schemaKey: "form", check: "broken", path: "" },
    ],
    [
      "schema_keyword_unsupported",
      { ...text, startsWith: "a" },
      {},
      'Schema "form" uses keyword "startsWith", which this release',
      { schemaKey: "form", keyword: "startsWith" },
    ],
    [
      "schema_keyword_unsupported",
      { ...text, format: "duration" },
      {},
      'Schema "form" uses format "duration", which this release',
      { schemaKey: "form", keyword: "format", format: "duration" },
    ],
    [
      "schema_keyword_unsupported",
      { ...text, mutations: [{ key: "new", conditions: [{ xor: [] }], operations: [] }] },
      {},
      'Schema "form" has conditions with',
      { schemaKey: "form", keyword: "conditions", construct: expect.any(String) },
    ],
    [
      "schema_read_missing",
      { ...text, maxLength: { variable: "limit" } },
      {},
      'Keyword maxLength of schema "form" reads variable "limit", which has no value',
      { schemaKey: "form", keyword: "maxLength", read: 'variable "limit"' },
    ],
    [
      "schema_read_invalid",
      { ...text, maxLength: { variable: "word" } },
      {},
      'Keyword maxLength of schema "form" reads variable "word", whose value it cannot use',
      { schemaKey: "form", keyword: "maxLength", read: 'variable "word"' },
    ],
  ])("%s says why values fail, once for a datafile", (code, form, options, start, details) => {
    const { f, s, diagnostics } = withForm(form, {
      variables: { word: { type: "string", defaultValue: "a" } } as never,
    });
    const handle = s.get("form", options);
    const told = () => diagnostics.filter((each) => each.code === code);

    expect((handle.validate("abc") as { issues?: unknown[] }).issues).toHaveLength(1);
    void handle.validate("abcd");
    expect(told()).toHaveLength(1);
    expect(told()[0]).toMatchObject({ level: "error", details });
    expect(told()[0].message.slice(0, start.length)).toBe(start);

    // The next datafile can be the one that mends it, so it says so again.
    f.setDatafile({ schemaVersion: "4", revision: "2", segments: {}, features: {} } as never);
    void handle.validate("abc");
    expect(told()).toHaveLength(2);
  });

  // Whatever a rule reads beside its value changes what a form shows, so each has to reach `version`.
  const limit = { variable: "limit" };
  const byPlan = { lookup: { variable: "limits" }, key: { attribute: "plan" }, ifMissing: 9 };
  const reads = (valueFrom: unknown) => ({ input: "a", operator: "equals", valueFrom });
  const setLength = (value: unknown) => ({
    op: "set",
    path: ["properties", "a", "maxLength"],
    value,
  });
  test.each<[string, Record<string, unknown>]>([
    ["a keyword that reads a variable", { properties: { a: { ...text, maxLength: limit } } }],
    ["a lookup's table and key", { properties: { a: { ...text, maxLength: byPlan } } }],
    [
      "a feature's variable",
      {
        properties: { a: { ...text, maxLength: { feature: "checkout", variable: "limit" } } },
      },
    ],
    ["a default", { properties: { a: { ...text, annotations: { default: limit } } } }],
    ["a mutation that writes a read", { mutations: [always("reads", setLength(limit))] }],
    [
      "a mutation that writes a whole field with one",
      {
        mutations: [
          always("whole", {
            op: "set",
            path: ["properties", "a"],
            value: { ...text, maxLength: limit },
          }),
        ],
      },
    ],
    [
      "a condition's attribute",
      {
        mutations: [
          {
            key: "paid",
            conditions: [{ attribute: "plan", operator: "equals", value: "paid" }],
            operations: [setLength(2)],
          },
        ],
      },
    ],
    [
      "a segment in a group, as text",
      {
        mutations: [
          {
            key: "paid",
            conditions: JSON.stringify([{ or: [{ not: ["paying"] }, reads({ input: "b" })] }]),
            operations: [setLength(2)],
          },
        ],
      },
    ],
    [
      "what a condition compares the input with",
      { mutations: [{ key: "same", conditions: [reads(limit)], operations: [setLength(2)] }] },
    ],
    [
      "an attribute a condition compares the input with",
      {
        mutations: [
          {
            key: "same",
            conditions: [{ and: [reads({ attribute: "plan" })] }],
            operations: [setLength(2)],
          },
        ],
      },
    ],
    [
      "an entry's conditions",
      { issues: [{ key: "paid", conditions: ["paying"], message: "Not for paying" }] },
    ],
    [
      "an entry's params",
      { issues: [{ key: "low", conditions: "*", message: "{limit}", params: { limit } }] },
    ],
  ])("a handle's version follows %s", (_name, form) => {
    const planned = (paid: unknown, free: unknown, type: string) => ({
      type,
      defaultValue: free,
      overrides: [{ key: "paid", conditions: "paying", value: paid }],
    });
    const { f, s } = withForm(
      { type: "object", properties: { a: text, b: text }, ...form },
      {
        segments: {
          paying: {
            hash: "p",
            conditions: [{ attribute: "plan", operator: "equals", value: "paid" }],
          },
        },
        variables: {
          limit: planned(8, 5, "integer"),
          limits: { type: "object", defaultValue: { paid: 8, free: 5 } },
        },
        features: {
          checkout: {
            hash: "c",
            bucketBy: "userId",
            traffic: [
              {
                key: "paid",
                conditions: ["paying"],
                percentage: 100000,
                variables: { limit: 8 },
              },
              { key: "all", conditions: "*", percentage: 100000 },
            ],
            variablesSchema: { limit: { type: "integer", defaultValue: 5 } },
          },
        },
      } as never,
      { plan: "free", userId: "user-1" },
    );
    const handle = s.get("form");
    const free = handle.version;
    expect(handle.version).toBe(free);

    f.setContext({ plan: "paid" });
    expect(handle.version).not.toBe(free);
    f.setContext({ plan: "free" });
    expect(handle.version).toBe(free);

    // What none of its rules read leaves it alone.
    f.setContext({ country: "nl" });
    expect(handle.version).toBe(free);
  });

  test("each method names itself when it is given options in another shape", () => {
    const { s } = withForm({ type: "object", properties: { a: text } });
    const handle: any = s.get("form", {
      optionSources: [{ key: "a", path: "a", search: () => [], lookup: () => "a" }],
    });
    const field = handle.field("a");
    const calls: [string, string, (options: unknown) => unknown][] = [
      ["validate", "{ context, signal }", (options) => handle.validate({}, options)],
      ["isValid", "{ context, signal }", (options) => handle.isValid({}, options)],
      ["parse", "{ context, signal }", (options) => handle.parse({}, options)],
      ["search", "{ context, signal }", (options) => field.search("", options)],
      ["lookup", "{ context, signal }", (options) => field.lookup("a", options)],
      ["withInput", "{ context }", (options) => handle.withInput({}, options)],
      ["startingValues", "{ context }", (options) => handle.startingValues({}, options)],
      ["fromFormData", "{ context }", (options) => handle.fromFormData("", options)],
    ];
    for (const [method, shape, call] of calls)
      for (const [given, name] of [
        [[], "a list"],
        [new Date(0), "an instance of a class"],
        [null, "null"],
        ["nl", "string"],
      ])
        expect(() => call(given)).toThrow(`${method} takes its options as ${shape}, not ${name}.`);
  });
});
