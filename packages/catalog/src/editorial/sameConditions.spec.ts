import { getOnlyName, replaceSame, toComparable } from "./sameConditions";

test("conditions that are a name have nothing to be named", () => {
  expect(getOnlyName("markets.benelux")).toBe("markets.benelux");
  expect(getOnlyName(["markets.benelux"])).toBe("markets.benelux");
  expect(getOnlyName(["markets.benelux", "customers.guests"])).toBeUndefined();
  expect(getOnlyName("country == 'nl'")).toBeUndefined();
  expect(getOnlyName({ attribute: "country" })).toBeUndefined();
});

test("the same conditions go by a name everywhere in a file, and only they do", () => {
  const dutch = { attribute: "country", operator: "equals", value: "nl" };
  const file = {
    variablesSchema: { filter: { defaultValue: { conditions: dutch } } },
    rules: {
      production: [
        { key: "a", conditions: { ...dutch }, variables: { filter: { conditions: dutch } } },
        { key: "b", conditions: [dutch, "guests"] },
        { key: "c", variableOverrides: { filter: [{ conditions: dutch, value: dutch }] } },
      ],
    },
  };
  expect(replaceSame(file, dutch, "dutch")).toEqual({
    ...file,
    rules: {
      production: [
        { ...file.rules.production[0], conditions: "dutch" },
        file.rules.production[1],
        { key: "c", variableOverrides: { filter: [{ conditions: "dutch", value: dutch }] } },
      ],
    },
  });
  const typed = { conditions: "country == 'nl'\n" };
  expect(replaceSame(typed, "country == 'nl'", "dutch")).toEqual({ conditions: "dutch" });
});

test("the same conditions are one, whichever way they are written", () => {
  const leaf = { attribute: "country", operator: "equals", value: "de" };
  const written = [leaf, [leaf], { and: [leaf] }, "country  ==  'de'"];
  const texts = written.map((conditions) => toComparable(conditions, {}));
  expect(new Set(texts).size).toBe(1);
  expect(toComparable([{ ...leaf, value: "fr" }], {})).not.toBe(texts[0]);
  expect(toComparable({ not: [leaf] }, {})).not.toBe(texts[0]);
});
