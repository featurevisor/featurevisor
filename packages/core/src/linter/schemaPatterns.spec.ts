import { getSchemaPatterns } from "./schemaPatterns";

describe("getSchemaPatterns", () => {
  test("finds the patterns a mutation writes in fields or branches set whole", () => {
    const schema = {
      type: "object",
      properties: { code: { type: "string" } },
      mutations: [
        {
          key: "fields",
          conditions: "*",
          mutate: { properties: { code: { type: "string", pattern: "^[a-z]+$" } } },
        },
        {
          key: "branches",
          conditions: "*",
          mutate: { "properties.code.oneOf": [{ type: "string", pattern: "^[0-9]+$" }] },
        },
      ],
    };

    expect(getSchemaPatterns(schema)).toEqual([
      { pattern: "^[a-z]+$", path: ["mutations", 0, "mutate", "properties", "code", "pattern"] },
      {
        pattern: "^[0-9]+$",
        path: ["mutations", 1, "mutate", "properties.code.oneOf", 0, "pattern"],
      },
    ]);
  });

  test("reads a node's pattern, never a message or an annotation of that name", () => {
    const schema = {
      type: "object",
      properties: { taxId: { type: "string" } },
      mutations: [
        {
          key: "german",
          conditions: "*",
          mutate: {
            "properties.taxId.pattern": "^DE[0-9]{9}$",
            "properties.taxId.messages.pattern": "Enter a German VAT number (DE and nine digits",
            "properties.taxId.annotations": { pattern: "(" },
          },
        },
      ],
    };

    expect(getSchemaPatterns(schema)).toEqual([
      {
        pattern: "^DE[0-9]{9}$",
        path: ["mutations", 0, "mutate", "properties.taxId.pattern"],
      },
    ]);
  });
});
