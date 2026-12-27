import type { FileFormat } from "./outline";
import { pressKey, type Pressed } from "./sourceKeys";

/** A text after a key, with `‸` where the caret is, or at both ends of what is selected */
function press(key: string | Pressed, text: string, format: FileFormat = "yml") {
  const [before, inside, after] = text.split("‸");
  const isSelected = after !== undefined;
  const source = before + inside + (after ?? "");
  const start = before.length;
  const end = isSelected ? start + inside.length : start;
  const typed = pressKey(typeof key === "string" ? { key } : key, source, start, end, format);
  if (!typed) return undefined;
  const next = source.slice(0, typed.from) + typed.text + source.slice(typed.to);
  const [first, last] = typed.select ?? [
    typed.from + typed.text.length,
    typed.from + typed.text.length,
  ];
  return first === last
    ? `${next.slice(0, first)}‸${next.slice(first)}`
    : `${next.slice(0, first)}‸${next.slice(first, last)}‸${next.slice(last)}`;
}

describe("a new line in YAML", () => {
  it.each([
    ["a: 1‸", "a: 1\n‸"],
    ["  a: 1‸", "  a: 1\n  ‸"],
    ["rules:‸", "rules:\n  ‸"],
    ["rules: # who‸", "rules: # who\n  ‸"],
    // Beside the key after a dash, and further in below what it leads to
    ["  - key: a‸", "  - key: a\n    ‸"],
    ["  - conditions: |‸", "  - conditions: |\n      ‸"],
    ["  - conditions:‸", "  - conditions:\n      ‸"],
    // Another word of a list, which ends with one that says nothing
    ["  - all‸", "  - all\n  - ‸"],
    ["tags:\n  - all\n  - ‸", "tags:\n  - all\n‸"],
    ["tags:\n- all\n- ‸", "tags:\n- all\n‸"],
    [
      "  - key: a\n    tags:\n      - all\n\n      - ‸",
      "  - key: a\n    tags:\n      - all\n\n    ‸",
    ],
    ["  - tags:\n      - all\n      - ‸", "  - tags:\n      - all\n    ‸"],
    ["a: 1‸ # b", "a: 1\n‸ # b"],
    // Further in within brackets, whose other one goes on a line of its own
    ["  enum: [‸]", "  enum: [\n    ‸\n  ]"],
    ["  enum: [a, b‸]", "  enum: [a, b\n    ‸]"],
    ["  enum: [a, b]‸", "  enum: [a, b]\n  ‸"],
    ["  country in [‸", "  country in [\n    ‸"],
    ["  and (‸)", "  and (\n    ‸\n  )"],
    ["    'nl',‸", "    'nl',\n    ‸"],
    ["a: b (c)‸", "a: b (c)\n‸"],
  ])("goes on from %j", (text, next) => {
    expect(press("Enter", text)).toBe(next);
  });
});

describe("a new line in JSON", () => {
  it.each([
    ['{\n  "a": 1,‸\n}', '{\n  "a": 1,\n  ‸\n}'],
    ['{\n  "a": {‸}\n}', '{\n  "a": {\n    ‸\n  }\n}'],
    ['{\n  "a": [‸\n  ]\n}', '{\n  "a": [\n    ‸\n  ]\n}'],
  ])("goes on from %j", (text, next) => {
    expect(press("Enter", text, "json")).toBe(next);
  });
});

describe("moving lines", () => {
  it("goes in and out", () => {
    expect(press("Tab", "a‸")).toBe("a  ‸");
    expect(press("Tab", "‸a\n\nb‸\nc")).toBe("  ‸a\n\n  b‸\nc");
    expect(press({ key: "Tab", shiftKey: true }, "  a\n  b‸")).toBe("  a\nb‸");
    expect(press({ key: "Tab", shiftKey: true }, "‸  a\n    b\n‸c")).toBe("‸a\n  b‸\nc");
    expect(press("Backspace", "a:\n    ‸")).toBe("a:\n  ‸");
    expect(press("Backspace", "a: b‸")).toBeUndefined();
  });

  it("makes comments of them, and takes that back", () => {
    const toggle = { key: "/", metaKey: true };
    expect(press(toggle, "  a:‸ 1")).toBe("  # a:‸ 1");
    expect(press(toggle, "  # a:‸ 1")).toBe("  a:‸ 1");
    expect(press(toggle, "‸a:\n  b: 1‸")).toBe("# ‸a:\n#   b: 1‸");
    expect(press(toggle, '{ "a"‸ }', "json")).toBeUndefined();
  });
});
