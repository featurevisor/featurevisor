import { fromText, toText } from "./expressionEditor";

const settings = { namespaceCharacter: "." };
const inWords = { ...settings, conditionExpressions: true };
const dutch = { attribute: "country", operator: "equals", value: "nl" };
const mobile = { attribute: "device", operator: "equals", value: "mobile" };

describe("conditions as text", () => {
  test("are empty for everyone", () => {
    expect(toText("*", settings)).toBe("");
    expect(toText(undefined, settings)).toBe("");
  });

  test("are laid out alike, however the file has them", () => {
    const text = "country == 'nl'\nand device == 'mobile'";
    expect(toText([dutch, mobile], settings)).toBe(text);
    expect(toText({ and: [dutch, mobile] }, settings)).toBe(text);
    expect(toText("country=='nl' and device=='mobile'", settings)).toBe(text);
  });
});

describe("text as conditions", () => {
  test.each([
    ["a list", [dutch, "beta"]],
    ["a list of one", ["beta"]],
    ["an `and`", { and: [dutch, "beta"] }],
    ["an `and` of one", { and: [dutch] }],
    ["one condition", dutch],
    ["an expression written its own way", "country=='nl'   and beta"],
  ])("leaves %s as it was when it says the same", (_, origin) => {
    expect(fromText(toText(origin, settings), origin, settings)).toBe(origin);
  });

  test("keeps to the way the file has them", () => {
    const text = "country == 'nl' and beta";
    expect(fromText(text, ["beta"], settings)).toEqual([dutch, "beta"]);
    expect(fromText(text, { and: ["beta", mobile] }, settings)).toEqual({ and: [dutch, "beta"] });
    expect(fromText("country == 'nl'", ["beta"], settings)).toEqual([dutch]);
    expect(fromText("country == 'nl'", { and: ["beta"] }, settings)).toEqual({ and: [dutch] });
    expect(fromText(text, "beta", inWords)).toBe(text);
    // A tree in a project that writes expressions stays one
    expect(fromText(text, ["beta"], inWords)).toEqual([dutch, "beta"]);
  });

  test("is an expression where it is new and the project writes them, and a tree elsewhere", () => {
    expect(fromText("country == 'nl'", undefined, inWords)).toBe("country == 'nl'");
    expect(fromText("country == 'nl'", undefined, settings)).toEqual(dutch);
  });

  test("is kept as it was typed while it cannot be read", () => {
    expect(fromText("country == ", ["beta"], settings)).toBe("country ==");
    expect(fromText("  ", ["beta"], settings)).toBeUndefined();
  });
});
