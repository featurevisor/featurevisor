import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { parsers } from "../../../parsers/src";
import { findPart, findPlace, getFormat, readOutline, toOffset, toPosition } from "./outline";

const EXAMPLES = resolve(__dirname, "../../../../examples");
const DEFINITIONS = /\/(?:features|variables|segments|attributes|schemas|targets|tests|queries)\//;

const files = readdirSync(EXAMPLES, { recursive: true, encoding: "utf8" })
  .map((name) => join(EXAMPLES, name))
  .filter((path) => /\.(?:yml|json)$/.test(path) && DEFINITIONS.test(path))
  .filter((path) => !/node_modules|datafiles|\/(?:out|dist|src)\//.test(path))
  .map((path) => ({ path, source: readFileSync(path, "utf8") }));

/** Where the caret is, which `|` stands for */
function at(text: string, format: "yml" | "json" = "yml") {
  const caret = text.indexOf("‸");
  return findPlace(text.replace("‸", ""), caret, format);
}

describe("reading a file while it is typed", () => {
  it("reads every example as its parser does", () => {
    expect(files.length).toBeGreaterThan(300);
    for (const { path, source } of files) {
      const format = getFormat(path)!;
      const value = readOutline(source, format).value;
      expect({ path, value }).toEqual({ path, value: parsers[format].parse(source) });
    }
  });

  it("reads what YAML can be written as besides", () => {
    const source = `# who
"a key": 'it''s'   # quoted
plain: one
  goes on
list:
- a: 1
  b: "x\\ty\\u0041"
-
  a: 2
- - x
  - y
flow: {a: [1, "b, c"], d: , e: f}
over: [
  one,   # first
  two
]
folded: >-
  it goes
  on
text: |

  first

    second

empty:
last: null
`;
    expect(readOutline(source, "yml").value).toEqual(parsers.yml.parse(source));
  });

  it("knows where each thing is", () => {
    const source = "rules:\n  dev:\n    - key: a\n      conditions: |\n        x\n        and y\n";
    const outline = readOutline(source, "yml");
    const part = findPart(outline, ["rules", "dev", 0, "conditions"])!;
    expect(source.slice(part.key!.start, part.key!.end)).toBe("conditions");
    expect(part.scalar!.text).toBe("x\nand y");
    for (const [position, character] of [...part.scalar!.text].entries()) {
      const offset = toOffset(part.scalar!, position);
      if (character !== "\n") expect(source[offset]).toBe(character);
      expect(toPosition(part.scalar!, offset)).toBe(position);
    }
    // Of what is not there, what it would be a part of
    expect(findPart(outline, ["rules", "dev", 0, "percentage"])!.path).toEqual(["rules", "dev", 0]);
  });

  it("goes on past whatever is not finished", () => {
    for (const { path, source } of files.filter((_, index) => index % 9 === 0)) {
      const format = getFormat(path)!;
      for (let end = 0; end < source.length; end += 7) readOutline(source.slice(0, end), format);
    }
    expect(readOutline("a: [1, 2\nb: 3\n", "yml").value).toEqual({ a: [1, 2], b: 3 });
    expect(readOutline("a: 'x\nb: 3\n", "yml").value).toEqual({ a: "x", b: 3 });
    expect(readOutline('{ "a": 1 "b": { "c"', "json").value).toEqual({ a: 1, b: {} });
  });
});

describe("where the caret is", () => {
  it.each([
    ["des‸", { path: [], isKey: true, typed: "des", beside: "nothing", hasColon: false }],
    ["a: 1\n‸", { path: [], isKey: true, typed: "" }],
    ["des‸c: x", { path: [], isKey: true, typed: "des", hasColon: true, own: "desc" }],
    ["rules:\n  dev:\n    - key: a\n      ‸\n", { path: ["rules", "dev", 0], isKey: true }],
    ["rules:\n  dev:\n    - ‸\n", { path: ["rules", "dev", 0], isKey: false, beside: "dash" }],
    ["rules:\n  dev:\n    - ke‸\n", { path: ["rules", "dev", 0], isKey: false, typed: "ke" }],
    ["rules:\n  ‸\n", { path: ["rules"], isKey: false, beside: "nothing", column: 2, owner: 0 }],
    ["tags:\n  - all\n  - w‸", { path: ["tags", 1], isKey: false, typed: "w" }],
    ["a:\n  b: ‸\nc: 1", { path: ["a", "b"], isKey: false, beside: "key", typed: "", owner: 2 }],
    ["a: 'x‸y'", { path: ["a"], typed: "x", quote: "'", isClosed: true }],
    ['a: "x‸', { path: ["a"], typed: "x", quote: '"', isClosed: false }],
    ["a: [one, t‸]", { path: ["a", 1], isKey: false, typed: "t", beside: "brackets" }],
    ["a: { b‸ }", { path: ["a"], isKey: true, typed: "b", beside: "brackets" }],
    ["a: |\n  x\n  ‸\nb: 1", { path: ["a"], isKey: false }],
  ])("finds it in %j", (text, place) => {
    expect(at(text)).toMatchObject(place);
  });

  it("finds it in JSON", () => {
    expect(at('{ "a": { "b‸" } }', "json")).toMatchObject({ path: ["a"], isKey: true, typed: "b" });
    expect(at('{ "a": ‸ }', "json")).toMatchObject({ path: ["a"], isKey: false, typed: "" });
    expect(at('{ "a": ["x", "‸"] }', "json")).toMatchObject({ path: ["a", 1], quote: '"' });
    expect(at('{\n  "a": 1,\n  ‸\n}', "json")).toMatchObject({ path: [], isKey: true, typed: "" });
  });

  it("finds nothing in a comment", () => {
    expect(at("a: 1 # th‸en")).toBeUndefined();
    expect(at("# th‸en\na: 1")).toBeUndefined();
  });
});
