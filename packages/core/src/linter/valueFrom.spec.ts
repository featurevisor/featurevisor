/**
 * Lint of comparisons whose other side is read through `valueFrom`: its shape, the read it
 * names, and that both reads suit the operator and each other.
 */
import type { Attribute, ParsedFeature, ParsedVariable } from "@featurevisor/types";

import type { ProjectConfig } from "../config";
import { getConditionsZodSchema } from "./conditionSchema";

const projectConfig = {
  environments: false,
  tags: ["all"],
  namespaceCharacter: ".",
} as unknown as ProjectConfig;

const attributes: Record<string, Attribute> = {
  userId: { description: "User", type: "string" },
  ownerId: { description: "Owner", type: "string" },
  country: { description: "Country", type: "string" },
  billingCountry: { description: "Billing country", type: "string" },
  plan: { description: "Plan", type: "string", enum: ["free", "pro"] },
  free: { description: "Whether the order is free", type: "boolean" },
  cartTotal: { description: "Cart total", type: "integer" },
  seatsUsed: { description: "Seats used", type: "integer" },
  appVersion: { description: "App version", type: "string", format: "semver" },
  minimumAppVersion: { description: "Minimum", type: "string", format: "semver" },
  currentDate: { description: "Now", type: "string", format: "date-time" },
  trialEndsAt: { description: "Trial end", type: "string", format: "date-time" },
  roles: { description: "Roles", type: "array", items: { type: "string" } },
  requiredRole: { description: "Required role", type: "string" },
  shipping: {
    description: "Shipping",
    type: "object",
    properties: { country: { type: "string" } },
  },
};

const variables = {
  freeShippingThreshold: { description: "Threshold", type: "integer", defaultValue: 5000 },
  allowedCountries: {
    description: "Countries",
    type: "array",
    items: { type: "string" },
    defaultValue: ["nl"],
  },
  minimumAppVersion: {
    description: "Minimum",
    type: "string",
    format: "semver",
    defaultValue: "5.0.0",
  },
  plans: {
    description: "Plans",
    type: "object",
    properties: { pro: { type: "object", properties: { seats: { type: "integer" } } } },
    defaultValue: { pro: { seats: 5 } },
  },
  maxSeats: { description: "Max seats", type: "integer", defaultValue: 5 },
} as unknown as Record<string, ParsedVariable>;

const features = {
  freeShipping: {
    description: "Free shipping",
    bucketBy: "userId",
    variablesSchema: { threshold: { type: "integer", defaultValue: 4000 } },
    rules: [],
  },
} as unknown as Record<string, ParsedFeature>;

const schema = getConditionsZodSchema(projectConfig, attributes, {}, features, variables, [
  "dutch",
]);

/** Issues for one comparison, as [path, message] pairs with the warning code when there is one. */
function issues(condition: unknown) {
  const result = schema.safeParse(condition);
  if (result.success) return [];
  return result.error.issues.map((issue) => {
    const params = (issue as { params?: { warning?: boolean; code?: string } }).params;
    return [issue.path.join("."), issue.message, ...(params?.warning ? [params.code] : [])];
  });
}

describe("lint: valueFrom", () => {
  it("accepts every read on the other side, on every left side", () => {
    for (const condition of [
      { attribute: "country", operator: "notEquals", valueFrom: { attribute: "billingCountry" } },
      { attribute: "shipping.country", operator: "equals", valueFrom: { attribute: "country" } },
      { attribute: "userId", operator: "equals", valueFrom: { attribute: "ownerId" } },
      { attribute: "roles", operator: "includes", valueFrom: { attribute: "requiredRole" } },
      { attribute: "currentDate", operator: "before", valueFrom: { attribute: "trialEndsAt" } },
      {
        attribute: "cartTotal",
        operator: "greaterThanOrEquals",
        valueFrom: { variable: "freeShippingThreshold" },
      },
      { attribute: "country", operator: "in", valueFrom: { variable: "allowedCountries" } },
      {
        attribute: "seatsUsed",
        operator: "lessThan",
        valueFrom: { variable: "plans", path: "pro.seats" },
      },
      {
        attribute: "cartTotal",
        operator: "greaterThanOrEquals",
        valueFrom: { feature: "freeShipping", variable: "threshold" },
      },
      {
        attribute: "appVersion",
        operator: "semverLessThan",
        valueFrom: { variable: "minimumAppVersion" },
      },
      { variable: "maxSeats", operator: "greaterThan", valueFrom: { attribute: "seatsUsed" } },
      {
        variable: "minimumAppVersion",
        operator: "semverGreaterThan",
        valueFrom: { attribute: "appVersion" },
      },
    ])
      expect([condition, issues(condition)]).toEqual([condition, []]);
  });

  it("takes value or valueFrom, an operator with a value, and no pattern from elsewhere", () => {
    expect(
      issues({
        attribute: "country",
        operator: "equals",
        value: "nl",
        valueFrom: { attribute: "billingCountry" },
      }),
    ).toEqual([["valueFrom", "A condition takes `value` or `valueFrom`, not both."]]);
    expect(
      issues({ attribute: "country", operator: "exists", valueFrom: { attribute: "x" } }),
    ).toEqual([["valueFrom", 'when operator is "exists", valueFrom is not needed']]);
    expect(
      issues({ attribute: "country", operator: "matches", valueFrom: { attribute: "userId" } }),
    ).toEqual([
      [
        "valueFrom",
        "`matches` never takes its pattern from `valueFrom`, since a pattern from a user is one nobody reviewed.",
      ],
    ]);
  });

  it("names the read and nothing beside it", () => {
    expect(
      issues({ attribute: "country", operator: "equals", valueFrom: { session: "x" } }),
    ).toEqual([["valueFrom", "valueFrom names what to read: attribute, variable or feature."]]);
    expect(
      issues({
        attribute: "country",
        operator: "equals",
        valueFrom: { attribute: "billingCountry", path: "x" },
      }),
    ).toEqual([
      ["valueFrom.path", "valueFrom reading an attribute takes nothing beside it, not `path`."],
    ]);
    expect(
      issues({ attribute: "country", operator: "equals", valueFrom: { input: "country" } }),
    ).toEqual([["valueFrom.input", "`input` is read only in a schema's mutations and issues."]]);
    expect(
      issues({ attribute: "free", operator: "equals", valueFrom: { feature: "freeShipping" } }),
    ).toEqual([
      [
        "valueFrom.variable",
        "valueFrom reads a feature's variable, so it names `variable` beside `feature`. Flags and variations are not read through valueFrom.",
      ],
    ]);
  });

  it("says to quote a bare name that names no attribute", () => {
    expect(
      issues({ attribute: "country", operator: "equals", valueFrom: { attribute: "nl" } }),
    ).toEqual([
      [
        "valueFrom.attribute",
        "No attribute is called \"nl\". To compare with the text 'nl', quote it in an expression, or write it as `value` in YAML.",
      ],
    ]);
  });

  it("reports reads that do not exist", () => {
    expect(
      issues({ attribute: "cartTotal", operator: "lessThan", valueFrom: { variable: "missing" } }),
    ).toEqual([["valueFrom.variable", 'Unknown global variable "missing".']]);
    expect(
      issues({
        attribute: "cartTotal",
        operator: "lessThan",
        valueFrom: { variable: "plans", path: "pro.price" },
      }),
    ).toEqual([["valueFrom.path", "Path does not exist in the referenced variable schema."]]);
    expect(
      issues({
        attribute: "cartTotal",
        operator: "lessThan",
        valueFrom: { feature: "missing", variable: "threshold" },
      }),
    ).toEqual([["valueFrom.feature", 'Unknown feature "missing".']]);
  });

  it("checks both reads suit the operator and each other", () => {
    expect(
      issues({
        attribute: "cartTotal",
        operator: "greaterThan",
        valueFrom: { attribute: "country" },
      }),
    ).toEqual([
      [
        "valueFrom",
        'attribute "country" is not a number, so `greaterThan` cannot compare with it.',
      ],
    ]);
    expect(
      issues({
        attribute: "country",
        operator: "greaterThan",
        valueFrom: { attribute: "cartTotal" },
      }),
    ).toEqual([
      ["operator", 'Operator "greaterThan" can only be used with integer or number attributes.'],
    ]);
    expect(
      issues({ attribute: "userId", operator: "equals", valueFrom: { attribute: "cartTotal" } }),
    ).toEqual([
      [
        "valueFrom",
        'attribute "userId" and attribute "cartTotal" have different types, so `equals` compares them as written and they are never equal.',
      ],
    ]);
    expect(
      issues({ attribute: "country", operator: "in", valueFrom: { attribute: "billingCountry" } }),
    ).toEqual([
      ["valueFrom", 'attribute "billingCountry" is not a list, so `in` cannot look in it.'],
    ]);
  });

  it("refuses equals between lists, and versions compared without semver", () => {
    expect(
      issues({
        attribute: "roles",
        operator: "equals",
        valueFrom: { variable: "allowedCountries" },
      }),
    ).toEqual([
      [
        "valueFrom",
        'attribute "roles" is a list, and `equals` compares lists and objects by reference, so two reads are never equal. Use `includes`, `in` or `includesAny`.',
      ],
    ]);
    expect(
      issues({
        variable: "minimumAppVersion",
        operator: "lessThan",
        valueFrom: { attribute: "appVersion" },
      }),
    ).toEqual(
      expect.arrayContaining([
        [
          "valueFrom",
          "Both sides are versions. Use `semverLessThan`, which is `semver(...)` around the read in an expression, to compare them as versions.",
        ],
      ]),
    );
  });

  it("checks a variable on the left against the operator, as an attribute is", () => {
    const variable = (name: string, operator: string, attribute: string) =>
      issues({ variable: name, operator, valueFrom: { attribute } });
    expect(variable("minimumAppVersion", "greaterThan", "cartTotal")).toEqual([
      [
        "operator",
        'global variable "minimumAppVersion" is not a number, so `greaterThan` cannot compare it.',
      ],
    ]);
    expect(variable("maxSeats", "startsWith", "country")).toEqual([
      ["operator", 'global variable "maxSeats" is not text, so `startsWith` cannot compare it.'],
    ]);
    expect(variable("allowedCountries", "in", "roles")).toEqual([
      [
        "operator",
        'global variable "allowedCountries" is a list, so `in` cannot look for it in a list. Use `includesAny` to compare two lists.',
      ],
    ]);
    expect(variable("maxSeats", "includes", "seatsUsed")).toEqual([
      ["operator", 'global variable "maxSeats" is not a list, so `includes` cannot compare it.'],
    ]);
  });

  it("says both sides are versions with an attribute on the left too", () => {
    for (const valueFrom of [{ attribute: "minimumAppVersion" }, { variable: "minimumAppVersion" }])
      expect(issues({ attribute: "appVersion", operator: "lessThan", valueFrom })).toEqual([
        [
          "valueFrom",
          "Both sides are versions. Use `semverLessThan`, which is `semver(...)` around the read in an expression, to compare them as versions.",
        ],
      ]);
    expect(
      issues({
        attribute: "appVersion",
        operator: "lessThan",
        valueFrom: { attribute: "cartTotal" },
      }),
    ).toEqual([
      ["operator", 'attribute "appVersion" is not a number, so `lessThan` cannot compare it.'],
    ]);
  });

  it("warns for a read compared with itself, and a bare name that is one of the values", () => {
    expect(
      issues({ attribute: "country", operator: "equals", valueFrom: { attribute: "country" } }),
    ).toEqual([
      [
        "valueFrom",
        'This compares attribute "country" with itself, so it always or never matches.',
        "self_comparison",
      ],
    ]);
    expect(
      issues({
        variable: "plans",
        path: ["pro", "seats"],
        operator: "equals",
        valueFrom: { variable: "plans", path: "pro.seats" },
      }),
    ).toEqual([
      [
        "valueFrom",
        'This compares global variable "plans" with itself, so it always or never matches.',
        "self_comparison",
      ],
    ]);
    expect(
      issues({ attribute: "plan", operator: "equals", valueFrom: { attribute: "free" } }),
    ).toEqual(
      expect.arrayContaining([
        [
          "valueFrom.attribute",
          '"free" is one of the values attribute "plan" takes, and also an attribute. To compare with that text, quote it as \'free\', or write it as `value` in YAML.',
          "value_from_enum",
        ],
      ]),
    );
  });

  it("warns for a bare name that is one of a list's item values, with includes", () => {
    const withRoles = getConditionsZodSchema(
      projectConfig,
      {
        ...attributes,
        roles: {
          description: "Roles",
          type: "array",
          items: { type: "string", enum: ["admin", "editor"] },
        },
        admin: { description: "Whether an admin", type: "string" },
      },
      {},
      features,
      variables,
    );
    const result = withRoles.safeParse({
      attribute: "roles",
      operator: "includes",
      valueFrom: { attribute: "admin" },
    });
    expect(result.success ? [] : result.error.issues.map((issue) => issue.message)).toEqual([
      expect.stringContaining('"admin" is one of the values attribute "roles" takes'),
    ]);
  });

  it("refuses valueFrom on flag and variation comparisons", () => {
    expect(
      issues({ feature: "freeShipping", variation: "a", valueFrom: { attribute: "plan" } }),
    ).toEqual(
      expect.arrayContaining([
        [
          "valueFrom",
          "A flag or a variation compares with a value written beside it, so it takes no valueFrom. To compare one of the feature's variables, name it with `variable` beside `feature`.",
        ],
      ]),
    );
  });
});
