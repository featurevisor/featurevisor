import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import { allConditionsAreMatched, createFeaturevisor } from "../packages/sdk/node-esm/index.js";

// conditions-today.json pins how every operator answers a literal comparison
// today, with the attribute present, missing, null and of another type. Its
// answers do not change by accident: comparisons with a literal `value` keep
// this behaviour in every SDK, whatever is added beside them. Version 2 changed
// one on purpose, when `before` and `after` learned to read a date alone.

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
for (const operator of ["before", "after"])
  assert.equal(answer(`${operator}: also`), true, "a date alone is midnight UTC");

const fixture = {
  version: 2,
  description:
    "How every operator answers a comparison with a literal value today, with the attribute present, missing, null and of another type. Comparisons with a literal value keep these answers in every SDK. Run each case with the SDK's condition matcher, as sdk-v3.json conditionCases run.",
  cases,
};

// conditions-value-from.json pins comparisons whose other side is read through
// valueFrom, and conditions an SDK does not know failing closed. Every case
// states what it expects, and the generator asserts the JavaScript SDK agrees.

const FEATUREVISOR_VERSION = "4.99.0";
const valueFromCases = [];

function datafileOf({ segments = {}, rules, variables = {}, features = {} }) {
  return {
    schemaVersion: "4",
    revision: "conditions-value-from",
    featurevisorVersion: FEATUREVISOR_VERSION,
    segments,
    features: {
      ...features,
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
  // Diagnostics go to the step running now: the case itself, then each of its updates.
  let diagnostics = [];
  let expected = testCase.expected;
  const f = createFeaturevisor({
    datafile: clone(testCase.datafile),
    logLevel: "warn",
    onDiagnostic: (diagnostic) => {
      // Any other warning or error means the case failed for another reason than its own,
      // unless the case expects an evaluation error.
      if (diagnostic.code !== "condition_unsupported") {
        if (expected.reason === "error" && diagnostic.level === "error") return;
        if (diagnostic.level === "warn" && testCase.tolerated?.includes(diagnostic.code)) return;
        throw new Error(`${testCase.name}: unexpected ${diagnostic.code}`);
      }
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
  const evaluateTwice = () => {
    const observed = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      const evaluation =
        testCase.type === "flag"
          ? f.evaluateFlag("subject", clone(testCase.context))
          : f.evaluateVariable("subject", clone(testCase.context));
      observed.push(Object.fromEntries(Object.keys(expected).map((key) => [key, evaluation[key]])));
    }
    return observed;
  };
  const result = { observed: evaluateTwice(), diagnostics, updates: [] };
  for (const update of testCase.updates || []) {
    diagnostics = [];
    expected = update.expected;
    f.setDatafile(clone(update.datafile), update.replace);
    result.updates.push({ observed: evaluateTwice(), diagnostics });
  }
  void f.close();
  return result;
}

/** A flag case: `matches` says whether the rule named `subject` matched. */
function flagCase(
  group,
  name,
  { conditions, segments, variables, features, context, matches, unsupported = [], tolerated },
) {
  const testCase = {
    name: `${group}: ${name}`,
    group,
    type: "flag",
    datafile: datafileOf({
      segments,
      variables,
      features,
      rules: [{ key: "subject", conditions }],
    }),
    context: { userId: "user-1", ...context },
    expected: matches
      ? { enabled: true, ruleKey: "subject" }
      : { enabled: false, ruleKey: "fallback" },
    diagnostics: unsupported.map(([entityType, entityKey]) => ({
      code: "condition_unsupported",
      level: "warn",
      details: { entityType, entityKey, featurevisorVersion: FEATUREVISOR_VERSION },
    })),
    ...(tolerated ? { tolerated } : {}),
  };
  record(testCase);
}

function record(testCase) {
  const { observed, diagnostics, updates } = evaluateCase(testCase);
  for (const entry of observed) assert.deepEqual(entry, testCase.expected, testCase.name);
  assert.deepEqual(diagnostics, testCase.diagnostics, `${testCase.name}: diagnostics`);
  (testCase.updates || []).forEach((update, index) => {
    const step = `${testCase.name}: update ${index + 1}`;
    for (const entry of updates[index].observed) assert.deepEqual(entry, update.expected, step);
    assert.deepEqual(updates[index].diagnostics, update.diagnostics, `${step}: diagnostics`);
  });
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

// Attribute against attribute. Every new read follows one rule for a missing side: no operator
// matches a missing left side, and with only the other side missing each negative operator
// matches. A literal notEquals, by contrast, matches a missing attribute.
const compare = (attribute, operator, other) => ({
  attribute,
  operator,
  valueFrom: { attribute: other },
});
for (const [name, conditions, context, matches] of [
  [
    "equals, both equal",
    compare("userId", "equals", "ownerId"),
    { userId: "user-1", ownerId: "user-1" },
    true,
  ],
  [
    "equals, different",
    compare("userId", "equals", "ownerId"),
    { userId: "user-1", ownerId: "user-2" },
    false,
  ],
  ["equals, both missing", compare("visitorId", "equals", "ownerId"), {}, false],
  [
    "notEquals, different",
    compare("shippingCountry", "notEquals", "billingCountry"),
    { shippingCountry: "de", billingCountry: "nl" },
    true,
  ],
  [
    "notEquals, equal",
    compare("shippingCountry", "notEquals", "billingCountry"),
    { shippingCountry: "nl", billingCountry: "nl" },
    false,
  ],
  [
    "notEquals, left missing",
    compare("shippingCountry", "notEquals", "billingCountry"),
    { billingCountry: "nl" },
    false,
  ],
  [
    "notEquals, other missing",
    compare("shippingCountry", "notEquals", "billingCountry"),
    { shippingCountry: "nl" },
    true,
  ],
  ["notEquals, both missing", compare("shippingCountry", "notEquals", "billingCountry"), {}, false],
  ["equals, null equals null", compare("a", "equals", "b"), { a: null, b: null }, true],
  ["equals, number and text are not equal", compare("a", "equals", "b"), { a: 5, b: "5" }, false],
  [
    "in, a list read from the context",
    compare("country", "in", "allowedCountries"),
    { country: "nl", allowedCountries: ["nl", "de"] },
    true,
  ],
  ["in, other missing", compare("country", "in", "allowedCountries"), { country: "nl" }, false],
  [
    "notIn, other missing",
    compare("country", "notIn", "allowedCountries"),
    { country: "nl" },
    true,
  ],
  [
    "notIn, left missing",
    compare("country", "notIn", "allowedCountries"),
    { allowedCountries: ["nl"] },
    false,
  ],
  [
    "includes",
    compare("roles", "includes", "requiredRole"),
    { roles: ["admin", "editor"], requiredRole: "editor" },
    true,
  ],
  [
    "notIncludes, other missing",
    compare("roles", "notIncludes", "requiredRole"),
    { roles: ["admin"] },
    true,
  ],
  [
    "includesAny",
    compare("roles", "includesAny", "requiredRoles"),
    { roles: ["admin"], requiredRoles: ["owner", "admin"] },
    true,
  ],
  ["lessThan", compare("seatsUsed", "lessThan", "seats"), { seatsUsed: 3, seats: 5 }, true],
  [
    "greaterThanOrEquals, equal",
    compare("cartTotal", "greaterThanOrEquals", "threshold"),
    { cartTotal: 50, threshold: 50 },
    true,
  ],
  ["lessThan, other missing", compare("seatsUsed", "lessThan", "seats"), { seatsUsed: 3 }, false],
  [
    "before",
    compare("currentDate", "before", "trialEndsAt"),
    { currentDate: "2026-12-07T00:00:00Z", trialEndsAt: "2026-12-24T00:00:00Z" },
    true,
  ],
  [
    "after, other missing",
    compare("currentDate", "after", "trialEndsAt"),
    { currentDate: "2026-12-07T00:00:00Z" },
    false,
  ],
  [
    "semverLessThan",
    compare("appVersion", "semverLessThan", "minimumAppVersion"),
    { appVersion: "5.4.0", minimumAppVersion: "5.10.0" },
    true,
  ],
  [
    "semverNotEquals, other missing",
    compare("appVersion", "semverNotEquals", "lastSeenVersion"),
    { appVersion: "5.4.0" },
    true,
  ],
  [
    "contains",
    compare("email", "contains", "domain"),
    { email: "user-1@example.com", domain: "example" },
    true,
  ],
  [
    "notContains, other missing",
    compare("email", "notContains", "domain"),
    { email: "user-1@example.com" },
    true,
  ],
  [
    "startsWith",
    compare("url", "startsWith", "baseUrl"),
    { url: "https://example.com/a", baseUrl: "https://example.com" },
    true,
  ],
  ["endsWith, other missing", compare("url", "endsWith", "suffix"), { url: "a" }, false],
  [
    "dotted paths read into objects",
    compare("shipping.country", "notEquals", "billing.country"),
    { shipping: { country: "de" }, billing: { country: "nl" } },
    true,
  ],
  [
    "matches never reads its pattern",
    compare("email", "matches", "pattern"),
    { email: "a", pattern: "a" },
    false,
  ],
  [
    "notMatches never reads its pattern either",
    compare("email", "notMatches", "pattern"),
    { email: "a", pattern: "b" },
    false,
  ],
  [
    "greaterThan",
    compare("cartTotal", "greaterThan", "threshold"),
    { cartTotal: 50, threshold: 40 },
    true,
  ],
  [
    "lessThanOrEquals, equal",
    compare("seatsUsed", "lessThanOrEquals", "seats"),
    { seatsUsed: 5, seats: 5 },
    true,
  ],
  [
    "semverEquals",
    compare("appVersion", "semverEquals", "latestVersion"),
    { appVersion: "5.4.0", latestVersion: "5.4.0" },
    true,
  ],
  [
    "semverGreaterThan",
    compare("appVersion", "semverGreaterThan", "minimumAppVersion"),
    { appVersion: "5.10.0", minimumAppVersion: "5.9.0" },
    true,
  ],
  [
    "semverGreaterThanOrEquals, equal",
    compare("appVersion", "semverGreaterThanOrEquals", "minimumAppVersion"),
    { appVersion: "5.4.0", minimumAppVersion: "5.4.0" },
    true,
  ],
  [
    "semverLessThanOrEquals",
    compare("appVersion", "semverLessThanOrEquals", "latestVersion"),
    { appVersion: "5.4.0", latestVersion: "5.4.1" },
    true,
  ],
  [
    "includesAny, other missing",
    compare("roles", "includesAny", "requiredRoles"),
    { roles: ["admin"] },
    false,
  ],
  [
    "notIncludesAny",
    compare("roles", "notIncludesAny", "blockedRoles"),
    { roles: ["admin"], blockedRoles: ["guest"] },
    true,
  ],
  [
    "notIncludesAny, other missing",
    compare("roles", "notIncludesAny", "blockedRoles"),
    { roles: ["admin"] },
    true,
  ],
  ["startsWith, other missing", compare("url", "startsWith", "baseUrl"), { url: "a" }, false],
  [
    "notEquals, a null other side is a value",
    compare("shippingCountry", "notEquals", "billingCountry"),
    { shippingCountry: "nl", billingCountry: null },
    true,
  ],
  [
    "exists never compares with a read",
    compare("email", "exists", "domain"),
    { email: "user-1@example.com", domain: "example" },
    false,
  ],
  [
    "notExists never compares with a read",
    compare("email", "notExists", "domain"),
    { email: "user-1@example.com", domain: "example" },
    false,
  ],
  [
    "notIn, a null other side is a value, not a list",
    compare("country", "notIn", "allowedCountries"),
    { country: "nl", allowedCountries: null },
    false,
  ],
])
  flagCase("attribute", name, { conditions, context, matches });

flagCase("attribute", "a literal notEquals still matches a missing attribute", {
  conditions: { attribute: "shippingCountry", operator: "notEquals", value: "nl" },
  context: {},
  matches: true,
});

// Global variables and a feature's variables, read through the dependency session.
const threshold = {
  freeShippingThreshold: {
    type: "integer",
    defaultValue: 5000,
    overrides: [
      {
        key: "nl",
        conditions: { attribute: "country", operator: "equals", value: "nl" },
        value: 4000,
      },
    ],
  },
  plans: {
    type: "object",
    defaultValue: { pro: { seats: 5 }, minimumAppVersion: "5.10.0" },
  },
  allowedCountries: { type: "array", defaultValue: ["nl", "de"] },
  maxSeats: { type: "integer", defaultValue: 5 },
  // A variable whose value is null has a value: it reads as present null, not as missing.
  nothing: { type: "string", defaultValue: null },
};
const atLeastThreshold = {
  attribute: "cartTotal",
  operator: "greaterThanOrEquals",
  valueFrom: { variable: "freeShippingThreshold" },
};
for (const [name, conditions, context, matches] of [
  ["attribute against a global variable", atLeastThreshold, { cartTotal: 5000 }, true],
  ["below a global variable", atLeastThreshold, { cartTotal: 4500 }, false],
  [
    "a global variable's override applies",
    atLeastThreshold,
    { cartTotal: 4500, country: "nl" },
    true,
  ],
  [
    "a path into a global variable",
    {
      attribute: "seatsUsed",
      operator: "lessThan",
      valueFrom: { variable: "plans", path: ["pro", "seats"] },
    },
    { seatsUsed: 4 },
    true,
  ],
  [
    "a version read from a global variable",
    {
      attribute: "appVersion",
      operator: "semverLessThan",
      valueFrom: { variable: "plans", path: ["minimumAppVersion"] },
    },
    { appVersion: "5.9.0" },
    true,
  ],
  [
    "a list read from a global variable",
    { attribute: "country", operator: "in", valueFrom: { variable: "allowedCountries" } },
    { country: "de" },
    true,
  ],
  [
    "a path that reads nothing is a missing other side",
    {
      attribute: "seatsUsed",
      operator: "notEquals",
      valueFrom: { variable: "plans", path: ["team", "seats"] },
    },
    { seatsUsed: 4 },
    true,
  ],
  [
    "a global variable on the left, an attribute on the other side",
    { variable: "maxSeats", operator: "greaterThan", valueFrom: { attribute: "seatsUsed" } },
    { seatsUsed: 4 },
    true,
  ],
  [
    "a variable whose value is null is a present null, read after read",
    { attribute: "seatsUsed", operator: "equals", valueFrom: { variable: "nothing" } },
    { seatsUsed: null },
    true,
  ],
  [
    "a global variable on the left, the other side missing",
    { variable: "maxSeats", operator: "greaterThan", valueFrom: { attribute: "seatsUsed" } },
    {},
    false,
  ],
])
  flagCase("variable", name, { conditions, context, matches, variables: threshold });

const freeShipping = {
  freeShipping: {
    bucketBy: "userId",
    variablesSchema: { threshold: { type: "integer", defaultValue: 4000 } },
    traffic: [
      {
        key: "germany",
        conditions: { attribute: "country", operator: "equals", value: "de" },
        percentage: 100000,
        variables: { threshold: 6000 },
      },
      { key: "everyone", conditions: "*", percentage: 100000 },
    ],
  },
};
const atLeastFeatureThreshold = {
  attribute: "cartTotal",
  operator: "greaterThanOrEquals",
  valueFrom: { feature: "freeShipping", variable: "threshold" },
};
for (const [name, context, matches] of [
  ["a feature's variable, from its default", { cartTotal: 4500, country: "nl" }, true],
  ["a feature's variable, from the rule that matched", { cartTotal: 4500, country: "de" }, false],
])
  flagCase("feature", name, {
    conditions: atLeastFeatureThreshold,
    context,
    matches,
    features: freeShipping,
  });

flagCase("feature", "a feature's variable on the left, an attribute on the other side", {
  conditions: {
    feature: "freeShipping",
    variable: "threshold",
    operator: "lessThanOrEquals",
    valueFrom: { attribute: "cartTotal" },
  },
  context: { cartTotal: 4500, country: "nl" },
  matches: true,
  features: freeShipping,
});

// A disabled feature's variable has no value, so it reads as missing, with or without a path.
const disabled = {
  closed: {
    bucketBy: "userId",
    variablesSchema: {
      threshold: { type: "integer", defaultValue: 4000 },
      limits: { type: "object", defaultValue: { threshold: 4000 } },
    },
    traffic: [{ key: "everyone", conditions: "*", percentage: 0 }],
  },
};
for (const [name, valueFrom, operator, matches] of [
  [
    "a disabled feature's variable is a missing other side",
    { feature: "closed", variable: "threshold" },
    "notEquals",
    true,
  ],
  [
    "a disabled feature's variable matches no positive operator",
    { feature: "closed", variable: "threshold" },
    "lessThan",
    false,
  ],
  [
    "a disabled feature's variable read through a path is missing too",
    { feature: "closed", variable: "limits", path: ["threshold"] },
    "notEquals",
    true,
  ],
])
  flagCase("feature", name, {
    conditions: { attribute: "cartTotal", operator, valueFrom },
    context: { cartTotal: 4500 },
    matches,
    features: disabled,
  });

// A second read of a variable with no value comes from the dependency memo, and must stay missing.
// `notIn` tells missing, which it matches, from null, which it does not, where `notEquals` matches
// both (found from the Dart port).
const notInClosed = {
  attribute: "cartTotal",
  operator: "notIn",
  valueFrom: { feature: "closed", variable: "threshold" },
};
flagCase("feature", "a variable with no value stays missing, read after read", {
  conditions: [notInClosed, notInClosed],
  context: { cartTotal: 4500 },
  matches: true,
  features: disabled,
});

// A literal comparison keeps its answers: a variable with no value compares as null when read
// whole, whether it has no path or an empty one.
for (const [name, conditions] of [
  [
    "a literal comparison reads a variable with no value as null",
    { feature: "closed", variable: "threshold", operator: "isNull" },
  ],
  [
    "a literal comparison reads it as null through an empty path too",
    { feature: "closed", variable: "threshold", path: [], operator: "isNull" },
  ],
])
  flagCase("feature", name, { conditions, context: {}, matches: true, features: disabled });

// A feature whose rule reads its own variable never finishes. The error is the answer, and
// `not` around it does not turn it into a match.
const ownThreshold = {
  attribute: "cartTotal",
  operator: "greaterThanOrEquals",
  valueFrom: { feature: "loop", variable: "threshold" },
};
record({
  name: "feature: a feature reading its own variable is an error, even under not",
  group: "feature",
  type: "flag",
  datafile: datafileOf({
    features: {
      loop: {
        bucketBy: "userId",
        variablesSchema: { threshold: { type: "integer", defaultValue: 4000 } },
        traffic: [{ key: "own", conditions: ownThreshold, percentage: 100000 }],
      },
    },
    rules: [{ key: "subject", conditions: { not: [ownThreshold] } }],
  }),
  context: { userId: "user-1", cartTotal: 5000 },
  expected: { reason: "error" },
  diagnostics: [],
});

// Shapes every SDK knows, which must keep matching and never count as unknown.
for (const [name, conditions, context] of [
  [
    "regexFlags beside a pattern",
    { attribute: "email", operator: "matches", value: "^USER", regexFlags: "i" },
    { email: "user-1@example.com" },
  ],
  ["a feature leaf with enabled", { feature: "freeShipping", enabled: true }, {}],
  [
    "a feature's variable compared with a value",
    { feature: "freeShipping", variable: "threshold", operator: "equals", value: 4000 },
    { country: "nl" },
  ],
  [
    "a path into a global variable compared with a value",
    { variable: "plans", path: ["pro", "seats"], operator: "equals", value: 5 },
    {},
  ],
  ["conditions written as JSON text", JSON.stringify([dutch]), { country: "nl" }],
])
  flagCase("known", name, {
    conditions,
    context,
    matches: true,
    features: freeShipping,
    variables: threshold,
  });

// Malformed comparisons: shapes lint refuses and Core never writes, which a datafile written
// by hand or a package's conditions built in code can still hold. Such a comparison does not
// match, and never fails the evaluation, so the next rule is tried. `not` around it matches.
// Whether an SDK warns about it is its own choice, so those warnings are tolerated.
const checkout = {
  checkout: {
    bucketBy: "userId",
    variations: [{ value: "control" }],
    traffic: [
      {
        key: "everyone",
        conditions: "*",
        percentage: 100000,
        allocation: [{ variation: "control", range: [0, 100000] }],
      },
    ],
  },
};
for (const [name, leaf, tolerated] of [
  ["a comparison with no operator", { attribute: "country", value: "nl" }],
  ["a comparison whose operator is not text", { attribute: "country", operator: 5, value: "nl" }],
  [
    "an attribute named by a number",
    { attribute: 5, operator: "equals", value: "nl" },
    ["condition_match_error"],
  ],
  ["a feature leaf whose enabled is text", { feature: "checkout", enabled: "yes" }],
  ["a feature leaf whose variation is a number", { feature: "checkout", variation: 5 }],
  ["an and whose value is not a list", { and: "dutch" }],
  ["an or whose value is an object", { or: dutch }],
  ["a not whose value is null", { not: null }],
  [
    "a negative number in a variable's path",
    { variable: "allowedCountries", path: [-1], operator: "equals", value: "de" },
  ],
  [
    "a fraction in a variable's path",
    { variable: "allowedCountries", path: [0.5], operator: "equals", value: "nl" },
  ],
  [
    "a feature's variable that does not exist",
    { feature: "checkout", variable: "missing", operator: "equals", value: 1 },
    ["variable_not_found"],
  ],
  [
    "the subject's own variable that does not exist",
    { feature: "subject", variable: "missing", operator: "equals", value: 1 },
    ["variable_not_found"],
  ],
]) {
  const shared = {
    segments: { dutch: { conditions: dutch } },
    features: checkout,
    variables: threshold,
    context: { country: "nl" },
    tolerated,
  };
  flagCase("malformed", `${name} does not match, and the next rule is tried`, {
    ...shared,
    conditions: leaf,
    matches: false,
  });
  flagCase("malformed", `${name} under not matches`, {
    ...shared,
    conditions: { not: [leaf] },
    matches: true,
  });
}

// Updates: after its first evaluations, a case may apply datafiles in turn, each merged or
// replacing, evaluating the subject twice after each. What each update reports is what that
// update made the SDK read again: an entity it replaced, never one it kept.
function partialOf({ segments = {}, features = {}, variables = {} }) {
  return {
    schemaVersion: "4",
    revision: "update",
    featurevisorVersion: FEATUREVISOR_VERSION,
    segments,
    features,
    variables,
  };
}
const off = { enabled: false, ruleKey: "fallback" };
const on = { enabled: true, ruleKey: "subject" };
const reported = (entityType, entityKey) => ({
  code: "condition_unsupported",
  level: "warn",
  details: { entityType, entityKey, featurevisorVersion: FEATUREVISOR_VERSION },
});

const unknownSubject = datafileOf({ rules: [{ key: "subject", conditions: unknownOperator }] });
record({
  name: "update: a feature reports again only when an update replaces it",
  group: "update",
  type: "flag",
  datafile: unknownSubject,
  context: { userId: "user-1", country: "nl" },
  expected: off,
  diagnostics: [reported("feature", "subject")],
  updates: [
    { datafile: partialOf({}), replace: false, expected: off, diagnostics: [] },
    {
      datafile: partialOf({ features: { subject: unknownSubject.features.subject } }),
      replace: false,
      expected: off,
      diagnostics: [reported("feature", "subject")],
    },
    {
      datafile: unknownSubject,
      replace: true,
      expected: off,
      diagnostics: [reported("feature", "subject")],
    },
  ],
});

const unknownSegment = datafileOf({
  segments: { future: { conditions: [unknownOperator] } },
  rules: [{ key: "subject", conditions: "future" }],
});
record({
  name: "update: a segment it keeps does not report again when the feature reading it is replaced",
  group: "update",
  type: "flag",
  datafile: unknownSegment,
  context: { userId: "user-1", country: "nl" },
  expected: off,
  diagnostics: [reported("segment", "future")],
  updates: [
    {
      datafile: partialOf({ features: { subject: unknownSegment.features.subject } }),
      replace: false,
      expected: off,
      diagnostics: [],
    },
    {
      datafile: partialOf({ segments: { future: unknownSegment.segments.future } }),
      replace: false,
      expected: off,
      diagnostics: [reported("segment", "future")],
    },
  ],
});

// Schema "2" datafiles are checked as they load, so an update reports on loading.
const schema2 = (segments, features) => ({
  schemaVersion: "2",
  revision: "conditions-value-from",
  featurevisorVersion: FEATUREVISOR_VERSION,
  segments,
  features,
});
const subject2 = {
  bucketBy: "userId",
  traffic: [
    { key: "subject", segments: "future", percentage: 100000 },
    { key: "fallback", segments: "*", percentage: 0 },
  ],
};
const future2 = { conditions: [unknownOperator] };
record({
  name: "update: a schema 2 segment reports again on loading only when an update replaces it",
  group: "update",
  type: "flag",
  datafile: schema2({ future: future2 }, { subject: subject2 }),
  context: { userId: "user-1", country: "nl" },
  expected: off,
  diagnostics: [reported("segment", "future")],
  updates: [
    { datafile: schema2({}, {}), replace: false, expected: off, diagnostics: [] },
    {
      datafile: schema2({ future: future2 }, {}),
      replace: false,
      expected: off,
      diagnostics: [reported("segment", "future")],
    },
  ],
});

// An SDK may keep whether a segment reads attributes alone. An update that makes it read a
// variable must drop what it kept, whichever way the variable then answers.
const gate = { gate: { type: "boolean", defaultValue: false } };
const dutchOnly = datafileOf({
  segments: { dutch: { conditions: [dutch] } },
  rules: [{ key: "subject", conditions: "dutch" }],
  variables: gate,
});
record({
  name: "update: a segment that read attributes alone and now reads a variable",
  group: "update",
  type: "flag",
  datafile: dutchOnly,
  context: { userId: "user-1", country: "nl" },
  expected: on,
  diagnostics: [],
  updates: [
    {
      datafile: partialOf({
        segments: {
          dutch: { conditions: [dutch, { variable: "gate", operator: "equals", value: true }] },
        },
      }),
      replace: false,
      expected: off,
      diagnostics: [],
    },
    {
      datafile: partialOf({
        segments: {
          dutch: { conditions: [dutch, { variable: "gate", operator: "equals", value: false }] },
        },
      }),
      replace: false,
      expected: on,
      diagnostics: [],
    },
    {
      datafile: partialOf({ segments: dutchOnly.segments }),
      replace: false,
      expected: on,
      diagnostics: [],
    },
  ],
});

// What a comparison reads on its other side follows updates to the variable or feature it reads.
const readsThreshold = datafileOf({
  rules: [{ key: "subject", conditions: atLeastThreshold }],
  variables: threshold,
});
record({
  name: "update: a global variable read through valueFrom changes",
  group: "update",
  type: "flag",
  datafile: readsThreshold,
  context: { userId: "user-1", cartTotal: 5000 },
  expected: on,
  diagnostics: [],
  updates: [
    {
      datafile: partialOf({
        variables: { freeShippingThreshold: { type: "integer", defaultValue: 6000 } },
      }),
      replace: false,
      expected: off,
      diagnostics: [],
    },
    { datafile: readsThreshold, replace: true, expected: on, diagnostics: [] },
  ],
});
const readsFeatureThreshold = datafileOf({
  rules: [{ key: "subject", conditions: atLeastFeatureThreshold }],
  features: freeShipping,
});
record({
  name: "update: a feature's variable read through valueFrom changes",
  group: "update",
  type: "flag",
  datafile: readsFeatureThreshold,
  context: { userId: "user-1", cartTotal: 4500, country: "nl" },
  expected: on,
  diagnostics: [],
  updates: [
    {
      datafile: partialOf({
        features: {
          freeShipping: {
            ...freeShipping.freeShipping,
            variablesSchema: { threshold: { type: "integer", defaultValue: 5000 } },
          },
        },
      }),
      replace: false,
      expected: off,
      diagnostics: [],
    },
  ],
});

const valueFromFixture = {
  version: 3,
  description:
    "Comparisons whose other side is read through valueFrom, and conditions an SDK does not know failing closed. Create an instance per case from its datafile, evaluate the flag or global variable named subject with the case's context twice, and compare the fields of expected. Collect condition_unsupported diagnostics and compare their code, level and the details listed. Their message and construct are free text. No other warn or error diagnostic may appear, except an error where expected.reason is error, and a warn diagnostic whose code a case lists in tolerated, which may appear any number of times or not at all. A case with updates then applies each update's datafile in turn with setDatafile, merging it or replacing when replace is true, evaluates the subject twice again and compares that update's expected and the condition_unsupported diagnostics reported since the update began, its loading included.",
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
      if (value === fixture) {
        // Today's answers stay, so a regenerated case must keep the answer it pinned, unless
        // the fixture's version says one changes on purpose. Then each is named, for a review.
        const pinned = JSON.parse(readFileSync(url, "utf8"));
        for (const entry of pinned.cases) {
          const now = cases.find((candidate) => candidate.name === entry.name);
          if (!now || now.expected === entry.expected) continue;
          const changed = `${entry.name} changed its answer`;
          assert.notEqual(pinned.version, fixture.version, changed);
          console.log(changed);
        }
      }
      writeFileSync(url, source);
      console.log(`Generated ${name}`);
    }
  }
} else process.stdout.write(JSON.stringify(Object.fromEntries(outputs), null, 2) + "\n");
