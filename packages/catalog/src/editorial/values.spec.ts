import { changeAt, equal, expand, getAt, getCounterpart, withOwnEntry, type Value } from "./values";

describe("changeAt", () => {
  test("copies the way there and leaves everything else as it is", () => {
    const value = { rules: { production: [{ key: "a", percentage: 1 }], staging: [] } };
    const next = changeAt(value, ["rules", "production", 0, "percentage"], () => 5) as typeof value;

    expect(next.rules.production[0]).toEqual({ key: "a", percentage: 5 });
    expect(next.rules.staging).toBe(value.rules.staging);
    expect(value.rules.production[0].percentage).toBe(1);
  });

  test("makes the objects that are not there yet", () => {
    expect(changeAt({}, ["rules", "production"], () => [])).toEqual({ rules: { production: [] } });
  });

  test("takes out what becomes undefined, with what it leaves empty when asked to", () => {
    const value = { key: "a", metadata: { owner: "frodo" } };
    expect(changeAt(value, ["metadata", "owner"], () => undefined)).toEqual({
      key: "a",
      metadata: {},
    });
    expect(changeAt(value, ["metadata", "owner"], () => undefined, true)).toEqual({ key: "a" });
  });
});

test("equal goes by what is said, not by the order it is said in", () => {
  expect(equal({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true);
  expect(equal([1, 2], [2, 1])).toBe(false);
  expect(equal({ a: undefined }, { b: undefined })).toBe(false);
  // but for the properties of a schema, which a form shows in that order
  const inOrder = { properties: { name: {}, email: {} } };
  expect(equal(inOrder, { properties: { email: {}, name: {} } })).toBe(false);
  expect(equal(null, {})).toBe(false);
});

test("getAt has nothing where the way ends early", () => {
  expect(getAt({ a: [{ b: 1 }] }, ["a", 0, "b"])).toBe(1);
  expect(getAt({ a: "text" }, ["a", 0, "b"])).toBeUndefined();
  expect(getAt(undefined, ["a"])).toBeUndefined();
});

describe("withOwnEntry", () => {
  const rules = [{ key: "everyone" }];

  test("gives an environment the list it takes from another", () => {
    expect(
      withOwnEntry({ rules: { staging: rules } }, ["rules", "production", 0], {
        production: { from: "staging" },
      }),
    ).toEqual({ rules: { staging: rules, production: rules } });
  });

  test("leaves one with its own, and what no environment has", () => {
    const own: Value = { rules: { staging: rules, production: [] } };
    expect(withOwnEntry(own, ["rules", "production", 0], { production: { from: "staging" } })).toBe(
      own,
    );
    const plain: Value = { rules };
    expect(withOwnEntry(plain, ["rules", 0], { production: { from: "staging" } })).toBe(plain);
  });
});

describe("expand", () => {
  test("reads conditions written in words", () => {
    expect(expand("segment", { conditions: "country == 'nl'" }, {})).toEqual({
      conditions: { attribute: "country", operator: "equals", value: "nl" },
    });
  });

  test("leaves what cannot be read yet as it was typed", () => {
    const value = { conditions: "country ==" };
    expect(expand("segment", value, {})).toEqual(value);
  });

  test("reads the value itself in a schema", () => {
    const value = {
      type: "object",
      mutations: [{ key: "dutch", conditions: "input('country') == 'nl'", mutate: {} }],
    };
    const expanded = expand("schema", value, {}) as typeof value;
    expect(expanded.mutations[0].conditions).toEqual({
      input: "country",
      operator: "equals",
      value: "nl",
    });
  });

  test("has a scenario be a spec of one assertion", () => {
    expect(expand("scenario", { description: "Pays", promotable: false, checks: [] }, {})).toEqual({
      promotable: false,
      assertions: [{ description: "Pays", checks: [] }],
    });
  });
});

describe("getCounterpart", () => {
  test("finds an item by its name, wherever it is by now", () => {
    const before = {
      rules: [
        { key: "a", percentage: 1 },
        { key: "b", percentage: 2 },
      ],
    };
    const after = { rules: [{ key: "b", percentage: 9 }] };
    expect(getCounterpart(after, before, ["rules", 0, "percentage"])).toBe(2);
  });

  test("has none for one that is new", () => {
    expect(
      getCounterpart({ rules: [{ key: "new" }] }, { rules: [{ key: "old" }] }, ["rules", 0]),
    ).toBeUndefined();
  });

  test("goes by what an assertion says it is, or by its place once that is rewritten", () => {
    const before = { assertions: [{ description: "One" }, { description: "Two", at: 5 }] };
    expect(
      getCounterpart({ assertions: [{ description: "Two", at: 9 }] }, before, [
        "assertions",
        0,
        "at",
      ]),
    ).toBe(5);
    expect(
      getCounterpart(
        { assertions: [{ description: "One" }, { description: "Second", at: 5 }] },
        before,
        ["assertions", 1, "description"],
      ),
    ).toBe("Two");
  });
});
