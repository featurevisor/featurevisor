import { findExponentialBacktracking, getBacktrackingError } from "./regexSafety";

describe("findExponentialBacktracking", () => {
  test.each([
    ["^(a+)+$", "(a+)+"],
    ["^(a*)*$", "(a*)*"],
    ["(\\w+\\s?)+$", "(\\w+\\s?)+"],
    ["^((ab)+)+$", "((ab)+)+"],
    ["^(a|aa)+$", "(a|aa)+"],
    ["^(\\w|\\d)*x", "(\\w|\\d)*"],
    ["^([\\w.-]+)+@example\\.com$", "([\\w.-]+)+"],
    ["^(.*)*x", "(.*)*"],
    ["^(\\d+-?){10,}$", "(\\d+-?){10,}"],
    ["^x((a+)+)y", "(a+)+"],
  ])("reports %s", (pattern, group) => {
    expect(findExponentialBacktracking(pattern)).toBe(group);
  });

  test.each([
    "^[\\w.+-]+@[\\w-]+(\\.[\\w-]+)+$",
    "Chrome\\/(\\d+\\.)+\\d+",
    "^([a-z0-9-]+\\.)+[a-z]{2,}$",
    "^(ab+)+$",
    "^(a|b)+$",
    "^(a|ab)+$",
    "^(a+){2}$",
    "^[a-z]+$",
    ".*",
    "^\\d{3}-\\d{4}$",
    "^(foo|bar)$",
    "[(]+",
    "\\(a+\\)+",
    "^[^/]+/(?<!x)",
  ])("accepts %s", (pattern) => {
    expect(findExponentialBacktracking(pattern)).toBeUndefined();
  });

  test("reported patterns really backtrack and accepted ones do not", () => {
    const time = (pattern: string, input: string) => {
      const start = process.hrtime.bigint();
      new RegExp(pattern).test(input);
      return Number(process.hrtime.bigint() - start) / 1e6;
    };
    expect(time("^(a+)+$", "a".repeat(22) + "!")).toBeGreaterThan(5);
    expect(time("^(ab+)+$", "ab".repeat(5000) + "!")).toBeLessThan(500);
    expect(time("^([a-z0-9-]+\\.)+[a-z]{2,}$", "a".repeat(5000) + "!")).toBeLessThan(500);
  });

  test("answers as before without strict mode, for patterns strict mode reports", () => {
    for (const pattern of ["^(a{1,3})+$", "^(a|b|ab)*c$", "^(a|ab)+$", "^(\\d{1,4}-?)+$"])
      expect(findExponentialBacktracking(pattern)).toBeUndefined();
  });
});

describe("findExponentialBacktracking in strict mode", () => {
  const strict = (pattern: string) => findExponentialBacktracking(pattern, { strict: true });

  test.each([
    // Runs of one set of characters in more than one length, however small the bound.
    ["^(a{1,3})+$", "(a{1,3})+"],
    ["^(\\d{1,4}-?)+$", "(\\d{1,4}-?)+"],
    ["^(a{2}a?)+$", "(a{2}a?)+"],
    ["^((ab){1,2})+$", "((ab){1,2})+"],
    ["^(a?){25}a{25}$", "(a?){25}"],
    ["^(([a-z])+.)+[A-Z]([a-z])+$", "(([a-z])+.)+"],
    // One alternative matching the start of another.
    ["^(a|b|ab)*c$", "(a|b|ab)*"],
    ["^(a|ab)+$", "(a|ab)+"],
    ["^(x|xy|xyz)+$", "(x|xy|xyz)+"],
    ["^((a|ab))+$", "((a|ab))+"],
  ])("reports %s", (pattern, group) => {
    expect(strict(pattern)).toBe(group);
  });

  test("reports every pattern the default rules report", () => {
    for (const pattern of [
      "^(a+)+$",
      "^(a*)*$",
      "(\\w+\\s?)+$",
      "^((ab)+)+$",
      "^(a|aa)+$",
      "^(\\w|\\d)*x",
      "^([\\w.-]+)+@example\\.com$",
      "^(.*)*x",
      "^(\\d+-?){10,}$",
      "^x((a+)+)y",
    ])
      expect(strict(pattern)).toBe(findExponentialBacktracking(pattern));
  });

  test.each([
    "^[a-z0-9._%+-]+@[a-z0-9.-]+\\.[a-z]{2,}$",
    "^([a-z]+\\.)*[a-z]+$",
    "^\\d{4}-\\d{2}-\\d{2}$",
    // Noncapturing groups are outside the portable subset, which reports this one first.
    "^(?:[A-Z]{2})?[0-9]{5}$",
    "^([A-Z]{2})?[0-9]{5}$",
    // A fixed count splits a run one way only.
    "^([0-9a-f]{2})+$",
    "^(ab?)+$",
    "^(a|b)+$",
    "^(ab|ac)+$",
    "^(foo|bar)+$",
    "^[\\w.+-]+@[\\w-]+(\\.[\\w-]+)+$",
    "^([a-z0-9-]+\\.)+[a-z]{2,}$",
    "^[a-z]+(-[a-z]+)*$",
    "^(a+){2}$",
  ])("accepts %s", (pattern) => {
    expect(strict(pattern)).toBeUndefined();
  });

  test("reported patterns really backtrack and accepted ones do not", () => {
    const time = (pattern: string, input: string) => {
      const start = process.hrtime.bigint();
      new RegExp(pattern, "u").test(input);
      return Number(process.hrtime.bigint() - start) / 1e6;
    };
    expect(time("^(a{1,3})+$", "a".repeat(28) + "!")).toBeGreaterThan(5);
    expect(time("^(a|b|ab)*c$", "ab".repeat(20))).toBeGreaterThan(5);
    expect(time("^([0-9a-f]{2})+$", "ab".repeat(5000) + "!")).toBeLessThan(500);
  });

  test("words each rule's error", () => {
    expect(getBacktrackingError("^(a|b|ab)*c$", { strict: true })).toBe(
      'repeats the group "(a|b|ab)*", where one alternative can match the start of another, so its repetitions can split the same text in more than one way. Most SDKs can then take exponential time on short inputs. Give each alternative a different first character',
    );
    expect(getBacktrackingError("^(a{1,3})+$", { strict: true })).toBe(
      'repeats the group "(a{1,3})+", whose repetitions can split the same text in many ways. Most SDKs then take exponential time on short inputs. Make each repetition start or end with a distinct character',
    );
    expect(getBacktrackingError("^(a{1,3})+$")).toBeNull();
  });
});
