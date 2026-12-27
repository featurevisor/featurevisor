import { withoutReads } from "./schemaReadShapes";

describe("a schema without what it reads", () => {
  const plain = { type: "object", properties: { name: { type: "string", minLength: 1 } } };

  // Lint asks at every node, so copying what reads nothing would cost the whole subtree each time.
  test("is the schema itself where nothing reads", () => {
    expect(withoutReads(plain)).toBe(plain);
  });

  test("is a copy without the keywords that read, at any depth", () => {
    const read = {
      type: "object",
      properties: {
        name: { type: "string", minLength: { attribute: "least" } },
        other: plain,
      },
    };
    const found = withoutReads(read);

    expect(found.properties.name).toEqual({ type: "string" });
    expect(found.properties.other).toBe(plain);
    expect(read.properties.name.minLength).toEqual({ attribute: "least" });
  });
});
