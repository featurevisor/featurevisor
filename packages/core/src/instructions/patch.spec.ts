import type { PatchOperation } from "@featurevisor/types";

import { PatchError, applyPatch } from "./patch";
import { formatPointer, getPointer, keyedPointer, parsePointer, readPointer } from "./pointer";
import { jsonEqual } from "./values";

describe("JSON Pointer", () => {
  it("parses and formats tokens with RFC 6901 escapes", () => {
    expect(parsePointer("")).toEqual([]);
    expect(parsePointer("/a~1b/c~0d/0")).toEqual(["a/b", "c~d", "0"]);
    expect(formatPointer(["a/b", "c~d", 0])).toBe("/a~1b/c~0d/0");
  });

  it("refuses what is not a pointer", () => {
    expect(() => parsePointer("rules")).toThrow(
      '"rules" is not a JSON Pointer. Pointers start with "/".',
    );
    expect(() => parsePointer("/a~2")).toThrow("invalid escape");
    expect(() => parsePointer("/__proto__/polluted")).toThrow("__proto__");
  });

  const feature = {
    tags: ["web", "ios"],
    variations: [{ value: "control" }, { value: "treatment", weight: 50 }],
    rules: {
      production: [
        { key: "2", percentage: 100 },
        { key: "1", percentage: 0 },
        { key: "everyone", percentage: 10 },
      ],
    },
  };

  it("names list items by index, or by identity after @", () => {
    expect(getPointer(feature, "/rules/production/1/key")).toBe("1");
    expect(getPointer(feature, "/rules/production/@1/percentage")).toBe(0);
    expect(getPointer(feature, "/rules/production/@everyone/percentage")).toBe(10);
    expect(getPointer(feature, "/variations/@treatment/weight")).toBe(50);
    expect(getPointer(feature, "/tags/@ios")).toBe("ios");
  });

  it("says how to name an item when a token is not an index", () => {
    expect(() => getPointer(feature, "/rules/production/everyone")).toThrow(
      'names "everyone" in a list, which takes an index. To name an item by its key, write "@everyone".',
    );
    expect(() => getPointer(feature, "/variations/control")).toThrow(
      'by its value, write "@control"',
    );
    expect(() => getPointer(feature, "/rules/production/@beta")).toThrow(
      'names no item "beta". The list has "@2", "@1", "@everyone".',
    );
    expect(() => getPointer(feature, "/rules/production/5")).toThrow(
      "names index 5, but the list has 3 items.",
    );
    expect(() => getPointer(feature, "/rules/staging")).toThrow('"/rules" has "production".');
    expect(() => getPointer(feature, "/tags/0/name")).toThrow(
      'since "/tags/0" is the string "web"',
    );
  });

  it("suggests a close name, and lists only the first of many", () => {
    expect(() => getPointer(feature, "/rules/production/@everyon")).toThrow(
      'names no item "everyon". Did you mean "@everyone"?',
    );
    expect(() => getPointer(feature, "/rules/prodction")).toThrow(
      '"/rules/prodction" does not exist. Did you mean "production"?',
    );
    const many = Array.from({ length: 5000 }, (_, i) => ({ key: `rule/${i}` }));
    expect(() => getPointer(many, "/@none")).toThrow(/"@rule~10", .*"@rule~111", and 4988 more\.$/);
  });

  it("refuses an identity many items share", () => {
    expect(() => getPointer([{ key: "a" }, { key: "a" }], "/@a")).toThrow(
      "which 2 items in the list share",
    );
  });

  it("names an item whose identity starts with @ by writing @ once more", () => {
    const marked = {
      tags: ["@internal", "web"],
      variations: [{ value: "@control" }, { value: "treatment" }],
      rules: [
        { key: "@beta", percentage: 10 },
        { key: "beta", percentage: 20 },
        { key: "-", percentage: 30 },
        { key: "a/b", percentage: 40 },
      ],
    };
    expect(getPointer(marked, "/rules/@@beta/percentage")).toBe(10);
    expect(getPointer(marked, "/rules/@beta/percentage")).toBe(20);
    expect(getPointer(marked, "/rules/@-/percentage")).toBe(30);
    expect(getPointer(marked, "/rules/@a~1b/percentage")).toBe(40);
    expect(getPointer(marked, "/tags/@@internal")).toBe("@internal");
    expect(getPointer(marked, "/variations/@@control/value")).toBe("@control");

    const patched = applyPatch(marked, [
      { op: "replace", path: "/rules/@@beta/percentage", value: 15 },
      { op: "remove", path: "/tags/@@internal" },
    ]) as typeof marked;
    expect(patched.tags).toEqual(["web"]);
    expect(patched.rules.map((rule) => rule.percentage)).toEqual([15, 20, 30, 40]);

    expect(() => getPointer({ rules: [{ key: "@beta" }] }, "/rules/@beta")).toThrow(
      'names no item "beta". To name the item "@beta", write "@@beta".',
    );
    expect(() => getPointer(marked, "/variations/@control")).toThrow(
      'names no variation "control". To name the variation "@control", write "@@control".',
    );
  });

  it("names list items by key in paths it gives, where a key names one item", () => {
    const value = {
      tags: ["web", "web", "ios"],
      variations: [{ value: "control" }, { value: "treatment", weight: 50 }],
      rules: {
        production: [
          { key: "2", conditions: ["blackFriday", { attribute: "country" }] },
          { key: "@beta", percentage: 10 },
          { percentage: 0 },
        ],
      },
    };
    const paths: (string | number)[][] = [
      ["rules", "production", 0, "conditions", 0],
      ["rules", "production", 0, "conditions", 1, "attribute"],
      ["rules", "production", 1, "percentage"],
      ["rules", "production", 2, "percentage"],
      ["variations", 1, "weight"],
      ["tags", 0],
      ["tags", 2],
    ];
    expect(paths.map((path) => keyedPointer(value, path))).toEqual([
      "/rules/production/@2/conditions/@blackFriday",
      "/rules/production/@2/conditions/1/attribute",
      "/rules/production/@@beta/percentage",
      "/rules/production/2/percentage",
      "/variations/@treatment/weight",
      "/tags/0",
      "/tags/@ios",
    ]);
    // every keyed pointer resolves to what its path does
    for (const path of paths) {
      const walked = path.reduce<unknown>(
        (node, part) => (node as Record<string | number, unknown>)[part],
        value,
      );
      expect(getPointer(value, keyedPointer(value, path))).toBe(walked);
    }
    // a path that leaves the value keeps its plain form from there
    expect(keyedPointer(value, ["rules", "staging", 0, "key"])).toBe("/rules/staging/0/key");
    expect(keyedPointer(undefined, ["rules", 0])).toBe("/rules/0");
  });

  it("reads without throwing", () => {
    expect(readPointer(feature, "/tags/@web")).toEqual({ found: true, value: "web" });
    expect(readPointer(feature, "/tags/@android")).toEqual({
      found: false,
      reason: '"/tags/@android" names no item "android". The list has "@web", "@ios".',
    });
    expect(readPointer(feature, "/missing/deep")).toMatchObject({ found: false });
  });
});

describe("JSON Patch", () => {
  // RFC 6902, Appendix A
  it.each([
    [
      "A.1 adds an object member",
      { foo: "bar" },
      [{ op: "add", path: "/baz", value: "qux" }],
      { foo: "bar", baz: "qux" },
    ],
    [
      "A.2 adds an array element",
      { foo: ["bar", "baz"] },
      [{ op: "add", path: "/foo/1", value: "qux" }],
      { foo: ["bar", "qux", "baz"] },
    ],
    [
      "A.3 removes an object member",
      { baz: "qux", foo: "bar" },
      [{ op: "remove", path: "/baz" }],
      { foo: "bar" },
    ],
    [
      "A.4 removes an array element",
      { foo: ["bar", "qux", "baz"] },
      [{ op: "remove", path: "/foo/1" }],
      { foo: ["bar", "baz"] },
    ],
    [
      "A.5 replaces a value",
      { baz: "qux", foo: "bar" },
      [{ op: "replace", path: "/baz", value: "boo" }],
      { baz: "boo", foo: "bar" },
    ],
    [
      "A.6 moves a value",
      { foo: { bar: "baz", waldo: "fred" }, qux: { corge: "grault" } },
      [{ op: "move", from: "/foo/waldo", path: "/qux/thud" }],
      { foo: { bar: "baz" }, qux: { corge: "grault", thud: "fred" } },
    ],
    [
      "A.7 moves an array element",
      { foo: ["all", "grass", "cows", "eat"] },
      [{ op: "move", from: "/foo/1", path: "/foo/3" }],
      { foo: ["all", "cows", "eat", "grass"] },
    ],
    [
      "A.8 tests a value",
      { baz: "qux", foo: ["a", 2, "c"] },
      [
        { op: "test", path: "/baz", value: "qux" },
        { op: "test", path: "/foo/1", value: 2 },
      ],
      { baz: "qux", foo: ["a", 2, "c"] },
    ],
    [
      "A.10 adds a nested member",
      { foo: "bar" },
      [{ op: "add", path: "/child", value: { grandchild: {} } }],
      { foo: "bar", child: { grandchild: {} } },
    ],
    [
      "A.14 escapes",
      { "/": 9, "~1": 10 },
      [{ op: "test", path: "/~01", value: 10 }],
      { "/": 9, "~1": 10 },
    ],
    [
      "A.16 adds to the end",
      { foo: ["bar"] },
      [{ op: "add", path: "/foo/-", value: ["abc", "def"] }],
      { foo: ["bar", ["abc", "def"]] },
    ],
  ] as [string, unknown, never[], unknown][])("%s", (_name, document, patch, expected) => {
    expect(applyPatch(document, patch)).toEqual(expected);
  });

  it("A.9 fails a test that does not hold, as patch_test_failed", () => {
    try {
      applyPatch({ baz: "qux" }, [{ op: "test", path: "/baz", value: "bar" }]);
      throw new Error("expected a failure");
    } catch (error) {
      expect(error).toBeInstanceOf(PatchError);
      expect((error as PatchError).code).toBe("patch_test_failed");
      expect((error as PatchError).message).toBe('"/baz" is "qux", not "bar".');
      expect((error as PatchError).found).toEqual({ actual: "qux" });
    }
  });

  it("A.12 fails to add to a missing parent, naming the operation", () => {
    try {
      applyPatch({ foo: "bar" }, [
        { op: "replace", path: "/foo", value: 1 },
        { op: "add", path: "/baz/bat", value: "qux" },
      ]);
      throw new Error("expected a failure");
    } catch (error) {
      expect((error as PatchError).operation).toBe(1);
      expect((error as PatchError).path).toBe("/baz");
      expect((error as PatchError).code).toBe("patch_failed");
    }
  });

  it("names the pointer that failed, and shows no more of a value than is read", () => {
    const failure = (operation: PatchOperation) => {
      try {
        applyPatch({ rules: { production: [] }, notes: "x".repeat(5000) }, [operation]);
      } catch (error) {
        return error as PatchError;
      }
      throw new Error("expected a failure");
    };
    expect(
      failure({ op: "move", from: "/rules/staging/0", path: "/rules/production/-" }).path,
    ).toBe("/rules/staging");
    const { message, code } = failure({ op: "test", path: "/notes", value: "y" });
    expect(code).toBe("patch_test_failed");
    expect(message).toMatch(/^"\/notes" is "x{199}…, not "y"\.$/);
  });

  it("refuses copies of copies that would fill the memory", () => {
    const patch = Array.from({ length: 60 }, (_, i): PatchOperation => {
      return { op: "copy", from: "", path: `/copy${i}` };
    });
    expect(() => applyPatch({ description: "Checkout" }, patch)).toThrow("copies too much to hold");
  });

  it("compares objects whatever the order of their keys, as the RFC says", () => {
    expect(jsonEqual({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true);
    expect(jsonEqual([1, 2], [2, 1])).toBe(false);
    expect(jsonEqual({ a: 1 }, { a: 1, b: undefined })).toBe(false);
  });

  const rules = {
    rules: {
      production: [
        { key: "beta", percentage: 100 },
        { key: "nl", percentage: 50 },
        { key: "everyone", percentage: 10 },
      ],
    },
  };

  it("changes rules by key, wherever they are", () => {
    expect(
      applyPatch(rules, [
        { op: "replace", path: "/rules/production/@everyone/percentage", value: 20 },
      ]),
    ).toEqual({
      rules: {
        production: [
          { key: "beta", percentage: 100 },
          { key: "nl", percentage: 50 },
          { key: "everyone", percentage: 20 },
        ],
      },
    });
  });

  it("moves an item to just before another, by key", () => {
    const moved = applyPatch(rules, [
      { op: "move", from: "/rules/production/@beta", path: "/rules/production/@everyone" },
    ]);
    expect((moved as typeof rules).rules.production.map((rule) => rule.key)).toEqual([
      "nl",
      "beta",
      "everyone",
    ]);
  });

  it("adds before a keyed item, and removes by identity", () => {
    const patched = applyPatch({ tags: ["web", "ios"], ...rules }, [
      { op: "add", path: "/rules/production/@nl", value: { key: "de", percentage: 5 } },
      { op: "remove", path: "/tags/@web" },
    ]) as typeof rules & { tags: string[] };
    expect(patched.rules.production.map((rule) => rule.key)).toEqual([
      "beta",
      "de",
      "nl",
      "everyone",
    ]);
    expect(patched.tags).toEqual(["ios"]);
  });

  it("never changes its input, and copies values it adds", () => {
    const value = { list: [{ key: "a" }] };
    const added = { key: "b" };
    const patched = applyPatch(value, [
      { op: "add", path: "/list/-", value: added },
      { op: "copy", from: "/list/@a", path: "/list/-" },
    ]) as typeof value;
    added.key = "changed";
    expect(value).toEqual({ list: [{ key: "a" }] });
    expect(patched.list).toEqual([{ key: "a" }, { key: "b" }, { key: "a" }]);
    expect(patched.list[2]).not.toBe(patched.list[0]);
  });

  it("keeps the place of what only goes by another name", () => {
    const prices = { nl: { price: 3 }, de: { price: 4 }, us: { price: 9 } };
    const renamed = applyPatch({ prices }, [
      { op: "move", from: "/prices/nl", path: "/prices/netherlands" },
      { op: "move", from: "/prices/de", path: "/prices/us" },
    ]) as { prices: object };

    expect(Object.entries(renamed.prices)).toEqual([
      ["netherlands", { price: 3 }],
      // What had the name makes way for it, as anything that is added does
      ["us", { price: 4 }],
    ]);
    expect(Object.keys(prices)).toEqual(["nl", "de", "us"]);
  });

  it("refuses to move a value into itself, or to remove the whole definition", () => {
    expect(() => applyPatch({ a: { b: 1 } }, [{ op: "move", from: "/a", path: "/a/b/c" }])).toThrow(
      "cannot move into itself",
    );
    expect(() => applyPatch({ a: 1 }, [{ op: "remove", path: "" }])).toThrow('Use "delete".');
    // however either pointer names an item
    const list = { l: [{ key: "a", o: {} }, { key: "b" }] };
    for (const [from, path] of [
      ["/l/@a", "/l/0/o/in"],
      ["/l/0", "/l/@a/o/in"],
    ]) {
      expect(() => applyPatch(list, [{ op: "move", from, path }])).toThrow(
        `"${from}" cannot move into itself, at "${path}".`,
      );
    }
  });

  it("moves a value to where it is only when there is one", () => {
    const list = { l: [{ key: "a" }, { key: "b" }] };
    expect(applyPatch(list, [{ op: "move", from: "/l/@b", path: "/l/1" }])).toEqual(list);
    expect(applyPatch(list, [{ op: "move", from: "", path: "" }])).toEqual(list);
    expect(() => applyPatch(list, [{ op: "move", from: "/n/x", path: "/n/x" }])).toThrow(
      '"/n" does not exist.',
    );
  });

  it("moves a part of the definition to where all of it was", () => {
    const next = { description: "Next", "": { type: "string" } };
    const move = (from: string, path: string) =>
      applyPatch({ next, a: 1 }, [{ op: "move", from, path }]);
    expect(move("/next", "")).toEqual(next);
    // which is not the property without a name
    expect(move("/next", "/")).toEqual({ "": next, a: 1 });
    expect(applyPatch(next, [{ op: "move", from: "/", path: "" }])).toEqual({ type: "string" });
    expect(() => move("", "/a")).toThrow("cannot move into itself");
  });

  it("replaces the root, and fails to replace what is not there", () => {
    expect(applyPatch({ a: 1 }, [{ op: "replace", path: "", value: { b: 2 } }])).toEqual({ b: 2 });
    expect(() => applyPatch({ a: 1 }, [{ op: "replace", path: "/b", value: 2 }])).toThrow(
      '"/b" does not exist. The root has "a".',
    );
  });
});
