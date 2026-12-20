import type { Condition, Conditions } from "@featurevisor/types";

import { compile } from "./compile";
import { formatExpression, treeToExpression } from "./format";
import { print, sameBuilt } from "./print";

const tree = (source: string, root = true) => compile(source, { root }).conditions;

describe("formatExpression", () => {
  it("writes operators, values and lists one way", () => {
    expect(formatExpression("country=='nl'   and  plan in ['a','b']")).toBe(
      "country == 'nl'\nand plan in ['a', 'b']",
    );
    expect(formatExpression("seats >= 1e1")).toBe("seats >= 10");
  });

  it("puts each condition on its own line, however short", () => {
    expect(formatExpression("a and b")).toBe("a\nand b");
    expect(
      formatExpression("audiences.workspaceAdmins and permissions includesAny ['write', 'admin']"),
    ).toBe("audiences.workspaceAdmins\nand permissions includesAny ['write', 'admin']");
  });

  it("writes input(...) as it writes other reads, where the caller allows it", () => {
    expect(
      formatExpression(
        "input('password')==input('confirmPassword')  and input('tag') in ['a','b']",
        {
          input: true,
        },
      ),
    ).toBe("input('password') == input('confirmPassword')\nand input('tag') in ['a', 'b']");
    expect(formatExpression("input('a') == input('b')")).toBeUndefined();
  });

  it("keeps a single condition on one line", () => {
    expect(formatExpression("roles   notEmpty")).toBe("roles notEmpty");
    expect(formatExpression("not  plan in ['free']")).toBe("not plan in ['free']");
    expect(formatExpression("(netherlands)")).toBe("netherlands");
  });

  it("keeps parentheses written after not, which read the same tree", () => {
    const kept = (source: string, formatted: string, options = {}) => {
      expect(formatExpression(source, options)).toBe(formatted);
      expect(compile(formatted, options).conditions).toEqual(compile(source, options).conditions);
    };
    kept("not (plan in ['free'])", "not (plan in ['free'])");
    kept("not ( ( netherlands ) )", "not (netherlands)");
    kept("not (not (country=='nl'))", "not (not (country == 'nl'))");
    kept("not (country == 'nl') and plan == 'paid'", "not (country == 'nl')\nand plan == 'paid'");
    kept("not (input('expiresAt') after today)", "not (input('expiresAt') after today)", {
      input: true,
    });
    kept("not (input('end') after input('start'))", "not (input('end') after input('start'))", {
      input: true,
    });
    // without them, not still applies to the whole condition after it
    expect(compile("not input('end') after input('start')", { input: true }).conditions).toEqual(
      compile("not (input('end') after input('start'))", { input: true }).conditions,
    );
  });

  it("keeps a list of up to three items on its condition's line while the line fits", () => {
    expect(formatExpression("country in ['nl', 'de', 'fr']")).toBe("country in ['nl', 'de', 'fr']");
    expect(formatExpression("plan == 'pro' and country in [ 'nl','de' ]")).toBe(
      "plan == 'pro'\nand country in ['nl', 'de']",
    );
    // a list written over lines without comments goes back on its condition's line
    expect(formatExpression("country in [\n  'nl',\n  'de'\n]")).toBe("country in ['nl', 'de']");
    expect(formatExpression("age in [13, 14, 15]")).toBe("age in [13, 14, 15]");
  });

  it("writes a list of four or more items one item a line, however short", () => {
    expect(formatExpression("country in ['nl', 'de', 'fr', 'be'] and plan == 'pro'")).toBe(
      ["country in [", "  'nl',", "  'de',", "  'fr',", "  'be'", "]", "and plan == 'pro'"].join(
        "\n",
      ),
    );
    expect(formatExpression("not age in [1, 2, 3, 4, 5]")).toBe(
      ["not age in [", "  1,", "  2,", "  3,", "  4,", "  5", "]"].join("\n"),
    );
    expect(formatExpression("not (age in [1, 2, 3, 4, 5])")).toBe(
      ["not (age in [", "  1,", "  2,", "  3,", "  4,", "  5", "])"].join("\n"),
    );
  });

  it("writes a list one item a line once its condition's line passes 80 characters", () => {
    const item = (length: number) => `'${"x".repeat(length - 2)}'`;
    // `browser in [` and `]` take 13 characters, and two separators 4 more
    const fits = `browser in [${item(21)}, ${item(21)}, ${item(21)}]`;
    expect(fits).toHaveLength(80);
    expect(formatExpression(fits)).toBe(fits);
    const long = `browser in [${item(21)}, ${item(21)}, ${item(22)}]`;
    expect(formatExpression(long)).toBe(
      ["browser in [", `  ${item(21)},`, `  ${item(21)},`, `  ${item(22)}`, "]"].join("\n"),
    );
    // the indent and the `and` before a condition count towards its line
    expect(formatExpression(`a or (b and ${fits})`)).toBe(
      [
        "a",
        "or (",
        "  b",
        "  and browser in [",
        ...[21, 21, 21].map((length, index) => `    ${item(length)}${index < 2 ? "," : ""}`),
        "  ]",
        ")",
      ].join("\n"),
    );
  });

  it("keeps comments above list items and beside them, writing such a list one item a line", () => {
    const source = [
      "country in [ # where we sell",
      "  # Benelux",
      "  'nl',   # the Netherlands",
      "  'be',",
      "",
      "",
      "  # DACH",
      "  'de' # Germany",
      "  # more to come",
      "] and plan == 'pro'",
    ].join("\n");
    expect(formatExpression(source)).toBe(
      [
        "country in [ # where we sell",
        "  # Benelux",
        "  'nl', # the Netherlands",
        "  'be',",
        "",
        "  # DACH",
        "  'de' # Germany",
        "  # more to come",
        "]",
        "and plan == 'pro'",
      ].join("\n"),
    );
    // a short list with a comment beside an item cannot go back on one line
    expect(formatExpression("plan in [\n'pro', # paying\n'team']")).toBe(
      ["plan in [", "  'pro', # paying", "  'team'", "]"].join("\n"),
    );
    expect(formatExpression("plan in [\n# inside one condition\n'a']")).toBe(
      ["plan in [", "  # inside one condition", "  'a'", "]"].join("\n"),
    );
  });

  it("puts a comment after a comma beside the item before it, and leaves two as written", () => {
    expect(formatExpression("plan in [\n'pro'\n, # after a comma alone\n'team']")).toBe(
      ["plan in [", "  'pro', # after a comma alone", "  'team'", "]"].join("\n"),
    );
    // two comments ending lines between the same two items would share one line
    expect(formatExpression("plan in [\n'pro' # one\n, # two\n'team']")).toBeUndefined();
  });

  it("puts a group's conditions between its parentheses, indented a level", () => {
    expect(
      formatExpression(
        "roles includes 'owner' or (roles includesAny ['billing', 'editor'] and roles notIncludes 'viewer')",
      ),
    ).toBe(
      [
        "roles includes 'owner'",
        "or (",
        "  roles includesAny ['billing', 'editor']",
        "  and roles notIncludes 'viewer'",
        ")",
      ].join("\n"),
    );
    expect(formatExpression("not (a and b)", { indent: 4 })).toBe("not (\n    a\n    and b\n)");
    expect(formatExpression("a and (b or not (c and d))")).toBe(
      ["a", "and (", "  b", "  or not (", "    c", "    and d", "  )", ")"].join("\n"),
    );
  });

  it("puts parentheses where and and or mix, and drops ones that change nothing", () => {
    expect(formatExpression("a and b or c")).toBe("(\n  a\n  and b\n)\nor c");
    expect(formatExpression("(version == 5.5 or version == '5.5')")).toBe(
      "version == 5.5\nor version == '5.5'",
    );
  });

  it("keeps comments above the condition below them, with the blank lines before them", () => {
    const source = [
      "# Everyone with a company address",
      "email   endsWith '@featurevisor.com'",
      "",
      "",
      "  # QA inboxes",
      "or email matches /^qa\\+[a-z]+@example\\.com$/i",
      "",
    ].join("\n");
    expect(formatExpression(source)).toBe(
      [
        "# Everyone with a company address",
        "email endsWith '@featurevisor.com'",
        "",
        "# QA inboxes",
        "or email matches /^qa\\+[a-z]+@example\\.com$/i",
      ].join("\n"),
    );
    expect(formatExpression("# only one\nnetherlands")).toBe("# only one\nnetherlands");
    expect(formatExpression("a and\n# between the word and the condition\nb")).toBe(
      "a\n# between the word and the condition\nand b",
    );
    expect(formatExpression("a or (\n# inside a group\nb and c)")).toBe(
      "a\nor (\n  # inside a group\n  b\n  and c\n)",
    );
  });

  it("leaves an expression as written when a comment is not above a condition", () => {
    expect(formatExpression("a and (b and c\n# after a group's last condition\n)")).toBeUndefined();
    expect(formatExpression("a and b\n# after the last condition")).toBeUndefined();
    expect(formatExpression("plan\n# between a condition's parts\nin ['a']")).toBeUndefined();
    expect(formatExpression("not\n# between not and its group\n(a and b)")).toBeUndefined();
  });

  it("leaves an expression with an error as written", () => {
    expect(formatExpression("plan = 'paid'")).toBeUndefined();
    expect(formatExpression("")).toBeUndefined();
  });

  it("formats an item of a list or a group, where `a and b` is a group", () => {
    const formatted = formatExpression("a  and   b", { root: false });
    expect(formatted).toBe("a\nand b");
    expect(tree(formatted!, false)).toEqual({ and: ["a", "b"] });
  });

  it("reads the project's namespace character", () => {
    expect(formatExpression("countries:nl   and x == 1", { namespaceCharacter: ":" })).toBe(
      "countries:nl\nand x == 1",
    );
  });
});

/** A small deterministic generator, so failures reproduce. */
function random(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

/** Whether a formatted line holds at most one condition */
function oneCondition(line: string): boolean {
  const text = line.trim().replace(/^(?:(?:and|or|not) )+/, "");
  return text.startsWith("#") || !/ (?:and|or) /.test(text);
}

describe("formatExpression on generated expressions", () => {
  it("never changes the tree, keeps every comment, and a second pass changes nothing", () => {
    const next = random(7);
    const pick = <T>(values: T[]) => values[Math.floor(next() * values.length)];
    const leafOf = (): Condition =>
      pick<() => Condition>([
        () => pick(["netherlands", "countries/nl", "a.b"]),
        () =>
          ({
            attribute: "country",
            operator: pick(["equals", "notEquals"]),
            value: pick(["nl", 1, true, null]),
          }) as Condition,
        () => ({ attribute: "plan", operator: "notIn", value: ["a", "b'c"] }) as Condition,
        () =>
          ({
            attribute: "email",
            operator: "matches",
            value: "^[a-z]+$",
            regexFlags: "i",
          }) as Condition,
        () => ({ attribute: "v", operator: "semverLessThan", value: "2.0.0" }) as Condition,
        () => ({ attribute: "x", operator: "exists" }) as Condition,
        () =>
          ({ feature: "f", ...pick([{}, { enabled: false }, { variation: "v" }]) }) as Condition,
        () => ({ variable: "g", path: ["a", 0], operator: "notEquals", value: "x" }) as Condition,
      ])();
    const groupOf = (depth: number): Condition => {
      if (depth > 2 || next() < 0.45) return leafOf();
      const children = Array.from({ length: 1 + Math.floor(next() * 3) }, () => groupOf(depth + 1));
      return { [pick(["and", "or", "not"])]: children } as unknown as Condition;
    };

    let checked = 0;
    for (let run = 0; run < 300; run++) {
      const value = Array.from({ length: 1 + Math.floor(next() * 4) }, () => groupOf(0));
      const operands = value.map((item) => print([item] as Conditions, { width: Infinity }));
      if (operands.some((text) => text === undefined)) continue;
      // each operand as an item of the top level chain, in parentheses when it is a group
      const items = value.map((item, index) =>
        typeof item === "object" && ("and" in item || "or" in item)
          ? `(${operands[index]})`
          : operands[index]!,
      );
      const withComments = next() < 0.5;
      const source = items
        .map((text, index) => {
          const comment = withComments ? `  # note ${index}\n` : "";
          const lead = index === 0 ? "" : pick(["and ", "\n  and   ", "\nand\n"]);
          return `${index > 0 && withComments ? "\n" : ""}${comment}${lead}${text}`;
        })
        .join(pick([" ", "\n"]));
      const expected = tree(source);
      if (expected === undefined) continue;

      const formatted = formatExpression(source);
      expect(formatted).toBeDefined();
      expect(sameBuilt(tree(formatted!), expected)).toBe(true);
      expect(formatExpression(formatted!)).toBe(formatted);
      expect(formatted!.split("\n").every(oneCondition)).toBe(true);
      if (withComments) {
        items.forEach((_, index) => expect(formatted).toContain(`# note ${index}`));
      }
      checked++;
    }
    expect(checked).toBeGreaterThan(250);
  });

  it("lays lists out by their size, width and comments, keeping every comment", () => {
    const next = random(11);
    const pick = <T>(values: T[]) => values[Math.floor(next() * values.length)];
    const values = ["'nl'", "'de'", "'a-somewhat-longer-value'", "1", "2.5", "true", "null"];
    let broken = 0;
    for (let run = 0; run < 400; run++) {
      const count = Math.floor(next() * 7);
      const items = Array.from({ length: count }, () => pick(values));
      let comments = 0;
      const note = () => `# note ${comments++}`;
      // the author's layout: spacing, line breaks, comments above and beside items
      let list = "[";
      if (next() < 0.2) list += ` ${note()}`;
      items.forEach((item, index) => {
        const lineBreak = next() < 0.5 || list.includes("#");
        if (lineBreak) list += "\n" + (next() < 0.1 ? "\n" : "");
        if (lineBreak && next() < 0.3) list += `  ${note()}\n`;
        list += `${pick(["", " ", "  "])}${item}${index < count - 1 ? "," : ""}`;
        if (next() < 0.25) list += ` ${note()}`;
      });
      if (list.includes("#") || next() < 0.3) list += "\n";
      if (list.endsWith("\n") && next() < 0.2) list += `${note()}\n`;
      list += "]";
      const prefix = pick(["", "plan == 'pro' and ", "a or (b and "]);
      const source = `${prefix}country ${pick(["in", "notIn"])} ${list}${prefix.endsWith("(") ? ")" : ""}`;
      const expected = tree(source);
      if (expected === undefined) continue;

      const formatted = formatExpression(source);
      expect(formatted).toBeDefined();
      expect(sameBuilt(tree(formatted!), expected)).toBe(true);
      expect(formatExpression(formatted!)).toBe(formatted);
      for (let index = 0; index < comments; index++) {
        expect(formatted).toContain(`# note ${index}`);
      }
      const line = formatted!.split("\n").find((text) => text.includes("country"))!;
      const oneLine = line.trimEnd().endsWith("]");
      if (comments > 0 || count > 3) expect(oneLine).toBe(count === 0 && comments === 0);
      else if (count > 0) expect(oneLine).toBe(line.length <= 80);
      if (!oneLine) broken++;
    }
    expect(broken).toBeGreaterThan(100);
  });
});

describe("treeToExpression", () => {
  const coupon = { attribute: "couponCode", operator: "matches", value: "^test-", regexFlags: "i" };

  it("writes a tree as one expression, its comments above the conditions they sit beside", () => {
    const tree = { or: ["riskScore >= 0.75", "riskScore isNull and cartTotal >= 500", coupon] };
    expect(
      treeToExpression(tree as Conditions, {
        comments: [
          { path: ["or", 1], text: " Scoring failed" },
          { path: ["or", 2], text: " Test coupons\n in any letter case" },
        ],
      }),
    ).toBe(
      [
        "riskScore >= 0.75",
        "",
        "# Scoring failed",
        "or (",
        "  riskScore isNull",
        "  and cartTotal >= 500",
        ")",
        "",
        "# Test coupons",
        "# in any letter case",
        "or couponCode matches /^test-/i",
      ].join("\n"),
    );
  });

  it("writes not groups, lists and items", () => {
    expect(treeToExpression(["a", { not: ["b"] }])).toBe("a\nand not b");
    expect(treeToExpression(["a", { not: ["b", "c"] }])).toBe("a\nand not (\n  b\n  and c\n)");
    expect(treeToExpression({ and: ["a", "b"] }, { root: false })).toBe("a\nand b");
    expect(treeToExpression(coupon as Conditions, { root: false })).toBe(
      "couponCode matches /^test-/i",
    );
    expect(treeToExpression(["a"], { comments: [{ path: [], text: " all" }] })).toBeUndefined();
    expect(treeToExpression(["a", "b"], { comments: [{ path: [], text: " all" }] })).toBe(
      "# all\na\nand b",
    );
  });

  it("keeps a tree that would build differently or has no expression form", () => {
    // a list of one is a list in a datafile, and an `and` group as a whole value is not a list
    expect(treeToExpression(["a"])).toBeUndefined();
    expect(treeToExpression({ and: ["a", "b"] })).toBeUndefined();
    // a disabled feature's variation, and a leaf in another key order than the one built
    expect(
      treeToExpression(["a", { feature: "pricing", enabled: false, variation: "control" }]),
    ).toBeUndefined();
    expect(
      treeToExpression([
        { operator: "equals", attribute: "country", value: "nl" },
        "a",
      ] as Conditions),
    ).toBeUndefined();
    expect(treeToExpression(["a", "plan = 'x'"])).toBeUndefined();
  });

  it("writes reads on the value side, and keeps ones that would build differently", () => {
    const threshold = {
      attribute: "cartTotal",
      operator: "greaterThanOrEquals",
      valueFrom: { variable: "plans", path: ["pro", "threshold"] },
    };
    expect(treeToExpression(["a", threshold] as Conditions)).toBe(
      "a\nand cartTotal >= variable('plans').pro.threshold",
    );
    // A dotted path builds as the same list, so it is written the same way.
    expect(
      treeToExpression([
        "a",
        { ...threshold, valueFrom: { variable: "plans", path: "pro.threshold" } },
      ] as Conditions),
    ).toBe("a\nand cartTotal >= variable('plans').pro.threshold");
    // A feature's variable written with `variable` first builds in another key order.
    expect(
      treeToExpression([
        "a",
        { ...threshold, valueFrom: { variable: "threshold", feature: "freeShipping" } },
      ] as Conditions),
    ).toBeUndefined();
  });

  it("keeps a tree whose comments have no condition to sit above", () => {
    expect(treeToExpression(["a", "b"], { comments: [{ path: [5], text: " x" }] })).toBeUndefined();
    expect(
      treeToExpression(["a", { not: ["b"] }], { comments: [{ path: [1, "not", 0], text: " x" }] }),
    ).toBeUndefined();
  });

  it("never writes an expression that builds a different tree", () => {
    const next = random(11);
    const pick = <T>(values: T[]) => values[Math.floor(next() * values.length)];
    const leafOf = (): Condition =>
      pick<() => Condition>([
        () => pick(["netherlands", "countries/nl"]),
        () =>
          ({ attribute: "country", operator: "equals", value: pick(["nl", 1, null]) }) as Condition,
        () => ({ attribute: "x", operator: "exists" }) as Condition,
        () =>
          ({ feature: "f", ...pick([{}, { enabled: false }, { variation: "v" }]) }) as Condition,
        () => ({ feature: "f", enabled: false, variation: "v" }) as Condition,
        () => ({ operator: "equals", attribute: "country", value: "nl" }) as Condition,
        () => pick(["plan == 'pro' and seats > 5", "not (a or b)"]),
      ])();
    const groupOf = (depth: number): Condition => {
      if (depth > 2 || next() < 0.45) return leafOf();
      const children = Array.from({ length: 1 + Math.floor(next() * 3) }, () => groupOf(depth + 1));
      return { [pick(["and", "or", "not"])]: children } as unknown as Condition;
    };
    let converted = 0;
    for (let run = 0; run < 300; run++) {
      const value = (
        next() < 0.3
          ? groupOf(0)
          : Array.from({ length: 1 + Math.floor(next() * 3) }, () => groupOf(0))
      ) as Conditions;
      const text = treeToExpression(value);
      if (text === undefined) continue;
      const expanded = compile(text, { root: true }).conditions;
      // read as a project does: a whole value as a list, and items and children as groups
      const authored =
        typeof value === "string"
          ? compile(value, { root: true }).conditions
          : JSON.parse(
              JSON.stringify(value, (_key, item) =>
                typeof item === "string" && / /.test(item)
                  ? compile(item, { root: false }).conditions
                  : item,
              ),
            );
      expect(sameBuilt(expanded, authored)).toBe(true);
      converted++;
    }
    expect(converted).toBeGreaterThan(50);
  });
});
