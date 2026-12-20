import { createFeaturevisor } from "@featurevisor/sdk";
import type { AttributeValue, DatafileContent } from "@featurevisor/types";

import { createSchemas, formAction } from "./index";
import type {
  BuiltInAnnotations,
  ConstraintsOf,
  FieldConstraints,
  FieldPath,
  FieldValue,
  InferSchema,
  RenderAs,
  SchemaHandle,
  SchemaKey,
  SchemaOption,
  VocabularyAt,
} from "./types";

type IsAny<T> = 0 extends 1 & T ? true : false;

type IsExact<TActual, TExpected> =
  IsAny<TActual> extends true
    ? IsAny<TExpected>
    : IsAny<TExpected> extends true
      ? false
      : [TActual] extends [TExpected]
        ? [TExpected] extends [TActual]
          ? true
          : false
        : false;

function expectExactType<T extends true>(value: T): void {
  expect(value).toBe(true);
}

/** As generated code types variants: a union of objects that share a field with a value of its own in each. */
type Payment =
  | { amount: number; method: "card"; cardToken: string }
  | { amount: number; method: "bank"; iban: string; holder?: { name: string } | null };

test("a field's path reaches every variant's fields, and into an object that can be null", () => {
  expectExactType<
    IsExact<
      FieldPath<Payment>,
      "amount" | "method" | "cardToken" | "iban" | "holder" | "holder.name"
    >
  >(true);
  expectExactType<IsExact<FieldValue<Payment, "method">, "card" | "bank">>(true);
  expectExactType<IsExact<FieldValue<Payment, "iban">, string>>(true);
  expectExactType<IsExact<FieldValue<Payment, "holder.name">, string>>(true);
  // Objects that nothing tells apart are one value, where `field` stops.
  expectExactType<IsExact<FieldPath<{ a: { b: string } | { c: string } }>, "a">>(true);
});

/** As generated code types a schema, with an optional key, a nullable one, arrays and an open object. */
type SignUp = {
  email: string;
  displayName: string;
  country?: "GB" | "NL";
  nickname?: string | null;
  address?: { city: string; postcode?: string };
  items?: { name: string; quantity: number }[];
  tags?: string[];
  labels?: { [key: string]: string };
  extra?: { [key: string]: unknown };
};

interface SchemaTypes {
  signUp: SignUp;
  coupon: string;
}

function typed() {
  const f = createFeaturevisor({
    datafile: {
      schemaVersion: "4",
      revision: "1",
      segments: {},
      features: {},
      variables: {},
      schemas: { coupon: { hash: "c1", type: "string" } },
    } as DatafileContent,
    logLevel: "fatal",
  });
  return createSchemas<SchemaTypes>(f);
}

/** As generated code types a schema whose fields follow vocabularies of their own. */
type Order = {
  country: "nl" | "de";
  plan: "free" | "paid";
  cycle: "monthly" | "yearly";
  items: { size: "s" | "m" }[];
};

interface OrderVocabularies {
  order: {
    annotations: { placeholder?: string };
    // A form's root holds no choices of its own, so its lists are all under fields.
    // eslint-disable-next-line @typescript-eslint/no-empty-object-type
    options: {};
    fields: {
      country: { flag?: string };
      plan: { price: number };
      "items[].size": { inStock?: boolean };
    };
  };
}

describe("vocabularies per field", () => {
  function order() {
    return createSchemas<{ order: Order }, OrderVocabularies>(
      createFeaturevisor({ logLevel: "fatal" }),
    ).get("order");
  }

  test("each list's own vocabulary types its choices, and a list without one carries titles only", () => {
    const handle = order();
    const plan = handle.field("plan").option("paid");
    const country = handle.field("country").option("nl");
    const cycle = handle.field("cycle").option("monthly");

    expectExactType<IsExact<NonNullable<typeof plan>["price"], number | undefined>>(true);
    expectExactType<IsExact<NonNullable<typeof country>["flag"], string | undefined>>(true);
    expectExactType<IsExact<NonNullable<typeof cycle>["title"], string | undefined>>(true);
    // @ts-expect-error plans carry a price, not a country's flag
    void plan?.flag;
    // @ts-expect-error countries carry a flag, not a plan's price
    void country?.price;
    // @ts-expect-error the cycle has no vocabulary
    void cycle?.flag;
  });

  test("every form of a path reaches the field's vocabulary, and an object's options read it by key", () => {
    const handle = order();
    const sizes = [
      handle.field("items[].size").option("s"),
      handle.field("items.0.size").option("s"),
      handle.field("items[0].size").option("s"),
      handle.field("items").field("0.size").option("s"),
    ];

    const plans = handle.options.plan;

    expectExactType<IsExact<NonNullable<(typeof sizes)[number]>["inStock"], boolean | undefined>>(
      true,
    );
    expectExactType<IsExact<NonNullable<typeof plans>[number]["price"], number | undefined>>(true);
    void [sizes, plans];
  });

  test("annotations stay typed by the schema, in field and in fields", () => {
    const handle = order();
    const plan = handle.field("plan");

    expectExactType<IsExact<typeof plan.annotations.placeholder, string | undefined>>(true);
    expectExactType<
      IsExact<(typeof handle.fields)[number]["annotations"]["placeholder"], string | undefined>
    >(true);
    void plan;
  });

  test("a vocabulary without fields is the same type everywhere", () => {
    type Plain = { annotations: { placeholder?: string }; options: { flag?: string } };

    expectExactType<IsExact<VocabularyAt<Plain, "country">, Plain>>(true);
  });
});

describe("typed field paths", () => {
  test("field takes the fields of the schema, in every form, and types each field's handle", () => {
    const signUp = typed().get("signUp");

    expectExactType<IsExact<typeof signUp, SchemaHandle<SignUp>>>(true);
    expectExactType<IsExact<ReturnType<typeof signUp.field<"address.city">>, SchemaHandle<string>>>(
      true,
    );
    expectExactType<IsExact<FieldValue<SignUp, "country">, "GB" | "NL">>(true);
    expectExactType<IsExact<FieldValue<SignUp, "nickname">, string | null>>(true);
    expectExactType<IsExact<FieldValue<SignUp, "items.0.quantity">, number>>(true);
    expectExactType<IsExact<FieldValue<SignUp, "items[0].name">, string>>(true);
    expectExactType<IsExact<FieldValue<SignUp, "items[].name">, string>>(true);
    expectExactType<IsExact<FieldValue<SignUp, "items">, { name: string; quantity: number }[]>>(
      true,
    );
    expectExactType<IsExact<FieldValue<SignUp, "tags[]">, string>>(true);
    expectExactType<IsExact<FieldValue<SignUp, "labels.*">, string>>(true);
    expectExactType<IsExact<FieldValue<SignUp, "labels.en">, string>>(true);

    signUp.field("address.postcode");
    signUp.field("items.12.name");
    // @ts-expect-error a field the schema lacks
    signUp.field("displayNam");
    // @ts-expect-error a nullable value is a oneOf, where at stops
    signUp.field("nickname.length");
    // @ts-expect-error a key an object does not list, when it takes no other keys
    signUp.field("address.street");
    // @ts-expect-error an object that takes any other key holds values of no known type
    signUp.field("extra.anything");
  });

  test("a field's own handle takes paths from the field", () => {
    const address = typed().get("signUp").field("address");

    expectExactType<IsExact<ReturnType<typeof address.field<"city">>, SchemaHandle<string>>>(true);
    // @ts-expect-error paths are relative to the field
    address.field("address.city");
  });

  test("a view is the same handle, typed as the one it came from", () => {
    const signUp = typed().get("signUp");
    const view = signUp.withInput({ country: "NL" }, { context: { plan: "paid" } });

    expectExactType<IsExact<typeof view, SchemaHandle<SignUp>>>(true);
    expectExactType<IsExact<ReturnType<typeof view.field<"address.city">>, SchemaHandle<string>>>(
      true,
    );
    expectExactType<IsExact<typeof signUp.reads, ReadonlyArray<string>>>(true);
    // @ts-expect-error a field the schema lacks, in a view as anywhere
    view.field("displayNam");
  });

  test("a value that is not an object or an array has no fields", () => {
    expectExactType<IsExact<FieldPath<string>, never>>(true);
  });

  test("a key a path would read otherwise is quoted, and its unquoted form names nothing", () => {
    type Club = {
      labels: { "member.joined": boolean; "2024": boolean; plain: boolean };
      tags: Record<string, number>;
    };
    expectExactType<
      IsExact<
        Extract<FieldPath<Club>, `labels${string}`>,
        | "labels"
        | 'labels["member.joined"]'
        | "labels.2024"
        | 'labels["2024"]'
        | "labels.plain"
      >
    >(true);
    const quoted: FieldPath<Club> = 'tags["a.b"]';
    const dotted: FieldPath<Club> = "tags.colour";
    // @ts-expect-error a dotted key reads as two steps
    const wrong: FieldPath<Club> = "labels.member.joined";
    void [quoted, dotted, wrong];
    expectExactType<IsExact<FieldValue<Club, 'labels["member.joined"]'>, boolean>>(true);

    // field checks a literal path step by step, so an open object's dotted key is refused too.
    type Open = {
      labels: { "member.joined": boolean; [key: string]: boolean };
      rows: { tags: Record<string, string> }[];
      note?: string | null;
    };
    const typedField = (handle: SchemaHandle<Open>) => {
      expectExactType<
        IsExact<ReturnType<typeof handle.field<'labels["member.joined"]'>>, SchemaHandle<boolean>>
      >(true);
      handle.field("labels.colour");
      handle.field('labels["a.b"]');
      handle.field("labels.*");
      handle.field("rows.0.tags.x");
      handle.field("rows[].tags");
      handle.field('rows[0].tags["x.y"]');
      handle.field("note");
      // @ts-expect-error a key that holds a dot reads as two steps, the second into a leaf
      handle.field("labels.member.joined");
      // @ts-expect-error a step into an open object's value, which is a leaf
      handle.field("rows.0.tags.x.y");
      // @ts-expect-error a step into text
      handle.field("note.length");
    };
    void typedField;
  });

  test("an untyped handle takes any path", () => {
    const f = createFeaturevisor({ logLevel: "fatal" });
    const handle = createSchemas(f).get("signUp");

    expectExactType<IsExact<FieldPath<unknown>, string>>(true);
    expectExactType<IsExact<ReturnType<typeof handle.field<"any.path">>, SchemaHandle<unknown>>>(
      true,
    );
    expect(handle.field("any.path").path).toBe("any.path");
  });

  test("checks are typed by their path, and their reads are field paths", () => {
    const s = typed();

    const handle = s.get("signUp", {
      refine: [
        {
          key: "nameFree",
          path: "displayName",
          check: (name) => name.length > 0,
        },
        {
          key: "itemsCounted",
          path: "items[].quantity",
          reads: ["items"],
          check: (quantity) => quantity > 0,
        },
        {
          key: "whole",
          check: (value) => value.email.length > 0,
        },
      ],
    });
    expectExactType<IsExact<typeof handle, SchemaHandle<SignUp>>>(true);
    expect(handle.key).toBe("signUp");

    const free = s.get("signUp", {
      refine: [{ key: "free", path: "email", check: async (email) => email !== "taken" }],
    });
    expectExactType<IsExact<typeof free, SchemaHandle<SignUp, true>>>(true);
    expect(free.key).toBe("signUp");

    s.get("signUp", {
      // @ts-expect-error a path the schema lacks
      refine: [{ key: "typo", path: "emial", check: () => true }],
    });
    s.get("signUp", {
      // @ts-expect-error reads are field paths too
      refine: [{ key: "typo", path: "email", reads: ["emial"], check: () => true }],
    });
  });

  test("a handle holds checks that answer at once beside some that answer later, and checks can give params", () => {
    const s = typed();

    const mixed = s.get("signUp", {
      refine: [
        { key: "promo", path: "displayName", check: async (name) => name.length > 0 },
        { key: "cards", path: "tags", check: (tags) => tags.length < 5 },
      ],
    });
    expectExactType<IsExact<typeof mixed, SchemaHandle<SignUp, true>>>(true);
    const reversed = s.get("signUp", {
      refine: [
        { key: "cards", path: "tags", check: (tags) => tags.length < 5 },
        { key: "promo", path: "displayName", check: async (name) => name.length > 0 },
      ],
    });
    expectExactType<IsExact<typeof reversed, SchemaHandle<SignUp, true>>>(true);
    // A failure with params, at once or later, beside a plain answer.
    const params = s.get("signUp", {
      refine: [
        { key: "typo", path: "displayName", check: (name) => (name ? true : { params: { name } }) },
        {
          key: "free",
          path: "email",
          check: async (email) => (email ? true : { params: { email } }),
        },
        { key: "plain", path: "email", check: async () => false },
      ],
    });
    expectExactType<IsExact<typeof params, SchemaHandle<SignUp, true>>>(true);
    const sync = s.get("signUp", {
      refine: [{ key: "typo", path: "displayName", check: (name) => ({ params: { name } }) }],
    });
    expectExactType<IsExact<typeof sync, SchemaHandle<SignUp>>>(true);
    s.get("signUp", {
      // @ts-expect-error params are a map
      refine: [{ key: "typo", path: "displayName", check: () => ({ params: "name" }) }],
    });
    void [mixed, reversed, params, sync];
  });

  test("a form's messages are typed by its schema, nested or written out", () => {
    const s = typed();
    s.get("signUp", {
      messages: {
        required: "Fill this in",
        displayName: { minLength: "Use at least {minLength} characters" },
        address: { city: { required: "Which city?" } },
        "address.city": { required: "Which city?" },
        items: { "[]": { quantity: { minimum: "Order at least {minimum}" } } },
        "items[].name": { required: "Name it" },
        labels: { "*": { maxLength: "Shorter" } },
      },
    });
    s.get("signUp", {
      messages: {
        // @ts-expect-error a field the schema lacks
        displayNam: { minLength: "x" },
      },
    });
    s.get("signUp", {
      messages: {
        // @ts-expect-error an issue code that does not exist
        displayName: { minLenght: "x" },
      },
    });
    s.get("signUp", {
      messages: {
        // @ts-expect-error a code nested under a field it does not have
        address: { citty: { required: "x" } },
      },
    });
  });

  test("the context a validation takes is typed by the instance's", () => {
    // As generated code types the context: its attributes, and any other key.
    interface Context {
      plan?: "free" | "paid";
      country?: string;
      [key: string]: AttributeValue;
    }
    const f = createFeaturevisor({
      datafile: {
        schemaVersion: "4",
        revision: "1",
        segments: {},
        features: {},
        variables: {},
        schemas: {},
      } as DatafileContent,
      logLevel: "fatal",
    });
    const s = createSchemas<SchemaTypes, Record<string, unknown>, Context>(f);
    const run = () => {
      s.validate("coupon", "x", { context: { plan: "paid" } });
      // @ts-expect-error a value the attribute does not take
      s.validate("coupon", "x", { context: { plan: "gold" } });
      // @ts-expect-error the context goes in { context }, as a handle's methods take it
      s.validate("coupon", "x", { plan: "paid" });
      const signUp = s.get("signUp");
      signUp.validate({}, { context: { country: "nl" } });
      // @ts-expect-error a value the attribute does not take, on a handle
      signUp.validate({}, { context: { plan: "gold" } });
      const email = signUp.withInput({}).field("email");
      // @ts-expect-error and on a field's handle from a view
      email.validate("a", { context: { plan: "gold" } });
      // @ts-expect-error and when making a view
      signUp.withInput({}, { context: { plan: "gold" } });
    };
    void run;
  });

  test("option sources are typed by their path, and a lookup makes the handle asynchronous", () => {
    const s = typed();

    // Sources that only search never make validation wait.
    const suggesting = s.get("signUp", {
      optionSources: [
        {
          key: "countries",
          path: "country",
          search: (query) => (["GB", "NL"] as const).filter((code) => code.startsWith(query)),
        },
      ],
    });
    expectExactType<IsExact<typeof suggesting, SchemaHandle<SignUp>>>(true);
    void suggesting;

    const remote = s.get("signUp", {
      optionSources: [
        {
          key: "cities",
          path: "address.city",
          reads: ["country"],
          search: async (query, { input }) => [{ value: `${input?.country}-${query}` }],
          lookup: async (city) => (city.length > 0 ? { title: city } : undefined),
        },
        {
          key: "tags",
          path: "tags[]",
          lookup: (tag) => tag.startsWith("#"),
        },
      ],
    });
    expectExactType<IsExact<typeof remote, SchemaHandle<SignUp, true>>>(true);

    const suggested = remote.field("address.city").search!("ams");
    expectExactType<
      IsExact<Awaited<typeof suggested>, ReadonlyArray<SchemaOption<string, unknown>>>
    >(true);
    const saved = remote.field("country").lookup("GB");
    expectExactType<IsExact<Awaited<typeof saved>, SchemaOption<"GB" | "NL", unknown> | undefined>>(
      true,
    );
    // A looked up choice's other fields are not typed yet.
    expectExactType<IsExact<NonNullable<Awaited<typeof saved>>["flag"], unknown>>(true);
    // @ts-expect-error a value the field does not allow
    void remote.field("country").lookup("FR");

    s.get("signUp", {
      // @ts-expect-error a path the schema lacks
      optionSources: [{ key: "typo", path: "adress.city", lookup: () => undefined }],
    });
    // @ts-expect-error a lookup gets the value at its path
    s.get("signUp", {
      optionSources: [{ key: "typed", path: "address.city", lookup: (city: number) => city > 0 }],
    });
    void [suggested, saved];
  });

  test("parse, options, option, renderAs and the helpers are typed by the schema", () => {
    const s = typed();
    const signUp = s.get("signUp");

    expectExactType<IsExact<ReturnType<typeof signUp.parse>, SignUp>>(true);
    expectExactType<IsExact<ReturnType<typeof s.parse<"coupon">>, string>>(true);
    expectExactType<IsExact<InferSchema<typeof signUp>, SignUp>>(true);
    expectExactType<IsExact<SchemaKey<typeof s>, "signUp" | "coupon">>(true);
    expectExactType<IsExact<typeof signUp.renderAs, RenderAs | undefined>>(true);

    const country = signUp.field("country");
    expectExactType<IsExact<typeof country.options, ReadonlyArray<SchemaOption<"GB" | "NL">>>>(
      true,
    );
    expectExactType<
      IsExact<ReturnType<typeof country.option>, SchemaOption<"GB" | "NL"> | undefined>
    >(true);
    country.option("GB");
    // @ts-expect-error a value the field does not allow
    country.option("FR");

    const tags = signUp.field("tags");
    expectExactType<IsExact<typeof tags.options, ReadonlyArray<SchemaOption<string>>>>(true);
    expect(tags.path).toBe("tags");

    expectExactType<
      IsExact<NonNullable<typeof signUp.options.country>, ReadonlyArray<SchemaOption<"GB" | "NL">>>
    >(true);

    const key: string = "coupon";
    if (s.has(key)) expectExactType<IsExact<typeof key, "signUp" | "coupon">>(true);
    expect(s.has("coupon")).toBe(true);
  });

  test("a union's constraints are its own, as the runtime gives a oneOf's", () => {
    // The repository compiles without strictNullChecks, so a union with a string stands in for a nullable object.
    expectExactType<IsExact<ConstraintsOf<{ city: string } | string>, FieldConstraints>>(true);
    expectExactType<IsExact<ConstraintsOf<string[] | number>, FieldConstraints>>(true);
    expectExactType<
      IsExact<NonNullable<ConstraintsOf<{ city: string }>["city"]>, FieldConstraints>
    >(true);
  });

  test("annotations and options are typed by the schema's vocabularies", () => {
    type FormAnnotations = { placeholder?: string; input?: "text" | "email" };
    type CountryOption = { flag?: string };
    interface Vocabularies {
      // eslint-disable-next-line @typescript-eslint/no-empty-object-type
      signUp: { annotations: FormAnnotations; options: {}; fields: { country: CountryOption } };
      // As generated code writes a schema without vocabularies.
      // eslint-disable-next-line @typescript-eslint/no-empty-object-type
      coupon: { annotations: {}; options: {} };
    }
    const f = createFeaturevisor({ logLevel: "fatal" });
    const s = createSchemas<SchemaTypes, Vocabularies>(f);
    const signUp = s.get("signUp");
    const email = signUp.field("email");

    expectExactType<IsExact<typeof email.annotations.placeholder, string | undefined>>(true);
    expectExactType<IsExact<typeof email.annotations.input, "text" | "email" | undefined>>(true);
    expectExactType<IsExact<typeof email.annotations.title, string | undefined>>(true);
    // A field's default is typed as its value.
    expectExactType<IsExact<typeof email.annotations.default, string | undefined>>(true);
    // @ts-expect-error an annotation the vocabulary does not declare
    void email.annotations.placeholdr;

    const choice = signUp.field("country").option("GB");
    expectExactType<IsExact<NonNullable<typeof choice>["value"], "GB" | "NL">>(true);
    expectExactType<IsExact<NonNullable<typeof choice>["flag"], string | undefined>>(true);
    // @ts-expect-error a field a choice does not carry
    void choice?.flg;

    // A schema without vocabularies has the built in annotations only.
    const coupon = s.get("coupon");
    expectExactType<
      IsExact<typeof coupon.annotations, BuiltInAnnotations & { readonly default?: string }>
    >(true);
    // @ts-expect-error not built in, and no vocabulary declares it
    void coupon.annotations.placeholder;

    // An untyped handle reads any annotation, and a typed handle fits where one is asked for.
    const untyped: SchemaHandle<string> = email;
    expectExactType<IsExact<typeof untyped.annotations.placeholder, unknown>>(true);
    expect(untyped.path).toBe("email");
    expect(signUp.fields).toEqual([]);
  });

  test("a vocabulary's type cannot change value, title or the other built in names", () => {
    interface Clashing {
      signUp: {
        annotations: { title?: number; order?: boolean; placeholder?: string };
        options: { value?: number; title?: boolean; flag?: string };
      };
    }
    const f = createFeaturevisor({ logLevel: "fatal" });
    const signUp = createSchemas<SchemaTypes, Clashing>(f).get("signUp");
    const choice = signUp.field("country").option("GB");

    expectExactType<IsExact<NonNullable<typeof choice>["value"], "GB" | "NL">>(true);
    expectExactType<IsExact<NonNullable<typeof choice>["title"], string | undefined>>(true);
    expectExactType<IsExact<NonNullable<typeof choice>["flag"], string | undefined>>(true);
    expectExactType<IsExact<typeof signUp.annotations.title, string | undefined>>(true);
    expectExactType<IsExact<typeof signUp.annotations.order, ReadonlyArray<string> | undefined>>(
      true,
    );
    expectExactType<IsExact<typeof signUp.annotations.placeholder, string | undefined>>(true);
    expect(choice).toBeUndefined();
  });

  test("formAction omits fields by the schema's field paths", () => {
    const signUp = typed().get("signUp");

    const action = formAction(signUp, () => undefined, { omit: ["email", "items[].name"] });
    // @ts-expect-error a field the schema lacks
    formAction(signUp, () => undefined, { omit: ["emial"] });
    expect(typeof action).toBe("function");
  });
});
