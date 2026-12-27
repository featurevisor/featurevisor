import { KEYWORD_CLASS, OWN_KEY_CLASS } from "../components/codeEditor";
import { TOKEN_CLASSES } from "../components/trees";
import { highlightSource } from "./highlightSource";
import type { FileFormat } from "./outline";
import { createProject } from "./sourceProject.fixture";

const source = `# Who gets it
description: "One page: all of it" # for now
rules:
  production:
    - key: everyone
      percentage: 12.5
      conditions: |
        netherlands
        and country in ['nl', 'de']
    - key: it's here # not one
      conditions: "country == 'nl'"
      variables:
        title: https://example.test/#top
  "odd key": ~
`;
const { grammar } = createProject("feature");
const colour = (text: string, format: FileFormat = "yml") => highlightSource(text, format, grammar);
const classOf = (text: string, of = source, format: FileFormat = "yml") =>
  colour(of, format).find((segment) => segment.text.trim() === text)?.className;

describe("a file in colour", () => {
  it("never changes what is written", () => {
    const json = JSON.stringify({ a: [1, "b\\", null, true], "c d": {} }, null, 2) + " oops {";
    for (const [text, format] of [
      [source, "yml"],
      [source.slice(0, 211), "yml"],
      [json, "json"],
      ["a: [1, {b\n - x: '\n\t#", "yml"],
    ] as Array<[string, FileFormat]>) {
      expect(
        colour(text, format)
          .map((segment) => segment.text)
          .join(""),
      ).toBe(text);
    }
  });

  it("tells its own words from the names of a project", () => {
    expect(classOf("rules")).toBe(OWN_KEY_CLASS);
    expect(classOf("percentage")).toBe(OWN_KEY_CLASS);
    expect(classOf("production")).toBe(TOKEN_CLASSES.name);
    expect(classOf("title")).toBe(TOKEN_CLASSES.name);
    expect(classOf('"odd key"')).toBe(TOKEN_CLASSES.name);
  });

  it("tells text, other values and comments apart", () => {
    expect(classOf('"One page: all of it"')).toBe(TOKEN_CLASSES.string);
    expect(classOf("12.5")).toBe(TOKEN_CLASSES.constant);
    expect(classOf("~")).toBe(TOKEN_CLASSES.constant);
    expect(classOf("# for now")).toBe(TOKEN_CLASSES.comment);
    expect(classOf("# not one")).toBe(TOKEN_CLASSES.comment);
    // Without a space before it, a hash is part of the text
    expect(classOf("https://example.test/#top")).toBe(TOKEN_CLASSES.string);
  });

  it("colours the conditions in it, however they are written", () => {
    expect(classOf("netherlands")).toContain("bg-slate-100");
    expect(classOf("and")).toBe(TOKEN_CLASSES.logic);
    expect(classOf("'de'")).toBe(TOKEN_CLASSES.string);
    expect(classOf("==")).toBe(TOKEN_CLASSES.operator);
    const json = '{ "conditions": "country == \'nl\'" }';
    expect(classOf("==", json, "json")).toBe(TOKEN_CLASSES.operator);
    expect(classOf('"conditions"', json, "json")).toBe(OWN_KEY_CLASS);
  });

  it("colours a saved query", () => {
    const query = highlightSource(
      "query: |\n  FROM features\n",
      "yml",
      createProject("query").grammar,
    );
    expect(query.find(({ text }) => text === "FROM")?.className).toBe(KEYWORD_CLASS);
  });
});
