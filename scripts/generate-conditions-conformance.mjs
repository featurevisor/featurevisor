import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import { allConditionsAreMatched } from "../packages/sdk/node-esm/index.js";

// conditions-today.json pins how every operator answers a literal comparison
// today, with the attribute present, missing, null and of another type. Its
// answers must never change: comparisons with a literal `value` keep this
// behaviour in every SDK, whatever is added beside them.

const clone = (value) => JSON.parse(JSON.stringify(value));

// Each operator with a literal and the contexts that exercise it. `match` and
// `miss` hold a value of the right type that should and should not match, and
// `other` one of another type. Missing and null are added to every operator.
const operators = [
  { operator: "equals", value: "nl", match: "nl", miss: "de", other: 1 },
  { operator: "notEquals", value: "nl", match: "de", miss: "nl", other: 1 },
  { operator: "exists", match: "nl", miss: undefined, other: 0 },
  { operator: "notExists", match: undefined, miss: "nl", other: 0 },
  { operator: "isNull", match: null, miss: "nl", other: 0 },
  { operator: "notNull", match: "nl", miss: null, other: 0 },
  { operator: "empty", match: "", miss: "nl", other: 0, more: [[], [1], {}, { a: 1 }] },
  { operator: "notEmpty", match: "nl", miss: "", other: 0, more: [[], [1], {}, { a: 1 }] },
  { operator: "greaterThan", value: 10, match: 11, miss: 10, other: "11" },
  { operator: "greaterThanOrEquals", value: 10, match: 10, miss: 9, other: "10" },
  { operator: "lessThan", value: 10, match: 9, miss: 10, other: "9" },
  { operator: "lessThanOrEquals", value: 10, match: 10, miss: 11, other: "10" },
  { operator: "contains", value: "ab", match: "xaby", miss: "xy", other: 5 },
  { operator: "notContains", value: "ab", match: "xy", miss: "xaby", other: 5 },
  { operator: "startsWith", value: "ab", match: "abc", miss: "cab", other: 5 },
  { operator: "endsWith", value: "ab", match: "cab", miss: "abc", other: 5 },
  { operator: "semverEquals", value: "2.0.0", match: "2.0.0", miss: "2.1.0", other: 2 },
  { operator: "semverNotEquals", value: "2.0.0", match: "2.1.0", miss: "2.0.0", other: 2 },
  { operator: "semverGreaterThan", value: "2.0.0", match: "2.1.0", miss: "2.0.0", other: 3 },
  {
    operator: "semverGreaterThanOrEquals",
    value: "2.0.0",
    match: "2.0.0",
    miss: "1.9.0",
    other: 3,
  },
  { operator: "semverLessThan", value: "2.0.0", match: "1.9.0", miss: "2.0.0", other: 1 },
  { operator: "semverLessThanOrEquals", value: "2.0.0", match: "2.0.0", miss: "2.1.0", other: 1 },
  {
    operator: "before",
    value: "2026-01-01T00:00:00Z",
    match: "2025-12-31T00:00:00Z",
    miss: "2026-01-02T00:00:00Z",
    other: 0,
    more: ["2025-12-31"],
  },
  {
    operator: "after",
    value: "2026-01-01T00:00:00Z",
    match: "2026-01-02T00:00:00Z",
    miss: "2025-12-31T00:00:00Z",
    other: 0,
    more: ["2026-01-02"],
  },
  { operator: "includes", value: "x", match: ["x", "y"], miss: ["y"], other: "x" },
  { operator: "notIncludes", value: "x", match: ["y"], miss: ["x", "y"], other: "x" },
  { operator: "includesAny", value: ["x", "z"], match: ["x"], miss: ["y"], other: "x", more: [[]] },
  {
    operator: "notIncludesAny",
    value: ["x", "z"],
    match: ["y"],
    miss: ["x"],
    other: "x",
    more: [[]],
  },
  { operator: "matches", value: "^a", match: "abc", miss: "bca", other: 5 },
  { operator: "notMatches", value: "^a", match: "bca", miss: "abc", other: 5 },
  { operator: "in", value: ["nl", "de"], match: "nl", miss: "fr", other: true },
  { operator: "notIn", value: ["nl", "de"], match: "fr", miss: "nl", other: true },
];

const describe = (value) => (value === undefined ? "missing" : JSON.stringify(value));

const cases = [];
for (const entry of operators) {
  const condition = { attribute: "subject", operator: entry.operator };
  if ("value" in entry) condition.value = entry.value;
  const contexts = [
    ["matching", entry.match],
    ["not matching", entry.miss],
    ["of another type", entry.other],
    ["missing", undefined],
    ["null", null],
    ...(entry.more || []).map((value) => [`also ${JSON.stringify(value)}`, value]),
  ];
  const seen = new Set();
  for (const [label, subject] of contexts) {
    const key = describe(subject);
    if (seen.has(key)) continue;
    seen.add(key);
    const context = subject === undefined ? {} : { subject };
    cases.push({
      name: `${entry.operator}: ${label} (${key})`,
      condition: clone(condition),
      context: clone(context),
      expected: allConditionsAreMatched(clone(condition), clone(context)),
    });
  }
}

// What the spec relies on, asserted so a regenerated fixture cannot drift silently.
const answer = (name) => cases.find((entry) => entry.name.startsWith(name)).expected;
assert.equal(answer("notEquals: missing"), true, "a literal notEquals matches a missing attribute");
for (const operator of ["notIn", "notIncludes", "notContains", "notIncludesAny", "notMatches"])
  assert.equal(
    answer(`${operator}: missing`),
    false,
    `${operator} does not match a missing attribute`,
  );
assert.equal(answer("before: also"), false, "a plain date compares with nothing today");

const fixture = {
  version: 1,
  description:
    "How every operator answers a comparison with a literal value today, with the attribute present, missing, null and of another type. Comparisons with a literal value keep these answers in every SDK. Run each case with the SDK's condition matcher, as sdk-v3.json conditionCases run.",
  cases,
};

const outputs = new Map([["conditions-today.json", fixture]]);

if (process.argv.includes("--check") || process.argv.includes("--write")) {
  for (const [name, value] of outputs) {
    const url = new URL(`../conformance/${name}`, import.meta.url);
    const source = JSON.stringify(value, null, 2) + "\n";
    if (process.argv.includes("--check")) {
      assert.equal(readFileSync(url, "utf8"), source, `${name} differs from its generator`);
      console.log(`Checked ${name}`);
    } else {
      writeFileSync(url, source);
      console.log(`Generated ${name}`);
    }
  }
} else process.stdout.write(JSON.stringify(Object.fromEntries(outputs), null, 2) + "\n");
