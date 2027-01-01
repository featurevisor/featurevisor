import type { Schema } from "@featurevisor/types";

import { validatesWithEngine } from "./schemaEngine";

const project = (): Record<string, Schema> => ({
  short: { type: "string", maxLength: 2 },
  long: { type: "string", minLength: 3 },
  nested: { type: "object", properties: { code: { schema: "short" } }, required: ["code"] },
  list: { type: "array", items: { schema: "nested" } },
});

describe("schemaEngine.ts :: validatesWithEngine", () => {
  test("each node is checked by its own rules, whatever was checked before it", () => {
    const schemas = project();
    const checks: Array<[unknown, unknown, boolean]> = [
      [{ schema: "short" }, "ab", true],
      [{ schema: "long" }, "ab", false],
      [{ schema: "short" }, "abc", false],
      [{ schema: "long" }, "abc", true],
      [{ type: "integer" }, "abc", false],
      [{ type: "integer" }, 1, true],
      [{ schema: "nested" }, { code: "ab" }, true],
      [{ schema: "nested" }, { code: "abc" }, false],
      [{ schema: "list" }, [{ code: "ab" }, { code: "a" }], true],
      [{ schema: "list" }, [{ code: "ab" }, { code: "abc" }], false],
      [{ oneOf: [{ schema: "short" }, { type: "integer" }] }, "abc", false],
      [{ oneOf: [{ schema: "short" }, { type: "integer" }] }, 3, true],
    ];

    for (let round = 0; round < 3; round++)
      for (const [node, value, valid] of checks)
        expect([node, value, validatesWithEngine(node, value, schemas)]).toEqual([
          node,
          value,
          valid,
        ]);
  });

  test("a schema the project lacks validates nothing, and the next node is unaffected", () => {
    const schemas = project();

    expect(validatesWithEngine({ schema: "missing" }, "ab", schemas)).toBe(false);
    expect(validatesWithEngine({ schema: "short" }, "ab", schemas)).toBe(true);
    // Without a project's schemas, only what the node itself says counts.
    expect(validatesWithEngine({ schema: "short" }, "ab")).toBe(false);
    expect(validatesWithEngine({ type: "string" }, "ab")).toBe(true);
    expect(validatesWithEngine({ type: "string" }, "ab", {})).toBe(true);
  });

  test("another project's schemas of the same names are its own", () => {
    const one = project();
    const other = { ...project(), short: { type: "string", maxLength: 9 } as Schema };

    expect(validatesWithEngine({ schema: "short" }, "abc", one)).toBe(false);
    expect(validatesWithEngine({ schema: "short" }, "abc", other)).toBe(true);
    expect(validatesWithEngine({ schema: "short" }, "abc", one)).toBe(false);
  });

  test("a value that throws while it is checked leaves nothing behind", () => {
    const schemas = project();
    const hostile = new Proxy(
      {},
      {
        getPrototypeOf() {
          throw new Error("no");
        },
      },
    );
    try {
      validatesWithEngine({ schema: "nested" }, hostile, schemas);
    } catch {
      // Whether it throws is the engine's to say.
    }

    expect(validatesWithEngine({ schema: "nested" }, { code: "ab" }, schemas)).toBe(true);
    expect(validatesWithEngine({ schema: "nested" }, { code: "abc" }, schemas)).toBe(false);
  });

  test("checking a value reads the schemas it names, never the whole project", () => {
    const schemas = project();
    for (let index = 0; index < 500; index++) schemas[`other${index}`] = { type: "integer" };
    validatesWithEngine({ schema: "short" }, "ab", schemas);

    const has: { call(...args: unknown[]): unknown } = Object.prototype.hasOwnProperty;
    const hasOwn = jest.spyOn(has, "call");
    let reads: number;
    try {
      validatesWithEngine({ schema: "short" }, "ab", schemas);
      reads = hasOwn.mock.calls.length;
    } finally {
      hasOwn.mockRestore();
    }
    expect(reads).toBeLessThan(200);
  });
});
