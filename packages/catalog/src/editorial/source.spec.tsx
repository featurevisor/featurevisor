import { TOKEN_CLASSES } from "../components/trees";
import { readDiff } from "./diff";
import { highlightYaml } from "./source";
import { highlightJson } from "./valueInputs";

jest.mock("./state", () => ({}));

const source = `# Who gets it
description: "One page: all of it" # for now
rules:
  production:
    - key: everyone
      percentage: 12.5
      note: it's here # not one
      url: https://example.test/#top
  "odd key": ~
`;
const classOf = (text: string) =>
  highlightYaml(source).find((segment) => segment.text.trim() === text)?.className;

test("colouring never changes what is written", () => {
  expect(
    highlightYaml(source)
      .map(({ text }) => text)
      .join(""),
  ).toBe(source);
  const value = JSON.stringify({ a: [1, "b\\", null, true], "c d": {} }, null, 2) + " oops {";
  expect(
    highlightJson(value)
      .map(({ text }) => text)
      .join(""),
  ).toBe(value);
});

test("keys, values and comments are told apart", () => {
  expect(classOf("description")).toBe(TOKEN_CLASSES.name);
  expect(classOf('"odd key"')).toBe(TOKEN_CLASSES.name);
  expect(classOf('"One page: all of it"')).toBe(TOKEN_CLASSES.string);
  expect(classOf("12.5")).toBe(TOKEN_CLASSES.constant);
  expect(classOf("~")).toBe(TOKEN_CLASSES.constant);
  expect(classOf("# for now")).toBe("text-faint");
  expect(classOf("# not one")).toBe("text-faint");
  // Without a space before it, a hash is part of the text
  expect(classOf("https://example.test/#top")).toBe(TOKEN_CLASSES.string);
});

test("a diff is read without the header that names its files", () => {
  const diff =
    "--- a/x.yml\n+++ b/x.yml\n@@ -1,2 +1,2 @@\n a\n-b\n+c\n@@ -9 +9 @@\n--- d\n\\ No newline\n";
  expect(readDiff(diff)).toEqual([[" a", "-b", "+c"], ["--- d"]]);
  expect(readDiff("")).toEqual([]);
});
