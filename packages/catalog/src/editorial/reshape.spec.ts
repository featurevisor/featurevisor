import {
  changeSchema,
  inItems,
  inOthers,
  inProperty,
  renameProperty,
  reshapeWhole,
  toItem,
  toItemOf,
  toType,
  withType,
  type Reshape,
} from "./reshape";
import type { Read, Schema } from "./schemas";

const read: Read = () => undefined;

const text = { type: "string" };
const hero: Schema = {
  type: "object",
  properties: {
    title: text,
    cta: { type: "object", properties: { label: text, url: text } },
    badges: { type: "array", items: { type: "object", properties: { name: text } } },
  },
};
const value = {
  title: "Everything for the long haul",
  cta: { label: "Shop now", url: "/sale" },
  badges: [{ name: "New" }, { name: "Sale" }],
};

describe("a value as its schema changes", () => {
  test("keeps what is in a property that is called something else, in its old place", () => {
    const rename = renameProperty("title", "heading");
    expect(Object.keys(reshapeWhole(rename, value) as object)).toEqual([
      "heading",
      "cta",
      "badges",
    ]);
    expect(reshapeWhole(inProperty("cta", renameProperty("label", "text")), value)).toMatchObject({
      title: value.title,
      cta: { text: "Shop now", url: "/sale" },
    });
    expect(
      reshapeWhole(inProperty("badges", inItems(renameProperty("name", "label"))), value),
    ).toMatchObject({ badges: [{ label: "New" }, { label: "Sale" }] });
  });

  test("leaves alone what has a schema of its own among any others", () => {
    const reshape = inOthers(["fixed"], renameProperty("a", "b"));
    expect(reshapeWhole(reshape, { fixed: { a: 1 }, other: { a: 1 } })).toEqual({
      fixed: { a: 1 },
      other: { b: 1 },
    });
  });

  test("says the same as another type where it can", () => {
    const as = (type: string, from: unknown) =>
      reshapeWhole(toType({ type, items: text }, read), from);
    expect(as("integer", "5")).toBe(5);
    expect(as("string", 5)).toBe("5");
    expect(as("integer", "five")).toBe(0);
    expect(as("integer", "")).toBe(0);
    expect(as("boolean", "yes")).toBe(false);
    expect(as("array", "one")).toEqual(["one"]);
    expect(as("array", ["one"])).toEqual(["one"]);
    // Nothing said yet makes a list with nothing in it
    expect(as("array", "")).toEqual([]);
    expect(as("array", {})).toEqual([]);
    expect(as("array", 0)).toEqual([0]);
    expect(as("json", { a: 1 })).toBe('{"a":1}');
  });

  test("becomes a list once, and its first again", () => {
    const list = withType({ ...text, defaultValue: "one" }, "array", read);
    expect(list).toEqual({ type: "array", items: text, defaultValue: ["one"] });
    expect(toItem(list)).toEqual({ ...text, defaultValue: ["one"] });
    expect(reshapeWhole(toItemOf(text, read), ["one", "two"])).toBe("one");
    expect(reshapeWhole(toItemOf(text, read), [])).toBe("");
  });
});

describe("a value of another type", () => {
  const as = (type: string, from: unknown) => reshapeWhole(toType({ type }, read), from);

  test("reads what is JSON, and writes it once", () => {
    expect(as("object", '{"fee":5}')).toEqual({ fee: 5 });
    expect(as("array", "[1,2]")).toEqual([1, 2]);
    expect(as("json", '{"a":1}')).toBe('{"a":1}');
    expect(as("json", "hello")).toBe('"hello"');
    expect(as("boolean", "true")).toBe(true);
    const date = { type: "string", format: "date" };
    expect(reshapeWhole(toType(date, read), "2026-12-24")).toBe("2026-12-24");
  });

  test("has a structure that says what the JSON was made of", () => {
    const defaultValue =
      '{"fee":5,"ways":[{"key":"card","cut":0.5},{"key":"cash","cut":1}],"x":null}';
    expect(withType({ type: "json", defaultValue }, "object", read)).toEqual({
      type: "object",
      properties: {
        fee: { type: "integer" },
        ways: {
          type: "array",
          items: { type: "object", properties: { key: text, cut: { type: "number" } } },
        },
        x: text,
      },
      defaultValue: JSON.parse(defaultValue),
    });
  });

  test("keeps what a schema elsewhere said of it", () => {
    const shared: Read = () => ({ description: "Shared", type: "object", properties: { a: text } });
    expect(withType({ schema: "shared", defaultValue: { a: "b" } }, "object", shared)).toEqual({
      type: "object",
      properties: { a: text },
      defaultValue: { a: "b" },
    });
  });
});

describe("a schema in its file", () => {
  const rename = inProperty("cta", renameProperty("label", "text"));
  const renamed: Schema = {
    ...hero,
    properties: {
      ...(hero.properties as Schema),
      cta: { type: "object", properties: { text, url: text } },
    },
  };

  test("takes a variable's own values and those of its overrides along", () => {
    const file = {
      ...hero,
      defaultValue: value,
      disabledValue: value,
      overrides: {
        staging: [{ conditions: "*", value }],
        production: [
          {
            conditions: "*",
            mutate: { title: "Hello", "cta.label": "Buy", "badges[name=a.b].name": "B" },
            overrides: [{ conditions: "*", mutate: [{ "cta.label": "Buy" }, { cta: value.cta }] }],
          },
        ],
      },
    };
    const next = changeSchema(file, [], { ...file, ...renamed }, rename, read) as typeof file;
    const cta = { text: "Shop now", url: "/sale" };

    expect(next.defaultValue).toEqual({ ...value, cta });
    expect(next.disabledValue).toEqual({ ...value, cta });
    expect(next.overrides.staging[0].value).toEqual({ ...value, cta });
    expect(next.overrides.production[0]).toEqual({
      conditions: "*",
      mutate: { title: "Hello", "cta.text": "Buy", "badges[name=a.b].name": "B" },
      overrides: [{ conditions: "*", mutate: [{ "cta.text": "Buy" }, { cta }] }],
    });
    // Nothing is changed in place
    expect(file.defaultValue).toBe(value);
    expect(value.cta).toEqual({ label: "Shop now", url: "/sale" });
  });

  test("takes everything along that a feature sets a variable to, and no other variable", () => {
    const feature = {
      variablesSchema: { hero: { ...hero, defaultValue: value }, heroes: { ...hero } },
      variations: [{ value: "a", variables: { hero: value, "hero.cta.label": "Buy" } }],
      rules: [
        {
          key: "all",
          variables: { heroes: value },
          variableOverrides: {
            hero: [{ conditions: "*", value }],
            heroes: [{ conditions: "*", value }],
          },
        },
      ],
    };
    const at = ["variablesSchema", "hero"];
    const schema = { ...renamed, defaultValue: value };
    const next = changeSchema(feature, at, schema, rename, read) as typeof feature;
    const changed = { ...value, cta: { text: "Shop now", url: "/sale" } };

    expect(next.variablesSchema.hero.defaultValue).toEqual(changed);
    expect(next.variations[0].variables).toEqual({ hero: changed, "hero.cta.text": "Buy" });
    expect(next.rules[0].variableOverrides.hero[0].value).toEqual(changed);
    expect(next.rules[0].variableOverrides.heroes[0].value).toBe(value);
    expect(next.rules[0].variables.heroes).toBe(value);
  });

  test("leaves out changes of what is gone, but never all that an override does", () => {
    const remove = renameProperty("title", undefined);
    const file = {
      ...hero,
      defaultValue: value,
      overrides: [
        { conditions: "*", mutate: { title: "A", "cta.url": "/b" } },
        { conditions: "*", mutate: { title: "A" } },
      ],
    };
    const next = changeSchema(file, [], file, remove, read) as typeof file;
    expect(next.defaultValue).not.toHaveProperty("title");
    expect(next.overrides.map(({ mutate }) => mutate)).toEqual([
      { "cta.url": "/b" },
      { title: "A" },
    ]);
  });

  test("gives each item of a list what it now has to have", () => {
    const items = { type: "object", properties: { from: { type: "integer" }, name: text } };
    const file = { type: "array", items, defaultValue: [{ from: 2 }, { from: 5, name: "Five" }] };
    const schema = { ...file, items: { ...items, required: ["name"] } };
    expect(changeSchema(file, [], schema, (part) => part, read).defaultValue).toEqual([
      { from: 2, name: "" },
      { from: 5, name: "Five" },
    ]);
  });

  test("has the limits that its file has once it is of that type again", () => {
    const file = { type: "integer", minimum: 0, maximum: 100, description: "Off", defaultValue: 5 };
    const text = withType(file, "string", read, file);
    expect(text).toEqual({ type: "string", description: "Off", defaultValue: "5" });
    expect(withType(text, "integer", read, file)).toEqual(file);
    expect(withType(text, "number", read, file)).toEqual({
      type: "number",
      description: "Off",
      defaultValue: 5,
    });
  });

  test("changes a default once, whichever way its type is changed", () => {
    const file = {
      type: "string",
      defaultValue: "5",
      overrides: [{ conditions: "*", value: "7" }],
    };
    const next = withType(file, "array", read);
    expect(changeSchema(file, [], next, toType(next, read), read)).toMatchObject({
      defaultValue: ["5"],
      overrides: [{ value: ["7"] }],
    });
    const number = withType(file, "integer", read);
    expect(changeSchema(file, [], number, toType(number, read), read)).toMatchObject({
      defaultValue: 5,
      overrides: [{ value: 7 }],
    });
  });
});

describe("mutations as a schema changes", () => {
  const list = { type: "array", items: text };
  const change = (mutate: Record<string, unknown>, reshape: Reshape) => {
    const file = { ...list, defaultValue: [], overrides: [{ key: "a", mutate }] };
    const next = changeSchema(file, [], file, reshape, read);
    return (next.overrides as Array<{ mutate: unknown }>)[0].mutate;
  };

  test("of a list stay as they are when it is still a list", () => {
    const mutate = { ":append": "b", ":removeValue": "a", "[key=x].fee": 1 };
    expect(change(mutate, toType(list, read))).toEqual(mutate);
  });

  test("select by a property by its other name", () => {
    const mutate = { "[id=card].fee": 1, "[0].fee": 2, ":append": { id: "cash" } };
    expect(change(mutate, inItems(renameProperty("id", "key")))).toEqual({
      "[key=card].fee": 1,
      "[0].fee": 2,
      ":append": { key: "cash" },
    });
    expect(change(mutate, inItems(renameProperty("id", undefined)))).toEqual({
      "[0].fee": 2,
      ":append": {},
    });
  });

  test("a name that is taken over keeps the value that has a schema", () => {
    expect(reshapeWhole(renameProperty("a", "b"), { a: 1, b: 2 })).toEqual({ b: 1 });
    expect(reshapeWhole(renameProperty("a", "b"), { b: 2 })).toEqual({ b: 2 });
  });
});
