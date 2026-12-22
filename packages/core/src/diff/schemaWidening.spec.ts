import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { getProjectConfig } from "../config";
import { diffDefinitions, diffPlugin } from "./index";
import { describeByEnvironment, describeSchemaWidening } from "./schemaWidening";
import { sidesOf } from "./wideningSides";

const signUp = {
  type: "object",
  properties: {
    email: { type: "string", pattern: "^.+@.+$" },
    displayName: { type: "string", minLength: 2, maxLength: 40 },
    country: { type: "string", enum: ["GB", "NL"] },
    tags: { type: "array", items: { type: "string" }, maxItems: 3 },
  },
  required: ["email", "displayName"],
};

describe("describeSchemaWidening", () => {
  test("lists what lets more values through", () => {
    const widened = {
      ...signUp,
      properties: {
        ...signUp.properties,
        displayName: { type: "string", minLength: 1, maxLength: 60 },
        country: { type: "string", enum: ["GB", "NL", "BE"] },
        tags: { type: "array", items: { type: "string" } },
        nickname: { type: "string" },
      },
      required: ["email"],
    };

    expect(describeSchemaWidening(signUp, widened)).toEqual([
      "displayName is no longer required",
      "displayName.minLength lowered from 2 to 1",
      "displayName.maxLength raised from 40 to 60",
      'country.enum gains "BE"',
      "tags.maxItems 3 removed",
      "nickname is allowed",
    ]);
  });

  test("lists nothing for a change that only narrows", () => {
    const narrowed = {
      ...signUp,
      properties: {
        ...signUp.properties,
        displayName: { type: "string", minLength: 3, maxLength: 30 },
        country: { type: "string", enum: ["NL"] },
      },
      required: ["email", "displayName", "country"],
      messages: { email: { required: "Tell us your email address" } },
    };

    expect(describeSchemaWidening(signUp, narrowed)).toEqual([]);
  });

  test("weighs exclusive bounds, multiples and keys that bring others", () => {
    const before = {
      type: "object",
      properties: { deposit: { type: "integer", exclusiveMinimum: 0, multipleOf: 10 } },
      dependentRequired: { street: ["city", "postcode"] },
    };
    const deposit = (rules: object) => ({
      ...before,
      properties: { deposit: { type: "integer", ...rules } },
    });

    expect(describeSchemaWidening(before, deposit({ multipleOf: 5 }))).toEqual([
      "deposit.exclusiveMinimum 0 removed",
      "deposit.multipleOf changed from 10 to 5",
    ]);
    // Every multiple of 20 is one of 10, and a bound that rises lets fewer in.
    expect(
      describeSchemaWidening(before, deposit({ exclusiveMinimum: 5, multipleOf: 20 })),
    ).toEqual([]);
    expect(
      describeSchemaWidening(before, { ...before, dependentRequired: { street: ["city"] } }),
    ).toEqual(["postcode is no longer required beside street"]);
    expect(
      describeSchemaWidening(before, {
        ...before,
        dependentRequired: { street: ["city"] },
        required: ["postcode"],
      }),
    ).toEqual([]);
  });

  test("an issue's params are wording, which widens nothing", () => {
    const schema = (params: object) => ({
      type: "object",
      issues: [{ key: "limit", conditions: "*", params, message: "Too much" }],
    });
    expect(
      describeSchemaWidening(schema({ class: "deferred" }), schema({ class: "blocking" })),
    ).toEqual([]);
  });

  test("names changes it cannot weigh, and extra keys", () => {
    expect(
      describeSchemaWidening(
        { type: "object", properties: { code: { type: "string", pattern: "^[A-Z]+$" } } },
        {
          type: "object",
          properties: { code: { type: "string", pattern: "^[A-Z0-9]+$" } },
          additionalProperties: true,
        },
      ),
    ).toEqual(["code.pattern changed", "the schema allows any other key"]);
    expect(
      describeSchemaWidening(
        { oneOf: [{ type: "string" }, { const: null }] },
        { oneOf: [{ type: "string" }, { const: null }, { type: "integer" }] },
      ),
    ).toEqual(["oneOf gains a branch"]);
    expect(describeSchemaWidening({ schema: "address" }, { schema: "addressV2" })).toEqual([
      'the schema references "addressV2" instead of "address"',
    ]);
    expect(
      describeSchemaWidening(
        { type: "string", format: "date-time" },
        { type: "string", format: "semver" },
      ),
    ).toEqual(['format changed from "date-time" to "semver"']);
  });

  test("pairs oneOf branches by what they take, so reordering or dropping one is no widening", () => {
    const nullable = { oneOf: [{ type: "string", maxLength: 5 }, { const: null }] };

    expect(
      describeSchemaWidening(nullable, {
        oneOf: [{ const: null }, { type: "string", maxLength: 5 }],
      }),
    ).toEqual([]);
    expect(describeSchemaWidening(nullable, { type: "string", maxLength: 3 })).toEqual([]);
    expect(
      describeSchemaWidening(nullable, {
        oneOf: [{ const: null }, { type: "string", maxLength: 9 }],
      }),
    ).toEqual(["oneOf[1].maxLength raised from 5 to 9"]);
    expect(describeSchemaWidening(nullable, { type: "integer" })).toEqual([
      "the schema takes a kind of value none of its branches took",
    ]);
  });

  test("a value that matched two branches, which `oneOf` refuses, can match one once either takes less", () => {
    const skip = { const: "skip" };
    const text = { type: "string" };
    const whole = { type: "integer" };
    const reason = "oneOf can match one branch where it matched several";
    const ask = (before: unknown[], after: unknown[]) =>
      describeSchemaWidening({ oneOf: before }, { oneOf: after });

    expect(ask([text, skip, whole], [text, whole])).toEqual([reason]);
    expect(
      ask([text, { type: "string", enum: ["a", "b"] }], [text, { type: "string", enum: ["a"] }]),
    ).toEqual([reason]);
    expect(describeSchemaWidening({ oneOf: [text, skip] }, text)).toEqual([reason]);
    expect(ask([whole, { type: "number" }], [{ type: "integer", maximum: 5 }, { type: "number" }]))
      // Two numbers could be one value, and two patterns one text.
      .toEqual([reason]);
    // Two of the same match nothing between them, so one fewer lets everything through.
    expect(ask([text, text], [text])).toEqual([reason]);
    // Each branch is its own counterpart, wherever it moved to.
    const [short, long] = [3, 7].map((maxLength) => ({ type: "string", maxLength }));
    expect(ask([short, long], [long, short])).toEqual([]);
    expect(ask([long, short], [short, long])).toEqual([]);
    expect(ask([long, short, short], [short, long, short])).toEqual([]);
    expect(ask([long, short, short], [long, short])).toEqual([reason]);
    expect(ask([short, long], [long, { type: "string", maxLength: 2 }])).toEqual([reason]);

    // In another order, or with a branch more that meets neither, nothing is lost.
    expect(ask([text, skip, whole], [whole, skip, text])).toEqual([]);
    expect(ask([text, whole, { const: null }], [text])).toEqual([]);
    expect(ask([{ const: 1 }, { const: 2 }, { enum: ["a"] }], [{ const: 2 }])).toEqual([]);
    expect(ask([{ oneOf: [{ const: 1 }, { const: 2 }] }, text], [text])).toEqual([]);
    // A reference and the `null` that makes it nullable never meet.
    expect(ask([{ schema: "address" }, { const: null }], [{ schema: "address" }])).toEqual([]);
  });

  test("branches no value can match both of lose nothing when one takes less", () => {
    const pair = (one: unknown, other: unknown, less: unknown) =>
      describeSchemaWidening({ oneOf: [one, other] }, { oneOf: [less, other] });
    const named = (fields: object, required = Object.keys(fields)) => ({
      type: "object",
      properties: fields,
      required,
    });
    const text = (maxLength: number) => ({ type: "string", maxLength });

    // By their limits, by a key the other does not have, and by a key both give another value.
    expect(
      pair(
        { type: "integer", maximum: 5 },
        { type: "integer", minimum: 10 },
        { type: "integer", maximum: 4 },
      ),
    ).toEqual([]);
    expect(
      pair(named({ iban: text(9) }), named({ card: text(9) }), named({ iban: text(5) })),
    ).toEqual([]);
    expect(
      pair(
        named({ kind: { enum: ["a", "b"] }, n: text(9) }),
        named({ kind: { const: "c" }, n: text(9) }),
        named({ kind: { enum: ["a"] }, n: text(9) }),
      ),
    ).toEqual([]);
    // A key either may leave out tells them apart for no one.
    expect(pair(named({ iban: text(9) }, []), named({ card: text(9) }, []), named({}, []))).toEqual(
      ["oneOf can match one branch where it matched several"],
    );
  });

  test("weighs the fields shared by variants where one branch is a reference", () => {
    const kind = (value: string) => ({
      type: "object",
      properties: { kind: { type: "string", const: value } },
      required: ["kind"],
    });
    const form = (size: number) => ({
      type: "object",
      properties: { name: { type: "string", maxLength: size } },
      oneOf: [kind("one"), { schema: "two" }],
    });
    const schemas = { two: kind("two") };

    expect(describeSchemaWidening(form(3), form(9), [], sidesOf(schemas, schemas))).toEqual([
      "oneOf[one].name.maxLength raised from 3 to 9",
      "oneOf[two].name.maxLength raised from 3 to 9",
    ]);
  });

  test("lists a field that is excluded, or no longer is", () => {
    const rows = (excluded: boolean) => ({
      type: "array",
      uniqueItems: true,
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          note: { type: "string", ...(excluded ? { excluded } : {}) },
        },
      },
    });

    expect(describeSchemaWidening(rows(false), rows(true))).toEqual([
      "[].note is excluded, so nothing about it is judged",
    ]);
    // Rows that differ in this field alone were repeats of each other.
    expect(describeSchemaWidening(rows(true), rows(false))).toEqual([
      "[].note is no longer excluded, so a condition that reads it, or a list of unique items around it, can let through what it refused",
    ]);
  });

  test("tells variants apart by the type of their constant as well", () => {
    const variants = (one: number, text: number) => ({
      oneOf: [
        [1, one],
        ["1", text],
      ].map(([kind, maximum]) => ({
        type: "object",
        required: ["kind"],
        properties: { kind: { const: kind }, n: { type: "integer", maximum } },
      })),
    });

    expect(describeSchemaWidening(variants(1, 9), variants(8, 9))).toEqual([
      "oneOf[1].n.maximum raised from 1 to 8",
    ]);
    expect(describeSchemaWidening(variants(9, 1), variants(9, 8))).toEqual([
      'oneOf["1"].n.maximum raised from 1 to 8',
    ]);
    expect(describeSchemaWidening(variants(9, 9), variants(1, 1))).toEqual([]);
  });

  test("weighs what a lookup reads apart from what it does without a value", () => {
    const limit = (a: number, ifMissing?: unknown) => ({
      type: "integer",
      maximum: {
        lookup: { table: { a } },
        key: { input: "key" },
        ...(ifMissing ? { ifMissing } : {}),
      },
    });

    expect(describeSchemaWidening(limit(1, "skip"), limit(3))).toEqual([
      "maximum looks up another value",
    ]);
    expect(describeSchemaWidening(limit(1), limit(3, "skip"))).toEqual([
      "maximum looks up another value",
      "maximum is skipped when a table is missing",
    ]);
    expect(describeSchemaWidening(limit(1, "skip"), limit(1))).toEqual([]);
    // It used 0 for a key that was not there, and now waits for the key, letting any value through.
    expect(describeSchemaWidening(limit(1, { value: 0 }), limit(1))).toEqual([
      'maximum waits for "key", where it used another value',
    ]);
    const read = (ifMissing?: unknown) => ({
      type: "integer",
      maximum: { variable: "cap", ...(ifMissing ? { ifMissing } : {}) },
    });
    expect(describeSchemaWidening(read({ value: 0 }), read())).toEqual([]);
  });

  test("a schema that becomes nullable gains a branch", () => {
    expect(
      describeSchemaWidening(
        { type: "string", maxLength: 5 },
        { oneOf: [{ type: "string", maxLength: 5 }, { const: null }] },
      ),
    ).toEqual(["oneOf gains a branch"]);
  });

  test("an array without items holds strings", () => {
    const tags = { type: "array" };

    expect(
      describeSchemaWidening(tags, { type: "array", items: { type: "string", maxLength: 9 } }),
    ).toEqual([]);
    expect(describeSchemaWidening(tags, { type: "array", items: { type: "integer" } })).toEqual([
      '[].type changed from "string" to "integer"',
    ]);
    expect(
      describeSchemaWidening({ type: "array", items: { type: "string", maxLength: 9 } }, tags),
    ).toEqual(["[].maxLength 9 removed"]);
  });

  test("weighs each key by what both schemas do with it", () => {
    const open = {
      type: "object",
      properties: { name: { type: "string" } },
      additionalProperties: { type: "string", maxLength: 5 },
    };

    // A listed key that the other keys' rules took already is no widening.
    expect(
      describeSchemaWidening(open, {
        ...open,
        properties: { ...open.properties, code: { type: "string", maxLength: 3 } },
      }),
    ).toEqual([]);
    expect(
      describeSchemaWidening(open, {
        ...open,
        properties: { ...open.properties, count: { type: "integer" } },
      }),
    ).toEqual(['count.type changed from "string" to "integer"']);
    // An unlisted key falls to the rules for other keys.
    expect(
      describeSchemaWidening(open, { ...open, properties: {}, additionalProperties: true }),
    ).toEqual(["name accepts any value", "other keys of the schema accept any value"]);
  });

  test("a flat object takes primitive values, so listing keys narrows it and dropping them widens it", () => {
    const flat = { type: "object" };
    const listed = { type: "object", properties: { name: { type: "string" } } };

    expect(describeSchemaWidening(flat, listed)).toEqual([]);
    expect(
      describeSchemaWidening(flat, {
        type: "object",
        properties: { address: { type: "object", properties: {} } },
      }),
    ).toEqual(["address accepts an object"]);
    expect(describeSchemaWidening(listed, flat)).toEqual([
      "name accepts any primitive value",
      "the schema allows other keys",
    ]);
    // `properties: {}` lists no keys, and so takes none.
    expect(describeSchemaWidening(listed, { type: "object", properties: {} })).toEqual([]);
  });
});

describe("mutations and issues", () => {
  const paying = { key: "paying", conditions: "paying", operations: [] };
  const differ = {
    key: "passwordsDiffer",
    conditions: [
      { input: "confirmPassword", operator: "notEquals", valueFrom: { input: "password" } },
    ],
    path: "confirmPassword",
    message: "The passwords do not match",
  };

  test("a mutation added, changed or removed, and an issue removed or changed, cannot be weighed", () => {
    const before = { type: "object", properties: {}, issues: [differ] };
    const raised = {
      ...paying,
      operations: [{ op: "set", path: ["properties", "name", "maxLength"], value: 80 }],
    };

    expect(describeSchemaWidening(before, { ...before, mutations: [raised] })).toEqual([
      'mutations gain "paying"',
    ]);
    expect(
      describeSchemaWidening(
        { ...before, mutations: [paying] },
        { ...before, mutations: [{ ...paying, conditions: "free" }] },
      ),
    ).toEqual(['mutations change "paying"']);
    // A mutation removed may have been one that narrowed.
    expect(
      describeSchemaWidening({ ...before, mutations: [paying] }, { ...before, mutations: [] }),
    ).toEqual(['mutations lose "paying"']);
    expect(describeSchemaWidening(before, { ...before, issues: [] })).toEqual([
      'issues lose "passwordsDiffer"',
    ]);
    expect(
      describeSchemaWidening(before, {
        ...before,
        issues: [{ ...differ, path: "password" }],
      }),
    ).toEqual(['issues change "passwordsDiffer"']);
    expect(
      describeSchemaWidening(
        { type: "object", properties: { address: before } },
        { type: "object", properties: { address: { ...before, issues: [] } } },
      ),
    ).toEqual(['address.issues lose "passwordsDiffer"']);
  });

  test("mutations in another order can leave a looser one the last word", () => {
    const limit = (key: string, value: number, more = {}) => ({
      key,
      conditions: [{ input: key, operator: "exists" }],
      operations: [{ op: "set", path: ["properties", "discount", "maximum"], value }],
      ...more,
    });
    const order = (...mutations: unknown[]) => ({ type: "object", properties: {}, mutations });
    const [germany, gift] = [limit("germany", 20), limit("giftCards", 10)];
    const reason = "mutations apply in another order";

    expect(describeSchemaWidening(order(germany, gift), order(gift, germany))).toEqual([reason]);
    expect(
      describeSchemaWidening(
        { type: "object", properties: { line: order(germany, gift) } },
        { type: "object", properties: { line: order(gift, germany) } },
      ),
    ).toEqual([`line.${reason}`]);
    // One that comes or goes says so itself, and leaves the others in their order.
    expect(
      describeSchemaWidening(order(germany, gift), order(germany, limit("nl", 5), gift)),
    ).toEqual(['mutations gain "nl"']);
    expect(describeSchemaWidening(order(germany, gift), order(gift))).toEqual([
      'mutations lose "germany"',
    ]);
    // Every issue that matches is reported, so their order decides nothing.
    const issues = (...list: unknown[]) => ({ type: "object", properties: {}, issues: list });
    const other = { ...differ, key: "another" };
    expect(describeSchemaWidening(issues(differ, other), issues(other, differ))).toEqual([]);
  });

  test("an issue added and new wording narrow or change nothing", () => {
    const before = { type: "object", properties: {}, mutations: [paying], issues: [differ] };

    expect(
      describeSchemaWidening(before, {
        ...before,
        issues: [differ, { ...differ, key: "another" }],
      }),
    ).toEqual([]);
    expect(
      describeSchemaWidening(before, {
        ...before,
        issues: [{ ...differ, message: "Type the same password twice" }],
      }),
    ).toEqual([]);
  });

  test("names the environments a reason holds in, unless it holds in all of them", () => {
    const short = { type: "string", maxLength: 40 };
    const long = { type: "string", maxLength: 60 };
    const by: Record<string, [unknown, unknown]> = {
      dev: [short, long],
      staging: [short, long],
      production: [short, short],
    };

    expect(
      describeByEnvironment(["dev", "staging", "production"], (environment) =>
        describeSchemaWidening(...by[environment!]),
      ),
    ).toEqual(["maxLength raised from 40 to 60 in dev and staging"]);
    const raised = () => describeSchemaWidening(short, long);
    expect(describeByEnvironment(["dev", "production"], raised)).toEqual([
      "maxLength raised from 40 to 60",
    ]);
    expect(describeByEnvironment(undefined, raised)).toEqual(["maxLength raised from 40 to 60"]);
  });
});

describe("diff: widening a delivered schema", () => {
  let root: string;
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: os.devNull },
      stdio: ["pipe", "pipe", "pipe"],
    }).trim();
  const write = (file: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  };
  const commit = () => {
    git("add", ".");
    git("-c", "core.hooksPath=/dev/null", "commit", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  };

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-widening-")));
    git("init", "-b", "main");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.com");
    git("config", "commit.gpgsign", "false");
    write("featurevisor.config.js", 'module.exports = { tags: ["web"] };\n');
    write(
      "schemas/address.yml",
      "description: Address\ntype: object\nproperties:\n  city:\n    type: string\n    maxLength: 20\n",
    );
    write(
      "schemas/signUp.yml",
      "description: Sign up\ntags: [web]\ntype: object\nproperties:\n  address:\n    schema: address\n",
    );
    write("schemas/internal.yml", "description: Internal\ntype: string\nmaxLength: 5\n");
    write("targets/web.yml", "description: Web\ntag: web\n");
    write("targets/all.yml", "description: All\n");
    commit();
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  test("warns for a schema a target delivers, even through a reference, and names the targets", () => {
    const from = git("rev-parse", "HEAD");
    write(
      "schemas/address.yml",
      "description: Address\ntype: object\nproperties:\n  city:\n    type: string\n    maxLength: 50\n",
    );
    write("schemas/internal.yml", "description: Internal\ntype: string\nmaxLength: 50\n");
    const to = commit();

    const result = diffDefinitions(root, getProjectConfig(root), { from, to });

    expect(result.warnings).toEqual([
      'Schema "address" may now accept values it rejected before: city.maxLength raised from 20 to 50. Target "web" delivers it to applications, whose code may not expect them. Their generated types stay the same, so check what the code does with such values before this change.',
    ]);
    // The same, as data, for `--fail-on=widening` and `--json`. A schema no target delivers is no contract.
    expect(result.widened).toEqual([
      { key: "address", reasons: ["city.maxLength raised from 20 to 50"], targets: ["web"] },
    ]);
  });

  test("names several targets that deliver it in a list, with the verb to match", () => {
    write("targets/api.yml", "description: API\ntag: web\n");
    write("targets/forms.yml", "description: Forms\ntag: web\n");
    const from = commit();
    write(
      "schemas/address.yml",
      "description: Address\ntype: object\nproperties:\n  city:\n    type: string\n    maxLength: 50\n",
    );
    const to = commit();

    const result = diffDefinitions(root, getProjectConfig(root), { from, to });

    expect(result.warnings).toEqual([
      'Schema "address" may now accept values it rejected before: city.maxLength raised from 20 to 50. Targets "api", "forms" and "web" deliver it to applications, whose code may not expect them. Their generated types stay the same, so check what the code does with such values before this change.',
    ]);
  });

  test("warns where mutations change places in one environment, and where an override that changes a value is gone", () => {
    const discount = (staging: string[]) => {
      const mutation = (key: string, value: number) =>
        `    - key: ${key}\n      conditions:\n        - input: ${key}\n          operator: exists\n      mutate:\n        properties.discount.maximum: ${value}\n`;
      const limits: Record<string, string> = {
        country: mutation("country", 20),
        payWith: mutation("payWith", 10),
      };
      return `description: Discount\ntags: [web]\ntype: object\nproperties:\n  country: { type: string }\n  payWith: { type: string }\n  discount: { type: integer, maximum: 30 }\n  gift: { type: integer, maximum: { variable: caps, path: gift } }\nmutations:\n  staging:\n${staging.map((key) => limits[key]).join("")}  production:\n${limits.country}${limits.payWith}`;
    };
    const caps = (overrides: string) =>
      `description: Caps\ntags: [web]\ntype: object\nproperties:\n  gift: { type: integer }\ndefaultValue: { gift: 20 }\n${overrides}`;
    write(
      "featurevisor.config.js",
      'module.exports = { tags: ["web"], environments: ["staging", "production"] };\n',
    );
    write("schemas/discount.yml", discount(["country", "payWith"]));
    write(
      "variables/caps.yml",
      caps(
        "overrides:\n  staging:\n    - key: all\n      conditions: '*'\n      mutate: { gift: 10 }\n  production: []\n",
      ),
    );
    const from = commit();
    write("schemas/discount.yml", discount(["payWith", "country"]));
    write("variables/caps.yml", caps("overrides:\n  staging: []\n  production: []\n"));
    const to = commit();

    const result = diffDefinitions(root, getProjectConfig(root), { from, to });

    expect(result.widened).toEqual([
      {
        key: "discount",
        reasons: [
          "mutations apply in another order in staging",
          'gift.maximum reads variable "caps", which changed in staging',
        ],
        targets: ["web"],
      },
    ]);
  });

  describe("a schema that only narrows, where another refers to it", () => {
    const short = (maxLength: number) =>
      `description: Short\ntags: [web]\ntype: string\nmaxLength: ${maxLength}\n`;
    const schema = (body: string) => `description: Another\ntags: [web]\n${body}`;
    const reason = "oneOf can match one branch where it matched several";

    /** What narrowing `short` from 5 to 2 says of every schema. */
    const narrowed = (files: Record<string, string>) => {
      write("schemas/short.yml", short(5));
      for (const [key, body] of Object.entries(files)) write(`schemas/${key}.yml`, schema(body));
      const from = commit();
      write("schemas/short.yml", short(2));
      const to = commit();
      const result = diffDefinitions(root, getProjectConfig(root), { from, to });
      return result.widened.map(({ key, reasons, targets }) => [key, reasons, targets]);
    };

    test.each([
      [
        "in a branch",
        { text: "oneOf:\n  - type: string\n  - schema: short\n" },
        ["text", [reason]],
      ],
      [
        "in a branch, through another reference",
        { mid: "schema: short\n", text: "oneOf:\n  - type: string\n  - schema: mid\n" },
        ["text", [reason]],
      ],
      [
        "in a field of a branch, two schemas away",
        {
          name: "type: object\nproperties:\n  last: { schema: short }\n",
          text: "type: object\nproperties:\n  who:\n    oneOf:\n      - { type: object, properties: { last: { type: string } } }\n      - schema: name\n",
        },
        ["text", [`who.${reason}`]],
      ],
    ])("lets a value through that matched it too, %s", (_name, files, [key, reasons]) => {
      expect(narrowed(files as never)).toEqual([[key, reasons, ["web"]]]);
    });

    test.each([
      ["no branch", { text: "type: object\nproperties:\n  name: { schema: short }\n" }],
      ["a nullable one", { text: "oneOf:\n  - schema: short\n  - const: null\n" }],
      ["a branch of another type", { text: "oneOf:\n  - schema: short\n  - type: integer\n" }],
      [
        "variants, which one field tells apart",
        {
          text: "type: object\noneOf:\n  - type: object\n    properties: { kind: { const: a }, name: { schema: short } }\n    required: [kind]\n  - type: object\n    properties: { kind: { const: b }, name: { type: string } }\n    required: [kind]\n",
        },
      ],
      [
        "a schema that comes back to itself",
        {
          text: "type: object\nproperties:\n  name: { schema: short }\n  next:\n    oneOf:\n      - schema: text\n      - const: null\n",
        },
      ],
    ])("is silent for %s", (_name, files) => {
      expect(narrowed(files as never)).toEqual([]);
    });

    test("lets a value through where the limit is a variable's, in one environment", () => {
      write(
        "featurevisor.config.js",
        'module.exports = { tags: ["web"], environments: ["staging", "production"] };\n',
      );
      const cap = (staging: number) =>
        `description: Cap\ntags: [web]\ntype: integer\ndefaultValue: 5\noverrides:\n  staging:\n    - key: all\n      conditions: "*"\n      value: ${staging}\n  production: []\n`;
      write("variables/cap.yml", cap(5));
      write(
        "schemas/text.yml",
        schema("oneOf:\n  - type: string\n  - type: string\n    maxLength: { variable: cap }\n"),
      );
      const from = commit();
      write("variables/cap.yml", cap(2));
      const to = commit();

      expect(diffDefinitions(root, getProjectConfig(root), { from, to }).widened).toEqual([
        { key: "text", reasons: [`${reason} in staging`], targets: ["web"] },
      ]);
    });
  });

  test("--fail-on=widening exits with 1 when a delivered schema widens, and 0 without it", async () => {
    const from = git("rev-parse", "HEAD");
    write(
      "schemas/address.yml",
      "description: Address\ntype: object\nproperties:\n  city:\n    type: string\n    maxLength: 50\n",
    );
    const to = commit();
    const run = (parsed: Record<string, unknown>) =>
      diffPlugin.handler({
        rootDirectoryPath: root,
        projectConfig: getProjectConfig(root),
        parsed: { from, to, ...parsed },
      } as never);
    jest.spyOn(console, "log").mockImplementation(() => {});
    try {
      await expect(run({ failOn: "widening" })).resolves.toBe(1);
      await expect(run({})).resolves.toBe(0);
      // Narrowing alone passes the gate.
      await expect(run({ failOn: "widening", from: to, to: from })).resolves.toBe(0);
    } finally {
      jest.restoreAllMocks();
    }
  });

  test("weighs a delivered schema whose limit is read from a variable that changed", () => {
    const order = (extra = "") =>
      `description: Order\ntags: [web]\ntype: object\nproperties:\n  total:\n    type: integer\n    minimum:\n      variable: smallest\n  gift:\n    type: integer${extra}\nissues:\n  - key: cap\n    conditions: input('gift') > variable('cap')\n    path: gift\n    message: Too much\n`;
    const variable = (value: number) =>
      `description: A limit\ntype: integer\ndefaultValue: ${value}\n`;
    write(
      "featurevisor.config.js",
      'module.exports = { tags: ["web"], conditionExpressions: true };\n',
    );
    write("schemas/order.yml", order());
    write("variables/smallest.yml", variable(10));
    write("variables/cap.yml", variable(30));
    write("variables/alone.yml", variable(1));
    const from = commit();
    const reasons = (write: () => void) => {
      write();
      const { widened } = diffDefinitions(root, getProjectConfig(root), { from, to: commit() });
      return widened;
    };

    expect(reasons(() => write("variables/alone.yml", variable(9)))).toEqual([]);
    expect(reasons(() => write("variables/smallest.yml", variable(12)))).toEqual([]);
    expect(reasons(() => write("variables/smallest.yml", variable(5)))).toEqual([
      {
        key: "order",
        reasons: ['total.minimum reads variable "smallest", lowered from 10 to 5'],
        targets: ["web"],
      },
    ]);
    // Beside a change to the schema's own file, it is one entry with both reasons.
    expect(
      reasons(() => {
        write("variables/smallest.yml", variable(10));
        write("variables/cap.yml", variable(40));
        write(
          "schemas/order.yml",
          order().replace("  gift:\n    type: integer", "  gift:\n    type: number"),
        );
      }),
    ).toEqual([
      {
        key: "order",
        reasons: [
          'gift.type changed from "integer" to "number"',
          'issues "cap" reads variable "cap", raised from 30 to 40',
        ],
        targets: ["web"],
      },
    ]);
  });

  test("advises regenerating types only for a change that can change them", () => {
    write(
      "featurevisor.config.js",
      'module.exports = { tags: ["web"], conditionExpressions: true };\n',
    );
    const plan = (rest = "") =>
      `description: Plan\ntags: [web]\ntype: object\nproperties:\n  seats:\n    type: integer\n    maximum:\n      variable: seats\n  tier:\n    type: string\n    enum:\n      variable: tiers\n  name:\n    type: string\n    maxLength: 20\nrequired:\n  - name\n${rest}`;
    write("schemas/plan.yml", plan());
    write("variables/seats.yml", "description: Seats\ntype: integer\ndefaultValue: 40\n");
    write(
      "variables/tiers.yml",
      "description: Tiers\ntype: array\nitems:\n  type: string\ndefaultValue:\n  - free\n",
    );
    const from = commit();
    const advice = (change: () => void) => {
      change();
      const to = commit();
      const { warnings } = diffDefinitions(root, getProjectConfig(root), { from, to });
      git("reset", "-q", "--hard", from);
      return warnings.map((warning) =>
        warning.endsWith("Regenerate their types and release them before this change.")
          ? "regenerate"
          : warning.endsWith("check what the code does with such values before this change.")
            ? "check"
            : warning,
      );
    };

    // A number a variable gives, or a length, is a limit no type holds.
    expect(
      advice(() =>
        write("variables/seats.yml", "description: Seats\ntype: integer\ndefaultValue: 60\n"),
      ),
    ).toEqual(["check"]);
    expect(
      advice(() => write("schemas/plan.yml", plan().replace("maxLength: 20", "maxLength: 40"))),
    ).toEqual(["check"]);
    expect(
      advice(() =>
        write(
          "schemas/plan.yml",
          plan(
            "mutations:\n  - key: longer\n    conditions: input('seats') > 10\n    mutate:\n      properties.name.maxLength: 40\n",
          ),
        ),
      ),
    ).toEqual(["check"]);
    // Choices, a required field and a mutation that adds a choice are in the types.
    expect(
      advice(() =>
        write(
          "variables/tiers.yml",
          "description: Tiers\ntype: array\nitems:\n  type: string\ndefaultValue:\n  - free\n  - team\n",
        ),
      ),
    ).toEqual(["regenerate"]);
    expect(
      advice(() => write("schemas/plan.yml", plan().replace("required:\n  - name\n", ""))),
    ).toEqual(["regenerate"]);
    expect(
      advice(() =>
        write(
          "schemas/plan.yml",
          plan(
            "mutations:\n  - key: optional\n    conditions: input('seats') > 10\n    mutate:\n      required:removeValue: name\n",
          ),
        ),
      ),
    ).toEqual(["regenerate"]);
  });

  test("weighs a feature's variable a schema reads", () => {
    const feature = (seats: number) =>
      `description: Team\ntags: [web]\nbucketBy: userId\nvariablesSchema:\n  seats:\n    type: integer\n    defaultValue: ${seats}\nrules:\n  - key: all\n    conditions: "*"\n    percentage: 100\n`;
    write(
      "schemas/team.yml",
      "description: Team\ntags: [web]\ntype: object\nproperties:\n  seats:\n    type: integer\n    maximum:\n      feature: team\n      variable: seats\n",
    );
    write("features/team.yml", feature(5));
    const from = commit();
    write("features/team.yml", feature(8));
    const to = commit();

    const { widened } = diffDefinitions(root, getProjectConfig(root), { from, to });
    expect(widened).toEqual([
      {
        key: "team",
        reasons: ['seats.maximum reads variable "seats" of feature "team", raised from 5 to 8'],
        targets: ["web"],
      },
    ]);
  });

  test("weighs every delivered schema when schemaInput changes how fields read", () => {
    const configure = (rest: string) =>
      write("featurevisor.config.js", `module.exports = { tags: ["web"]${rest} };\n`);
    const fields = ["a", "b", "c", "d", "e"].map((key) => `  ${key}:\n    type: string`).join("\n");
    write(
      "schemas/signUp.yml",
      `description: Sign up\ntags: [web]\ntype: object\nproperties:\n${fields}\n`,
    );
    const from = commit();
    const widened = (rest: string) => {
      configure(rest);
      const to = commit();
      return diffDefinitions(root, getProjectConfig(root), { from, to }).widened;
    };

    expect(widened(', schemaInput: { blank: "value", trim: true }')).toEqual([
      {
        key: "signUp",
        reasons: [
          "`schemaInput.blank` changes how a, b, c and 2 more fields read",
          "`schemaInput.trim` changes how a, b, c and 2 more fields read",
        ],
        targets: ["web"],
      },
    ]);
    // Written out as it is by default, named in a comment, or worked out in code, it says nothing.
    expect(widened(', schemaInput: { blank: "absent" }')).toEqual([]);
    expect(widened(" /* schemaInput: { trim: true } */")).toEqual([]);
    expect(widened(", schemaInput: { trim: !!process.env.NOWHERE }")).toEqual([]);
  });

  test("weighs each environment's datafile, with mutations by environment and issues", () => {
    write(
      "featurevisor.config.js",
      'module.exports = { tags: ["web"], environments: ["dev", "staging", "production"] };\n',
    );
    const signUp = (mutations: string, issues: string) =>
      [
        "description: Sign up",
        "tags: [web]",
        "type: object",
        "properties:",
        "  displayName:",
        "    type: string",
        "    maxLength: 40",
        "  password:",
        "    type: string",
        "  confirmPassword:",
        "    type: string",
        mutations,
        issues,
        "",
      ].join("\n");
    const differ = [
      "issues:",
      "  - key: passwordsDiffer",
      "    conditions:",
      "      input: confirmPassword",
      "      operator: notEquals",
      "      valueFrom:",
      "        input: password",
      "    path: confirmPassword",
      "    message: The passwords do not match",
    ].join("\n");
    write("schemas/signUp.yml", signUp("", differ));
    const from = commit();
    write(
      "schemas/signUp.yml",
      signUp(
        [
          "mutations:",
          "  dev:",
          "    - key: longerNames",
          '      conditions: "*"',
          "      mutate:",
          "        properties.displayName.maxLength: 60",
          "  production:",
          "    - key: paying",
          "      conditions: paying",
          "      mutate:",
          "        properties.displayName.maxLength: 80",
        ].join("\n"),
        "",
      ),
    );
    const to = commit();

    const result = diffDefinitions(root, getProjectConfig(root), { from, to });

    expect(result.warnings).toEqual([
      'Schema "signUp" may now accept values it rejected before: issues lose "passwordsDiffer", displayName.maxLength raised from 40 to 60 in dev, mutations gain "paying" in production. Target "web" delivers it to applications, whose code may not expect them. Their generated types stay the same, so check what the code does with such values before this change.',
    ]);
  });

  test("a schema that embeds widens with the schema an environment embeds, and with a moved entry", () => {
    write(
      "featurevisor.config.js",
      'module.exports = { tags: ["web"], environments: ["dev", "staging", "production"] };\n',
    );
    const version = (maxLength: number) =>
      `type: object\nproperties:\n  displayName:\n    type: string\n    maxLength: ${maxLength}\n`;
    write("schemas/signUp/v1.yml", version(40));
    write("schemas/signUp/v2.yml", version(60));
    write(
      "schemas/signUp.yml",
      "description: Sign up\ntags: [web]\nembed:\n  dev: signUp.v2\n  staging: signUp.v1\n  production: signUp.v1\n",
    );
    const from = commit();
    // The version dev embeds changes, and staging moves to it.
    write("schemas/signUp/v2.yml", version(80));
    const edited = commit();

    expect(diffDefinitions(root, getProjectConfig(root), { from, to: edited }).warnings).toEqual([
      'Schema "signUp" may now accept values it rejected before: displayName.maxLength raised from 60 to 80 in dev. Target "web" delivers it to applications, whose code may not expect them. Their generated types stay the same, so check what the code does with such values before this change.',
    ]);

    write(
      "schemas/signUp.yml",
      "description: Sign up\ntags: [web]\nembed:\n  dev: signUp.v2\n  staging: signUp.v2\n  production: signUp.v1\n",
    );
    const moved = commit();

    expect(
      diffDefinitions(root, getProjectConfig(root), { from: edited, to: moved }).warnings,
    ).toEqual([
      'Schema "signUp" may now accept values it rejected before: displayName.maxLength raised from 40 to 80 in staging. Target "web" delivers it to applications, whose code may not expect them. Their generated types stay the same, so check what the code does with such values before this change.',
    ]);
  });

  test("a schema whose conditions are only written another way is rewritten, not changed", () => {
    write(
      "featurevisor.config.js",
      'module.exports = { tags: ["web"], conditionExpressions: true };\n',
    );
    const signUp = (conditions: string) =>
      [
        "description: Sign up",
        "tags: [web]",
        "type: object",
        "properties:",
        "  password:",
        "    type: string",
        "  confirmPassword:",
        "    type: string",
        "issues:",
        "  - key: passwordsDiffer",
        `    conditions:${conditions}`,
        "    path: confirmPassword",
        "    message: The passwords do not match",
        "",
      ].join("\n");
    write("schemas/signUp.yml", signUp(" input('confirmPassword') != input('password')"));
    const from = commit();
    write(
      "schemas/signUp.yml",
      signUp(
        "\n      input: confirmPassword\n      operator: notEquals\n      valueFrom:\n        input: password",
      ),
    );
    const to = commit();

    const result = diffDefinitions(root, getProjectConfig(root), { from, to });

    expect(result.rewritten).toEqual(["schemas/signUp.yml"]);
    expect(result.changes).toEqual([]);
  });
});
