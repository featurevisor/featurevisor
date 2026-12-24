import * as fs from "fs";
import * as path from "path";

import { parse } from "yaml";

import { ymlParser } from "./yml";
import { readPlainYml } from "./ymlReader";

/** Written out, so that a key's order and a minus zero count too */
const show = (value: unknown) =>
  JSON.stringify(value, (_, item) => (Object.is(item, -0) ? "-0" : item));

describe("parsers: plain YAML reader", () => {
  it.each([
    ["a mapping", "a: 1\nb: two words\nc: true\nd: null\ne: ~\nf:\n"],
    ["nested blocks", "a:\n  b:\n    c: 1\n  d: 2\ne: 3\n"],
    ["a sequence under its key, indented or not", "a:\n  - 1\n  - 2\nb:\n- 3\n- 4\nc: 5\n"],
    ["mappings and sequences in a sequence", "- a: 1\n  b: 2\n-\n  c: 3\n- - 4\n  - 5\n- 6\n"],
    ["a dash with more space after it", "-   a: 1\n    b: 2\n-   c\n"],
    ["brackets", 'a: [1, "two", three four, [5], {b: 6}]\nc: { d: e, "f": g }\nh: []\ni: {}\n'],
    ["quotes", "a: \"b: c # d\"\nb: 'it is'\n\"c d\": e\n'f': g\n"],
    ["comments", "# first\na: 1 # one\n\n  # odd place\nb: x#y\n# last"],
    ["numbers", "a: 0\nb: -1.5\nc: 100\nd: 1.0\ne: 0.1\nf: -0\n"],
    ["text that looks like more", "a: 1.2.3\nb: 2026-12-23\nc: -x\nd: http://a.b/c?d=e\ne: 10%\n"],
    ["expressions", "conditions: country == 'nl' && age >= 18\nb: (a || b)\nc: a, b\n"],
    ["other languages and their spaces", "a: 日本 語\nb: ü\u3000\nc: 😀\n"],
    ["a scenario's placeholders", 'a: "${{ name }}"\nb: ${{ name }}\n'],
  ])("reads %s as yaml does", (_, source) => {
    // Some of these are for `yaml` to read, but never may the two disagree
    const plain = readPlainYml(source);
    if (plain) expect(show(plain.value)).toBe(show(parse(source)));
    expect(show(ymlParser.parse(source))).toBe(show(parse(source)));
  });

  it("knows what definitions are mostly made of", () => {
    const source = [
      "description: Checkout # new",
      "tags: [web, ios]",
      "bucketBy: userId",
      "rules:",
      "  production:",
      '    - key: "1"',
      "      conditions:",
      "        - attribute: country",
      "          operator: in",
      "          value:",
      "            - nl",
      "            - de",
      "      percentage: 12.5",
      "",
    ].join("\n");
    expect(readPlainYml(source)).toEqual({
      value: {
        description: "Checkout",
        tags: ["web", "ios"],
        bucketBy: "userId",
        rules: {
          production: [
            {
              key: "1",
              conditions: [{ attribute: "country", operator: "in", value: ["nl", "de"] }],
              percentage: 12.5,
            },
          ],
        },
      },
    });
  });

  it.each([
    ["nothing", ""],
    ["only a comment", "# nothing\n"],
    ["a scalar alone", "text\n"],
    ["an anchor and its alias", "a: &one 1\nb: *one\n"],
    ["a merge key", "a:\n  <<: { b: 1 }\n"],
    ["a tag", "a: !!str 1\n"],
    ["block text", "a: |\n  one\n  two\n"],
    ["folded text", "a: >\n  one\n  two\n"],
    ["text over several lines", "a: one\n  two\n"],
    ["quoted text over several lines", 'a: "one\n  two"\n'],
    ["brackets over several lines", "a: [\n  1\n]\n"],
    ["an escape", 'a: "one\\ntwo"\n'],
    ["a quote in single quotes", "a: 'it''s'\n"],
    ["several documents", "---\na: 1\n---\nb: 2\n"],
    ["a complex key", "? a\n: 1\n"],
    ["a key that is a number or a word", "1: a\n"],
    ["a key that is true", "true: a\n"],
    ["another spelling of true", "a: True\n"],
    ["a number in another base", "a: 0x1f\nb: 0o17\n"],
    ["a number too long to be exact", "a: 12345678901234567890\n"],
    ["infinity", "a: .inf\n"],
    ["a tab", "a:\t1\n"],
    ["Windows line endings", "a: 1\r\nb: 2\r\n"],
    ["a byte order mark", "\ufeffa: 1\n"],
    ["a prototype's name", "__proto__: 1\n"],
  ])("leaves %s to yaml", (_, source) => {
    expect(readPlainYml(source)).toBeUndefined();
  });

  it.each([
    ["a repeated key", "a: 1\na: 2\n"],
    ["a repeated key in braces", "a: { b: 1, b: 2 }\n"],
    ["a bracket left open", "a: [1, 2\n"],
    ["a quote left open", 'a: "one\n'],
    ["text after a quote", 'a: "one" two\n'],
    ["a mapping on the line of a key", "a: b: c\n"],
    ["a line that is too deep", "a: 1\n   b: 2\n"],
    ["a line that belongs to nothing", "a:\n    b: 1\n  c: 2\n"],
    ["an item among keys", "a: 1\n- b\n"],
    ["a comment that is part of a quote's end", 'a: "b"#c\n'],
  ])("lets yaml report %s", (_, source) => {
    expect(readPlainYml(source)).toBeUndefined();
    expect(() => ymlParser.parse(source)).toThrow();
  });

  it("reads every example as yaml does, nearly all of them itself", () => {
    const list = (directory: string): string[] =>
      fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) return entry.name === "node_modules" ? [] : list(file);
        return /\.ya?ml$/.test(entry.name) ? [file] : [];
      });
    const files = list(path.resolve(__dirname, "../../../examples"));
    expect(files.length).toBeGreaterThan(100);
    let plain = 0;
    for (const file of files) {
      const source = fs.readFileSync(file, "utf8");
      const read = readPlainYml(source);
      if (!read) continue;
      plain++;
      expect([file, show(read.value)]).toEqual([file, show(parse(source))]);
    }
    expect(plain / files.length).toBeGreaterThan(0.9);
  });

  it("never disagrees with yaml about sources with mistakes in them", () => {
    let seed = 7;
    const random = (limit: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % limit;
    };
    const lines = ["a: 1", "b:", "  c: x", "  - d", "- e: 2", "  f: [g, 'h']", "    i: {j: k}"];
    const marks = [":", " ", "#", '"', "'", "[", "]", "{", "}", ",", "-", "&", "*", "|", "\n", "1"];
    let agreed = 0;
    for (let round = 0; round < 20000; round++) {
      let source = Array.from({ length: 1 + random(5) }, () => lines[random(lines.length)]).join(
        "\n",
      );
      const at = random(source.length + 1);
      source = source.slice(0, at) + marks[random(marks.length)] + source.slice(at);
      const read = readPlainYml(source);
      if (!read) continue;
      agreed++;
      let expected: unknown = "an error";
      try {
        expected = parse(source);
      } catch {
        // What is compared next says that this was not to be read
      }
      if (show(read.value) !== show(expected))
        expect([source, read.value]).toEqual([source, expected]);
    }
    expect(agreed).toBeGreaterThan(1000);
  });
});
