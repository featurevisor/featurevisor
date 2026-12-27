import { getMatrixSchema, listVaried, vary, withMatrix } from "./matrix";

const ORDER = ["description", "matrix", "environment", "at", "context", "expectedVariation"];
const assertion = {
  environment: "staging",
  at: 40,
  context: { country: "de", device: { type: "phone" }, tags: ["a"] },
  expectedVariation: "control",
};

describe("a matrix", () => {
  test("can vary each single value that an assertion is given", () => {
    expect(listVaried(assertion)).toEqual([
      { at: ["environment"], name: "environment" },
      { at: ["at"], name: "at" },
      { at: ["context", "country"], name: "country" },
      { at: ["context", "device", "type"], name: "type" },
    ]);
  });

  test("gives names that nothing else has", () => {
    const names = listVaried({
      matrix: { country: ["nl"] },
      context: { country: "de", home: { country: "be" }, city: "${{ city }}" },
    }).map(({ name }) => name);
    expect(names).toEqual(["country2", "country3"]);
  });

  test("has what it varies filled in from it, beginning with what was there", () => {
    const varied = vary(assertion, { at: ["context", "country"], name: "country" }, ORDER);
    expect(Object.keys(varied)).toEqual([
      "matrix",
      "environment",
      "at",
      "context",
      "expectedVariation",
    ]);
    expect(varied).toMatchObject({
      matrix: { country: ["de"] },
      context: { country: "${{ country }}", device: { type: "phone" } },
    });
  });

  test("puts the first value back where a name is there no more", () => {
    const varied = {
      ...vary(assertion, { at: ["at"], name: "at" }, ORDER),
      description: "At ${{ at }}% of ${{ country }}",
    };
    expect(withMatrix(varied, {}, ORDER)).toEqual({
      ...assertion,
      description: "At 40% of ${{ country }}",
    });
  });

  test("goes by a new name wherever the old one was", () => {
    const varied = vary(assertion, { at: ["at"], name: "at" }, ORDER);
    expect(withMatrix(varied, { bucket: [40] }, ORDER)).toEqual({
      ...assertion,
      matrix: { bucket: [40] },
      at: "${{ bucket }}",
    });
  });

  test("leaves the rest as it is while its values are typed", () => {
    const varied = vary(assertion, { at: ["at"], name: "at" }, ORDER);
    expect(withMatrix(varied, { at: [40, 60] }, ORDER)).toEqual({
      ...varied,
      matrix: { at: [40, 60] },
    });
  });

  test("takes the values of where each is filled in", () => {
    const properties = {
      at: { type: "number" },
      context: { type: "object", properties: { country: { type: "string", enum: ["nl", "de"] } } },
    };
    const { properties: own, additionalProperties } = getMatrixSchema(
      {
        matrix: { bucket: [40], country: ["nl"], other: [1] },
        at: "${{ bucket }}",
        context: { country: "${{ country }}" },
      },
      properties,
      () => undefined,
    );
    expect(own).toEqual({
      bucket: { type: "array", items: { type: "number" } },
      country: { type: "array", items: { type: "string", enum: ["nl", "de"] } },
    });
    expect(additionalProperties).toEqual({ type: "array", items: {} });
  });
});
