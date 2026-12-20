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
          mutate: { "properties.total.maximum:tighten": { attribute: "cap" } },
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
});
