import {
  followRows,
  followValues,
  listChoices,
  readLines,
  toRows,
  withChoices,
} from "./choiceModel";
import type { Schema } from "./schemas";

const account: Schema = {
  type: "string",
  enum: ["personal", "business", "charity"],
  annotations: {
    title: "Account",
    default: "personal",
    options: { personal: { title: "Personal" }, business: { title: "Business", icon: "case" } },
  },
};
const change = (schema: Schema, to: (values: unknown[]) => unknown[]) => {
  const choices = listChoices(schema)!;
  return withChoices(schema, followValues(choices, to(choices.map(({ value }) => value))));
};

describe("choices", () => {
  test("nothing changes where nothing did", () => {
    expect(withChoices(account, listChoices(account)!)).toEqual(account);
  });

  test("what one is called goes with it as it is typed over, moved or taken out", () => {
    const typed = change(account, ([, ...others]) => ["private", ...others]);
    expect(typed.annotations).toEqual({
      title: "Account",
      default: "private",
      options: { private: { title: "Personal" }, business: { title: "Business", icon: "case" } },
    });
    const moved = change(account, (values) => [...values].reverse());
    expect(Object.keys((moved.annotations as Schema).options as Schema)).toEqual([
      "business",
      "personal",
    ]);
    const less = change(account, ([, ...others]) => others);
    expect(less.annotations).toEqual({
      title: "Account",
      options: { business: { title: "Business", icon: "case" } },
    });
  });

  test("one that is the same as another for as long as it is typed keeps what it is called", () => {
    const choices = listChoices(account)!;
    const passing = followValues(choices, ["business", "business", "charity"]);
    expect(followValues(passing, ["businesses", "business", "charity"])[0].said).toEqual({
      title: "Personal",
    });
  });

  test("one with nothing said of it leaves nothing behind", () => {
    const plain = { type: "string", enum: ["a"], annotations: { options: { a: { title: "A" } } } };
    const [choice] = listChoices(plain)!;
    expect(withChoices(plain, [{ ...choice, said: { title: "" } }])).toEqual({
      type: "string",
      enum: ["a"],
    });
  });

  test("a list of single values has them with their annotations", () => {
    const plan = { oneOf: [{ const: "free", annotations: { title: "Free" } }, { const: "pro" }] };
    const next = followRows(listChoices(plan)!, [
      { value: "pro", title: "Pro", price: 10 },
      { value: "free", title: "Free" },
    ]);
    expect(withChoices(plan, next)).toEqual({
      oneOf: [
        { const: "pro", annotations: { title: "Pro", price: 10 } },
        { const: "free", annotations: { title: "Free" } },
      ],
    });
  });

  test("the forms of an object are chosen by the one property that tells them apart", () => {
    const card = {
      type: "object",
      properties: { method: { type: "string", const: "card" }, token: { type: "string" } },
      required: ["method", "token"],
      annotations: { title: "Card", order: ["token"] },
    };
    const bank = { type: "object", properties: { method: { const: "bank" } } };
    const payment = { type: "object", properties: {}, oneOf: [card, bank] };
    const choices = listChoices(payment)!;
    expect(toRows(choices)).toEqual([{ value: "card", title: "Card" }, { value: "bank" }]);
    const next = change(payment, ([, second]) => ["card", second, "invoice"]);
    expect(next.oneOf).toEqual([
      card,
      bank,
      {
        type: "object",
        properties: { method: { type: "string", const: "invoice" } },
        required: ["method"],
      },
    ]);
  });
});

describe("readLines", () => {
  test("takes them from a sheet, a file or a list", () => {
    expect(readLines("nl\tNetherlands\nbe: 'Belgium'\n\n- de\nhttps://example.com")).toEqual([
      ["nl", "Netherlands"],
      ["be", "Belgium"],
      ["de"],
      ["https://example.com"],
    ]);
  });
});
