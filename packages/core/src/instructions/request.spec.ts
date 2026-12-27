import { OPS, RequestError, readRequest } from "./request";

function problems(input: unknown) {
  try {
    readRequest(input);
  } catch (error) {
    if (error instanceof RequestError)
      return error.issues.map(({ path, message }) => `${path}: ${message}`);
    throw error;
  }
  return [];
}

describe("readRequest", () => {
  it("reads one instruction as a request with just that instruction", () => {
    expect(readRequest({ op: "describe" })).toEqual({
      instructions: [{ op: "describe" }],
      version: 1,
    });
    // problems name the place in the request it stands for
    expect(problems({ op: "read", feature: "checkout", paht: "/rules" })).toEqual([
      '/instructions/0/paht: "read" has no field "paht". It takes "path".',
    ]);
    // with "instructions" beside it, "op" is a misplaced field of a request
    expect(problems({ op: "describe", instructions: [{ op: "describe" }] })).toEqual([
      '/op: Unknown request field "op".',
    ]);
  });

  it("reads a request, and a list of instructions as one", () => {
    expect(readRequest({ instructions: [{ op: "describe" }] })).toEqual({
      instructions: [{ op: "describe" }],
      version: 1,
    });
    expect(readRequest([{ op: "read", feature: "checkout" }])).toEqual({
      instructions: [{ op: "read", feature: "checkout" }],
      version: 1,
    });
    expect(
      readRequest({
        version: 1,
        dryRun: true,
        set: "web",
        ifMatch: "41d0c2b9a8e7f6a5",
        instructions: [
          {
            op: "update",
            feature: "checkout",
            ifMatch: "9f2c1a7b3e5d4c60",
            patch: [{ op: "remove", path: "/tags/@web" }],
          },
          {
            op: "list",
            type: ["feature", "segment"],
            keys: "checkout.*",
            where: { "/archived": true },
            values: true,
          },
          { op: "evaluate", variable: "supportEmail", context: { country: "nl" } },
          { op: "lint" },
          { op: "rename", segment: "beta", to: "betaTesters", updateReferences: false },
        ],
      }).instructions,
    ).toHaveLength(5);
  });

  it("names every problem, with a pointer into the request", () => {
    expect(
      problems({
        version: 2,
        dryrun: true,
        instructions: [
          { op: "udpate", feature: "checkout" },
          { op: "read" },
          { op: "read", feature: "a", segment: "b" },
          { op: "describe", feature: "checkout" },
          { op: "evaluate", segment: "beta" },
          { op: "create", feature: "x", value: [] },
          {
            op: "update",
            feature: "x",
            patch: [
              { op: "set", path: "/a" },
              { op: "move", path: "/a" },
              { op: "add", path: "a", value: 1 },
            ],
          },
          { op: "read", feature: "x", pathh: "/a" },
          { op: "list", type: "featuer", keys: [] },
        ],
      }),
    ).toEqual([
      '/dryrun: Unknown request field "dryrun". Did you mean "dryRun"?',
      "/version: This version of Featurevisor speaks version 1 of instructions, not 2.",
      '/instructions/0/op: Unknown op "udpate". Did you mean "update"?',
      '/instructions/1: "read" names a definition by its kind, such as { "op": "read", "feature": "checkout" }.',
      "/instructions/2: An instruction names one definition, but this one names segment and feature.",
      '/instructions/3/feature: "describe" does not name a definition.',
      '/instructions/4/segment: "evaluate" names a feature or a global variable, not a segment.',
      '/instructions/4: "evaluate" names a feature or a global variable, such as { "op": "evaluate", "feature": "checkout" }.',
      "/instructions/5/value: A definition's value is an object, not a list.",
      '/instructions/6/patch/0/op: Unknown patch op "set". JSON Patch has add, remove, replace, move, copy, test.',
      '/instructions/6/patch/1/from: Patch op "move" needs "from".',
      '/instructions/6/patch/2/path: "a" is not a JSON Pointer. Pointers start with "/".',
      '/instructions/7/pathh: "read" has no field "pathh". Did you mean "path"?',
      '/instructions/8/type: Unknown kind "featuer". Did you mean "feature"? The kinds are attribute, segment, feature, variable, schema, target, test, scenario, query.',
      '/instructions/8/keys: "keys" is a glob, such as "checkout.*", or a list of them.',
    ]);
  });

  it("knows ops and fields by their own names, never inherited ones", () => {
    expect(
      problems([{ op: "toString" }, { op: "read", feature: "checkout", constructor: 1 }]),
    ).toEqual([
      '/instructions/0/op: Unknown op "toString". The ops are describe, list, read, references, lint, evaluate, create, replace, update, delete, rename, copy.',
      '/instructions/1/constructor: "read" has no field "constructor". It takes "path".',
    ]);
  });

  it("refuses what is not a request at all", () => {
    expect(problems("describe")).toEqual([
      ': A request is an object with "instructions", a list of instructions, or one instruction, not a string.',
    ]);
    expect(problems({ instructions: [] })).toEqual([
      '/instructions: "instructions" is empty. Add at least one, such as { "op": "describe" }.',
    ]);
    expect(problems({})).toEqual([
      '/instructions: A request needs "instructions", a list of instructions.',
    ]);
  });

  it("knows twelve ops, in the order describe lists them", () => {
    expect(OPS).toEqual([
      "describe",
      "list",
      "read",
      "references",
      "lint",
      "evaluate",
      "create",
      "replace",
      "update",
      "delete",
      "rename",
      "copy",
    ]);
  });
});
