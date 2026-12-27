import type { InstructionIssue } from "@featurevisor/types";

import { definitionOf, execute, subjectOf, testOf } from "./client";

function answerWith(errors: Partial<InstructionIssue>[], results: unknown[] = []) {
  const fetch = jest.fn(async () => ({ json: async () => ({ ok: false, errors, results }) }));
  (globalThis as { fetch: unknown }).fetch = fetch;
  return fetch;
}

const original = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = original;
});

const issue = (message: string, path?: string, feature = "checkout") => ({
  code: "invalid_definition",
  message,
  path,
  feature,
});

describe("execute", () => {
  test("tells the first problem of a place, and every one that has none", async () => {
    answerWith([
      issue("First", "/bucketBy"),
      issue("Second", "/bucketBy"),
      issue("Of another", "/bucketBy", "banner"),
      issue("Anywhere"),
      issue("Anywhere else"),
    ]);
    const { errors } = await execute({ instructions: [] });
    expect(errors.map(({ message }) => message)).toEqual([
      "First",
      "Of another",
      "Anywhere",
      "Anywhere else",
    ]);
  });

  test("names what is missing, as no path stands beside it", async () => {
    answerWith([
      issue("Required", "/description"),
      issue("Missing required `operator`. Expected string.", "/conditions/0/operator"),
      issue("Missing required `values`. Expected array.", "/values"),
      issue("Missing `owner`, which this project's metadataSchema requires.", "/metadata/owner"),
      issue("Missing required `rules`. Expected a list of rules.", "/rules"),
    ]);
    const { errors } = await execute({ instructions: [] });
    expect(errors.map(({ message }) => message)).toEqual([
      "It needs a description.",
      "It needs an operator.",
      "It needs values.",
      "It needs an owner.",
      // It says more than that something is missing
      "Missing required `rules`. Expected a list of rules.",
    ]);
  });

  test("says what lint found in the same words as what keeps it from being saved", async () => {
    const wrong = { ...issue("Strings use single quotes.", "/conditions"), hint: "Write 'nl'." };
    const found = { valid: false, errors: [wrong], warnings: [] };
    answerWith([wrong], [found, { value: {} }]);
    const { errors, results } = await execute({ instructions: [] });
    expect(errors[0].message).toBe("Strings use single quotes. Write 'nl'.");
    expect(results).toEqual([{ ...found, errors }, { value: {} }]);
  });

  test("says so when nobody answers, or something else does", async () => {
    const answers = [
      () => Promise.reject(new TypeError("Failed to fetch")),
      async () => ({ json: () => Promise.reject(new SyntaxError("Unexpected token <")) }),
      ...[null, {}, { ok: true, results: [] }, { ok: true, errors: [] }].map(
        (body) => async () => ({
          json: async () => body,
        }),
      ),
    ];
    for (const fetch of answers) {
      (globalThis as { fetch: unknown }).fetch = fetch;
      await expect(execute({ instructions: [] })).rejects.toThrow("Is it still running?");
    }
  });
});

test("definitionOf reads the one a problem or a reference names", () => {
  expect(definitionOf(issue("First") as InstructionIssue, "web")).toEqual({
    kind: "feature",
    key: "checkout",
    set: "web",
  });
  expect(definitionOf({})).toBeUndefined();
});

test("a spec is about what it names, and only what has specs is tested", () => {
  const spec = { kind: "test", key: "segments.dutch", set: "web" } as const;
  expect(subjectOf(spec, { segment: "dutch" })).toEqual({
    kind: "segment",
    key: "dutch",
    set: "web",
  });
  expect(subjectOf(spec)).toBe(spec);
  expect(testOf({ kind: "attribute", key: "country" })).toEqual([]);
  expect(testOf({ kind: "segment", key: "dutch" })).toEqual([{ op: "test", segment: "dutch" }]);
});
