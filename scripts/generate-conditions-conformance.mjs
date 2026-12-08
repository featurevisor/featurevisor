import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import { allConditionsAreMatched, createFeaturevisor } from "../packages/sdk/node-esm/index.js";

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

// conditions-value-from.json pins comparisons whose other side is read through
// valueFrom, and conditions an SDK does not know failing closed. Every case
// states what it expects, and the generator asserts the JavaScript SDK agrees.

const FEATUREVISOR_VERSION = "4.99.0";
const valueFromCases = [];

function datafileOf({ segments = {}, rules, variables = {} }) {
  return {
    schemaVersion: "4",
    revision: "conditions-value-from",
    featurevisorVersion: FEATUREVISOR_VERSION,
    segments,
    features: {
      subject: {
        bucketBy: "userId",
        traffic: [
          ...rules.map((rule) => ({
            key: rule.key,
            conditions: rule.conditions,
            percentage: 100000,
          })),
          { key: "fallback", conditions: "*", percentage: 0 },
        ],
      },
    },
    variables,
  };
}

function evaluateCase(testCase) {
  const diagnostics = [];
  const f = createFeaturevisor({
    datafile: clone(testCase.datafile),
    logLevel: "warn",
    onDiagnostic: (diagnostic) => {
      if (diagnostic.code !== "condition_unsupported") return;
      diagnostics.push({
        code: diagnostic.code,
        level: diagnostic.level,
        details: {
          entityType: diagnostic.details.entityType,
          entityKey: diagnostic.details.entityKey,
          featurevisorVersion: diagnostic.details.featurevisorVersion,
        },
      });
    },
  });
  const observed = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const evaluation =
      testCase.type === "flag"
        ? f.evaluateFlag("subject", clone(testCase.context))
        : f.evaluateVariable("subject", clone(testCase.context));
    observed.push(
      Object.fromEntries(Object.keys(testCase.expected).map((key) => [key, evaluation[key]])),
    );
  }
  void f.close();
  return { observed, diagnostics };
}

/** A flag case: `matches` says whether the rule named `subject` matched. */
function flagCase(group, name, { conditions, segments, context, matches, unsupported = [] }) {
  const testCase = {
    name: `${group}: ${name}`,
    group,
    type: "flag",
    datafile: datafileOf({ segments, rules: [{ key: "subject", conditions }] }),
    context: { userId: "user-1", ...context },
    expected: matches
      ? { enabled: true, ruleKey: "subject" }
      : { enabled: false, ruleKey: "fallback" },
    diagnostics: unsupported.map(([entityType, entityKey]) => ({
      code: "condition_unsupported",
      level: "warn",
      details: { entityType, entityKey, featurevisorVersion: FEATUREVISOR_VERSION },
    })),
  };
  record(testCase);
}

function record(testCase) {
  const { observed, diagnostics } = evaluateCase(testCase);
  for (const entry of observed) assert.deepEqual(entry, testCase.expected, testCase.name);
  assert.deepEqual(diagnostics, testCase.diagnostics, `${testCase.name}: diagnostics`);
  valueFromCases.push(testCase);
}

const unknownOperator = { attribute: "country", operator: "equalsIgnoringCase", value: "NL" };
const dutch = { attribute: "country", operator: "equals", value: "nl" };
const subject = [["feature", "subject"]];

flagCase("unsupported", "an unknown operator does not match", {
  conditions: unknownOperator,
  context: { country: "nl" },
  matches: false,
  unsupported: subject,
});
flagCase("unsupported", "an unknown operator does not match under not", {
  conditions: { not: [unknownOperator] },
  context: { country: "nl" },
  matches: false,
  unsupported: subject,
});
flagCase("unsupported", "an unknown kind of comparison does not match", {
  conditions: { not: [{ session: "pages", operator: "greaterThan", value: 3 }] },
  context: { country: "nl" },
  matches: false,
  unsupported: subject,
});
flagCase("unsupported", "an unknown key on a known comparison does not match", {
  conditions: { attribute: "country", operator: "notEquals", value: "de", caseInsensitive: true },
  context: { country: "nl" },
  matches: false,
  unsupported: subject,
});
flagCase("unsupported", "an unknown key beside a group does not match", {
  conditions: { and: [dutch], label: "Dutch" },
  context: { country: "nl" },
  matches: false,
  unsupported: subject,
});
flagCase("unsupported", "an unknown valueFrom source does not match", {
  conditions: { attribute: "country", operator: "notEquals", valueFrom: { session: "country" } },
  context: { country: "nl" },
  matches: false,
  unsupported: subject,
});
flagCase("unsupported", "an unknown valueFrom modifier does not match", {
  conditions: {
    attribute: "country",
    operator: "equals",
    valueFrom: { attribute: "billingCountry", caseInsensitive: true },
  },
  context: { country: "nl", billingCountry: "nl" },
  matches: false,
  unsupported: subject,
});
flagCase("unsupported", "a segment with an unknown construct does not match where it is used", {
  segments: { future: { conditions: unknownOperator } },
  conditions: { not: ["future"] },
  context: { country: "nl" },
  matches: false,
  unsupported: [["segment", "future"]],
});
flagCase("unsupported", "the known parts of other rules still match", {
  segments: { dutch: { conditions: dutch } },
  conditions: ["dutch"],
  context: { country: "nl" },
  matches: true,
});
record({
  name: "unsupported: a rule after one with an unknown construct still matches",
  group: "unsupported",
  type: "flag",
  datafile: datafileOf({
    rules: [
      { key: "unknown", conditions: unknownOperator },
      { key: "subject", conditions: dutch },
    ],
  }),
  context: { userId: "user-1", country: "nl" },
  expected: { enabled: true, ruleKey: "subject" },
  diagnostics: [
    {
      code: "condition_unsupported",
      level: "warn",
      details: {
        entityType: "feature",
        entityKey: "subject",
        featurevisorVersion: FEATUREVISOR_VERSION,
      },
    },
  ],
});
record({
  name: "unsupported: an override with an unknown construct does not apply",
  group: "unsupported",
  type: "variable",
  datafile: datafileOf({
    rules: [],
    variables: {
      subject: {
        type: "string",
        defaultValue: "default",
        overrides: [
          { key: "unknown", conditions: { not: [unknownOperator] }, value: "unknown" },
          { key: "dutch", conditions: dutch, value: "dutch" },
        ],
      },
    },
  }),
  context: { userId: "user-1", country: "nl" },
  expected: { variableValue: "dutch", variableOverrideKey: "dutch" },
  diagnostics: [
    {
      code: "condition_unsupported",
      level: "warn",
      details: {
        entityType: "variable",
        entityKey: "subject",
        featurevisorVersion: FEATUREVISOR_VERSION,
      },
    },
  ],
});

const valueFromFixture = {
  version: 1,
  description:
    "Comparisons whose other side is read through valueFrom, and conditions an SDK does not know failing closed. Create an instance per case from its datafile, evaluate the flag or global variable named subject with the case's context twice, and compare the fields of expected. Collect condition_unsupported diagnostics and compare their code, level and the details listed. Their message and construct are free text.",
  cases: valueFromCases,
};

const outputs = new Map([
  ["conditions-today.json", fixture],
  ["conditions-value-from.json", valueFromFixture],
]);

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
