import * as React from "react";
import { createFeaturevisor } from "@featurevisor/sdk";
import type { DatafileContent, DatafileSchema } from "@featurevisor/types";

import { createSchemas, formAction, initialFormState, type FormActionState } from "./index";

const invites: DatafileSchema = {
  hash: "i1",
  type: "object",
  properties: {
    email: { type: "string" },
    tags: { type: "array", items: { type: "string" } },
    invites: {
      type: "array",
      maxItems: 3,
      items: {
        type: "object",
        properties: { email: { type: "string" }, admin: { type: "boolean" } },
      },
    },
    grid: {
      type: "array",
      items: {
        type: "object",
        properties: {
          cells: {
            type: "array",
            items: { type: "object", properties: { x: { type: "string" } } },
          },
        },
      },
    },
  },
  required: ["email"],
};

const prefs: DatafileSchema = {
  hash: "p1",
  type: "object",
  properties: {
    name: { type: "string" },
    notifications: {
      type: "object",
      properties: { email: { type: "boolean" }, sms: { type: "boolean" } },
    },
    settings: {
      type: "object",
      properties: {
        privacy: { type: "object", properties: { public: { type: "boolean" } } },
        topics: { type: "array", items: { type: "string" } },
      },
      required: ["topics"],
    },
    address: { schema: "address" },
  },
  required: ["notifications"],
};

const address: DatafileSchema = {
  hash: "a1",
  type: "object",
  properties: { city: { type: "string" }, zip: { type: "string" } },
  required: ["city"],
};

// A person's manager is a person, so the schema references itself.
const person = {
  hash: "m1",
  type: "object",
  properties: {
    name: { type: "string" },
    active: { type: "boolean" },
    manager: { schema: "person" },
  },
} as DatafileSchema;

function setup(schemas: Record<string, DatafileSchema> = { invites, prefs, address, person }) {
  const f = createFeaturevisor({
    datafile: {
      schemaVersion: "4",
      revision: "1",
      segments: {},
      features: {},
      variables: {},
      schemas,
    } as DatafileContent,
    logLevel: "fatal",
  });
  return createSchemas(f);
}

function read(key: string, data: string) {
  return setup().get(key).fromFormData(new URLSearchParams(data)) as Record<string, any>;
}

describe("choices written as constants, and lists that can be null", () => {
  const field = (node: unknown) =>
    setup({
      form: { hash: "f1", type: "object", properties: { p: node } } as DatafileSchema,
    }).get("form");
  const list = { type: "array", items: { type: "string", enum: ["a", "b"] } };
  const nullable = (node: unknown) => ({ oneOf: [node, { const: null }] });

  test.each([
    ["numbers", { oneOf: [{ const: 1 }, { const: 2 }] }, "p=1", 1],
    ["booleans", { oneOf: [{ const: true }, { const: false }] }, "p=false", false],
    ["a nullable list of numbers", nullable({ enum: [1, 2] }), "p=1", 1],
    ["constants in a nullable field", nullable({ oneOf: [{ const: 1 }, { const: 2 }] }), "p=2", 2],
    ["numbers of two kinds", { oneOf: [{ const: 0.5 }, { type: "integer" }] }, "p=3", 3],
    ["numbers listed beside null", { enum: [1, 2, null] }, "p=1", 1],
    ["a nullable list, by its name again", nullable(list), "p=a&p=b", ["a", "b"]],
    ["a nullable list with one choice", nullable(list), "p=b", ["b"]],
    ["a nullable list, in brackets", nullable(list), "p[]=a&p[]=b", ["a", "b"]],
  ])("reads %s as validation takes them", (_name, node, body, expected) => {
    const form = field(node);
    const data = new FormData();
    for (const [name, value] of new URLSearchParams(body)) data.append(name, value);
    for (const given of [body, new URLSearchParams(body), data]) {
      const value = form.fromFormData(given);
      expect(value).toEqual({ p: expected });
      expect(form.validate(value).issues).toBeUndefined();
    }
  });

  test("leaves a text of two kinds, or of neither, as it was posted", () => {
    expect(field({ oneOf: [{ const: 1 }, { const: "a" }] }).fromFormData("p=1")).toEqual({
      p: "1",
    });
    expect(field({ oneOf: [{ const: 1 }, { const: 2 }] }).fromFormData("p=one")).toEqual({
      p: "one",
    });
    expect(field({ oneOf: [{ const: "1" }, { const: "2" }] }).fromFormData("p=1")).toEqual({
      p: "1",
    });
    expect(field({ enum: [1, "1"] }).fromFormData("p=1")).toEqual({ p: "1" });
    // Which of two list shapes a name fills is for validation to say, so it is read as one text.
    const shapes = {
      oneOf: [
        { ...list, maxItems: 0 },
        { ...list, minItems: 2 },
      ],
    };
    expect(field(shapes).fromFormData("p=a&p=b")).toEqual({ p: "b" });
  });

  test("an empty text is null for a nullable choice, and nothing for a nullable list", () => {
    expect(field(nullable({ enum: [1, 2] })).fromFormData("p=")).toEqual({ p: null });
    expect(field(nullable(list)).fromFormData("p=")).toEqual({});
  });

  test("a server action gets them too", async () => {
    const seen: unknown[] = [];
    const submit = formAction(field({ oneOf: [{ const: 1 }, { const: 2 }] }), (value) => {
      seen.push(value);
    });
    const data = new FormData();
    data.append("p", "2");
    await submit(initialFormState as never, data);
    expect(seen).toEqual([{ p: 2 }]);
  });

  test("a schema that comes back to itself ends", () => {
    const s = setup({
      form: {
        hash: "f1",
        type: "object",
        properties: { p: { schema: "loop" } },
      } as DatafileSchema,
      loop: { hash: "l1", oneOf: [{ schema: "loop" }, { const: null }] } as DatafileSchema,
    });
    expect(s.get("form").fromFormData("p=1")).toEqual({ p: "1" });
  });
});

type IsExact<TActual, TExpected> = [TActual] extends [TExpected]
  ? [TExpected] extends [TActual]
    ? true
    : false
  : false;

function expectExactType<T extends true>(value: T): void {
  expect(value).toBe(true);
}

describe("shapes of form data", () => {
  const body = "email=a%20b%2Bc&tags=x&tags=y+z&invites.0.admin=on";
  const expected = { email: "a b+c", tags: ["x", "y z"], invites: [{ admin: true }] };

  test("FormData, URLSearchParams, a raw urlencoded body and pairs in order read alike", () => {
    const invites = setup().get("invites");
    const form = new FormData();
    for (const [name, value] of new URLSearchParams(body)) form.append(name, value);

    expect(invites.fromFormData(form)).toEqual(expected);
    expect(invites.fromFormData(new URLSearchParams(body))).toEqual(expected);
    expect(invites.fromFormData(body)).toEqual(expected);
    expect(
      invites.fromFormData([
        ["email", "a b+c"],
        ["tags", "x"],
        ["tags", "y z"],
        ["invites.0.admin", "on"],
      ]),
    ).toEqual(expected);
    // Any iterable of pairs, such as a Map, and a body with the query's leading `?`, as URLSearchParams reads it.
    expect(invites.fromFormData(new Map([["email", "a"]]))).toEqual({ email: "a" });
    expect(invites.fromFormData("?email=a")).toEqual({ email: "a" });
    expect(invites.fromFormData("")).toEqual({});
    expect(invites.fromFormData([])).toEqual({});
  });

  test("a raw body decodes exactly as URLSearchParams does", () => {
    const invites = setup().get("invites");
    // A plus is a space, a bad escape stays as it is and an incomplete UTF-8 sequence is U+FFFD.
    expect(invites.fromFormData("email=%zz+%E2%82")).toEqual({ email: "%zz \uFFFD" });
  });

  test("anything else is a TypeError naming what it takes", () => {
    const invites = setup().get("invites");
    const message =
      "fromFormData takes FormData, URLSearchParams, a urlencoded string or [name, value] pairs";
    for (const data of [{ email: "a" }, null, undefined, 42, [["email"]], ["email=a"]])
      expect(() => invites.fromFormData(data as never)).toThrow(new TypeError(message));
  });
});

describe("files in form data", () => {
  test("an empty file input, a file with no name and nothing in it, reads as an empty text does", () => {
    const s = setup();
    const data = new FormData();
    // What a browser posts for a file input nobody used.
    data.append("name", new File([], ""));
    data.append("invites.0.email", new File([], ""));
    expect(s.get("prefs").fromFormData(data)).toEqual({
      notifications: { email: false, sms: false },
    });
    expect(s.get("invites").fromFormData(data)).toEqual({ invites: [{ admin: false }] });

    // A file someone chose stays as it is, for the rules to judge.
    const chosen = new FormData();
    const file = new File(["x"], "about.txt");
    chosen.append("name", file);
    expect((s.get("prefs").fromFormData(chosen) as { name: unknown }).name).toBe(file);
    const empty = new FormData();
    const named = new File([], "empty.txt");
    empty.append("name", named);
    expect((s.get("prefs").fromFormData(empty) as { name: unknown }).name).toBe(named);
  });
});

describe("text and files by the type they fill", () => {
  const form = () =>
    setup({
      form: {
        hash: "f1",
        type: "object",
        properties: {
          text: { type: "string" },
          amount: { type: "number" },
          count: { type: "integer" },
        },
      } as DatafileSchema,
    }).get("form");

  test("a text field keeps the words a box would read as yes or no", () => {
    for (const text of ["on", "true", "false"])
      expect(form().fromFormData(`text=${text}`)).toEqual({ text });
  });

  test("a number as large as an exponent writes it is read as a number", () => {
    expect(form().fromFormData("amount=1e300")).toEqual({ amount: 1e300 });
  });

  test("a file posted to a number field stays a file, for its rules to refuse", () => {
    const data = new FormData();
    const file = new File(["1"], "amount.txt");
    data.append("amount", file);
    data.append("count", file);
    const value = form().fromFormData(data) as Record<string, unknown>;

    expect(value.amount).toBe(data.get("amount"));
    expect(value.count).toBe(data.get("count"));
    expect(form().validate(value).issues).toHaveLength(2);
  });
});

describe("boxes and questions in form data", () => {
  test("only a field that renders as a box reads a missing answer as false", () => {
    const s = setup({
      answers: {
        hash: "q1",
        type: "object",
        properties: {
          newsletter: { type: "boolean" },
          acceptTerms: { const: true },
          smoker: { enum: [true, false] },
          pregnant: { type: "boolean", enum: [true, false] },
        },
        required: ["smoker"],
      } as DatafileSchema,
    });
    const answers = s.get("answers");

    const unanswered = answers.fromFormData("");
    expect(unanswered).toEqual({ newsletter: false, acceptTerms: false });
    expect(
      (answers.validate(unanswered).issues || []).map(({ code, path }) => [code, path.join(".")]),
    ).toEqual([
      ["required", "smoker"],
      ["const", "acceptTerms"],
    ]);
    // A question's answers are read from their text, as radio buttons post them.
    expect(answers.fromFormData("smoker=false&pregnant=true&acceptTerms=on")).toEqual({
      newsletter: false,
      acceptTerms: true,
      smoker: false,
      pregnant: true,
    });
  });
});

describe("rows in form data", () => {
  test("a list's rows come in index order, numbered from 0, so a removed row leaves no gap", () => {
    // A cart whose middle rows were removed keeps every row it posts, the mug included.
    expect(read("invites", "email=a&invites.0.email=x&invites.4.email=y").invites).toEqual([
      { email: "x", admin: false },
      { email: "y", admin: false },
    ]);
    expect(read("invites", "email=a&invites.3.email=y").invites).toEqual([
      { email: "y", admin: false },
    ]);
    // A far index is one row, wherever it is, since rows are no more than the names posted.
    expect(read("invites", "email=a&invites.5000000.email=x")).toEqual({
      email: "a",
      invites: [{ email: "x", admin: false }],
    });
    expect(read("invites", "tags.100000000=x")).toEqual({ tags: ["x"] });
    // In any order.
    expect(
      read("invites", "email=a&invites.2.email=c&invites.0.email=a&invites.1.email=b").invites,
    ).toEqual([
      { email: "a", admin: false },
      { email: "b", admin: false },
      { email: "c", admin: false },
    ]);
    expect(
      read("invites", "grid.1.cells.0.x=c&grid.0.cells.1.x=b&grid.0.cells.0.x=a").grid,
    ).toEqual([{ cells: [{ x: "a" }, { x: "b" }] }, { cells: [{ x: "c" }] }]);
    // Rows by index come first, then those added by a name given again or by [], in order.
    expect(read("invites", "tags=x&tags.5=y&tags[]=z").tags).toEqual(["y", "x", "z"]);
  });

  test("every row posted stays: an empty row is an empty object, and an empty item an empty string", () => {
    expect(read("invites", "email=a&invites.3.email=&invites.7.email=b").invites).toEqual([
      { admin: false },
      { email: "b", admin: false },
    ]);
    // An item of a list of values is a value, so an issue lands beside the input that holds it.
    expect(read("invites", "tags.0=&tags.1=12&tags.2=ok").tags).toEqual(["", "12", "ok"]);
    // A name given again adds no item for an empty text.
    expect(read("invites", "tags=&tags=x").tags).toEqual(["x"]);
  });

  test("an all empty row of nullable objects is kept, so the rows after it keep their place", () => {
    const s = setup({
      team: {
        hash: "t1",
        type: "object",
        properties: {
          people: {
            type: "array",
            items: {
              oneOf: [
                {
                  type: "object",
                  properties: { name: { type: "string" }, age: { type: "integer" } },
                },
                { const: null },
              ],
            },
          },
        },
      } as DatafileSchema,
    });

    expect(s.get("team").fromFormData("people.0.name=&people.1.name=Bo")).toEqual({
      people: [{}, { name: "Bo" }],
    });
    expect(s.get("team").fromFormData("people.3.age=&people.7.name=Bo")).toEqual({
      people: [{}, { name: "Bo" }],
    });
  });

  test("formAction answers with the rows as read, so a form drawn from them again stays in step", async () => {
    const s = setup();
    const action = formAction(s.get("invites"), () => ({}));
    const state = await action(
      initialFormState,
      new URLSearchParams("invites.0.email=&invites.5.email=b&tags.2=x"),
    );
    // `email` is required, so the submit fails, and its issue names the row as read.
    expect(state.ok).toBe(false);
    expect(state.values).toEqual({
      invites: [{ admin: false }, { email: "b", admin: false }],
      tags: ["x"],
    });
    expect(state.errors.fieldErrors).toEqual({ email: ['Value at "email" is required.'] });
  });
});

describe("rows a name adds or places", () => {
  const sheet = () =>
    setup({
      sheet: {
        hash: "s1",
        type: "object",
        properties: {
          matrix: { type: "array", items: { type: "array", items: { type: "string" } } },
          people: {
            type: "array",
            items: { type: "object", properties: { email: { type: "string" } } },
          },
        },
      } as DatafileSchema,
    }).get("sheet");

  test("each name through `[]` adds a row of its own", () => {
    expect(sheet().fromFormData("people[].email=a&people[].email=b")).toEqual({
      people: [{ email: "a" }, { email: "b" }],
    });
  });

  test("a row of objects named itself with an empty text is kept as an empty row", () => {
    expect(sheet().fromFormData("people.0=")).toEqual({ people: [{}] });
  });

  test("an empty text in a list of lists is an item only where its index names one", () => {
    expect(sheet().fromFormData("matrix.0.0=")).toEqual({ matrix: [[""]] });
    expect(sheet().fromFormData("matrix.0[]=")).toEqual({});
  });

  test("a name ending in `[]` adds one row, even to a list of lists", () => {
    expect(sheet().fromFormData("matrix[]=a")).toEqual({ matrix: ["a"] });
    expect(sheet().fromFormData("matrix.0=a")).toEqual({ matrix: [["a"]] });
  });
});

describe("names in form data", () => {
  test("a name that would reach an object's prototype is left out", () => {
    const labels = {
      l1: {
        hash: "l1",
        type: "object",
        properties: { open: { type: "object", additionalProperties: { type: "string" } } },
      },
    } as unknown as Record<string, DatafileSchema>;
    const handle = setup({ labels: labels.l1 }).get("labels");
    const value = handle.fromFormData(
      "open.__proto__=x&open.constructor=y&open.prototype=z&open.colour=red&__proto__.admin=true",
    ) as Record<string, any>;
    expect(value).toEqual({ open: { colour: "red" } });
    expect(Object.keys(value.open)).toEqual(["colour"]);
    expect(({} as Record<string, unknown>).admin).toBeUndefined();
  });

  test("a key with a dot is quoted in brackets, as field takes it", () => {
    const prefs = {
      hash: "n1",
      type: "object",
      properties: {
        events: { type: "object", additionalProperties: { type: "boolean" } },
      },
    } as unknown as DatafileSchema;
    const handle = setup({ prefs }).get("prefs");
    expect(
      handle.fromFormData("events[\"member.joined\"]=on&events['team.left']=false&events.a.b=on"),
    ).toEqual({ events: { "member.joined": true, "team.left": false } });
    expect(handle.field('events["member.joined"]').validate("yes").issues).toMatchObject([
      { code: "type", path: [] },
    ]);
    expect(handle.validate({ events: { "member.joined": "yes" } }).issues).toMatchObject([
      { code: "type", path: ["events", "member.joined"] },
    ]);
  });
});

describe("checkboxes in form data", () => {
  test("a number no number can hold stays the text it was, so its rules refuse it", () => {
    const schemas = {
      order: {
        hash: "o1",
        type: "object",
        properties: { id: { type: "integer" }, weight: { type: "number" } },
      },
    } as Record<string, DatafileSchema>;
    const order = setup(schemas).get("order");
    const read = (query: string) => order.fromFormData(new URLSearchParams(query));
    expect(read("id=9007199254740991&weight=1e3")).toEqual({ id: 9007199254740991, weight: 1000 });
    // An ID rounded to another one would pass and be stored.
    expect(read("id=12345678901234567890&weight=1e999")).toEqual({
      id: "12345678901234567890",
      weight: "1e999",
    });
    expect(order.validate(read("id=12345678901234567890")).issues).toMatchObject([
      { code: "type", path: ["id"] },
    ]);
    // Too precise for a double, which is what a number is.
    expect(read("weight=0.1234567890123456789")).toEqual({ weight: 0.12345678901234568 });
  });

  test("an integer reads a sign and digits, and a number a decimal with a point and an exponent", () => {
    const schemas = {
      order: {
        hash: "o1",
        type: "object",
        properties: { income: { type: "integer" }, weight: { type: "number" } },
      },
    } as Record<string, DatafileSchema>;
    const order = setup(schemas).get("order");
    const income = (text: string) =>
      order.fromFormData([["income", text]] as [string, string][]) as { income?: unknown };
    const weight = (text: string) =>
      order.fromFormData([["weight", text]] as [string, string][]) as { weight?: unknown };
    // Fifty five thousand as a Dutch or German reader writes it is never fifty five.
    expect(["55000", " -12 ", "+7", "00012"].map((text) => income(text).income)).toEqual([
      55000, -12, 7, 12,
    ]);
    expect(
      ["55.000", "55,000", "1e3", ".5", "5.", "1.5", "0x10"].map((text) => income(text).income),
    ).toEqual(["55.000", "55,000", "1e3", ".5", "5.", "1.5", "0x10"]);
    expect(["1e3", ".5", "5.", "-1.5E-2"].map((text) => weight(text).weight)).toEqual([
      1000, 0.5, 5, -0.015,
    ]);
    expect(["55,5", "1_000", "Infinity", "0x10"].map((text) => weight(text).weight)).toEqual([
      "55,5",
      "1_000",
      "Infinity",
      "0x10",
    ]);
    expect(order.validate(income("55.000")).issues).toMatchObject([
      { code: "type", path: ["income"] },
    ]);
  });

  test("what a failed submit leaves out of a list leaves no hole in it", async () => {
    const left = async (path: string) => {
      const action = formAction(setup({ invites }).get("invites"), () => ({}), {
        omit: [path] as never,
      });
      const data = new URLSearchParams("invites.0.email=a&invites.1.email=b&tags=x");
      const state: unknown = await action(data);
      return (state as { values: { invites: unknown } }).values.invites;
    };
    expect(await left("invites[]")).toEqual([]);
    expect(await left("invites.0")).toEqual([{ email: "b", admin: false }]);
    expect(await left("invites[].email")).toEqual([{ admin: false }, { admin: false }]);
  });

  test("a required object made only of checkboxes reads as unchecked when nothing under it is sent", () => {
    const s = setup();
    const value = s.get("prefs").fromFormData(new URLSearchParams("name=Ada"));

    expect(value).toEqual({
      name: "Ada",
      notifications: { email: false, sms: false },
      // An optional object nothing was posted for stays absent, whatever it requires.
    });
    expect(s.get("prefs").validate(value)).toEqual({ value });
    // One something was posted for is read at every depth, a required list as [].
    expect(read("prefs", "settings.privacy.public=on").settings).toEqual({
      privacy: { public: true },
      topics: [],
    });

    expect(read("prefs", "notifications.sms=on").notifications).toEqual({
      email: false,
      sms: true,
    });
  });

  test("an optional object nothing was posted for is never filled in, whatever it requires", () => {
    const s = setup({
      cart: {
        hash: "c1",
        type: "object",
        properties: {
          note: { type: "string" },
          delivery: {
            type: "object",
            properties: { slots: { type: "array", minItems: 1, items: { type: "string" } } },
            required: ["slots"],
          },
          marketing: {
            type: "object",
            properties: { consent: { const: true }, channel: { type: "string" } },
          },
          gift: { schema: "gift" },
          maybe: { oneOf: [{ schema: "gift" }, { const: null }] },
        },
      } as DatafileSchema,
      gift: {
        hash: "g1",
        type: "object",
        properties: { wrap: { type: "boolean" } },
      } as DatafileSchema,
    });
    const cart = s.get("cart");

    const read = cart.fromFormData("note=Hi");
    expect(read).toEqual({ note: "Hi" });
    expect(cart.validate(read)).toEqual({ value: read });
    // A group someone touched is read whole, so an unticked box it requires to be ticked fails.
    const touched = cart.fromFormData("note=Hi&marketing.channel=email&gift.wrap=on");
    expect(touched).toEqual({
      note: "Hi",
      marketing: { consent: false, channel: "email" },
      gift: { wrap: true },
    });
    expect(cart.validate(touched).issues![0]).toMatchObject({
      code: "const",
      path: ["marketing", "consent"],
    });
  });

  test("a schema that requires itself is filled in once, rather than without end", () => {
    const nest = {
      hash: "n1",
      type: "object",
      properties: { agreed: { type: "boolean" }, inner: { schema: "nest" } },
      required: ["inner"],
    } as DatafileSchema;

    expect(setup({ nest }).get("nest").fromFormData("")).toEqual({ agreed: false });
  });

  test("a schema that references itself is not filled in below itself, in a view too", () => {
    const s = setup();
    const handle = s.get("person");

    expect(handle.fromFormData(new URLSearchParams("name=Ada"))).toEqual({
      name: "Ada",
      active: false,
    });
    expect(handle.withInput({}).fromFormData(new URLSearchParams("name=Ada"))).toEqual({
      name: "Ada",
      active: false,
    });
    const managed = { name: "Ada", active: false, manager: { name: "Grace", active: false } };
    const data = new URLSearchParams("name=Ada&manager.name=Grace");
    expect(handle.fromFormData(data)).toEqual(managed);
    expect(handle.withInput({}).fromFormData(data)).toEqual(managed);
  });
});

describe("variants in form data", () => {
  const payment = {
    type: "object",
    properties: { reference: { type: "string" } },
    oneOf: [
      {
        type: "object",
        properties: { method: { const: "card" }, cardToken: { type: "string" } },
        required: ["method", "cardToken"],
      },
      {
        type: "object",
        properties: {
          method: { const: "bank" },
          iban: { type: "string", minLength: 4 },
          days: { type: "integer" },
          urgent: { type: "boolean" },
        },
        required: ["method", "iban"],
      },
    ],
  };
  const order = (extra: object): DatafileSchema =>
    ({
      hash: JSON.stringify(extra),
      type: "object",
      properties: {
        total: { type: "integer", ...("total" in extra ? (extra as any).total : {}) },
        payment,
        refunds: { type: "array", items: payment },
      },
      ...("mutations" in extra ? { mutations: (extra as any).mutations } : {}),
    }) as unknown as DatafileSchema;
  const always = {
    key: "always",
    conditions: "*",
    operations: [{ op: "set", path: ["properties", "total", "minimum"], value: 1 }],
  };

  // A rule read from elsewhere, or a mutation that always applies, describes the schema for no value.
  test.each([
    ["as written", {}],
    ["with a limit it reads", { total: { minimum: { attribute: "least", ifMissing: "skip" } } }],
    ["with a mutation that always applies", { mutations: [always] }],
  ])("the fields of the one chosen are read, %s", async (_name, extra) => {
    const f = createFeaturevisor({
      datafile: {
        schemaVersion: "4",
        revision: "1",
        segments: {},
        features: {},
        schemas: { order: order(extra) },
      } as unknown as DatafileContent,
      logLevel: "fatal",
    });
    const handle = createSchemas(f).get("order") as any;
    const data = () =>
      new URLSearchParams(
        "total=5&payment.method=bank&payment.iban=NL91&payment.days=3&payment.cardToken=old" +
          "&refunds.0.method=card&refunds.0.cardToken=tok",
      );
    const read = {
      total: 5,
      payment: { method: "bank", iban: "NL91", days: 3, cardToken: "old", urgent: false },
      refunds: [{ method: "card", cardToken: "tok" }],
    };

    expect(handle.fromFormData(data())).toEqual(read);
    // The data says which one, whatever the view's values do.
    expect(handle.withInput({ payment: { method: "card" } }).fromFormData(data())).toEqual(read);

    const saved: any[] = [];
    const state = await formAction(handle, (value) => void saved.push(value))(
      initialFormState,
      data(),
    );
    expect(state.ok).toBe(true);
    expect(saved[0].payment).toEqual({ method: "bank", iban: "NL91", days: 3, urgent: false });

    // A field outside any value is judged, in every row alike too. In a form that chose another, it is not there.
    const codes = (field: any) => (field.validate("x").issues || []).map(({ code }: any) => code);
    expect(codes(handle.field("payment.iban"))).toEqual(["minLength"]);
    expect(codes(handle.field("refunds[].iban"))).toEqual(["minLength"]);
    const view = handle.withInput({ payment: { method: "card" }, refunds: [{ method: "card" }] });
    expect(codes(view.field("refunds[].iban"))).toEqual(["minLength"]);
    expect(codes(view.field("payment.iban"))).toEqual([]);
    expect(codes(view.field("refunds.0.iban"))).toEqual([]);
  });
});

describe("a field several variants share", () => {
  const answer = {
    type: "object",
    properties: { kind: { type: "string" } },
    oneOf: [
      {
        type: "object",
        properties: { kind: { type: "string", const: "yesNo" }, value: { type: "boolean" } },
        required: ["kind", "value"],
      },
      {
        type: "object",
        properties: { kind: { type: "string", const: "scale" }, value: { type: "integer" } },
        required: ["kind", "value"],
      },
    ],
    required: ["kind"],
  };
  const payment = {
    type: "object",
    oneOf: [
      {
        type: "object",
        properties: { method: { const: "card" }, number: { type: "integer" } },
        required: ["method", "number"],
      },
      {
        type: "object",
        properties: {
          method: { const: "bank" },
          number: { type: "string", pattern: "^[0-9]{4,}$" },
        },
        required: ["method", "number"],
      },
    ],
  };
  const questionnaire = {
    hash: "q1",
    type: "object",
    properties: { single: answer, rows: { type: "array", items: answer }, payment },
  } as unknown as DatafileSchema;

  test("is read by the variant the value chooses, whatever the order of names", () => {
    const s = setup({ questionnaire });
    const handle = s.get("questionnaire");

    expect(handle.fromFormData("single.kind=scale&single.value=4")).toEqual({
      single: { kind: "scale", value: 4 },
    });
    expect(handle.fromFormData("single.value=on&single.kind=yesNo")).toEqual({
      single: { kind: "yesNo", value: true },
    });
    const rows = handle.fromFormData(
      "rows.0.kind=scale&rows.0.value=4&rows.1.value=true&rows.1.kind=yesNo",
    );
    expect(rows).toEqual({
      rows: [
        { kind: "scale", value: 4 },
        { kind: "yesNo", value: true },
      ],
    });
    expect(handle.validate(rows)).toEqual({ value: rows });
    // Leading zeros of an account number stay, since the bank's number is text.
    expect(handle.fromFormData("payment.number=0042&payment.method=bank")).toEqual({
      payment: { method: "bank", number: "0042" },
    });
    expect(handle.fromFormData("payment.method=card&payment.number=0042")).toEqual({
      payment: { method: "card", number: 42 },
    });
  });
});

describe("form data under mutations", () => {
  // Card and PayPal for everyone, an invoice for business accounts, and Klarna, with a birth
  // date, where the order ships to Germany, each a variant a mutation appends.
  const checkout = {
    hash: "c1",
    type: "object",
    properties: {
      country: { type: "string" },
      payment: { schema: "payment" },
    },
    required: ["payment"],
    mutations: [
      {
        key: "klarna",
        conditions: [{ input: "country", operator: "equals", value: "de" }],
        operations: [
          {
            op: "append",
            path: ["properties", "payment", "oneOf"],
            value: {
              type: "object",
              properties: {
                method: { type: "string", const: "klarna" },
                birthDate: { type: "string" },
                newsletter: { type: "boolean" },
              },
              required: ["method", "birthDate"],
            },
          },
        ],
      },
    ],
  };
  const payment = {
    hash: "p1",
    oneOf: [
      {
        type: "object",
        properties: { method: { type: "string", const: "card" }, cardToken: { type: "string" } },
        required: ["method", "cardToken"],
      },
      {
        type: "object",
        properties: { method: { type: "string", const: "paypal" } },
        required: ["method"],
      },
    ],
    mutations: [
      {
        key: "invoice",
        conditions: "business",
        operations: [
          {
            op: "append",
            path: ["oneOf"],
            value: {
              type: "object",
              properties: {
                method: { type: "string", const: "invoice" },
                company: { type: "string" },
                seats: { type: "integer" },
              },
              required: ["method", "company"],
            },
          },
        ],
      },
    ],
  };
  function shop() {
    const f = createFeaturevisor({
      datafile: {
        schemaVersion: "4",
        revision: "1",
        segments: {
          business: {
            hash: "b1",
            conditions: [{ attribute: "accountType", operator: "equals", value: "business" }],
          },
        },
        features: {},
        variables: {},
        schemas: { checkout, payment },
      } as unknown as DatafileContent,
      logLevel: "fatal",
    });
    return { f, s: createSchemas(f) };
  }
  const business = { accountType: "business" };

  test("reads the fields a mutation brings for the context and for what it read", () => {
    const { s } = shop();
    const handle = s.get("checkout");
    const invoice = "payment.method=invoice&payment.company=Acme&payment.seats=5";

    // Without the context, no invoice exists, so its fields are names the schema lacks.
    expect(handle.fromFormData(invoice)).toEqual({ payment: { method: "invoice" } });
    expect(handle.fromFormData(invoice, { context: business })).toEqual({
      payment: { method: "invoice", company: "Acme", seats: 5 },
    });
    // Klarna's birth date and its box are read once the country read says Germany.
    expect(
      handle.fromFormData("country=de&payment.method=klarna&payment.birthDate=1990-01-31"),
    ).toEqual({
      country: "de",
      payment: { method: "klarna", birthDate: "1990-01-31", newsletter: false },
    });
    expect(
      handle.fromFormData("country=nl&payment.method=klarna&payment.birthDate=1990-01-31"),
    ).toEqual({ country: "nl", payment: { method: "klarna" } });
  });

  test("formAction reads with its context, so a business can pay by invoice", async () => {
    const { s } = shop();
    const paid: unknown[] = [];
    const action = formAction(s.get("checkout"), (value) => void paid.push(value), {
      context: () => business,
    });

    const state = await action(new URLSearchParams("payment.method=invoice&payment.company=Acme"));

    expect(state).toMatchObject({ ok: true });
    expect(paid).toEqual([{ payment: { method: "invoice", company: "Acme" } }]);
  });

  test("a handle follows the instance's context too", () => {
    const { f, s } = shop();
    f.setContext(business);
    expect(
      s.get("checkout").fromFormData("payment.method=invoice&payment.company=Acme&payment.seats=5"),
    ).toEqual({ payment: { method: "invoice", company: "Acme", seats: 5 } });
  });
});

describe("reading form data again", () => {
  // `b` is a field once `a` is there, and `a` goes once `b` is there, so readings can go round.
  const turns = {
    hash: "t1",
    type: "object",
    properties: { a: { type: "integer" }, c: { type: "string" } },
    mutations: [
      {
        key: "bringsB",
        conditions: [{ input: "a", operator: "exists" }],
        operations: [{ op: "set", path: ["properties", "b"], value: { type: "integer" } }],
      },
      {
        key: "dropsA",
        conditions: [{ input: "b", operator: "exists" }],
        operations: [{ op: "remove", path: ["properties", "a"] }],
      },
    ],
  } as unknown as DatafileSchema;

  // A gift line gains a message, a wrap count and a box, by a mutation on the line itself.
  const giftLine = {
    type: "object",
    properties: {
      kind: { type: "string", enum: ["plain", "gift"] },
      qty: { type: "integer" },
    },
    required: ["kind"],
    mutations: [
      {
        key: "giftLine",
        conditions: [{ input: "kind", operator: "equals", value: "gift" }],
        operations: [
          { op: "set", path: ["properties", "message"], value: { type: "string", minLength: 1 } },
          { op: "set", path: ["properties", "wraps"], value: { type: "integer", minimum: 1 } },
          { op: "set", path: ["properties", "card"], value: { type: "boolean" } },
          { op: "append", path: ["required"], value: "message" },
        ],
      },
    ],
  };
  const cart = {
    hash: "c1",
    type: "object",
    properties: {
      lines: { type: "array", items: giftLine },
      byId: { type: "object", additionalProperties: giftLine },
    },
    required: ["lines"],
  } as unknown as DatafileSchema;

  test("each row and each open value is read under the mutations its own value brings", async () => {
    const s = setup({ cart });
    const handle = s.get("cart");

    const read = handle.fromFormData(
      "lines.0.kind=plain&lines.0.qty=1&lines.1.kind=gift&lines.1.message=Happy+birthday&lines.1.wraps=2" +
        "&byId.a1.kind=gift&byId.a1.message=Hi&byId.b2.kind=plain&byId.b2.message=No",
    );
    expect(read).toEqual({
      lines: [
        { kind: "plain", qty: 1 },
        { kind: "gift", message: "Happy birthday", wraps: 2, card: false },
      ],
      byId: { a1: { kind: "gift", message: "Hi", card: false }, b2: { kind: "plain" } },
    });
    expect(handle.validate(read)).toEqual({ value: read });

    // Rows posted under far indexes, in any order, are read by their own values too.
    expect(
      handle.fromFormData(
        "lines.9.message=Later&lines.4.kind=plain&lines.9.kind=gift&lines.7.qty=x&lines.4.message=No",
      ),
    ).toEqual({
      lines: [{ kind: "plain" }, { qty: "x" }, { kind: "gift", message: "Later", card: false }],
    });

    const saved: unknown[] = [];
    const state = await formAction(
      handle,
      (value) => void saved.push(value),
    )(new URLSearchParams("lines.0.kind=gift&lines.0.message=Hi&lines.0.wraps=1"));
    expect(state).toMatchObject({ ok: true });
    expect(saved).toEqual([{ lines: [{ kind: "gift", message: "Hi", wraps: 1, card: false }] }]);
  });

  test("a row inside a row is read by its own value, whatever indexes either was posted under", () => {
    const line = {
      type: "object",
      properties: { kind: { type: "string" }, amount: { type: "string" } },
      mutations: [
        {
          key: "counted",
          conditions: [{ input: "kind", operator: "equals", value: "count" }],
          operations: [{ op: "set", path: ["properties", "amount"], value: { type: "integer" } }],
        },
      ],
    };
    const order = {
      hash: "o1",
      type: "object",
      properties: {
        boxes: {
          type: "array",
          items: { type: "object", properties: { lines: { type: "array", items: line } } },
        },
      },
    } as unknown as DatafileSchema;

    expect(
      setup({ order })
        .get("order")
        .fromFormData(
          "boxes.3.lines.7.kind=count&boxes.3.lines.7.amount=5" +
            "&boxes.1.lines.2.kind=note&boxes.1.lines.2.amount=6" +
            "&boxes.3.lines.4.kind=note&boxes.3.lines.4.amount=7",
        ),
    ).toEqual({
      boxes: [
        { lines: [{ kind: "note", amount: "6" }] },
        {
          lines: [
            { kind: "note", amount: "7" },
            { kind: "count", amount: 5 },
          ],
        },
      ],
    });
  });

  test("starts from no input, whatever a view holds, and stops at a reading it has seen before", () => {
    const s = setup({ turns });
    const handle = s.get("turns");
    const body = "a=1&b=2&c=x";

    const read = handle.fromFormData(body);
    expect(read).toEqual({ a: 1, c: "x" });
    for (const input of [{ a: 1, b: 2 }, { b: 2 }, { a: 1 }, { c: "y" }])
      expect(handle.withInput(input).fromFormData(body)).toEqual(read);
  });
});

describe("formAction calls", () => {
  test("it takes the form data alone, as a form's action passes it, or after the previous state", async () => {
    const s = setup();
    const seen: unknown[] = [];
    const action = formAction(s.get("prefs"), (value, { previousState }) => {
      seen.push(previousState);
      return { saved: (value as { name?: string }).name };
    });
    const data = new FormData();
    data.append("name", "Ada");
    const passed = { ok: true, errors: { formErrors: [], fieldErrors: {} }, saved: "Ada" };

    // It answers as ever, though a form's action ignores the answer.
    expect(await action(data)).toEqual(passed);
    expect(seen[0]).toBe(initialFormState);
    expect(await action(new URLSearchParams("name=Grace"))).toEqual({ ...passed, saved: "Grace" });

    const previous = await action(initialFormState, data);
    expect(previous).toEqual(passed);
    expect(await action(previous, data)).toEqual(passed);
    expect(seen[3]).toBe(previous);

    // It types as a form's action, and useActionState infers its state from the call after one.
    const asFormAction: (formData: FormData) => void | Promise<void> = action;
    expectExactType<
      IsExact<
        Parameters<typeof action>,
        [
          FormActionState<{ saved: string | undefined }>,
          FormData | URLSearchParams | string | Iterable<readonly [string, string]>,
        ]
      >
    >(true);
    void asFormAction;
    // Type checked only, since a hook runs in a component.
    const inComponent = () => {
      const [state, dispatch] = React.useActionState(action, initialFormState);
      expectExactType<
        IsExact<
          Parameters<typeof dispatch>,
          [FormData | URLSearchParams | string | Iterable<readonly [string, string]>]
        >
      >(true);
      return [state.ok, dispatch];
    };
    void inComponent;
  });

  test("an action's own issues are translated as validation's are, and the action gets the context", async () => {
    const f = createFeaturevisor({
      datafile: {
        schemaVersion: "4",
        revision: "1",
        segments: {},
        features: {},
        variables: {},
        schemas: { prefs },
      } as unknown as DatafileContent,
      logLevel: "fatal",
    });
    const words: Record<string, Record<string, string>> = {
      nl: { "prefs.name.taken": "{name} is al bezet" },
    };
    const s = createSchemas(f, {
      translate: (issue, { context }) => {
        const template = words[context.locale as string]?.[issue.message];
        return template && template.replace("{name}", String(issue.params.name));
      },
    });
    const seen: unknown[] = [];
    const action = formAction(
      s.get("prefs"),
      (value, { context }) => {
        seen.push(context);
        return {
          issues: [
            {
              path: ["name"],
              code: "taken",
              message: "prefs.name.taken",
              params: { name: (value as { name: string }).name },
            },
          ],
        };
      },
      { context: (formData) => ({ locale: formData.get("locale") as string }) },
    );

    const state = await action(new URLSearchParams("name=Ada&locale=nl"));

    expect(seen).toEqual([{ locale: "nl" }]);
    expect(state).toMatchObject({
      ok: false,
      errors: { formErrors: [], fieldErrors: { name: ["Ada is al bezet"] } },
    });
    // Without a translation the key stays as it is.
    expect(await action(new URLSearchParams("name=Ada&locale=de"))).toMatchObject({
      errors: { fieldErrors: { name: ["prefs.name.taken"] } },
    });
  });

  test("it takes every shape fromFormData takes, and hands it on as URLSearchParams", async () => {
    const s = setup();
    const seen: unknown[] = [];
    const action = formAction(
      s.get("prefs"),
      (value, { formData, context }) => {
        seen.push([formData instanceof URLSearchParams, formData.get("name"), context]);
        return { saved: (value as { name?: string }).name };
      },
      { context: (formData) => ({ locale: formData.get("locale") as string }) },
    );

    expect(await action("name=Ada&locale=nl")).toMatchObject({ ok: true, saved: "Ada" });
    expect(
      await action(initialFormState, [
        ["name", "Grace"],
        ["locale", "en"],
      ]),
    ).toMatchObject({ ok: true, saved: "Grace" });
    expect(seen).toEqual([
      [true, "Ada", { locale: "nl" }],
      [true, "Grace", { locale: "en" }],
    ]);
    await expect(action(5 as never)).rejects.toThrow(
      "formAction takes FormData, URLSearchParams, a urlencoded string or [name, value] pairs",
    );
  });

  test("an action's own issues fill their placeholders and carry the field's title, as validation's do", async () => {
    const titled = {
      ...prefs,
      properties: {
        ...prefs.properties,
        name: { type: "string", annotations: { title: "Display name" } },
        tags: { type: "array", items: { type: "string" }, annotations: { title: "Tags" } },
      },
    } as DatafileSchema;
    const s = setup({ prefs: titled, address });
    const action = formAction(s.get("prefs"), (value) => ({
      issues: [
        {
          path: ["name"],
          message: "{title} {name} is taken",
          params: { name: (value as any).name },
        },
        { path: ["tags", 0], message: "{title}: {tag} is not allowed", params: { tag: "x" } },
        { path: [], message: "Try {when}", params: { when: "later" } },
        { path: ["name"], message: "{{literal}} {missing}" },
      ],
    }));

    const state = await action(initialFormState, new URLSearchParams("name=Ada&tags=x"));
    expect(state.errors).toEqual({
      formErrors: ["Try later"],
      fieldErrors: {
        name: ["Display name Ada is taken", "{literal} "],
        "tags.0": ["Tags: x is not allowed"],
      },
    });
  });

  test("an action fails the submit with issues of its own, and its initial state is typed by its answer", async () => {
    const s = setup();
    const action = formAction(
      s.get("prefs"),
      (value) =>
        (value as { name?: string }).name === "Ada"
          ? { issues: [{ path: ["name"], message: "That name is taken" }], retry: false }
          : { accountId: 7 },
      { omit: ["notifications"] as never },
    );

    const taken = await action(action.initialState, new URLSearchParams("name=Ada"));
    expect(taken).toMatchObject({
      ok: false,
      retry: false,
      errors: { formErrors: [], fieldErrors: { name: ["That name is taken"] } },
      values: { name: "Ada" },
    });
    expect("issues" in taken).toBe(false);
    expect("notifications" in (taken.values as object)).toBe(false);
    expect(await action(action.initialState, new URLSearchParams("name=Grace"))).toEqual({
      ok: true,
      accountId: 7,
      errors: { formErrors: [], fieldErrors: {} },
    });
    expect(action.initialState).toBe(initialFormState);

    // useActionState keeps what the action answers, with no issues in the state.
    const inComponent = () => {
      const [state] = React.useActionState(action, action.initialState);
      const id: number | undefined = state.accountId;
      // @ts-expect-error issues fail the submit and never reach the state
      void state.issues;
      return id;
    };
    void inComponent;
  });
});
