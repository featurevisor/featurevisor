import {
  carryInto,
  carryIntoSchema,
  carryIntoTest,
  changeExpected,
  expectReshaped,
  type Follow,
} from "./carry";
import { carryField } from "./fieldNames";
import { renameRoot } from "./references";
import { inItems, inProperty, renameProperty, toType, withRequired } from "./reshape";
import type { Value } from "./values";

const schemas: Record<string, Value> = {
  hero: { type: "object", properties: { heading: { type: "string" } } },
  page: { type: "object", properties: { top: { schema: "hero" }, name: { type: "string" } } },
  menu: {
    type: "object",
    properties: { hero: { schema: "hero" }, inner: { type: "array", items: { schema: "menu" } } },
  },
};
const read = (_: string, key: string) => schemas[key];
const carry = (file: Value) => carryInto(file, "hero", renameProperty("title", "heading"), read);

describe("what goes by a schema that changes", () => {
  test("follows it in a variable, its overrides among them", () => {
    const file = {
      schema: "hero",
      defaultValue: { title: "One" },
      overrides: {
        production: [
          { key: "a", mutate: { title: "Two" } },
          { key: "b", value: { title: "Three" } },
        ],
      },
    };

    expect(carry(file)).toEqual({
      schema: "hero",
      defaultValue: { heading: "One" },
      overrides: {
        production: [
          { key: "a", mutate: { heading: "Two" } },
          { key: "b", value: { heading: "Three" } },
        ],
      },
    });
  });

  test("follows it wherever it is in a value, and through other schemas", () => {
    expect(
      carry({
        type: "array",
        items: { type: "object", properties: { hero: { schema: "hero" } } },
        defaultValue: [{ hero: { title: "One" } }],
      }).defaultValue,
    ).toEqual([{ hero: { heading: "One" } }]);
    expect(
      carry({ schema: "page", defaultValue: { top: { title: "One" }, name: "a" } }).defaultValue,
    ).toEqual({ top: { heading: "One" }, name: "a" });
    // One that holds itself has no end
    expect(
      carry({ schema: "menu", defaultValue: { hero: { title: "One" }, inner: [] } }).defaultValue,
    ).toEqual({ hero: { heading: "One" }, inner: [] });
  });

  test("follows it in a feature, for the variables that go by it alone", () => {
    const file = {
      variablesSchema: {
        hero: { schema: "hero", defaultValue: { title: "One" } },
        other: { type: "object", defaultValue: { title: "Mine" } },
      },
      variations: [{ value: "a", variables: { hero: { title: "Two" }, other: { title: "Mine" } } }],
    };

    const next = carry(file);
    expect(next.variablesSchema).toEqual({
      hero: { schema: "hero", defaultValue: { heading: "One" } },
      other: file.variablesSchema.other,
    });
    expect(next.variations).toEqual([
      { value: "a", variables: { hero: { heading: "Two" }, other: { title: "Mine" } } },
    ]);
  });

  test("leaves alone what has nothing to do with it", () => {
    const file = { type: "object", defaultValue: { title: "One" } };
    expect(carry(file)).toBe(file);
  });
});

describe("what tests expect of what changes", () => {
  const spec = {
    feature: "homepage",
    assertions: [
      {
        at: 10,
        expectedVariation: "bold",
        expectedVariables: { colour: "red", hero: { title: "One" } },
        stickyFeatures: {
          homepage: { enabled: true, variation: "bold", variables: { colour: "blue" } },
          basket: { enabled: true, variation: "bold", variables: { colour: "blue" } },
        },
        children: [{ expectedVariables: { colour: "red" }, expectedToBeEnabled: true }],
      },
      { at: 20, expectedToBeEnabled: false },
    ],
  };
  const rename = (to: string | undefined) => (sets: Value) =>
    renameRoot(sets, "colour", to) as Value;

  test("goes by another name, and only what is of its feature", () => {
    const [first, second] = changeExpected(spec, {
      variables: rename("ink"),
      variation: (value) => (value === "bold" ? "loud" : value),
    }).assertions as Value[];
    expect(first).toEqual({
      at: 10,
      expectedVariation: "loud",
      expectedVariables: { ink: "red", hero: { title: "One" } },
      stickyFeatures: {
        homepage: { enabled: true, variation: "loud", variables: { ink: "blue" } },
        basket: { enabled: true, variation: "bold", variables: { colour: "blue" } },
      },
      children: [{ expectedVariables: { ink: "red" }, expectedToBeEnabled: true }],
    });
    expect(second).toBe(spec.assertions[1]);
  });

  test("goes along with what is gone", () => {
    const [first] = changeExpected(spec, { variables: rename(undefined) }).assertions as Value[];
    expect(first.expectedVariables).toEqual({ hero: { title: "One" } });
    expect(first.children).toEqual([{ expectedToBeEnabled: true }]);
    expect((first.stickyFeatures as Value).homepage).toEqual({ enabled: true, variation: "bold" });
  });

  test("has the parts that its value has by now", () => {
    const file = { variablesSchema: { hero: { schema: "hero" }, colour: { type: "string" } } };
    const heading = renameProperty("title", "heading");
    const [first] = carryIntoTest(spec, file, "hero", heading, read).assertions as Value[];
    expect(first.expectedVariables).toEqual({ colour: "red", hero: { heading: "One" } });

    const own = { variable: "hero", assertions: [{ expectedValue: { title: "One" } }] };
    expect(carryIntoTest(own, { schema: "hero" }, "hero", heading, read).assertions).toEqual([
      { expectedValue: { heading: "One" } },
    ]);
  });

  test("leaves what a matrix fills in", () => {
    const number = { type: "integer" };
    const expected = expectReshaped(undefined, withRequired(toType(number, read), number, read));
    const list = { variable: "limit", assertions: [{ expectedValue: "5" }] };
    const matrix = { variable: "limit", assertions: [{ expectedValue: "${{ limit }}" }] };
    expect(changeExpected(list, expected).assertions).toEqual([{ expectedValue: 5 }]);
    expect(changeExpected(matrix, expected)).toEqual(matrix);
  });

  test("a field by another name is that in what its schema's tests validate", () => {
    const own = {
      schema: "checkout",
      assertions: [
        {
          value: { address: { land: "nl" }, total: 5 },
          expectedIssues: [{ path: ["address", "land"], code: "enum" }, { code: "refine" }],
          expectedConstraints: [{ path: ["items", 0, "land"], required: true }],
        },
      ],
    };
    const inAddress = inProperty("address", renameProperty("land", "country"));
    const [first] = carryIntoTest(own, {}, "checkout", inAddress, read, true).assertions as Value[];
    expect(first).toEqual({
      value: { address: { country: "nl" }, total: 5 },
      expectedIssues: [{ path: ["address", "country"], code: "enum" }, { code: "refine" }],
      expectedConstraints: [{ path: ["items", 0, "land"], required: true }],
    });
    const inItem = inProperty("items", inItems(renameProperty("land", "country")));
    const [other] = carryIntoTest(own, {}, "checkout", inItem, read, true).assertions as Value[];
    expect(other.expectedConstraints).toEqual([{ path: ["items", 0, "country"], required: true }]);
    // What is wrong there may be wrong on purpose, so another type changes nothing
    expect(carryIntoTest(own, {}, "checkout", inItem, read)).toBe(own);
  });

  test("and in what other schemas say of it, whichever way they lead there", () => {
    const schemas: Record<string, Value> = {
      place: { type: "object", properties: { address: { schema: "address" } } },
    };
    const readSchema = (_: string, key: string) => schemas[key];
    const follow: Follow = (root, base = []) => carryField(root, base, "land", "country");
    const checkout = {
      type: "object",
      properties: { from: { schema: "place" }, to: { schema: "address" } },
      messages: { to: { land: { required: "Where to?" } } },
      issues: [
        { key: "same", conditions: "input('to.land') == input('from.address.land')", path: "to" },
      ],
    };
    expect(carryIntoSchema(checkout, "address", follow, readSchema)).toEqual({
      ...checkout,
      messages: { to: { country: { required: "Where to?" } } },
      issues: [
        {
          key: "same",
          conditions: "input('to.country') == input('from.address.country')",
          path: "to",
        },
      ],
    });
  });
});
