import { getUnsaidNames } from "./issueValues";

describe("getUnsaidNames", () => {
  test("lists the names in a message that have no value, once each", () => {
    expect(getUnsaidNames("From {earliest} to {latest}, or {latest}", { earliest: 1 })).toEqual([
      "latest",
    ]);
  });

  test("leaves out what every issue has, and braces that are only braces", () => {
    expect(getUnsaidNames("{title} is {{not}} known to {refine}", {})).toEqual([]);
    expect(getUnsaidNames(undefined, {})).toEqual([]);
  });
});
