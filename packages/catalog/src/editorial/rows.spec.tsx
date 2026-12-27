import { parsePercentage } from "./rollout";
import { insert } from "./rows";
import { getFreeName, getNames } from "./texts";

jest.mock("./state", () => ({}));

test("a new rule goes before the one for everyone, as none after it is reached", () => {
  const everyone = { key: "everyone", conditions: "*" };
  const dutch = { key: "dutch", conditions: "country == 'nl'" };
  expect(insert([everyone], dutch)).toEqual([dutch, everyone]);
  expect(insert([dutch], everyone)).toEqual([dutch, everyone]);
  expect(insert([{ key: "old", segments: "*" }], dutch)[0]).toBe(dutch);
  expect(insert([], dutch)).toEqual([dutch]);
});

test("a name that is taken gets the next number", () => {
  expect(getFreeName("rule", [])).toBe("rule");
  expect(getFreeName("rule", ["rule"])).toBe("rule-2");
  expect(getFreeName("rule-2", ["rule-2", "rule-3"])).toBe("rule-4");
  expect(getFreeName("1", ["1", "2"])).toBe("3");
  expect(getNames([{ key: "a" }, {}])).toEqual(["a", ""]);
  expect(getNames({ title: {}, size: {} })).toEqual(["title", "size"]);
});

test("a percentage is read as it is typed", () => {
  expect(parsePercentage("33,3")).toBe(33.3);
  expect(parsePercentage(" 5% ")).toBe(5);
  expect(parsePercentage(".5")).toBe(0.5);
  expect(parsePercentage("0.12345")).toBe(0.123);
  for (const typed of ["", "101", "-1", "1e2", "ten", "1.2.3"]) {
    expect(parsePercentage(typed)).toBeUndefined();
  }
});
