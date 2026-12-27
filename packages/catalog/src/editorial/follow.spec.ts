import { followNames } from "./follow";
import { changeAt, type Path, type Value } from "./values";

const METHODS = [
  { key: "card", fee: 0 },
  { key: "invoice", fee: 2, labels: { short: "Invoice" } },
];

const change = (file: Value, at: Path, to: unknown) =>
  followNames(file, changeAt(file, at, () => to) as Value);

const mutating = (defaultValue: unknown, mutate: unknown): Value => ({
  defaultValue,
  overrides: { production: [{ key: "germany", mutate, overrides: [{ key: "berlin", mutate }] }] },
});
const getMutate = (file: Value) => {
  const [{ mutate, overrides }] = (file.overrides as { production: Value[] }).production;
  expect((overrides as Value[])[0].mutate).toEqual(mutate);
  return mutate;
};

describe("followNames", () => {
  test("goes by what an item is called now, at any depth of overrides", () => {
    const file = mutating(METHODS, { "[key=invoice].fee": 1, "[key=card].fee": 3, "[1].fee": 4 });
    const next = change(file, ["defaultValue", 1, "key"], "bill");
    expect(getMutate(next)).toEqual({ "[key=bill].fee": 1, "[key=card].fee": 3, "[1].fee": 4 });
    // and back again, which leaves nothing to save
    expect(change(next, ["defaultValue", 1, "key"], "invoice")).toEqual(file);
  });

  test("goes by the name of an object among others", () => {
    const file = mutating(
      { nl: { price: 3 }, de: { price: 4 } },
      { "nl.price": 0, de: { price: 1 } },
    );
    const renamed = { netherlands: { price: 3 }, de: { price: 4 } };
    expect(getMutate(change(file, ["defaultValue"], renamed))).toEqual({
      "netherlands.price": 0,
      de: { price: 1 },
    });
  });

  test("goes there within a value, and keeps a list of changes in its order", () => {
    const file = mutating({ methods: METHODS }, [
      { "methods[key=invoice].labels.short": "Bill" },
      { "methods:append": { key: "cash" } },
    ]);
    const at = ["defaultValue", "methods", 1];
    expect(getMutate(change(file, [...at, "key"], "bill"))).toEqual([
      { "methods[key=bill].labels.short": "Bill" },
      { "methods:append": { key: "cash" } },
    ]);
    expect(
      getMutate(change(file, at, { ...METHODS[1], labels: { brief: "Invoice" } })),
    ).toMatchObject([{ "methods[key=invoice].labels.brief": "Bill" }, {}]);
  });

  test("leaves them where it is not certain which one is meant", () => {
    const file = mutating(METHODS, { "[key=invoice].fee": 1 });
    // Another one has that name already
    expect(getMutate(change(file, ["defaultValue", 1, "key"], "card"))).toEqual({
      "[key=invoice].fee": 1,
    });
    // They changed places, went away, or say more than a bracket can
    for (const value of [
      [...METHODS].reverse(),
      METHODS.slice(0, 1),
      [METHODS[0], { ...METHODS[1], key: "a]b" }],
    ]) {
      expect(getMutate(change(file, ["defaultValue"], value))).toEqual({ "[key=invoice].fee": 1 });
    }
  });

  test("goes for a feature's variables, wherever they are set", () => {
    const sets = (key: string) => ({
      variables: { [`methods[key=${key}].fee`]: 1, other: "[key=invoice]" },
      variableOverrides: {
        methods: [{ conditions: "*", mutate: { [`[key=${key}].fee`]: 5 } }],
        others: [{ conditions: "*", mutate: { "[key=invoice].fee": 5 } }],
      },
    });
    const file = (key: string) => ({
      variablesSchema: {
        methods: { type: "array", defaultValue: [METHODS[0], { ...METHODS[1], key }] },
        others: { type: "array", defaultValue: METHODS },
      },
      variations: [{ value: "on", ...sets(key) }],
      rules: { production: [{ key: "all", ...sets(key) }] },
    });
    const at = ["variablesSchema", "methods", "defaultValue", 1, "key"];
    expect(change(file("invoice"), at, "bill")).toEqual(file("bill"));
  });

  test("does nothing to a file whose overrides changed as well", () => {
    const file = mutating(METHODS, { "[key=invoice].fee": 1 });
    const after = {
      defaultValue: [METHODS[0], { ...METHODS[1], key: "bill" }],
      overrides: { production: [] },
    };
    expect(followNames(file, after)).toBe(after);
  });
});
