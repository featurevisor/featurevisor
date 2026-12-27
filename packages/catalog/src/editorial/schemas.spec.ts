import {
  adaptOperand,
  anything,
  askForSchemas,
  completeValue,
  findBranch,
  getBranches,
  getChoices,
  getFirstItem,
  getFirstValue,
  getOperandSchema,
  getOperators,
  getPropertySchema,
  getValueKind,
  listFields,
  listProperties,
  resolveSchema,
  settleBranch,
  shapeOf,
  type Read,
} from "./schemas";

const country = { type: "string", enum: ["nl", "de"], description: "Where we sell" };
const schemas: Record<string, Record<string, unknown>> = {
  country,
  address: {
    type: "object",
    properties: { street: { type: "string" }, country: { schema: "country" } },
    required: ["country"],
  },
  loop: { schema: "loop" },
};
const read: Read = (_kind, key) => schemas[key];

describe("a schema", () => {
  test("asks for all that it leads to before any of it is needed", () => {
    const asked: string[] = [];
    const ask: Read = (kind, key) => {
      asked.push(key);
      return read(kind, key);
    };
    const people = {
      type: "array",
      items: { type: "object", properties: { at: { schema: "address" } } },
    };
    askForSchemas({ oneOf: [people, { schema: "missing" }] }, ask);
    expect([...new Set(asked)]).toEqual(["address", "country", "missing"]);
    askForSchemas({ schema: "loop" }, read);
  });

  test("that refers to another is that one, with what it says itself on top", () => {
    expect(resolveSchema({ schema: "country", description: "Ours" }, read)).toEqual({
      ...country,
      description: "Ours",
    });
    expect(resolveSchema({ schema: "unknown" }, read)).toBeUndefined();
  });

  test("of what is made of others is made of theirs", () => {
    const definitions: Record<string, Record<string, unknown>> = {
      "variable:limit": { type: "integer", defaultValue: 3 },
      "variable:raw": { type: "json", defaultValue: "{}" },
      "variable:alias": { compose: "limit" },
      "feature:checkout": {
        variations: [{ value: "a" }, { value: "b" }],
        variablesSchema: { title: { type: "string", defaultValue: "" } },
      },
    };
    const readAll: Read = (kind, key) => definitions[`${kind}:${key}`];
    const composed = {
      compose: {
        limit: { variable: "alias" },
        raw: { variable: "raw" },
        on: { feature: "checkout" },
        variation: { feature: "checkout", variation: true },
        title: { feature: "checkout", variable: "title" },
        gone: { variable: "gone" },
      },
    };
    expect(resolveSchema({ compose: "alias" }, readAll)).toBe(definitions["variable:limit"]);
    expect(resolveSchema({ compose: "gone" }, readAll)).toBeUndefined();
    expect(getValueKind(getPropertySchema(composed, ["limit"], readAll))).toBe("number");
    expect(getChoices(getPropertySchema(composed, ["variation"], readAll))).toEqual(["a", "b"]);
    expect(getFirstValue(composed, readAll)).toEqual({
      limit: 0,
      raw: "",
      on: false,
      variation: "a",
      title: "",
      gone: "",
    });
  });

  test("that refers to itself comes to an end", () => {
    expect(() => resolveSchema({ schema: "loop" }, read)).not.toThrow();
  });

  test("has choices from whichever way it names them", () => {
    expect(getChoices(country)).toEqual(["nl", "de"]);
    expect(getChoices({ const: false })).toEqual([false]);
    expect(getChoices({ oneOf: [{ const: 1 }, { const: 2 }] })).toEqual([1, 2]);
    expect(getChoices({ oneOf: [{ type: "string" }] })).toBeUndefined();
  });

  test("tells what kind of value it is for, also by format or choices", () => {
    expect(getValueKind({ type: "string", format: "date-time" })).toBe("date");
    expect(getValueKind({ type: "string", format: "semver" })).toBe("semver");
    expect(getValueKind({ type: "integer" })).toBe("number");
    expect(getValueKind({ enum: [1, 2] })).toBe("number");
    expect(getValueKind({})).toBeUndefined();
  });

  test("is followed into its properties", () => {
    const user = { type: "object", properties: { address: { schema: "address" } } };
    expect(getPropertySchema(user, ["address", "country"], read)).toEqual(country);
    expect(getPropertySchema(user, ["address", "city"], read)).toBeUndefined();
    expect(listProperties(user, read)).toEqual(["address.street", "address.country"]);
  });

  test("has the fields of each of its forms, beside those that all of them have", () => {
    const form = (method: string, field: string) => ({
      type: "object",
      properties: { method: { const: method }, [field]: { type: "string" } },
    });
    const payment = {
      type: "object",
      properties: { method: { type: "string" }, billing: { schema: "address" } },
      oneOf: [form("card", "token"), form("bank", "iban")],
    };
    expect(listFields(payment, read)).toEqual([
      "method",
      "billing.street",
      "billing.country",
      "token",
      "iban",
    ]);
    expect(listFields({ type: "string" }, read)).toEqual([]);
  });
});

describe("a value", () => {
  test("starts with no more than is asked for", () => {
    expect(getFirstValue({ schema: "address" }, read)).toEqual({ country: "nl" });
    expect(getFirstValue({ type: "integer", minimum: 3 }, read)).toBe(3);
  });

  test("that is JSON starts as text of it, where it is kept as text", () => {
    expect(getFirstValue({ type: "json" }, read)).toBe("{}");
    expect(getFirstValue(anything([]), read)).toEqual([]);
  });

  test("gets what it lacks, and keeps what it has", () => {
    const list = { type: "object", properties: { home: { schema: "address" } } };
    const tones = { type: "string", enum: ["calm", "bold"] };
    expect(completeValue("", tones, read)).toBe("calm");
    expect(completeValue("loud", tones, read)).toBe("loud");
    expect(completeValue({ home: { street: "Bagshot Row" }, other: 1 }, list, read)).toEqual({
      home: { street: "Bagshot Row", country: "nl" },
      other: 1,
    });
  });
});

test("a shape can go by what its value says already", () => {
  const shape = { of: (value: unknown) => ({ type: typeof value }), noun: "part" };
  expect(shapeOf(shape, 3)).toMatchObject({ type: "number" });
  expect(shapeOf(country, "nl")).toBe(country);
});

describe("a schema of several kinds of value", () => {
  const link = { type: "object", properties: { href: { type: "string" } }, required: ["href"] };
  const idOrLink = { oneOf: [{ type: "string" }, link] };
  const pay = (method: string, more: string) => ({
    type: "object",
    properties: { method: { type: "string", const: method }, [more]: { type: "string" } },
    required: ["method", more],
  });
  const payment = {
    type: "object",
    properties: { reference: { type: "string" } },
    oneOf: [pay("card", "token"), pay("bank", "iban")],
  };

  test("is the one its value is of", () => {
    expect(findBranch(idOrLink, "/", read)).toBe(0);
    expect(findBranch(idOrLink, { href: "/" }, read)).toBe(1);
    expect(findBranch(payment, { method: "bank" }, read)).toBe(1);
    // One that fits none of them is still shown as something
    expect(findBranch(idOrLink, 3, read)).toBe(0);
  });

  test("has in each what all of them have, and a way to the others", () => {
    const [card, bank] = getBranches(payment, read)!;
    expect(Object.keys(card.properties as object)).toEqual(["reference", "method", "token"]);
    expect(card.properties).toMatchObject({ method: { enum: ["card", "bank"] } });
    expect(bank.required).toEqual(["method", "iban"]);
  });

  test("starts as the first", () => {
    expect(getFirstValue(idOrLink, read)).toBe("");
    expect(getFirstValue(payment, read)).toEqual({ method: "card", token: "" });
  });

  test("leaves behind what only another of them has, and has what it asks for", () => {
    const settle = (before: object, after: object) => settleBranch(payment, before, after, read);
    const card = { reference: "a", method: "card", token: "x", note: "kept" };
    expect(settle(card, { ...card, method: "bank" })).toEqual({
      reference: "a",
      method: "bank",
      note: "kept",
      iban: "",
    });
    expect(settle(card, { ...card, token: "y" })).toEqual({ ...card, token: "y" });
  });

  test("is only a choice where each takes one value", () => {
    expect(getBranches({ oneOf: [{ const: "a" }, { const: "b" }] }, read)).toBeUndefined();
  });
});

describe("operators", () => {
  test("are those that fit the kind of value and that the project allows", () => {
    expect(getOperators("boolean")).toContain("equals");
    expect(getOperators("boolean")).not.toContain("greaterThan");
    expect(getOperators("string", ["matches"])).not.toContain("matches");
    expect(getOperators(undefined).length).toBeGreaterThan(20);
  });

  test("keep as much of the value as the next one can take", () => {
    expect(adaptOperand("nl", "equals", "in")).toEqual(["nl"]);
    expect(adaptOperand(["nl", "de"], "in", "equals")).toBe("nl");
    expect(adaptOperand("nl", "equals", "exists")).toBeUndefined();
    expect(adaptOperand("^nl$", "matches", "equals")).toBeUndefined();
  });

  test("say what goes beside them", () => {
    const tags = { type: "array", items: country };
    expect(getOperandSchema(tags, "includes", read)).toEqual(country);
    expect(getOperandSchema(country, "startsWith", read)).toEqual({ type: "string" });
    expect(getOperandSchema(country, "equals", read)).toBe(country);
  });

  test("takes a name that every object has for none of its own", () => {
    const [name, own] = ["constructor", { type: "string" }];
    const open = { type: "object", properties: { title: own }, additionalProperties: true };
    expect(getPropertySchema({ type: "object", properties: {} }, [name], read)).toBeUndefined();
    expect(getFirstItem(open, [{ title: "a" }, { [name]: "b" }], read)).toEqual({ title: "" });
    const named = { type: "object", properties: { [name]: own }, required: [name] };
    expect(getFirstValue(named, read)).toEqual({ [name]: "" });
    expect(completeValue({}, named, read)).toEqual({ [name]: "" });
  });
});
