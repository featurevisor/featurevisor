import { getFirstChange, getMutatedSchema, listPlaces, offerPlaces } from "./places";

const read = () => undefined;
const item = {
  type: "object",
  properties: { key: { type: "string" }, fee: { type: "integer" }, note: { type: "string" } },
  required: ["key"],
};
const schema = {
  type: "object",
  properties: {
    title: { type: "string" },
    methods: { type: "array", items: item },
    tags: { type: "array", items: { type: "string" } },
    rates: { type: "object", additionalProperties: { type: "integer" } },
    tiers: {
      type: "array",
      items: {
        type: "object",
        properties: { from: { type: "integer" }, off: { type: "integer" } },
      },
    },
  },
  defaultValue: {
    title: "Pay",
    methods: [
      { key: "card", fee: 0 },
      { key: "a.b", fee: 2 },
    ],
    tags: ["new", "old"],
    rates: { nl: 3 },
    tiers: [
      { from: 2, off: 5 },
      { from: 5, off: 5 },
    ],
  },
};

describe("listPlaces", () => {
  const places = listPlaces(schema, schema.defaultValue, read);
  const at = (path: string) => places.find(({ value }) => value === path);

  test("has the properties, with what they are now", () => {
    expect(at("title")).toEqual({ value: "title", detail: "now Pay" });
    expect(at("methods")?.detail).toBe("the whole array");
  });

  test("has the items of a list by what they go by, without that itself", () => {
    expect(places.map(({ value }) => value).filter((value) => /^methods/.test(value))).toEqual([
      "methods",
      "methods:append",
      "methods:prepend",
      "methods[key=card].fee",
      "methods[key=card].note",
      "methods[key=card]:remove",
      "methods[key=a.b].fee",
      "methods[key=a.b].note",
      "methods[key=a.b]:remove",
    ]);
    expect(at("methods[key=a.b].fee")?.detail).toBe("now 2");
    expect(at("tiers[from=5].off")?.detail).toBe("now 5");
  });

  test("has the names in an object that takes any, and what can be done to words", () => {
    expect(at("rates.nl")?.detail).toBe("now 3");
    expect(at("rates")).toBeUndefined();
    expect(listPlaces(schema, { title: "Pay" }, read).map(({ value }) => value)).toContain("rates");
    expect(at("tags:removeValue")).toBeDefined();
    expect(at("methods:removeValue")).toBeUndefined();
  });
});

describe("offerPlaces", () => {
  test("calls each what the page does", () => {
    const labels = offerPlaces(schema, read, "checkout").map(({ label }) => label);
    expect(labels).toContain("checkout.methods.card.fee");
    expect(labels).toContain("checkout.title");
  });

  test("says what can be done to a list that is all there is", () => {
    expect(offerPlaces(schema.properties.tags, read)[0]).toEqual({
      value: ":append",
      label: "one more at the end",
    });
  });
});

describe("a change", () => {
  const first = (path: string) => getFirstChange(schema, path, read);

  test("starts from what is there now", () => {
    expect(first("title")).toBe("Pay");
    expect(first("methods[key=a.b].fee")).toBe(2);
    expect(first("methods[key=a.b].note")).toBe("");
    expect(first("tags:removeValue")).toBe("new");
    expect(first("methods[key=card]:remove")).toBe(true);
  });

  test("adds an item like the others", () => {
    expect(first("methods:append")).toEqual({ key: "", fee: 0 });
    expect(first("methods[key=card]:after")).toEqual({ key: "", fee: 0 });
    expect(first("tags:append")).toBe("");
  });

  test("knows what is said there", () => {
    expect(getMutatedSchema(schema, "methods[key=a.b].fee", read)).toEqual({ type: "integer" });
    expect(getMutatedSchema(schema, "methods:append", read)).toEqual(item);
    expect(getMutatedSchema(schema, "methods[0]:after", read)).toEqual(item);
    expect(getMutatedSchema(schema, "tags", read)).toEqual(schema.properties.tags);
  });
});
