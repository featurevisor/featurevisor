import { describeReadWidening } from "./readWidening";

type Definition = Record<string, unknown>;

const read = (variable: string, path?: string) => ({ variable, ...(path ? { path } : {}) });
const order = {
  type: "object",
  properties: {
    total: { type: "integer", minimum: read("smallest") },
    discount: { type: "integer", maximum: read("caps", "gift") },
    status: { type: "string", enum: read("statuses") },
    kind: { type: "string", enum: { lookup: read("kinds"), key: { input: "country" } } },
    note: { type: "string", annotations: { default: read("note") } },
  },
};

const widening = (schema: unknown, before: Definition, after: Definition, environment?: string) => {
  const side = (variables: Definition, features: Definition = {}) => ({
    variable: (key: string) => variables[key] as Definition | undefined,
    feature: (key: string) => features[key] as Definition | undefined,
  });
  const { features: were, ...was } = before;
  const { features: are, ...now } = after;
  return describeReadWidening(
    [schema, schema],
    { before: side(was, were as Definition), after: side(now, are as Definition) },
    environment,
    { inheritEnvironments: { staging: { from: "production" } } } as never,
  );
};
const value = (defaultValue: unknown, overrides?: unknown) => ({
  defaultValue,
  ...(overrides ? { overrides } : {}),
});
const when = (key: string, given: unknown, country = key) => ({
  key,
  conditions: [{ attribute: "country", operator: "equals", value: country }],
  value: given,
});

describe("a variable a schema reads", () => {
  test.each([
    [
      "a lower bound lowered",
      { smallest: value(10) },
      { smallest: value(5) },
      ['total.minimum reads variable "smallest", lowered from 10 to 5'],
    ],
    ["a lower bound raised", { smallest: value(5) }, { smallest: value(10) }, []],
    [
      "an upper bound raised",
      { caps: value({ gift: 10 }) },
      { caps: value({ gift: 20 }) },
      ['discount.maximum reads variable "caps", raised from 10 to 20'],
    ],
    [
      "another part of the variable",
      { caps: value({ gift: 10, x: 1 }) },
      { caps: value({ gift: 10, x: 9 }) },
      [],
    ],
    [
      "a choice added",
      { statuses: value(["a"]) },
      { statuses: value(["b", "a", "c"]) },
      ['status.enum reads variable "statuses", which gains "b", "c"'],
    ],
    ["a choice removed", { statuses: value(["a", "b"]) }, { statuses: value(["a"]) }, []],
    [
      "a table's entry",
      { kinds: value({ nl: ["a"], de: ["a"] }) },
      { kinds: value({ nl: ["a", "b"], de: [] }) },
      ['kind.enum reads variable "kinds", which gains "b" for nl'],
    ],
    [
      "a table's new entry",
      { kinds: value({ nl: ["a"] }) },
      { kinds: value({ nl: ["a"], de: ["b"] }) },
      ['kind.enum reads variable "kinds", which gains ["b"] for de'],
    ],
    [
      "a table's entry removed",
      { kinds: value({ nl: ["a"], de: ["b"] }) },
      { kinds: value({ nl: ["a"] }) },
      [],
    ],
    ["what only a default reads", { note: value("a") }, { note: value("b") }, []],
    [
      "a description",
      { smallest: { ...value(5), description: "a" } },
      { smallest: { ...value(5), description: "b" } },
      [],
    ],
  ])("%s", (_name, before, after, reasons) => {
    expect(widening(order, before, after)).toEqual(reasons);
  });

  test("names the override that widens, nested ones too", () => {
    const nested = (cap: number) =>
      value(10, [{ ...when("nl", 15), overrides: [when("paid", cap)] }]);

    expect(
      widening(
        order,
        { smallest: value(10, [when("nl", 15)]) },
        { smallest: value(12, [when("nl", 11)]) },
      ),
    ).toEqual(['total.minimum reads variable "smallest", lowered from 15 to 11 by override "nl"']);
    expect(widening(order, { smallest: nested(20) }, { smallest: nested(19) })).toEqual([
      'total.minimum reads variable "smallest", lowered from 20 to 19 by override "nl.paid"',
    ]);
  });

  test.each([
    ["an override added", value(10), value(10, [when("nl", 15)])],
    ["who an override is for", value(10, [when("nl", 15)]), value(10, [when("nl", 15, "be")])],
    [
      "the order of overrides",
      value(10, [when("a", 1), when("b", 2)]),
      value(10, [when("b", 2), when("a", 1)]),
    ],
  ])("cannot weigh %s, so it says it changed", (_name, before, after) => {
    expect(widening(order, { smallest: before }, { smallest: after })).toEqual([
      'total.minimum reads variable "smallest", which changed',
    ]);
  });

  test("weighs a value that other overrides change a part of", () => {
    const caps = (gift: number, part: number) => ({
      caps: value({ gift }, [{ key: "nl", conditions: "*", mutate: { gift: part } }]),
    });

    expect(widening(order, caps(10, 5), caps(20, 5))).toEqual([
      'discount.maximum reads variable "caps", raised from 10 to 20',
    ]);
    expect(widening(order, caps(20, 5), caps(10, 5))).toEqual([]);
    expect(widening(order, caps(10, 5), caps(10, 4))).toEqual([
      'discount.maximum reads variable "caps", which changed',
    ]);
  });

  test("reads the overrides of the environment, its own or the ones it inherits", () => {
    const by = (production: number) => ({
      smallest: value(10, { dev: [when("nl", 1)], production: [when("nl", production)] }),
    });
    const lowered = [
      'total.minimum reads variable "smallest", lowered from 15 to 5 by override "nl"',
    ];

    expect(widening(order, by(15), by(5), "production")).toEqual(lowered);
    expect(widening(order, by(15), by(5), "staging")).toEqual(lowered);
    expect(widening(order, by(15), by(5), "dev")).toEqual([]);
  });

  test("follows what a variable is composed from", () => {
    const composed = (amount: number) => ({
      smallest: { compose: { amount: { variable: "base" } } },
      base: value(amount),
    });

    expect(widening(order, composed(1), composed(2))).toEqual([
      'total.minimum reads variable "smallest", which changed',
    ]);
    expect(widening(order, composed(1), composed(1))).toEqual([]);
    const loop = { smallest: { compose: "base" }, base: { compose: "smallest" } };
    expect(widening(order, loop, loop)).toEqual([]);
  });

  test("weighs a feature's variable, by its default, variations and rules", () => {
    const seats = {
      type: "object",
      properties: { seats: { type: "integer", maximum: { feature: "team", variable: "seats" } } },
    };
    const team = (standard: number, large: number, rule: number, percentage = 50) => ({
      features: {
        team: {
          variablesSchema: { seats: value(standard) },
          variations: [{ value: "large", variables: { seats: large } }],
          rules: [{ key: "paid", conditions: "paid", percentage, variables: { seats: rule } }],
        },
      },
    });

    expect(widening(seats, team(5, 20, 10), team(6, 30, 9))).toEqual([
      'seats.maximum reads variable "seats" of feature "team", raised from 5 to 6',
      'seats.maximum reads variable "seats" of feature "team", raised from 20 to 30 by variation "large"',
    ]);
    // Who a rollout reaches is not the rule's to weigh.
    expect(widening(seats, team(5, 20, 10), team(5, 20, 10, 100))).toEqual([]);
  });

  test.each([
    ["skip", [10, undefined], ["which loses 10"]],
    ["skip", [undefined, 10], []],
    [undefined, [undefined, 10], ["which gains 10"]],
    [undefined, [10, undefined], []],
    [{ value: 20 }, [10, undefined], ["raised from 10 to 20"]],
    [{ value: 5 }, [10, undefined], []],
  ])("weighs a missing value by what ifMissing %j does", (ifMissing, [was, now], changes) => {
    const schema = {
      type: "integer",
      maximum: { ...read("caps", "gift"), ...(ifMissing ? { ifMissing } : {}) },
    };

    expect(
      widening(schema, { caps: value({ gift: was }) }, { caps: value({ gift: now }) }),
    ).toEqual(changes.map((change) => `maximum reads variable "caps", ${change}`));
  });

  test("counts the rest of many changes", () => {
    const table = (add: string[]) => ({
      kinds: value(
        Object.fromEntries(["a", "b", "c", "d", "e"].map((row) => [row, ["x", ...add]])),
      ),
    });

    expect(widening(order, table([]), table(["y"]))).toEqual([
      ...["a", "b", "c"].map(
        (row) => `kind.enum reads variable "kinds", which gains "y" for ${row}`,
      ),
      "2 more like it",
    ]);
  });
});

describe("a variable an issue or a mutation reads", () => {
  const form = (conditions: unknown, list = "issues") => ({
    type: "object",
    properties: { discount: { type: "integer" } },
    [list]: [{ key: "gift", conditions, message: "No", operations: [] }],
  });
  const compare = (operator: string) => ({
    input: "discount",
    operator,
    valueFrom: { variable: "caps", path: ["gift"] },
  });
  const caps = (gift: unknown) => ({ caps: value({ gift }) });

  test("weighs what an issue compares with by what it then allows", () => {
    const above = form([
      { input: "payWith", operator: "equals", value: "gift" },
      compare("greaterThan"),
    ]);

    expect(widening(above, caps(10), caps(20))).toEqual([
      'issues "gift" reads variable "caps", raised from 10 to 20',
    ]);
    expect(widening(above, caps(20), caps(10))).toEqual([]);
    expect(widening(form([compare("lessThan")]), caps(20), caps(10))).toEqual([
      'issues "gift" reads variable "caps", lowered from 20 to 10',
    ]);
    expect(widening(form([compare("notIn")]), caps(["a"]), caps(["a", "b"]))).toEqual([
      'issues "gift" reads variable "caps", which gains "b"',
    ]);
    // Without a cap, the comparison does not match, so the issue no longer reports.
    expect(widening(above, caps(10), caps(undefined))).toEqual([
      'issues "gift" reads variable "caps", which loses 10',
    ]);
  });

  test.each([
    ["under not", form([{ not: [compare("greaterThan")] }])],
    ["with another operator", form([compare("equals")])],
    ["in a mutation", form([compare("greaterThan")], "mutations")],
    ["on the left", form([{ variable: "caps", path: ["gift"], operator: "equals", value: 10 }])],
  ])("only says it changed %s", (_name, schema) => {
    expect(widening(schema, caps(20), caps(10))).toEqual([
      expect.stringMatching(/^(issues|mutations) "gift" reads variable "caps", which changed$/),
    ]);
  });

  test("an override that changes a part of the value, gone, added or among others", () => {
    const mutating = (key: string, gift: number, more = {}) => ({
      key,
      conditions: [{ attribute: "country", operator: "equals", value: key }],
      mutate: { gift },
      ...more,
    });
    const discount = { type: "object", properties: { discount: order.properties.discount } };
    const caps = (...overrides: unknown[]) => ({ caps: value({ gift: 20 }, overrides) });
    const changed = ['discount.maximum reads variable "caps", which changed'];
    const [nl, de] = [mutating("nl", 10), mutating("de", 15)];

    expect(widening(discount, caps(nl), caps())).toEqual(changed);
    expect(widening(discount, caps(), caps(nl))).toEqual(changed);
    expect(widening(discount, caps(nl, de), caps(nl))).toEqual(changed);
    expect(widening(discount, caps(nl, de), caps(de))).toEqual(changed);
    expect(widening(discount, caps(mutating("nl", 10, { overrides: [de] })), caps(nl))).toEqual(
      changed,
    );
    expect(widening(discount, caps(nl, de), caps(nl, de))).toEqual([]);

    // A composition with a part fewer.
    const composed = (...parts: string[]) => ({
      caps: {
        defaultValue: { gift: 20 },
        compose: Object.fromEntries(parts.map((part) => [part, { variable: part }])),
      },
      one: value({ gift: 1 }),
      two: value({ gift: 2 }),
    });
    expect(widening(discount, composed("one", "two"), composed("one"))).toEqual(changed);
    expect(widening(discount, composed("one"), composed("one", "two"))).toEqual(changed);
  });

  test("says nothing of a read the schema changed as well, which its own change says", () => {
    const side = (cap: number) => ({
      variable: () => value({ gift: cap, other: cap }),
      feature: () => undefined,
    });

    expect(
      describeReadWidening(
        [
          { type: "integer", maximum: read("caps", "gift") },
          { type: "integer", maximum: read("caps", "other") },
        ],
        { before: side(1), after: side(2) },
        undefined,
        {},
      ),
    ).toEqual([]);
  });
});
