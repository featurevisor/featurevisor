import { carryInto } from "./carry";
import { renameProperty } from "./reshape";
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
