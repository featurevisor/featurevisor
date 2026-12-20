import { collectAuthoredReferences } from "./dependencyReferences";

describe("what a schema reads in place of written values", () => {
  it("counts keywords, defaults, issues' params and what mutations write, each where it is", () => {
    const references = collectAuthoredReferences("schema", {
      type: "object",
      properties: {
        total: { type: "integer", minimum: { variable: "minimumOrderTotal" } },
        kind: {
          type: "string",
          enum: { lookup: { variable: "kinds" }, key: { attribute: "user.country" } },
          annotations: { default: { feature: "checkout", variable: "kind" } },
        },
        size: { type: "string", enum: { lookup: { table: { a: [] } }, key: { input: "total" } } },
      },
      mutations: [
        {
          key: "gift",
          conditions: "*",
          mutate: { "properties.total.maximum": { attribute: "cap" } },
        },
      ],
      issues: [
        {
          key: "low",
          conditions: "*",
          params: { least: { variable: "minimumOrderTotal" }, class: "deferred" },
          message: "Low",
        },
      ],
    });

    expect(references.map(({ type, key, location }) => [type, key, location])).toEqual([
      ["attribute", "cap", "mutations › gift"],
      ["variable", "minimumOrderTotal", "issues › low"],
      ["variable", "minimumOrderTotal", "rules › at total › minimum"],
      ["variable", "kinds", "rules › at kind › enum"],
      ["attribute", "user", "rules › at kind › enum"],
      ["feature", "checkout", "rules › at kind › default › variable kind"],
    ]);
  });

  const reads = (mutate: unknown) =>
    collectAuthoredReferences("schema", {
      type: "object",
      mutations: [{ key: "m", conditions: "*", mutate }],
    }).map(({ type, key, location }) => `${type} ${key} at ${location}`);

  it.each([
    ["a field", { "properties.tip": { type: "integer", maximum: { variable: "cap" } } }],
    [
      "a list's items",
      { "properties.tips.items": { type: "integer", maximum: { variable: "cap" } } },
    ],
    ["every field", { properties: { tip: { type: "integer", maximum: { variable: "cap" } } } }],
    ["a branch", { "oneOf:append": { type: "integer", maximum: { variable: "cap" } } }],
    ["one branch", { "oneOf[0]": { type: "integer", maximum: { variable: "cap" } } }],
    [
      "a field with fields of its own",
      {
        "properties.address": {
          type: "object",
          properties: {
            lines: { type: "array", items: { type: "string", maxLength: { variable: "cap" } } },
          },
        },
      },
    ],
    [
      "a field with a default",
      { "properties.tip": { type: "integer", annotations: { default: { variable: "cap" } } } },
    ],
    [
      "annotations",
      { "properties.tip.annotations": { title: "Tip", default: { variable: "cap" } } },
    ],
    ["a default", { "properties.tip.annotations.default": { variable: "cap" } }],
    ["a list of changes", [{ "properties.tip.maximum": { variable: "cap" } }]],
  ])("counts what %s a mutation writes reads", (_name, mutate) => {
    expect(reads(mutate)).toEqual(["variable cap at mutations › m"]);
  });

  it.each([
    [
      "an annotation of the project's own",
      { "properties.tip.annotations.from": { variable: "cap" } },
    ],
    ["a message", { "properties.tip.messages": { maximum: "cap" } }],
    [
      "an object's default",
      { "properties.tip": { type: "object", annotations: { default: { variable: "cap" } } } },
    ],
    ["a written limit", { "properties.tip.maximum": 5 }],
  ])("takes %s for no read", (_name, mutate) => {
    expect(reads(mutate)).toEqual([]);
  });
});
