import { createFeaturevisor } from "@featurevisor/sdk";
import type { DatafileContent, DatafileSchema } from "@featurevisor/types";

import {
  createSchemas,
  flattenIssues,
  formAction,
  orderIssues,
  initialFormState,
  SchemaError,
  type FieldMessages,
  type PathKey,
  type SchemaIssue,
  type SchemaResult,
  type Schemas,
  type SchemasOptions,
} from "./index";
import { getInternals } from "./internal";
import { getStore } from "./store";

const signUp: DatafileSchema = {
  hash: "s1",
  type: "object",
  properties: {
    email: { type: "string", pattern: "^[^@\\s]+@[^@\\s]+$" },
    displayName: { type: "string", minLength: 2, maxLength: 40 },
    nickname: { oneOf: [{ type: "string", maxLength: 10 }, { const: null }] },
    age: { type: "integer", minimum: 18, maximum: 120 },
    country: { type: "string", enum: ["GB", "NL"] },
    marketingConsent: { type: "boolean" },
    address: { schema: "address", messages: { required: "Add an address so we can deliver" } },
    tags: { type: "array", items: { type: "string", enum: ["new", "vip"] }, uniqueItems: true },
    items: {
      type: "array",
      maxItems: 3,
      items: {
        type: "object",
        properties: { name: { type: "string" }, quantity: { type: "integer", minimum: 1 } },
        required: ["name"],
      },
    },
  },
  required: ["email", "displayName"],
  messages: {
    additionalProperties: "{key} is not part of a sign up",
    email: {
      required: "Tell us your email address",
      pattern: "Enter an email like ada@example.com",
    },
    displayName: { minLength: "Use at least {minLength} characters" },
    address: { city: { required: "Which city should we deliver to?" } },
    items: { "[]": { quantity: { minimum: "Order at least {minimum}" } } },
  },
};

const address: DatafileSchema = {
  hash: "a1",
  type: "object",
  properties: { city: { type: "string", minLength: 1 }, zip: { type: "string" } },
  required: ["city"],
  messages: { city: { required: "A city, please" }, zip: { type: "Zip codes are text" } },
};

const coupon: DatafileSchema = {
  hash: "c1",
  type: "string",
  pattern: "^[A-Z0-9]{8}$",
  messages: { pattern: "Enter the 8 letters and digits printed on the coupon" },
};

function datafile(
  schemas: Record<string, DatafileSchema> = { signUp, address, coupon },
  revision = "1",
) {
  return {
    schemaVersion: "4",
    revision,
    segments: {},
    features: {},
    variables: {},
    schemas,
  } as DatafileContent;
}

function setup(options?: Parameters<typeof createSchemas>[1], data = datafile()) {
  const diagnostics: { code: string; details: unknown }[] = [];
  const f = createFeaturevisor({
    datafile: data,
    logLevel: "fatal",
    context: { userId: "user-1", locale: "nl" },
    onDiagnostic: (diagnostic) =>
      diagnostics.push({ code: diagnostic.code, details: diagnostic.details }),
  });
  return { f, s: createSchemas(f, options), diagnostics };
}

const valid = { email: "ada@example.com", displayName: "Ada" };

function codes(issues: ReadonlyArray<SchemaIssue> | undefined) {
  return (issues || []).map(({ code, path }) => [code, path.join(".")]);
}

describe("validation", () => {
  test("a valid value comes back as the same reference, never changed", () => {
    const { s } = setup();
    const input = { ...valid, marketingConsent: true };

    const result = s.validate("signUp", input);

    expect(result).toEqual({ value: input });
    expect((result as { value: unknown }).value).toBe(input);
    expect(s.isValid("signUp", input)).toBe(true);
  });

  test("every issue is reported, each with its code, path, params and schema", () => {
    const { s } = setup();

    const result = s.validate("signUp", {
      displayName: "A",
      age: 12.5,
      country: "FR",
      tags: ["new", "new"],
      items: [{ quantity: 0 }, { name: "Pen" }, { name: "Ink" }, { name: "Nib" }],
      extra: true,
    });

    expect(codes(result.issues)).toEqual([
      ["required", "email"],
      ["minLength", "displayName"],
      ["type", "age"],
      ["enum", "country"],
      ["uniqueItems", "tags"],
      ["maxItems", "items"],
      ["required", "items.0.name"],
      ["minimum", "items.0.quantity"],
      ["additionalProperties", "extra"],
    ]);
    expect(result.issues![1]).toEqual({
      message: "Use at least 2 characters",
      path: ["displayName"],
      code: "minLength",
      params: { minLength: 2, length: 1 },
      schema: "signUp",
    });
    expect(result.issues![2].params).toEqual({ type: "integer", received: "number" });
    expect(result.issues![3].params).toEqual({ options: ["GB", "NL"] });
    expect(result.issues![4].params).toEqual({ index: 1 });
  });

  test("lengths count code points, so an emoji counts one", () => {
    const { s } = setup();

    expect(s.isValid("signUp", { ...valid, displayName: "😀👍🏽" })).toBe(true);
    expect(s.validate("signUp", { ...valid, displayName: "😀" }).issues![0].params).toEqual({
      minLength: 2,
      length: 1,
    });
  });

  test("a key whose value is undefined counts as absent", () => {
    const { s } = setup();

    expect(s.isValid("signUp", { ...valid, age: undefined, unknown: undefined })).toBe(true);
    expect(codes(s.validate("signUp", { ...valid, email: undefined }).issues)).toEqual([
      ["required", "email"],
    ]);
  });

  test("a number that is not finite fails", () => {
    const { s } = setup();

    expect(s.validate("signUp", { ...valid, age: NaN }).issues![0].params).toEqual({
      type: "integer",
      received: "NaN",
    });
  });

  test("a nullable field's type selects its branch, whose issues are reported", () => {
    const { s } = setup();

    expect(s.isValid("signUp", { ...valid, nickname: null })).toBe(true);
    expect(codes(s.validate("signUp", { ...valid, nickname: "Augusta Ada" }).issues)).toEqual([
      ["maxLength", "nickname"],
    ]);
    expect(s.validate("signUp", { ...valid, nickname: 1 }).issues![0]).toMatchObject({
      code: "oneOf",
      params: { matches: 0 },
    });
  });

  test("a oneOf whose branches share a type reports how many matched", () => {
    const { s } = setup(
      undefined,
      datafile({
        either: {
          oneOf: [
            { type: "string", minLength: 2 },
            { type: "string", maxLength: 4 },
          ],
        },
      }),
    );

    expect(s.isValid("either", "ab")).toBe(false);
    expect(s.validate("either", "abc").issues![0]).toMatchObject({
      code: "oneOf",
      params: { matches: 2 },
    });
    expect(s.isValid("either", "abcdef")).toBe(true);
  });

  test("an array without items holds strings, and a flat object primitives", () => {
    const { s } = setup(
      undefined,
      datafile({
        list: { type: "array" },
        flat: { type: "object" },
        open: {
          type: "object",
          properties: { id: { type: "string" } },
          additionalProperties: true,
        },
      }),
    );

    expect(codes(s.validate("list", ["a", 1]).issues)).toEqual([["type", "1"]]);
    expect(codes(s.validate("flat", { a: 1, b: { nested: true } }).issues)).toEqual([
      ["type", "b"],
    ]);
    expect(s.isValid("open", { id: "1", anything: { nested: [1, { deep: true }] } })).toBe(true);
  });

  test("formats use the SDK's timestamp and version grammars", () => {
    const { s } = setup(
      undefined,
      datafile({
        when: { type: "string", format: "date-time" },
        version: { type: "string", format: "semver" },
      }),
    );

    expect(s.isValid("when", "2026-11-23T09:00:00Z")).toBe(true);
    expect(s.validate("when", "soon").issues![0]).toMatchObject({
      code: "format",
      params: { format: "date-time" },
    });
    expect(s.isValid("version", "1.2.3")).toBe(true);
    expect(s.isValid("version", "one")).toBe(false);
  });

  test("a missing schema fails closed, with one diagnostic per key", () => {
    const diagnostics: { code: string; details: unknown }[] = [];
    const f = createFeaturevisor({
      datafile: datafile(),
      logLevel: "warn",
      onDiagnostic: (diagnostic) =>
        diagnostics.push({ code: diagnostic.code, details: diagnostic.details }),
    });
    const s = createSchemas(f);

    expect(s.validate("checkout", {}).issues).toEqual([
      {
        message: 'Schema "checkout" was not found.',
        path: [],
        code: "schemaNotFound",
        params: { schema: "checkout" },
        schema: "checkout",
      },
    ]);
    s.validate("checkout", {});
    expect(diagnostics.filter((diagnostic) => diagnostic.code === "schema_not_found")).toEqual([
      { code: "schema_not_found", details: { schemaKey: "checkout" } },
    ]);
  });

  test("required applies whatever properties holds, an open object's keys included", () => {
    const { s } = setup(
      undefined,
      datafile({
        labels: {
          hash: "l1",
          type: "object",
          additionalProperties: { type: "string" },
          required: ["en"],
        },
        record: { hash: "r1", type: "object", required: ["id"] },
      }),
    );
    const labels = s.get("labels");

    expect(codes(s.validate("labels", { nl: "Hallo" }).issues)).toEqual([["required", "en"]]);
    expect(s.isValid("labels", { en: "Hello" })).toBe(true);
    expect(s.validate("record", {}).issues).toEqual([
      {
        message: 'Value at "id" is required.',
        path: ["id"],
        code: "required",
        params: { key: "id" },
        schema: "record",
      },
    ]);
    expect(s.isValid("record", { id: 1 })).toBe(true);
    // A field's handle agrees.
    expect(codes(labels.field("en").validate(undefined).issues)).toEqual([["required", ""]]);
    expect(labels.field("nl").validate(undefined).issues).toBeUndefined();
    expect(labels.field("en").constraints).toEqual({ required: true });
  });
});

describe("messages", () => {
  test("the schema's messages, from the outside in, beside rules and into references", () => {
    const { s } = setup();

    const result = s.validate("signUp", {
      displayName: "Ada",
      email: "nope",
      address: { zip: "1012" },
      extra: 1,
    });

    expect(result.issues!.map((issue) => issue.message)).toEqual([
      "Enter an email like ada@example.com",
      // The sign up form's wording wins over the address schema's own.
      "Which city should we deliver to?",
      "extra is not part of a sign up",
    ]);
  });

  test("a field that is a reference words its own issues beside the reference", () => {
    const { s } = setup(
      undefined,
      datafile({
        ...{ address },
        order: {
          type: "object",
          properties: { address: { schema: "address", messages: { required: "Where to?" } } },
          required: ["address"],
        },
      }),
    );

    expect(s.validate("order", {}).issues![0].message).toBe("Where to?");
    // A reused schema's own messages word its fields wherever it is used.
    expect(s.validate("order", { address: {} }).issues![0].message).toBe("A city, please");
    expect(s.validate("order", { address: { city: "Leiden", zip: 2311 } }).issues![0].message).toBe(
      "Zip codes are text",
    );
  });

  test("a message is for the field it names, never for fields inside it", () => {
    const { s } = setup();

    const result = s.validate("signUp", { ...valid, items: [{ quantity: 1 }] });

    expect(result.issues![0].message).toBe('Value at "items.0.name" is required.');
  });

  test("the application's messages, then the default", () => {
    const { s } = setup({
      messages: {
        maxLength: "Keep it to {maxLength} characters",
        maximum: ({ maximum, value }) => `${value} is over ${maximum}`,
      },
    });

    const result = s.validate("signUp", {
      ...valid,
      nickname: "Augusta Ada",
      age: 121,
      country: "FR",
    });

    expect(result.issues!.map((issue) => issue.message)).toEqual([
      "Keep it to 10 characters",
      "121 is over 120",
      'Value at "country" must be one of GB, NL.',
    ]);
  });

  test("a form's messages win, nested fields and array items included", () => {
    const { s } = setup();
    const leaderboard = s.get("signUp", {
      messages: {
        displayName: { minLength: "Names on the leaderboard need {minLength} characters" },
        address: { city: { required: "Which city should we send the prize to?" } },
        items: { "[]": { quantity: { minimum: "At least {minimum} of each" } } },
      },
    });

    const result = leaderboard.validate({
      email: "ada@example.com",
      displayName: "A",
      address: { zip: "1012" },
      items: [{ name: "Pen", quantity: 0 }],
    });

    expect(result.issues!.map((issue) => issue.message)).toEqual([
      "Names on the leaderboard need 2 characters",
      "Which city should we send the prize to?",
      "At least 1 of each",
    ]);
  });

  test("message translates every issue last, with the context", () => {
    const { s } = setup({
      translate: (issue, { context }) =>
        issue.code === "required" ? `[${context.locale}] ${issue.message}` : undefined,
    });

    expect(s.validate("signUp", { displayName: "Ada" }).issues![0].message).toBe(
      "[nl] Tell us your email address",
    );
    expect(s.validate("signUp", { ...valid, displayName: "A" }).issues![0].message).toBe(
      "Use at least 2 characters",
    );
  });

  test("a template reads only an issue's own params", () => {
    const { s } = setup({ messages: { required: "Missing {key}{constructor}" } });

    expect(s.validate("signUp", { email: "a@b.c" }).issues![0].message).toBe("Missing displayName");
  });

  test("templates write literal braces, and lists with commas", () => {
    const { s } = setup({ messages: { enum: "{{one of}} {options}" } });

    expect(s.validate("signUp", { ...valid, country: "FR" }).issues![0].message).toBe(
      "{one of} GB, NL",
    );
  });

  test("a standalone schema words its issues beside its rules", () => {
    const { s } = setup();

    expect(s.validate("coupon", "nope").issues![0].message).toBe(
      "Enter the 8 letters and digits printed on the coupon",
    );
  });
});

describe("handles", () => {
  test("a handle is a Standard Schema, and stable", () => {
    const { s } = setup();
    const handle = s.get("signUp");

    expect(s.get("signUp")).toBe(handle);
    expect(handle["~standard"].vendor).toBe("featurevisor");
    expect(handle["~standard"].version).toBe(1);
    expect(handle["~standard"].validate(valid)).toEqual({ value: valid });
    expect(handle.key).toBe("signUp");
  });

  test("the same options give the same handle", () => {
    const { s } = setup();
    const options = { messages: {} };

    expect(s.get("signUp", options)).toBe(s.get("signUp", options));
    expect(s.get("signUp", { messages: {} })).not.toBe(s.get("signUp", options));
  });

  test("a schema the datafile lacks fails validation, and a handle follows new datafiles", () => {
    const f = createFeaturevisor({ logLevel: "fatal" });
    const s = createSchemas(f);
    const handle = s.get("coupon");

    expect(handle.validate("ABCD1234").issues![0]).toMatchObject({ code: "schemaNotFound" });

    f.setDatafile(datafile());
    expect(handle.isValid("ABCD1234")).toBe(true);

    f.setDatafile(datafile({ coupon: { hash: "c2", type: "string", pattern: "^[0-9]{4}$" } }, "2"));
    expect(handle.isValid("ABCD1234")).toBe(false);
    expect(handle.isValid("1234")).toBe(true);
  });

  test("a change to a referenced schema reaches the schemas that use it", () => {
    const { f, s } = setup();
    const handle = s.get("signUp");
    expect(handle.isValid({ ...valid, address: { city: "Leiden" } })).toBe(true);

    f.setDatafile(
      datafile(
        { address: { hash: "a2", type: "object", properties: { city: { type: "integer" } } } },
        "2",
      ),
    );

    expect(handle.isValid({ ...valid, address: { city: "Leiden" } })).toBe(false);
  });

  test("field gives a field's handle, with paths relative to the field and the schema's messages", () => {
    const { s } = setup();
    const signUpHandle = s.get("signUp");
    const city = signUpHandle.field("address.city");

    expect(signUpHandle.field("address.city")).toBe(city);
    expect(city.path).toBe("address.city");
    expect(city.isValid("Leiden")).toBe(true);
    expect(signUpHandle.field("items.0.quantity").validate(0).issues![0]).toMatchObject({
      message: "Order at least 1",
      path: [],
    });
    expect(signUpHandle.field("items[].quantity").isValid(2)).toBe(true);
    expect(signUpHandle.field("displayName").validate("A").issues![0].message).toBe(
      "Use at least 2 characters",
    );
  });

  test("a field the schema lacks fails closed", () => {
    const { s } = setup();
    const field = s.get("signUp").field("address.street");

    expect(field.validate("Main St").issues![0]).toMatchObject({
      code: "schemaNotFound",
      params: { schema: "signUp", field: "address.street" },
    });
  });

  test("constraints are HTML attributes by field, through nested objects, stopping at arrays", () => {
    const { s } = setup();

    expect(s.get("signUp").constraints).toEqual({
      email: { required: true },
      displayName: { required: true, minLength: 2, maxLength: 40 },
      nickname: { maxLength: 10 },
      age: { min: 18, max: 120, step: 1 },
      country: {},
      marketingConsent: {},
      address: {},
      "address.city": { required: true, minLength: 1 },
      "address.zip": {},
      tags: { multiple: true },
      items: { multiple: true, maxItems: 3 },
    });
    expect(s.get("signUp").field("items.0").constraints).toEqual({
      name: { required: true },
      quantity: { min: 1, step: 1 },
    });
    expect(s.get("coupon").constraints).toEqual({});
  });

  test("options list what enum and const allow as objects, by field, with a multiple select's items", () => {
    const { s } = setup();

    expect(s.get("signUp").options).toEqual({
      country: [{ value: "GB" }, { value: "NL" }],
      tags: [{ value: "new" }, { value: "vip" }],
    });
    expect(s.get("signUp").field("country").options).toEqual([{ value: "GB" }, { value: "NL" }]);
    expect(s.get("missing").options).toEqual([]);
  });

  test("constraints say required only where an input left empty fails", () => {
    const { s } = setup(
      undefined,
      datafile({
        prefs: {
          hash: "p1",
          type: "object",
          properties: {
            name: { type: "string" },
            newsletter: { type: "boolean" },
            acceptTerms: { const: true },
            either: { enum: [true, false] },
            topics: { type: "array", items: { type: "string", enum: ["news", "deals"] } },
            picks: { type: "array", minItems: 1, items: { type: "string" } },
            nickname: { oneOf: [{ type: "string" }, { const: null }] },
          },
          required: ["name", "newsletter", "acceptTerms", "either", "topics", "picks", "nickname"],
        },
      }),
    );

    // An unchecked box reads as false, a list with nothing chosen as [] and an empty nullable field as null.
    expect(s.get("prefs").constraints).toEqual({
      name: { required: true },
      newsletter: {},
      acceptTerms: { required: true },
      // A yes or no question is a choice, which an unanswered one leaves missing.
      either: { required: true },
      topics: { multiple: true },
      picks: { required: true, multiple: true, minItems: 1 },
      nickname: {},
    });
    // A field's own constraints are its entry in its object's, so spreading `field.constraints` marks it required.
    const prefs = s.get("prefs");
    for (const field of prefs.fields) {
      expect(field.constraints).toEqual((prefs.constraints as Record<string, unknown>)[field.name]);
    }
    const signUpHandle = setup().s.get("signUp");
    expect(signUpHandle.field("address.city").constraints).toEqual({
      required: true,
      minLength: 1,
    });
    expect(signUpHandle.field("items.0.name").constraints).toEqual({ required: true });
    expect(signUpHandle.field("items.999999999.name").constraints).toEqual({ required: true });
    // Ten digits are a key, as in every SDK, and a list has no keys.
    expect(signUpHandle.field("items.1000000000.name").validate("Pen").issues![0].code).toBe(
      "schemaNotFound",
    );
    expect(signUpHandle.field("country").constraints).toEqual({});
  });

  test("constraints and options are frozen, and a schema the datafile lacks has none", () => {
    const { s } = setup();
    const signUpHandle = s.get("signUp");

    expect(Object.isFrozen(signUpHandle.constraints)).toBe(true);
    expect(Object.isFrozen(signUpHandle.constraints.email)).toBe(true);
    expect(Object.isFrozen(signUpHandle.options)).toBe(true);
    expect(Object.isFrozen(signUpHandle.field("country").options)).toBe(true);
    expect(Object.isFrozen(signUpHandle.field("country").options[0])).toBe(true);

    const missing = s.get("missing");
    expect(missing.options.map((option: { value: unknown }) => option.value)).toEqual([]);
    expect(missing.options.country).toBeUndefined();
    expect(missing.constraints).toEqual({});
    expect(signUpHandle.field("nope").options).toEqual([]);
  });

  test("option finds one choice by value, comparing objects by value", () => {
    const { s } = setup(
      undefined,
      datafile({
        plan: { hash: "p1", oneOf: [{ const: "free" }, { const: { tier: 2 } }, { const: null }] },
      }),
    );
    const plan = s.get("plan");

    expect(plan.option("free")).toEqual({ value: "free" });
    expect(plan.option({ tier: 2 })).toEqual({ value: { tier: 2 } });
    expect(plan.option(null)).toEqual({ value: null });
    expect(plan.option("paid")).toBeUndefined();
    expect(setup().s.get("signUp").field("tags").option("vip")).toEqual({ value: "vip" });
  });

  test("members describe every field that references a schema, and stop where a schema comes back to itself", () => {
    const { s } = setup(
      undefined,
      datafile({
        address: {
          hash: "a1",
          type: "object",
          properties: {
            city: { type: "string", minLength: 2 },
            country: { type: "string", enum: ["nl", "de"], annotations: { title: "Country" } },
          },
          required: ["city"],
        },
        checkout: {
          hash: "c1",
          type: "object",
          properties: {
            billing: { schema: "address" },
            shipping: { schema: "address", annotations: { title: "Shipping address" } },
          },
          required: ["billing", "shipping"],
        },
        person: {
          hash: "p1",
          type: "object",
          properties: { name: { type: "string" }, parent: { schema: "person" } },
        },
        red: { hash: "r1", const: "red" },
        blue: { hash: "b1", const: "blue" },
        colour: { hash: "o1", oneOf: [{ schema: "red" }, { schema: "red" }, { schema: "blue" }] },
      }),
    );
    const checkout = s.get("checkout");
    const countries = [{ value: "nl" }, { value: "de" }];

    expect(checkout.constraints).toEqual({
      billing: { required: true },
      "billing.city": { required: true, minLength: 2 },
      "billing.country": {},
      shipping: { required: true },
      "shipping.city": { required: true, minLength: 2 },
      "shipping.country": {},
    });
    expect(checkout.options).toEqual({
      "billing.country": countries,
      "shipping.country": countries,
    });
    expect(checkout.withInput({}).constraints).toEqual(checkout.constraints);
    expect(checkout.field("shipping").fields.map((field) => field.path)).toEqual([
      "shipping.city",
      "shipping.country",
    ]);
    expect(checkout.field("shipping").renderAs).toBe("object");
    expect(checkout.field("shipping.country").renderAs).toBe("select");
    expect(checkout.field("shipping").annotations).toEqual({ title: "Shipping address" });
    expect(checkout.field("shipping.country").annotations).toEqual({ title: "Country" });
    // Two branches naming one schema give one choice, and do not hide the others.
    expect(s.get("colour").options).toEqual([{ value: "red" }, { value: "blue" }]);
    expect(s.get("person").constraints).toEqual({ name: {}, parent: {} });
    expect(s.get("person").field("parent.parent.name").renderAs).toBe("text");
  });

  test("a field validated alone reads undefined as absent, which fails only where its object requires it", () => {
    const { s } = setup();
    let checked = 0;
    const signUp = s.get("signUp", {
      refine: [
        {
          key: "nameFree",
          path: "displayName",
          check: () => {
            checked++;
            return true;
          },
        },
      ],
    });

    expect(signUp.field("nickname").validate(undefined)).toEqual({ value: undefined });
    expect(signUp.field("address").isValid(undefined)).toBe(true);
    // The params and the message validating the whole value gives, at the field.
    expect(s.validate("signUp", { displayName: "Ada" }).issues).toEqual([
      {
        message: "Tell us your email address",
        path: ["email"],
        code: "required",
        params: { key: "email" },
        schema: "signUp",
      },
    ]);
    expect(signUp.field("email").validate(undefined).issues).toEqual([
      {
        message: "Tell us your email address",
        path: [],
        code: "required",
        params: { key: "email" },
        schema: "signUp",
      },
    ]);
    expect(signUp.field("address.city").validate(undefined).issues).toEqual([
      {
        message: "Which city should we deliver to?",
        path: [],
        code: "required",
        params: { key: "city" },
        schema: "signUp",
      },
    ]);
    expect(signUp.field("displayName").validate(undefined).issues![0].message).toBe(
      "Value is required.",
    );
    expect(checked).toBe(0);
  });

  test("a field the schema lacks reports no missing schema, and each datafile reports a missing schema once", () => {
    const diagnostics: string[] = [];
    const f = createFeaturevisor({
      datafile: datafile(),
      logLevel: "warn",
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic.code),
    });
    const s = createSchemas(f);
    const missing = () => diagnostics.filter((code) => code === "schema_not_found");

    expect(s.get("signUp").field("emial").validate("x").issues![0]).toMatchObject({
      code: "schemaNotFound",
      params: { schema: "signUp", field: "emial" },
    });
    expect(missing()).toEqual([]);
    s.get("checkout").field("email").validate("x");
    s.validate("checkout", {});
    expect(missing()).toEqual(["schema_not_found"]);
    f.setDatafile(datafile(undefined, "2"));
    s.validate("checkout", {});
    expect(missing()).toEqual(["schema_not_found", "schema_not_found"]);
  });

  test("a handle is kept for a key the datafile has, never for one it lacks", () => {
    const { s } = setup();
    const options = { messages: {} };

    expect(s.get("coupon")).toBe(s.get("coupon"));
    expect(s.get("missing")).not.toBe(s.get("missing"));
    expect(s.get("missing", options)).not.toBe(s.get("missing", options));
    expect(s.get("missing").validate("x").issues![0].code).toBe("schemaNotFound");
  });
});

describe("annotations", () => {
  const form: DatafileSchema = {
    hash: "f1",
    type: "object",
    properties: {
      email: {
        type: "string",
        annotations: { title: "Email address", placeholder: "ada@example.com" },
      },
      plan: {
        type: "string",
        enum: ["free", "pro", "team"],
        annotations: {
          title: "Plan",
          options: {
            free: { title: "Free" },
            pro: { title: "Pro", badge: "popular" },
            team: { title: "Team" },
          },
        },
      },
      seats: {
        enum: [1, 5, null],
        annotations: { options: { "1": { title: "Just me" }, null: { title: "Not sure" } } },
      },
      country: { schema: "country", annotations: { title: "Country of residence" } },
      nickname: {
        oneOf: [
          { type: "string", maxLength: 3 },
          { const: null, annotations: { title: "No nickname" } },
        ],
        annotations: { title: "Nickname" },
      },
      address: { schema: "postal", annotations: { order: ["postcode", "city"] } },
      "a.b": { type: "string" },
    },
    required: ["email", "plan", "country"],
    annotations: { title: "Create your account", order: ["plan", "email", "nope"] },
  };
  const country: DatafileSchema = {
    hash: "c1",
    oneOf: [
      { const: "GB", annotations: { title: "United Kingdom", flag: "gb" } },
      { const: "NL", annotations: { title: "Netherlands", flag: "nl" } },
    ],
    annotations: { title: "Country" },
  };
  const postal: DatafileSchema = {
    hash: "p1",
    type: "object",
    properties: {
      city: { type: "string", annotations: { title: "City" } },
      street: { type: "string" },
      postcode: { type: "string" },
    },
    required: ["city"],
    annotations: { title: "Address", order: ["street", "city"] },
  };
  const annotated = (options?: Parameters<typeof createSchemas>[1]) =>
    setup(options, datafile({ form, country, postal }));
  const filled = { email: "ada@example.com", plan: "free", country: "GB" };

  test("a handle has its own annotations, over those of a schema its field references", () => {
    const { s } = annotated();
    const signUpForm = s.get("form");

    expect(signUpForm.annotations).toEqual({
      title: "Create your account",
      order: ["plan", "email", "nope"],
    });
    expect(Object.isFrozen(signUpForm.annotations)).toBe(true);
    expect(signUpForm.field("email").annotations).toEqual({
      title: "Email address",
      placeholder: "ada@example.com",
    });
    // The reference's own title wins over the referenced schema's.
    expect(signUpForm.field("country").annotations).toEqual({ title: "Country of residence" });
    expect(s.get("country").annotations.title).toBe("Country");
    expect(signUpForm.field("address").annotations).toEqual({
      title: "Address",
      order: ["postcode", "city"],
    });
    expect(signUpForm.field("address.city").annotations.title).toBe("City");
    expect(signUpForm.field("address.city").name).toBe("city");
    expect(signUpForm.name).toBe("");
    expect(s.get("missing").annotations).toEqual({});
  });

  test("fields come in order, then the fields it leaves out in name order, and are the handles field gives", () => {
    const { s } = annotated();
    const signUpForm = s.get("form");

    // The ones `order` leaves out follow by code point, so `a.b` sorts before `address`.
    expect(signUpForm.fields.map((field) => field.name)).toEqual([
      "plan",
      "email",
      "a.b",
      "address",
      "country",
      "nickname",
      "seats",
    ]);
    expect(signUpForm.fields[0]).toBe(signUpForm.field("plan"));
    expect(signUpForm.fields).toBe(signUpForm.fields);
    // A field beside a reference orders the referenced schema's fields for that use only.
    expect(signUpForm.field("address").fields.map((field) => field.path)).toEqual([
      "address.postcode",
      "address.city",
      "address.street",
    ]);
    expect(s.get("postal").fields.map((field) => field.name)).toEqual([
      "street",
      "city",
      "postcode",
    ]);
    // A key a path would read otherwise still has a handle of its own.
    const dotted = signUpForm.fields[2];
    expect(dotted.name).toBe("a.b");
    expect(codes(dotted.validate(1).issues)).toEqual([["type", ""]]);
    expect(signUpForm.field("email").fields).toEqual([]);
    expect(s.get("missing").fields).toEqual([]);
  });

  test("options carry each choice's title and what its vocabulary declares", () => {
    const { s } = annotated();
    const signUpForm = s.get("form");

    expect(signUpForm.field("plan").options).toEqual([
      { value: "free", title: "Free" },
      { value: "pro", title: "Pro", badge: "popular" },
      { value: "team", title: "Team" },
    ]);
    expect(signUpForm.field("seats").options).toEqual([
      { value: 1, title: "Just me" },
      { value: 5 },
      { value: null, title: "Not sure" },
    ]);
    expect(signUpForm.field("country").options).toEqual([
      { value: "GB", title: "United Kingdom", flag: "gb" },
      { value: "NL", title: "Netherlands", flag: "nl" },
    ]);
    // A nullable field's branches carry a field's annotations, so they make no choices.
    expect(signUpForm.field("nickname").options).toEqual([]);
    expect(signUpForm.field("plan").option("pro")?.badge).toBe("popular");
    expect(signUpForm.options.plan[1].title).toBe("Pro");
    expect(Object.isFrozen(signUpForm.field("plan").options[0])).toBe(true);
  });

  test("issues carry the field's title, and an enum's issue its choices' titles when every choice has one", () => {
    const { s } = annotated();

    expect(s.validate("form", {}).issues!.map(({ params }) => params)).toEqual([
      { key: "email", title: "Email address" },
      { key: "plan", title: "Plan" },
      { key: "country", title: "Country of residence" },
    ]);

    const issues = s.validate("form", {
      email: 1,
      plan: "gold",
      seats: 7,
      country: "FR",
      nickname: "abcd",
      extra: true,
    }).issues!;
    expect(issues.map(({ code, params }) => [code, params])).toEqual([
      ["type", { type: "string", received: "number", title: "Email address" }],
      [
        "enum",
        { options: ["free", "pro", "team"], titles: ["Free", "Pro", "Team"], title: "Plan" },
      ],
      ["enum", { options: [1, 5, null] }],
      [
        "enum",
        {
          options: ["GB", "NL"],
          titles: ["United Kingdom", "Netherlands"],
          title: "Country of residence",
        },
      ],
      ["maxLength", { maxLength: 3, length: 4, title: "Nickname" }],
      ["additionalProperties", { key: "extra" }],
    ]);
    expect(issues[1].message).toBe("Plan must be one of Free, Pro, Team.");

    const worded = annotated({ messages: { required: "{title} is required" } }).s;
    expect(worded.validate("form", { plan: "free", country: "GB" }).issues![0].message).toBe(
      "Email address is required",
    );

    const checked = s.get("form", { refine: [{ key: "free", path: "email", check: () => false }] });
    expect(checked.validate(filled).issues![0].params).toEqual({
      refine: "free",
      title: "Email address",
    });
  });

  test("annotations never change what validation accepts", () => {
    const strip = (node: unknown): unknown => {
      if (Array.isArray(node)) return node.map(strip);
      if (!node || typeof node !== "object") return node;
      return Object.fromEntries(
        Object.entries(node)
          .filter(([key]) => key !== "annotations")
          .map(([key, value]) => [key, key === "enum" || key === "const" ? value : strip(value)]),
      );
    };
    const { s } = annotated();
    const bare = setup(
      undefined,
      datafile(strip({ form, country, postal }) as Record<string, DatafileSchema>),
    ).s;

    for (const value of [{}, filled, { ...filled, plan: "gold", nickname: "abcd" }, 42]) {
      expect(codes(s.validate("form", value).issues)).toEqual(
        codes(bare.validate("form", value).issues),
      );
    }
  });
});

describe("mutations under conditions", () => {
  // As Core writes them in a datafile: conditions as trees, `mutate` compiled into operations.
  const signUp: DatafileSchema = {
    hash: "m1",
    type: "object",
    properties: {
      accountType: { type: "string", enum: ["personal", "business"] },
      displayName: { type: "string", minLength: 3, maxLength: 10 },
      taxId: { type: "string" },
      address: { schema: "postal" },
    },
    required: ["accountType", "displayName"],
    mutations: [
      {
        key: "germanBusiness",
        conditions: {
          and: [
            { input: "accountType", operator: "equals", value: "business" },
            { input: "address.country", operator: "equals", value: "DE" },
          ],
        },
        operations: [
          { op: "appendUnique", path: ["required"], value: "taxId" },
          { op: "set", path: ["properties", "taxId", "pattern"], value: "^DE[0-9]{9}$" },
          {
            op: "set",
            path: ["properties", "taxId", "messages"],
            value: { pattern: "Enter a German VAT number, such as DE123456789" },
          },
        ],
      },
      {
        key: "payingAccounts",
        conditions: "paying",
        operations: [{ op: "set", path: ["properties", "displayName", "maxLength"], value: 20 }],
      },
      {
        key: "relaxedNames",
        conditions: [{ feature: "relaxedNames" }],
        operations: [{ op: "set", path: ["properties", "displayName", "minLength"], value: 1 }],
      },
    ],
  } as unknown as DatafileSchema;
  const postal = {
    hash: "p1",
    type: "object",
    properties: { country: { type: "string" }, state: { type: "string" } },
    mutations: [
      {
        key: "unitedStates",
        conditions: [{ input: "country", operator: "equals", value: "US" }],
        operations: [{ op: "set", path: ["required"], value: ["state"] }],
      },
    ],
  } as unknown as DatafileSchema;

  // `valueFrom` reads the other side of a comparison from another field.
  const shipping = {
    hash: "s1",
    type: "object",
    properties: {
      billingCountry: { type: "string" },
      shippingCountry: { type: "string" },
      customsDescription: { type: "string" },
    },
    required: ["billingCountry"],
    mutations: [
      {
        key: "shipsAbroad",
        conditions: [
          {
            input: "shippingCountry",
            operator: "notEquals",
            valueFrom: { input: "billingCountry" },
          },
        ],
        operations: [{ op: "appendUnique", path: ["required"], value: "customsDescription" }],
      },
    ],
  } as unknown as DatafileSchema;

  function mutating(relaxed = false) {
    const f = createFeaturevisor({
      datafile: {
        schemaVersion: "4",
        revision: "1",
        segments: {
          paying: {
            hash: "g1",
            conditions: [{ attribute: "plan", operator: "equals", value: "paid" }],
          },
        },
        features: {
          relaxedNames: {
            hash: "f1",
            bucketBy: "userId",
            traffic: [{ key: "all", conditions: "*", percentage: relaxed ? 100000 : 0 }],
          },
        },
        variables: {},
        schemas: { signUp, postal, shipping },
      } as unknown as DatafileContent,
      logLevel: "fatal",
      context: { userId: "user-1" },
    });
    return createSchemas(f);
  }
  const personal = { accountType: "personal", displayName: "Ada" };

  test("a handle outside a view applies the mutations that read the context alone, as it changes", () => {
    const payment = {
      hash: "p1",
      type: "object",
      properties: {
        method: { type: "string", enum: ["card", "paypal"] },
        amount: { type: "integer", maximum: 100 },
        note: { type: "string", excluded: true },
      },
      mutations: [
        {
          key: "invoice",
          conditions: "business",
          operations: [
            { op: "append", path: ["properties", "method", "enum"], value: "invoice" },
            {
              op: "set",
              path: ["properties", "company"],
              value: { type: "string", annotations: { title: "Company" } },
            },
            { op: "set", path: ["properties", "note", "excluded"], value: false },
          ],
        },
        {
          key: "bigSpender",
          conditions: [{ input: "method", operator: "equals", value: "invoice" }],
          operations: [{ op: "set", path: ["properties", "amount", "maximum"], value: 1000 }],
        },
      ],
    };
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
        schemas: { payment },
      } as unknown as DatafileContent,
      logLevel: "fatal",
    });
    const s = createSchemas(f);
    const handle = s.get("payment");
    const methods = () =>
      handle.field("method").options.map((option: { value: unknown }) => option.value);

    expect(methods()).toEqual(["card", "paypal"]);
    expect(handle.field("note").excluded).toBe(true);
    expect(codes(handle.field("company").validate("Acme").issues)).toEqual([
      ["schemaNotFound", ""],
    ]);

    f.setContext({ accountType: "business" });
    expect(methods()).toEqual(["card", "paypal", "invoice"]);
    expect(handle.field("note").excluded).toBe(false);
    expect(handle.fields.map((field) => field.name)).toEqual([
      "amount",
      "company",
      "method",
      "note",
    ]);
    expect(handle.field("company").annotations).toEqual({ title: "Company" });
    expect(handle.field("company").validate("Acme").issues).toBeUndefined();
    // A mutation that reads the input applies only to a value, never outside a view.
    expect(handle.constraints.amount).toEqual({ max: 100, step: 1 });
    expect(handle.withInput({ method: "invoice" }).constraints.amount).toEqual({
      max: 1000,
      step: 1,
    });
    // The same as a view of nothing says, where no input condition matches.
    expect(handle.withInput({}).field("method").options).toEqual(handle.field("method").options);

    f.setContext({ accountType: "personal" });
    expect(methods()).toEqual(["card", "paypal"]);
  });

  test("input conditions change the rules for the value being validated", () => {
    const s = mutating();

    expect(
      s.validate("signUp", { ...personal, address: { country: "DE" } }).issues,
    ).toBeUndefined();

    const business = { accountType: "business", displayName: "Ada", address: { country: "DE" } };
    expect(codes(s.validate("signUp", business).issues)).toEqual([["required", "taxId"]]);

    const wrong = s.validate("signUp", { ...business, taxId: "NL1" }).issues!;
    expect(codes(wrong)).toEqual([["pattern", "taxId"]]);
    expect(wrong[0].message).toBe("Enter a German VAT number, such as DE123456789");
    expect(s.validate("signUp", { ...business, taxId: "DE123456789" }).issues).toBeUndefined();
  });

  test("valueFrom compares one field with another", () => {
    const s = mutating();

    expect(
      s.validate("shipping", { billingCountry: "NL", shippingCountry: "NL" }).issues,
    ).toBeUndefined();
    expect(
      codes(s.validate("shipping", { billingCountry: "NL", shippingCountry: "DE" }).issues),
    ).toEqual([["required", "customsDescription"]]);
    expect(
      s.validate("shipping", {
        billingCountry: "NL",
        shippingCountry: "DE",
        customsDescription: "Books",
      }).issues,
    ).toBeUndefined();
  });

  test("valueFrom compares a field with the context and with a variable", () => {
    const booking = {
      hash: "b1",
      type: "object",
      properties: {
        checkIn: { type: "string", format: "date-time" },
        guests: { type: "integer" },
      },
      issues: [
        {
          key: "checkInPast",
          conditions: [
            { input: "checkIn", operator: "before", valueFrom: { attribute: "currentDate" } },
          ],
          path: "checkIn",
          message: "Choose today or a later date",
        },
        {
          key: "tooManyGuests",
          conditions: [
            { input: "guests", operator: "greaterThan", valueFrom: { variable: "maxGuests" } },
          ],
          path: "guests",
          message: "Too many guests",
        },
      ],
    } as unknown as DatafileSchema;
    const f = createFeaturevisor({
      datafile: {
        ...datafile({ booking }),
        variables: { maxGuests: { type: "integer", defaultValue: 4 } },
      } as DatafileContent,
      logLevel: "fatal",
    });
    const s = createSchemas(f);
    const today = { context: { currentDate: "2026-12-07T00:00:00Z" } };

    expect(
      s.validate("booking", { checkIn: "2026-12-24T00:00:00Z", guests: 2 }, today).issues,
    ).toBeUndefined();
    expect(
      codes(s.validate("booking", { checkIn: "2026-12-01T00:00:00Z", guests: 5 }, today).issues),
    ).toEqual([
      ["refine", "checkIn"],
      ["refine", "guests"],
    ]);
    // Without currentDate in the context the comparison does not match, so the date passes.
    expect(
      s.validate("booking", { checkIn: "2026-12-01T00:00:00Z", guests: 2 }).issues,
    ).toBeUndefined();
  });

  test("an issue names the mutation that set or changed its rule", () => {
    const s = mutating();
    const business = { accountType: "business", displayName: "Ada", address: { country: "DE" } };
    const named = (issues: ReadonlyArray<SchemaIssue> | undefined) =>
      (issues || []).map(({ code, path, mutation }) => [code, path.join("."), mutation]);

    expect(named(s.validate("signUp", business).issues)).toEqual([
      ["required", "taxId", "germanBusiness"],
    ]);
    expect(named(s.validate("signUp", { ...business, taxId: "NL1" }).issues)).toEqual([
      ["pattern", "taxId", "germanBusiness"],
    ]);
    // A rule from the base names no mutation, even beside one a mutation changed.
    expect(
      named(s.validate("signUp", { ...business, displayName: "A", taxId: "NL1" }).issues),
    ).toEqual([
      ["minLength", "displayName", undefined],
      ["pattern", "taxId", "germanBusiness"],
    ]);
    expect(
      named(
        s.validate(
          "signUp",
          { ...personal, displayName: "A very long display name" },
          { context: { plan: "paid" } },
        ).issues,
      ),
    ).toEqual([["maxLength", "displayName", "payingAccounts"]]);
    // In a referenced schema, its own mutation names it.
    expect(named(s.validate("signUp", { ...personal, address: { country: "US" } }).issues)).toEqual(
      [["required", "address.state", "unitedStates"]],
    );
  });

  test("the translator sees the mutation an issue names", () => {
    const seen: unknown[] = [];
    const { s } = setup(
      {
        translate: (issue) => {
          seen.push([issue.path.join("."), issue.mutation]);
          return issue.mutation ? `Required for ${issue.mutation} accounts` : undefined;
        },
      },
      datafile({ signUp, postal } as Record<string, DatafileSchema>),
    );

    const business = { accountType: "business", displayName: "A", address: { country: "DE" } };

    expect(s.validate("signUp", business).issues).toEqual([
      {
        message: "Required for germanBusiness accounts",
        path: ["taxId"],
        code: "required",
        params: { key: "taxId" },
        schema: "signUp",
        mutation: "germanBusiness",
      },
      {
        message: 'Value at "displayName" must be at least 3 characters long (got 1).',
        path: ["displayName"],
        code: "minLength",
        params: { minLength: 3, length: 1 },
        schema: "signUp",
      },
    ]);
    expect(seen).toEqual([
      ["taxId", "germanBusiness"],
      ["displayName", undefined],
    ]);
  });

  test("context conditions read segments and features through the SDK", () => {
    const s = mutating();
    const longer = { ...personal, displayName: "Ada Lovelace" };

    expect(codes(s.validate("signUp", longer).issues)).toEqual([["maxLength", "displayName"]]);
    expect(s.validate("signUp", longer, { context: { plan: "paid" } }).issues).toBeUndefined();

    const short = { ...personal, displayName: "A" };
    expect(codes(s.validate("signUp", short).issues)).toEqual([["minLength", "displayName"]]);
    expect(mutating(true).validate("signUp", short).issues).toBeUndefined();
  });

  test("a mutation in a referenced schema reads that schema's own value, in every form that uses it", () => {
    const s = mutating();
    const american = { ...personal, address: { country: "US" } };

    expect(codes(s.validate("signUp", american).issues)).toEqual([["required", "address.state"]]);
    expect(codes(s.get("postal").validate({ country: "US" }).issues)).toEqual([
      ["required", "state"],
    ]);
    // A field's handle applies the mutations inside the field.
    expect(codes(s.get("signUp").field("address").validate({ country: "US" }).issues)).toEqual([
      ["required", "state"],
    ]);
    expect(s.get("signUp").field("address").validate({ country: "GB" }).issues).toBeUndefined();
  });

  test("every mutation that matches applies, and each combination answers the same every time", () => {
    const s = mutating(true);
    const value = {
      accountType: "business",
      displayName: "A Lovelace Ltd",
      address: { country: "DE" },
    };

    for (let run = 0; run < 3; run++) {
      expect(codes(s.validate("signUp", value, { context: { plan: "paid" } }).issues)).toEqual([
        ["required", "taxId"],
      ]);
      expect(codes(s.validate("signUp", value).issues)).toEqual([
        ["required", "taxId"],
        ["maxLength", "displayName"],
      ]);
    }
  });

  test("constraints, options and renderAs read the base rules, which no condition changes", () => {
    const s = mutating();

    expect(s.get("signUp").constraints.displayName).toEqual({
      required: true,
      minLength: 3,
      maxLength: 10,
    });
    expect(s.get("signUp").constraints.taxId).toEqual({});
  });
});

describe("views for the values typed so far", () => {
  // Conditions as JSON text, as Core writes them with `stringify`, and as trees.
  const postal = {
    hash: "p1",
    type: "object",
    properties: {
      country: { type: "string", enum: ["GB", "US"] },
      postcode: { type: "string", annotations: { title: "Postcode" } },
      state: { type: "string" },
    },
    required: ["country"],
    annotations: { order: ["country", "postcode", "state"] },
    mutations: [
      {
        key: "unitedStates",
        conditions: '{"input":"country","operator":"equals","value":"US"}',
        operations: [
          { op: "appendUnique", path: ["required"], value: "state" },
          { op: "set", path: ["properties", "postcode", "pattern"], value: "^[0-9]{5}$" },
          {
            op: "set",
            path: ["properties", "postcode", "annotations", "title"],
            value: "ZIP code",
          },
          { op: "set", path: ["annotations", "order"], value: ["country", "state", "postcode"] },
        ],
      },
    ],
  } as unknown as DatafileSchema;
  const order = {
    hash: "o1",
    type: "object",
    properties: {
      accountType: { type: "string", enum: ["personal", "business"] },
      taxId: { type: "string" },
      seats: { type: "integer", minimum: 1, maximum: 5 },
      billing: { schema: "postal", annotations: { title: "Billing address" } },
      shipping: { schema: "postal" },
      pickups: { type: "array", items: { schema: "postal" } },
      password: { type: "string" },
      confirmPassword: { type: "string" },
    },
    required: ["accountType"],
    mutations: [
      {
        key: "business",
        conditions: [{ input: "accountType", operator: "equals", value: "business" }],
        operations: [
          { op: "appendUnique", path: ["required"], value: "taxId" },
          { op: "set", path: ["properties", "taxId", "pattern"], value: "^[A-Z]{2}[0-9]{9}$" },
        ],
      },
      {
        key: "businessPlan",
        conditions: [{ attribute: "plan", operator: "equals", value: "business" }],
        operations: [{ op: "set", path: ["properties", "seats", "maximum"], value: 50 }],
      },
    ],
    issues: [
      {
        key: "passwordsDiffer",
        conditions: {
          input: "confirmPassword",
          operator: "notEquals",
          valueFrom: { input: "password" },
        },
        path: "confirmPassword",
        message: "The passwords do not match",
      },
    ],
  } as unknown as DatafileSchema;

  function viewing() {
    const f = createFeaturevisor({
      datafile: datafile({ order, postal } as Record<string, DatafileSchema>),
      logLevel: "fatal",
      context: { userId: "user-1" },
    });
    return { f, s: createSchemas(f) };
  }

  test("constraints show the rules that apply to the values, while the handle keeps the base", () => {
    const { s } = viewing();
    const handle = s.get("order");

    expect(handle.constraints.taxId).toEqual({});
    expect(handle.withInput({ accountType: "business" }).constraints.taxId).toEqual({
      required: true,
    });
    expect(handle.withInput({ accountType: "personal" }).constraints.taxId).toEqual({});
    expect(handle.withInput({ accountType: "business" }).field("taxId").constraints).toEqual({
      required: true,
    });
  });

  test("each use of a referenced schema resolves for its own value, and each row of an array for its own", () => {
    const { s } = viewing();
    const view = s.get("order").withInput({
      accountType: "personal",
      billing: { country: "US" },
      shipping: { country: "GB" },
      pickups: [{ country: "GB" }, { country: "US" }],
    });

    expect(view.constraints["billing.state"]).toEqual({ required: true });
    expect(view.constraints["shipping.state"]).toEqual({});
    expect(view.field("billing").constraints.state).toEqual({ required: true });
    expect(view.field("pickups.0").constraints.state).toEqual({});
    expect(view.field("pickups.1").constraints.state).toEqual({ required: true });
    // `[]` names no one row, so rows keep their base.
    expect(view.field("pickups[]").constraints.state).toEqual({});
  });

  test("annotations and the order of fields follow the mutations that match", () => {
    const { s } = viewing();
    const billing = s
      .get("order")
      .withInput({ billing: { country: "US" } })
      .field("billing");

    expect(billing.fields.map((field) => field.name)).toEqual(["country", "state", "postcode"]);
    expect(billing.field("postcode").annotations.title).toBe("ZIP code");
    // The reference's own annotations still win over the referenced schema's.
    expect(billing.annotations.title).toBe("Billing address");
    expect(
      s
        .get("order")
        .field("billing")
        .fields.map((field) => field.name),
    ).toEqual(["country", "postcode", "state"]);
    expect(s.get("order").field("billing.postcode").annotations.title).toBe("Postcode");
  });

  test("a field validates as it would inside the values, with the value given in its place", () => {
    const { s } = viewing();
    const values = { accountType: "business", billing: { country: "US" } };
    const view = s.get("order").withInput(values);

    expect(codes(view.field("taxId").validate("NL1").issues)).toEqual([["pattern", ""]]);
    expect(view.field("taxId").validate("NL123456789").issues).toBeUndefined();
    expect(s.get("order").field("taxId").validate("NL1").issues).toBeUndefined();
    expect(codes(view.field("billing.postcode").validate("1011 AB").issues)).toEqual([
      ["pattern", ""],
    ]);
    // A field's own mutations read the value validated, as outside a view.
    expect(codes(view.field("billing").validate({ country: "GB" }).issues)).toEqual([]);
    expect(codes(view.field("billing").validate({ country: "US" }).issues)).toEqual([
      ["required", "state"],
    ]);
    // The whole value validates as it always does, reading itself.
    expect(codes(view.validate({ accountType: "business" }).issues)).toEqual([
      ["required", "taxId"],
    ]);
  });

  test("a view reads the instance's context, under one given to for, under one given to validate", () => {
    const { f, s } = viewing();
    const handle = s.get("order");

    expect(handle.withInput({}).constraints.seats).toEqual({ min: 1, max: 5, step: 1 });
    const business = handle.withInput({}, { context: { plan: "business" } });
    expect(business.constraints.seats).toEqual({ min: 1, max: 50, step: 1 });
    expect(business.field("seats").validate(20).issues).toBeUndefined();
    expect(
      codes(business.field("seats").validate(20, { context: { plan: "free" } }).issues),
    ).toEqual([["maximum", ""]]);
    f.setContext({ plan: "business" });
    expect(handle.withInput({}).constraints.seats).toEqual({ min: 1, max: 50, step: 1 });
  });

  test("a view follows the context and the sticky values its mutations read", () => {
    const subject = {
      hash: "c1",
      type: "object",
      properties: { name: { type: "string", maxLength: 10 } },
      mutations: [
        {
          key: "dutch",
          conditions: [{ attribute: "country", operator: "equals", value: "nl" }],
          operations: [{ op: "set", path: ["properties", "name", "maxLength"], value: 3 }],
        },
        {
          key: "longNames",
          conditions: [{ feature: "longNames" }],
          operations: [{ op: "set", path: ["properties", "name", "maxLength"], value: 30 }],
        },
      ],
    } as unknown as DatafileSchema;
    const f = createFeaturevisor({
      datafile: {
        ...datafile({ subject }),
        features: {
          longNames: {
            hash: "l1",
            bucketBy: "userId",
            traffic: [{ key: "all", conditions: "*", percentage: 0 }],
          },
        },
      } as unknown as DatafileContent,
      logLevel: "fatal",
      context: { userId: "user-1", country: "de" },
    });
    const name = createSchemas(f).get("subject").withInput({ name: "Ada" }).field("name");

    expect(name.constraints).toEqual({ maxLength: 10 });
    expect(name.constraints).toBe(name.constraints);
    f.setContext({ country: "nl" });
    expect(name.constraints).toEqual({ maxLength: 3 });
    f.setStickyFeatures({ longNames: { enabled: true } });
    expect(name.constraints).toEqual({ maxLength: 30 });
  });

  test("a field validated alone in a view is required where the view's mutations say", () => {
    const { s } = viewing();
    const order = s.get("order");

    expect(
      codes(order.withInput({ accountType: "business" }).field("taxId").validate(undefined).issues),
    ).toEqual([["required", ""]]);
    expect(
      order.withInput({ accountType: "personal" }).field("taxId").validate(undefined).issues,
    ).toBeUndefined();
    expect(order.field("taxId").validate(undefined).issues).toBeUndefined();
  });

  test("a view keeps what it derives until the datafile changes", () => {
    const { f, s } = viewing();
    const view = s.get("order").withInput({ accountType: "business" });

    expect(view.constraints).toBe(view.constraints);
    expect(view.fields).toBe(view.fields);
    f.setDatafile(
      datafile(
        {
          order: { ...order, hash: "o2", required: [] },
          postal,
        } as Record<string, DatafileSchema>,
        "2",
      ),
    );
    expect(view.constraints.accountType).toEqual({});
    expect(view.constraints.taxId).toEqual({ required: true });
  });

  test("reads lists the fields conditions read, relative to the handle, at any depth", () => {
    const { s } = viewing();

    expect(s.get("order").reads).toEqual([
      "accountType",
      "confirmPassword",
      "password",
      "billing.country",
      "shipping.country",
      "pickups[].country",
    ]);
    expect(s.get("order").field("billing").reads).toEqual(["country"]);
    expect(s.get("order").field("taxId").reads).toEqual([]);
    expect(s.get("postal").reads).toEqual(["country"]);
    expect(s.get("missing").reads).toEqual([]);
  });

  test("a schema the datafile lacks has an empty view", () => {
    const { s } = viewing();
    const view = s.get("missing").withInput({});

    expect(view.constraints).toEqual({});
    expect(view.fields).toEqual([]);
    expect(codes(view.validate({}).issues)).toEqual([["schemaNotFound", ""]]);
  });
});

describe("a view of a field", () => {
  // A billing address that applies once billing differs from shipping, with American rules.
  const checkout = {
    hash: "c1",
    type: "object",
    properties: {
      billingSameAsShipping: { type: "boolean" },
      billingAddress: { schema: "address", excluded: true },
    },
    mutations: [
      {
        key: "separateBilling",
        conditions: [{ input: "billingSameAsShipping", operator: "equals", value: false }],
        operations: [
          { op: "set", path: ["properties", "billingAddress", "excluded"], value: false },
        ],
      },
    ],
  };
  const address = {
    hash: "a1",
    type: "object",
    properties: {
      country: { type: "string" },
      street: { type: "string" },
      state: { type: "string" },
    },
    required: ["country", "street"],
    mutations: [
      {
        key: "americanAddress",
        conditions: [{ input: "country", operator: "equals", value: "us" }],
        operations: [{ op: "appendUnique", path: ["required"], value: "state" }],
      },
    ],
  };

  test("keeps the view's whole input, with the field's value replaced, so the rules around it apply", () => {
    const { s } = setup(undefined, datafile({ checkout, address } as never));
    const form = s.get("checkout").withInput({ billingSameAsShipping: false });
    const billing = form.field("billingAddress").withInput({ country: "us" });

    expect(billing.excluded).toBe(false);
    expect(billing.fields.filter((field) => !field.excluded).map((field) => field.name)).toEqual([
      "country",
      "state",
      "street",
    ]);
    expect(codes(billing.validate({ country: "us", street: "Main" }).issues)).toEqual([
      ["required", "state"],
    ]);
    expect(billing.constraints).toMatchObject({ state: { required: true } });
    // The input around it is the view's, so billing the same as shipping still leaves it out.
    const same = s.get("checkout").withInput({ billingSameAsShipping: true });
    expect(same.field("billingAddress").withInput({ country: "us" }).excluded).toBe(true);
  });

  test("a field's view without a view around it judges the field, never letting a value through", () => {
    const { s } = setup(undefined, datafile({ checkout, address } as never));
    const billing = s.get("checkout").field("billingAddress").withInput({ country: "us" });

    expect(billing.excluded).toBe(false);
    expect(codes(billing.validate({ country: "us" }).issues)).toEqual([
      ["required", "street"],
      ["required", "state"],
    ]);
  });
});

describe("form data", () => {
  test("is read by the schema's types, leaving out what it does not describe", () => {
    const { s } = setup();
    const data = new URLSearchParams();
    data.append("email", "ada@example.com");
    data.append("displayName", "Ada");
    data.append("age", " 36 ");
    data.append("nickname", "");
    data.append("tags", "new");
    data.append("tags", "vip");
    data.append("items[0].name", "Pen");
    data.append("items.0.quantity", "2");
    data.append("items[1].name", "Ink");
    data.append("address.city", "Leiden");
    data.append("csrf", "token");
    data.append("intent", "save");

    const value = s.get("signUp").fromFormData(data);

    expect(value).toEqual({
      email: "ada@example.com",
      displayName: "Ada",
      age: 36,
      // Clearing a nullable field is how a form sets it to null.
      nickname: null,
      tags: ["new", "vip"],
      items: [{ name: "Pen", quantity: 2 }, { name: "Ink" }],
      address: { city: "Leiden" },
      marketingConsent: false,
    });
    expect(s.isValid("signUp", value)).toBe(true);
  });

  test("a checkbox reads on and true as true, and text that spells no number stays text", () => {
    const { s } = setup();
    const data = new URLSearchParams("email=a@b.c&displayName=Ada&marketingConsent=on&age=old");

    const value = s.get("signUp").fromFormData(data) as Record<string, unknown>;

    expect(value.marketingConsent).toBe(true);
    expect(value.age).toBe("old");
    expect(codes(s.validate("signUp", value).issues)).toEqual([["type", "age"]]);
  });

  test("a row left empty keeps its index, so issues sit at the inputs they are about", () => {
    const { s } = setup();
    const data = new URLSearchParams(
      "email=a@b.c&displayName=Ada&items[0].name=&items[0].quantity=&items[1].name=Ink&items[1].quantity=0&tags[1]=vip",
    );

    const value = s.get("signUp").fromFormData(data) as Record<string, unknown>;

    expect(value.items).toEqual([{}, { name: "Ink", quantity: 0 }]);
    // Rows are numbered from 0 in index order, so a list of values starts at its first item.
    expect(value.tags).toEqual(["vip"]);
    expect(codes(s.validate("signUp", value).issues)).toEqual([
      ["required", "items.0.name"],
      ["minimum", "items.1.quantity"],
    ]);

    // A row no input names leaves no gap, since a form that removed it reads the rest in order.
    const gap = s.get("signUp").fromFormData(new URLSearchParams("email=a@b.c&items[1].name=Ink"));
    expect((gap as Record<string, unknown>).items).toEqual([{ name: "Ink" }]);
  });

  test("a required list with nothing chosen reads as [], and an optional one stays absent", () => {
    const { s } = setup(
      undefined,
      datafile({
        prefs: {
          hash: "p1",
          type: "object",
          properties: {
            topics: { type: "array", items: { type: "string", enum: ["news", "deals"] } },
            extras: { type: "array", items: { type: "string" } },
            note: { oneOf: [{ type: "string" }, { const: null }] },
          },
          required: ["topics"],
        },
      }),
    );

    const value = s.get("prefs").fromFormData(new URLSearchParams("topics=&note="));

    expect(value).toEqual({ topics: [], note: null });
    expect(s.isValid("prefs", value)).toBe(true);
  });
});

describe("issues", () => {
  // As Core writes them in a datafile: each entry reports its issue when its conditions match.
  const signUp = {
    hash: "i1",
    type: "object",
    properties: {
      email: { type: "string" },
      password: { type: "string", minLength: 8, annotations: { title: "Password" } },
      confirmPassword: { type: "string", annotations: { title: "Confirmation" } },
      address: { schema: "address" },
    },
    required: ["email", "password"],
    issues: [
      {
        key: "passwordsDiffer",
        conditions: [
          { input: "confirmPassword", operator: "notEquals", valueFrom: { input: "password" } },
        ],
        path: "confirmPassword",
        message: "{title} does not match the password",
      },
      {
        key: "dutchWithoutConfirmation",
        conditions: ["dutch", { input: "confirmPassword", operator: "notExists" }],
        message: "Dutch sign ups confirm their password",
      },
      {
        key: "cityHoldsPassword",
        conditions: [
          { input: "address.city", operator: "equals", valueFrom: { input: "password" } },
        ],
        path: "address.city",
        message: "Choose a password unlike your city",
      },
    ],
  } as unknown as DatafileSchema;
  const address = {
    hash: "a1",
    type: "object",
    properties: {
      city: { type: "string", annotations: { title: "City" } },
      postcode: { type: "string" },
    },
    required: ["city"],
    issues: [
      {
        key: "postcodeInCity",
        conditions: [{ input: "city", operator: "equals", valueFrom: { input: "postcode" } }],
        path: "postcode",
        message: "A postcode is not a city",
      },
    ],
    mutations: [
      {
        key: "paid",
        conditions: "paying",
        operations: [
          {
            op: "set",
            path: ["issues"],
            value: [
              {
                key: "paidCity",
                conditions: [{ input: "city", operator: "equals", value: "Nowhere" }],
                path: "city",
                message: "Paying accounts live somewhere",
              },
            ],
          },
        ],
      },
    ],
  } as unknown as DatafileSchema;

  function setup() {
    const f = createFeaturevisor({
      datafile: {
        schemaVersion: "4",
        revision: "1",
        segments: {
          dutch: {
            hash: "d1",
            conditions: [{ attribute: "country", operator: "equals", value: "nl" }],
          },
          paying: {
            hash: "p1",
            conditions: [{ attribute: "plan", operator: "equals", value: "paid" }],
          },
        },
        features: {},
        variables: {},
        schemas: { signUp, address },
      } as unknown as DatafileContent,
      logLevel: "fatal",
    });
    return createSchemas(f);
  }
  const value = {
    email: "ada@example.com",
    password: "lovelace",
    confirmPassword: "lovelace",
    address: { city: "London" },
  };

  test("an entry reports its issue when its conditions match, and nothing otherwise", () => {
    const s = setup();

    expect(s.validate("signUp", value).issues).toBeUndefined();
    const [issue] = s.validate("signUp", { ...value, confirmPassword: "lovelaced" }).issues!;
    expect(issue).toEqual({
      message: "Confirmation does not match the password",
      path: ["confirmPassword"],
      code: "refine",
      params: { refine: "passwordsDiffer", title: "Confirmation" },
      schema: "signUp",
    });
  });

  test("a guard on the context joins the check, so other users never get the issue", () => {
    const s = setup();
    const { confirmPassword: _omitted, ...unconfirmed } = value;
    void _omitted;

    // A missing optional confirmation differs from the password, so passwordsDiffer reports too.
    expect(codes(s.validate("signUp", unconfirmed, { context: { country: "de" } }).issues)).toEqual(
      [["refine", "confirmPassword"]],
    );
    const dutch = s.validate("signUp", unconfirmed, { context: { country: "nl" } }).issues!;
    expect(dutch.map((issue) => [issue.params.refine, issue.path.join(".")])).toEqual([
      ["passwordsDiffer", "confirmPassword"],
      ["dutchWithoutConfirmation", ""],
    ]);
    // Without a path, the issue belongs to the object.
    expect(flattenIssues(dutch).formErrors).toEqual(["Dutch sign ups confirm their password"]);
  });

  test("an issue of shape holds back the entries that read its field, and other issues do not", () => {
    const s = setup();
    const { email: _email, ...withoutEmail } = value;
    void _email;
    const { password: _password, ...withoutPassword } = value;
    void _password;

    // A missing email says nothing about the two passwords, so their entry still runs.
    expect(
      codes(s.validate("signUp", { ...withoutEmail, confirmPassword: "other" }).issues),
    ).toEqual([
      ["required", "email"],
      ["refine", "confirmPassword"],
    ]);
    // A password that is missing or not text leaves nothing to compare, so the entry waits.
    expect(
      codes(s.validate("signUp", { ...withoutPassword, confirmPassword: "other" }).issues),
    ).toEqual([["required", "password"]]);
    expect(
      codes(s.validate("signUp", { ...value, password: 5, confirmPassword: "other" }).issues),
    ).toEqual([["type", "password"]]);
    expect(
      codes(s.validate("signUp", { ...value, password: "short", confirmPassword: "other" }).issues),
    ).toEqual([
      ["minLength", "password"],
      ["refine", "confirmPassword"],
    ]);
  });

  test("a path reaches into a field, with its title, and the schema's messages can replace the entry's", () => {
    const s = setup();
    const sameCity = { ...value, address: { city: "lovelace" } };

    expect(s.validate("signUp", sameCity).issues).toEqual([
      expect.objectContaining({
        path: ["address", "city"],
        message: "Choose a password unlike your city",
        params: { refine: "cityHoldsPassword", title: "City" },
      }),
    ]);
    // A form's messages for the field win over the entry's own.
    const worded = s.get("signUp", {
      messages: { confirmPassword: { refine: "The two passwords differ" } },
    });
    expect(worded.validate({ ...value, confirmPassword: "x" }).issues![0].message).toBe(
      "The two passwords differ",
    );
  });

  test("a referenced schema's issues run in every form that uses it, and in a field's handle", () => {
    const s = setup();
    const postcodeCity = { city: "1012", postcode: "1012" };

    expect(codes(s.validate("signUp", { ...value, address: postcodeCity }).issues)).toEqual([
      ["refine", "address.postcode"],
    ]);
    expect(codes(s.get("signUp").field("address").validate(postcodeCity).issues)).toEqual([
      ["refine", "postcode"],
    ]);
    expect(codes(s.validate("address", postcodeCity).issues)).toEqual([["refine", "postcode"]]);
  });

  test("a view's field runs the entries of the objects around it for the field, on the whole input", () => {
    const s = setup();
    const view = s.get("signUp").withInput({ ...value, confirmPassword: "lovelaced" });
    const confirmation = view.field("confirmPassword");

    // The given value takes the field's place in the view's input.
    expect(confirmation.validate("lovelaced").issues).toEqual([
      {
        message: "Confirmation does not match the password",
        path: [],
        code: "refine",
        params: { refine: "passwordsDiffer", title: "Confirmation" },
        schema: "signUp",
      },
    ]);
    expect(confirmation.validate("lovelace").issues).toBeUndefined();
    expect(confirmation.isValid("lovelace")).toBe(true);
    // An entry about a field inside the field, at its path from the field, and the field's own entries once.
    const address = view.field("address");
    expect(codes(address.validate({ city: "lovelace" }).issues)).toEqual([["refine", "city"]]);
    expect(codes(address.validate({ city: "1012", postcode: "1012" }).issues)).toEqual([
      ["refine", "postcode"],
    ]);
    expect(codes(view.field("address.city").validate("lovelace").issues)).toEqual([["refine", ""]]);
    // An entry waits for the issues of shape of the fields it reads, as validating the whole value does.
    const unreadable = s.get("signUp").withInput({ ...value, password: 5 });
    expect(unreadable.field("confirmPassword").validate("other").issues).toBeUndefined();
    // An entry without a path, or about another field, belongs to the whole value.
    expect(
      s
        .get("signUp")
        .withInput({ email: "a" }, { context: { country: "nl" } })
        .field("email")
        .validate("a").issues,
    ).toBeUndefined();
    // A view of a field judges the entries from its own root down.
    const postcode = s.get("signUp").field("address").withInput({ city: "1012" }).field("postcode");
    expect(codes(postcode.validate("1012").issues)).toEqual([["refine", ""]]);
    expect(postcode.validate("1013").issues).toBeUndefined();
    // Outside a view, a field has no input to judge the entries around it on.
    expect(s.get("signUp").field("confirmPassword").validate("lovelaced").issues).toBeUndefined();
  });

  test("a mutation can change a node's issues", () => {
    const s = setup();
    const nowhere = { city: "Nowhere" };

    expect(s.validate("address", nowhere).issues).toBeUndefined();
    expect(codes(s.validate("address", nowhere, { context: { plan: "paid" } }).issues)).toEqual([
      ["refine", "city"],
    ]);
    expect(s.validate("address", nowhere, { context: { plan: "paid" } }).issues![0].mutation).toBe(
      "paid",
    );
  });
});

describe("checks in code", () => {
  test("run after the rules, only where nothing has an issue, with input, context and a signal", () => {
    const { s } = setup();
    const seen: unknown[] = [];
    const handle = s.get("signUp", {
      refine: [
        {
          key: "nameFree",
          path: "displayName",
          check: (name, { input, context, signal }) => {
            seen.push([
              name,
              (input as { email: string }).email,
              context.locale,
              signal instanceof AbortSignal,
            ]);
            return name !== "Taken";
          },
          message: "That name is taken",
        },
      ],
    });

    expect(
      handle.validate({ ...valid, displayName: "A" }).issues!.map((issue) => issue.code),
    ).toEqual(["minLength"]);
    expect(seen).toEqual([]);

    expect(handle.validate({ ...valid, displayName: "Taken" }).issues).toEqual([
      {
        message: "That name is taken",
        path: ["displayName"],
        code: "refine",
        params: { refine: "nameFree" },
        schema: "signUp",
      },
    ]);
    expect(seen).toEqual([["Taken", "ada@example.com", "nl", true]]);
  });

  test("a check that throws fails closed with refineError", () => {
    const { s } = setup();
    const handle = s.get("signUp", {
      refine: [
        {
          key: "nameFree",
          path: "displayName",
          check: () => {
            throw new Error("offline");
          },
        },
      ],
    });

    expect(handle.validate(valid).issues![0]).toMatchObject({
      code: "refineError",
      message: 'Value at "displayName" could not be checked.',
    });
  });

  test("asynchronous checks return a promise, in order, and their messages follow the lookup", async () => {
    const { s } = setup({ messages: { refine: "Not allowed" } });
    const handle = s.get("signUp", {
      refine: [
        {
          key: "slow",
          path: "displayName",
          check: () => new Promise<boolean>((done) => setTimeout(() => done(false), 5)),
        },
        { key: "fast", path: "email", check: async () => false },
        { key: "rejects", path: "country", check: () => Promise.reject(new Error("down")) },
      ],
    });

    const result = await handle.validate({ ...valid, country: "NL" });

    expect(
      result.issues!.map(({ code, path, message }) => [code, path.join("."), message]),
    ).toEqual([
      ["refine", "displayName", "Not allowed"],
      ["refine", "email", "Not allowed"],
      ["refineError", "country", 'Value at "country" could not be checked.'],
    ]);
    expect(await handle.isValid(valid)).toBe(false);
  });

  test("checks on one field run in order and stop at the first that fails, and a check can give params", async () => {
    const { s } = setup();
    const asked: string[] = [];
    // A typo the checksum finds is never sent to the API.
    const handle = s.get("signUp", {
      refine: [
        {
          key: "checksum",
          path: "displayName",
          check: (name: string) => (name.endsWith("!") ? { params: { name } } : true),
          message: "{name} has a typo",
        },
        {
          key: "available",
          path: "displayName",
          check: async (name: string) => {
            asked.push(name);
            return name === "Taken" ? { params: { name, refine: "x", title: "y" } } : true;
          },
          message: "{name} is taken",
        },
        { key: "email", path: "email", check: async () => false, message: "Never" },
      ],
    });

    const typo = await handle.validate({ ...valid, displayName: "Ada!" });
    expect(
      typo.issues!.map(({ path, params, message }) => [path.join("."), params, message]),
    ).toEqual([
      ["displayName", { name: "Ada!", refine: "checksum" }, "Ada! has a typo"],
      ["email", { refine: "email" }, "Never"],
    ]);
    expect(asked).toEqual([]);
    // A check's params never replace refine or title.
    const taken = await handle.validate({ ...valid, displayName: "Taken" });
    expect(taken.issues![0]).toMatchObject({
      params: { name: "Taken", refine: "available" },
      message: "Taken is taken",
    });
    expect(asked).toEqual(["Taken"]);
  });

  test("a check with [] runs for every item, at the item's path", () => {
    const { s } = setup();
    const handle = s.get("signUp", {
      refine: [{ key: "inStock", path: "items[].name", check: (name) => name !== "Ink" }],
    });

    expect(
      codes(handle.validate({ ...valid, items: [{ name: "Pen" }, { name: "Ink" }] }).issues),
    ).toEqual([["refine", "items.1.name"]]);
  });

  test("what checks and option sources read joins reads and dependents", () => {
    const returns = {
      hash: "r1",
      type: "object",
      properties: {
        orderId: { type: "string" },
        items: {
          type: "array",
          items: {
            type: "object",
            properties: { sku: { type: "string" }, role: { type: "string" } },
          },
        },
      },
    };
    const { s } = setup(undefined, datafile({ returns } as never));
    const handle = s.get("returns", {
      optionSources: [
        { key: "orderItems", path: "items[].sku", reads: ["orderId"], lookup: async () => true },
      ],
      refine: [{ key: "oneAdmin", path: "items", reads: ["items[].role"], check: () => true }],
    });

    expect(handle.reads).toEqual(["orderId", "items[].role"]);
    expect(handle.reads).toBe(handle.reads);
    expect(handle.dependents("orderId")).toEqual(["items[].sku"]);
    expect(handle.dependents("items.2.role")).toEqual(["items"]);
    // A check reads every row its reads name, so a change to one row's field makes the check
    // of every row one to validate again, the other rows' own fields too.
    const unique = s.get("returns", {
      refine: [
        { key: "uniqueSku", path: "items[].sku", reads: ["items[].sku"], check: () => true },
        { key: "skuForRole", path: "items[].role", reads: ["items[].sku"], check: () => true },
        { key: "self", path: "orderId", reads: ["orderId"], check: () => true },
      ],
    });
    expect(unique.dependents("items.1.sku")).toEqual(["items[].sku", "items[].role"]);
    expect(unique.dependents("items[].sku")).toEqual(["items[].sku", "items[].role"]);
    expect(unique.dependents("orderId")).toEqual([]);
    // A schema's handle without checks reads only what its rules do.
    expect(s.get("returns").reads).toEqual([]);
    expect(s.get("returns").dependents("orderId")).toEqual([]);
  });

  test("reads holds a check back while the fields it reads have issues", () => {
    const { s } = setup();
    let calls = 0;
    const handle = s.get("signUp", {
      refine: [
        {
          key: "itemsFit",
          path: "displayName",
          reads: ["items"],
          check: () => {
            calls++;
            return true;
          },
        },
      ],
    });

    handle.validate({ ...valid, items: [{ quantity: 1 }] });
    expect(calls).toBe(0);
    handle.validate({ ...valid, items: [{ name: "Pen" }] });
    expect(calls).toBe(1);
  });

  test("a check's and a lookup's issue carry the title of a field only a mutation adds", async () => {
    const order = {
      hash: "o1",
      type: "object",
      properties: { business: { type: "boolean" } },
      mutations: [
        {
          key: "business",
          conditions: [{ input: "business", operator: "equals", value: true }],
          operations: [
            {
              op: "set",
              path: ["properties", "vatNumber"],
              value: { type: "string", annotations: { title: "VAT number" } },
            },
          ],
        },
      ],
    };
    const { s } = setup(undefined, datafile({ order } as never));
    // The lookup is found, so the check after it on the same field runs too.
    const handle = s.get("order", {
      refine: [{ key: "vatKnown", path: "vatNumber", check: () => false }],
      optionSources: [{ key: "vatRegister", path: "vatNumber", lookup: async () => true }],
    });
    const lookedUp = s.get("order", {
      optionSources: [{ key: "vatRegister", path: "vatNumber", lookup: async () => undefined }],
    });
    const value = { business: true, vatNumber: "NL1" };

    const issues = [
      ...(await lookedUp.validate(value)).issues!,
      ...(await handle.validate(value)).issues!,
    ];
    expect(issues.map(({ code, params, message }) => [code, params, message])).toEqual([
      [
        "enum",
        { optionSource: "vatRegister", title: "VAT number" },
        "VAT number is not one of its choices.",
      ],
      ["refine", { refine: "vatKnown", title: "VAT number" }, "VAT number is not valid."],
    ]);
    // The same in a view's field handle.
    const own = [
      ...(await lookedUp.withInput(value).field("vatNumber").validate("NL1")).issues!,
      ...(await handle.withInput(value).field("vatNumber").validate("NL1")).issues!,
    ];
    expect(own.map(({ params }) => params)).toEqual([
      { optionSource: "vatRegister", title: "VAT number" },
      { refine: "vatKnown", title: "VAT number" },
    ]);
  });

  test("aborting the signal rejects the validation with its reason", async () => {
    const { s } = setup();
    const controller = new AbortController();
    const handle = s.get("signUp", {
      refine: [{ key: "slow", path: "displayName", check: () => new Promise<boolean>(() => {}) }],
    });

    const result = handle.validate(valid, { signal: controller.signal });
    controller.abort(new Error("newer input"));

    await expect(result).rejects.toThrow("newer input");
  });

  test("an aborted signal leaves checks that answer at once synchronous", () => {
    const { s } = setup();
    const controller = new AbortController();
    controller.abort(new Error("gone"));
    const handle = s.get("signUp", {
      refine: [{ key: "named", path: "displayName", check: (name: string) => name !== "Bob" }],
    });

    const result = handle.validate({ ...valid, displayName: "Bob" }, { signal: controller.signal });

    expect(codes((result as SchemaResult<unknown>).issues)).toEqual([["refine", "displayName"]]);
  });

  test("a translator that throws rejects an asynchronous validation, never leaving it pending", async () => {
    const { s } = setup({
      translate: () => {
        throw new Error("translator broke");
      },
    });
    const handle = s.get("signUp", {
      refine: [{ key: "free", path: "email", check: async () => false }],
    });

    await expect(handle.validate(valid)).rejects.toThrow("translator broke");
  });

  test("a check on every value of an open object runs in the handle of one value", () => {
    const { s } = setup(
      undefined,
      datafile({
        labels: { hash: "l1", type: "object", additionalProperties: { type: "string" } },
      }),
    );
    const handle = s.get("labels", {
      refine: [
        { key: "lower", path: "*", check: (label: string) => label === label.toLowerCase() },
      ],
    });

    expect(codes(handle.validate({ en: "Hi" }).issues)).toEqual([["refine", "en"]]);
    expect(codes(handle.field("en").validate("Hi").issues)).toEqual([["refine", ""]]);
    expect(handle.field("en").validate("hi").issues).toBeUndefined();
  });

  test("a field's handle runs its own checks, relative to the field", () => {
    const { s } = setup();
    const handle = s.get("signUp", {
      refine: [
        { key: "nameFree", path: "displayName", check: (name) => name !== "Taken" },
        { key: "total", path: "displayName", reads: ["items"], check: () => false },
      ],
    });

    expect(codes(handle.field("displayName").validate("Taken").issues)).toEqual([["refine", ""]]);
    expect(handle.field("displayName").isValid("Ada")).toBe(true);
  });

  test("Standard Schema's validate runs the checks too, with a signal from libraryOptions", async () => {
    const { s } = setup();
    const handle = s.get("signUp", {
      refine: [{ key: "nameFree", path: "displayName", check: async (name) => name !== "Taken" }],
    });

    const result = await handle["~standard"].validate({ ...valid, displayName: "Taken" });

    expect(codes(result.issues as SchemaIssue[])).toEqual([["refine", "displayName"]]);
  });

  test("input is the whole value in the schema's handle, and the field's value in a field's", () => {
    const { s } = setup();
    const inputs: unknown[] = [];
    const handle = s.get("signUp", {
      refine: [
        {
          key: "nameFree",
          path: "displayName",
          check: (_name, { input }) => {
            inputs.push(input);
            return true;
          },
        },
      ],
    });

    handle.validate(valid);
    handle.field("displayName").validate("Ada");
    // A field of a view from the root sees the whole input, with the value in its place.
    handle.withInput(valid).field("displayName").validate("Grace");
    expect(inputs).toEqual([valid, "Ada", { ...valid, displayName: "Grace" }]);
  });

  test("a check or a lookup that throws or rejects reports schema_check_error once per datafile, unless aborted", async () => {
    const reported: { code: string; details: unknown; error: unknown }[] = [];
    const f = createFeaturevisor({
      datafile: datafile(),
      logLevel: "error",
      onDiagnostic: (diagnostic) =>
        reported.push({
          code: diagnostic.code,
          details: diagnostic.details,
          error: diagnostic.originalError,
        }),
    });
    const s = createSchemas(f);
    const offline = new Error("offline");
    const throwing = s.get("signUp", {
      refine: [
        {
          key: "nameFree",
          path: "displayName",
          check: () => {
            throw offline;
          },
        },
      ],
    });

    expect(codes(throwing.validate(valid).issues)).toEqual([["refineError", "displayName"]]);
    throwing.validate(valid);
    expect(reported).toEqual([
      {
        code: "schema_check_error",
        details: { schemaKey: "signUp", check: "nameFree", path: "displayName" },
        error: offline,
      },
    ]);
    f.setDatafile(datafile(undefined, "2"));
    throwing.validate(valid);
    expect(reported).toHaveLength(2);

    const rejecting = s.get("signUp", {
      optionSources: [
        {
          key: "countries",
          path: "country",
          lookup: () => Promise.reject(offline),
        },
      ],
    });
    expect(codes((await rejecting.validate({ ...valid, country: "NL" })).issues)).toEqual([
      ["refineError", "country"],
    ]);
    expect(reported[2]).toEqual({
      code: "schema_check_error",
      details: { schemaKey: "signUp", check: "countries", path: "country" },
      error: offline,
    });

    // Aborting rejects what a check waits for too, which is not the check failing.
    const controller = new AbortController();
    const waiting = s.get("signUp", {
      refine: [
        {
          key: "slow",
          path: "email",
          check: (_email, { signal }) =>
            new Promise<boolean>((_resolve, reject) =>
              signal.addEventListener("abort", () => reject(signal.reason)),
            ),
        },
      ],
    });
    const pending = waiting.validate(valid, { signal: controller.signal });
    controller.abort(new Error("gone"));
    await expect(pending).rejects.toThrow("gone");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reported).toHaveLength(3);
  });

  test("a check reaches any number of targets", () => {
    const { s } = setup(
      undefined,
      datafile({
        list: {
          hash: "l1",
          type: "object",
          properties: {
            rows: {
              type: "array",
              items: { type: "object", properties: { name: { type: "string" } } },
            },
          },
        },
      }),
    );
    const handle = s.get("list", {
      refine: [{ key: "named", path: "rows[].name", check: (name: string) => name !== "row-7" }],
    });
    const rows = Array.from({ length: 150000 }, (_, index) => ({ name: `row-${index}` }));

    expect(codes(handle.validate({ rows }).issues)).toEqual([["refine", "rows.7.name"]]);
  });

  test("a translator that throws leaves no abort listener behind", async () => {
    let signal: AbortSignal | undefined;
    const { s } = setup({
      translate: () => {
        throw new Error("translator broke");
      },
    });
    const handle = s.get("signUp", {
      refine: [
        {
          key: "free",
          path: "email",
          check: async (_email, info) => {
            signal = info.signal;
            return false;
          },
        },
      ],
    });
    await expect(handle.validate(valid)).rejects.toThrow("translator broke");
    // The signal a validation gets when it is given none, shared by every validation.
    const added = jest.spyOn(signal!, "addEventListener");
    const removed = jest.spyOn(signal!, "removeEventListener");

    try {
      for (let run = 0; run < 3; run++)
        await expect(handle.validate(valid)).rejects.toThrow("translator broke");
      expect(added).toHaveBeenCalledTimes(3);
      expect(removed).toHaveBeenCalledTimes(3);
    } finally {
      added.mockRestore();
      removed.mockRestore();
    }
  });
});

describe("option sources", () => {
  const profile: DatafileSchema = {
    hash: "p1",
    type: "object",
    properties: {
      country: { type: "string", enum: ["nl", "de"] },
      city: { type: "string", maxLength: 20, annotations: { title: "City" } },
      plan: {
        type: "string",
        enum: ["free", "pro"],
        annotations: { options: { free: { title: "Free" } } },
      },
      reviewers: { type: "array", items: { type: "string" } },
    },
    required: ["country"],
  };
  const cities: Record<string, string[]> = {
    nl: ["Amsterdam", "Amersfoort", "Rotterdam", "The Hague", "Utrecht"],
  };

  function profiles(options?: Parameters<typeof createSchemas>[1]) {
    return setup(options, datafile({ profile }));
  }

  const citySource = (calls: unknown[] = []) => ({
    key: "cities",
    path: "city",
    reads: ["country"],
    search: (query: string, { input }: { input: any }) =>
      (cities[input?.country] || []).filter((city) => city.toLowerCase().startsWith(query)),
    lookup: (city: string, { input, context }: { input: any; context: any }) => {
      calls.push([city, input.country, context.locale]);
      return (cities[input.country] || []).includes(city)
        ? { title: city, local: true }
        : undefined;
    },
  });

  test("a lookup runs after the rules, only for a value that is there, and reports enum when it finds nothing", async () => {
    const { s } = profiles();
    const calls: unknown[] = [];
    const handle = s.get("profile", { optionSources: [citySource(calls)] });

    expect(await handle.validate({ country: "nl", city: "Amsterdam" })).toEqual({
      value: { country: "nl", city: "Amsterdam" },
    });
    expect((await handle.validate({ country: "nl", city: "Atlantis" })).issues).toEqual([
      {
        message: "City is not one of its choices.",
        path: ["city"],
        code: "enum",
        params: { optionSource: "cities", title: "City" },
        schema: "profile",
      },
    ]);
    expect(calls).toEqual([
      ["Amsterdam", "nl", "nl"],
      ["Atlantis", "nl", "nl"],
    ]);

    // No city, a city too long for the rules, and a country with an issue of its own ask nothing.
    expect((await handle.validate({ country: "nl" })).issues).toBeUndefined();
    expect(codes((await handle.validate({ country: "nl", city: "A".repeat(21) })).issues)).toEqual([
      ["maxLength", "city"],
    ]);
    expect(codes((await handle.validate({ country: "xx", city: "Atlantis" })).issues)).toEqual([
      ["enum", "country"],
    ]);
    expect(calls).toHaveLength(2);
  });

  test("its own message wins, and messages by code word it otherwise", async () => {
    const { s } = profiles({ messages: { enum: "Pick one of the list" } });
    const own = s.get("profile", {
      optionSources: [{ ...citySource(), message: "Choose a city from the list" }],
    });
    const worded = s.get("profile", { optionSources: [citySource()] });

    expect((await own.validate({ country: "nl", city: "Atlantis" })).issues![0].message).toBe(
      "Choose a city from the list",
    );
    expect((await worded.validate({ country: "nl", city: "Atlantis" })).issues![0].message).toBe(
      "Pick one of the list",
    );
  });

  test("a wording that fills in the list is passed over for a lookup, which knows none", async () => {
    const { s } = profiles({ messages: { enum: "Choose one of {options}" } });
    const handle = s.get("profile", { optionSources: [citySource()] });

    expect((await handle.validate({ country: "nl", city: "Atlantis" })).issues![0].message).toBe(
      "City is not one of its choices.",
    );
    // A list of the schema's own still fills it in.
    expect((await handle.validate({ country: "xx" })).issues![0].message).toBe(
      "Choose one of nl, de",
    );
  });

  test("a field in a view from the root runs the checks that read other fields, with the whole input", async () => {
    const { s } = profiles();
    const calls: unknown[] = [];
    const handle = s.get("profile", {
      optionSources: [citySource(calls)],
      refine: [
        {
          key: "sameCountry",
          path: "city",
          reads: ["country"],
          check: (_city: unknown, { input }: { input: any }) => input.country === "nl",
        },
      ],
    });

    expect(
      codes((await handle.withInput({ country: "nl" }).field("city").validate("Atlantis")).issues),
    ).toEqual([["enum", ""]]);
    expect(await handle.withInput({ country: "nl" }).field("city").validate("Utrecht")).toEqual({
      value: "Utrecht",
    });
    // A country with an issue of its own holds them back, and outside a view they need the whole value.
    expect(
      (await handle.withInput({ country: "xx" }).field("city").validate("Atlantis")).issues,
    ).toBeUndefined();
    expect((await handle.field("city").validate("Atlantis")).issues).toBeUndefined();
    expect(calls).toEqual([
      ["Atlantis", "nl", "nl"],
      ["Utrecht", "nl", "nl"],
    ]);
  });

  test("an asynchronous lookup makes validation wait, and one that throws fails closed with refineError", async () => {
    const { s } = profiles();
    const handle = s.get("profile", {
      optionSources: [
        {
          key: "cities",
          path: "city",
          lookup: async (city: string) => (city === "Utrecht" ? { title: city } : undefined),
        },
        {
          key: "people",
          path: "reviewers[]",
          lookup: () => {
            throw new Error("offline");
          },
        },
      ],
    });

    const result = handle.validate({ country: "nl", city: "Atlantis", reviewers: ["user-2"] });
    expect(result).toBeInstanceOf(Promise);
    expect((await result).issues).toEqual([
      {
        message: "City is not one of its choices.",
        path: ["city"],
        code: "enum",
        params: { optionSource: "cities", title: "City" },
        schema: "profile",
      },
      {
        message: 'Value at "reviewers.0" could not be checked.',
        path: ["reviewers", 0],
        code: "refineError",
        params: { optionSource: "people" },
        schema: "profile",
      },
    ]);
    expect(await handle.isValid({ country: "nl", city: "Utrecht" })).toBe(true);
  });

  test("a field with choices of its own validates them first, and the lookup only sees a value they allow", async () => {
    const { s } = profiles();
    const seen: unknown[] = [];
    const handle = s.get("profile", {
      optionSources: [
        {
          key: "plans",
          path: "plan",
          lookup: (plan: string) => (seen.push(plan), plan === "free"),
        },
      ],
    });

    expect(codes((await handle.validate({ country: "nl", plan: "gold" })).issues)).toEqual([
      ["enum", "plan"],
    ]);
    expect(codes((await handle.validate({ country: "nl", plan: "pro" })).issues)).toEqual([
      ["enum", "plan"],
    ]);
    expect(seen).toEqual(["pro"]);
  });

  test("a field's handle carries the lookups at it that read nothing else, and Standard Schema runs them", async () => {
    const { s } = profiles();
    const handle = s.get("profile", {
      optionSources: [
        { key: "cities", path: "city", reads: ["country"], lookup: () => undefined },
        { key: "people", path: "reviewers[]", lookup: (user: string) => user === "user-2" },
      ],
    });

    expect(await handle.field("city").validate("Atlantis")).toEqual({ value: "Atlantis" });
    expect(codes((await handle.field("reviewers").validate(["user-2", "user-3"])).issues)).toEqual([
      ["enum", "1"],
    ]);
    expect(
      codes(
        (await handle["~standard"].validate({ country: "nl", city: "Atlantis" }))
          .issues as SchemaIssue[],
      ),
    ).toEqual([["enum", "city"]]);
  });

  test("search suggests choices for a query from the view's input, as options are shaped", async () => {
    const { s } = profiles();
    const handle = s.get("profile", { optionSources: [citySource()] });
    const city = handle.withInput({ country: "nl" }).field("city");

    const suggestions = await city.search!("am");
    expect(suggestions).toEqual([{ value: "Amsterdam" }, { value: "Amersfoort" }]);
    expect(Object.isFrozen(suggestions)).toBe(true);
    expect(Object.isFrozen(suggestions[0])).toBe(true);
    // Without a view, the source gets no input.
    expect(await handle.field("city").search!("ams")).toEqual([]);
    // One function while the source stays, and none on a field without a source that searches.
    expect(city.search).toBe(city.search);
    expect(handle.field("country").search).toBeUndefined();
    expect(s.get("profile").field("city").search).toBeUndefined();
  });

  test("search keeps a choice's fields, its value last, and reaches a multiple select from its array", async () => {
    const { s } = profiles();
    const seen: unknown[] = [];
    const handle = s.get("profile", {
      optionSources: [
        {
          key: "people",
          path: "reviewers[]",
          search: async (
            query: string,
            { context, signal }: { context: any; signal: AbortSignal },
          ) => {
            seen.push([query, context.locale, signal instanceof AbortSignal]);
            return [{ value: "user-2", title: "Ada", team: "web" }, "user-3"];
          },
        },
      ],
    });

    const expected = [{ value: "user-2", title: "Ada", team: "web" }, { value: "user-3" }];
    expect(await handle.field("reviewers").search!("a")).toEqual(expected);
    expect(await handle.field("reviewers[]").search!("a", { context: { locale: "de" } })).toEqual(
      expected,
    );
    expect(seen).toEqual([
      ["a", "nl", true],
      ["a", "de", true],
    ]);
  });

  test("a search rejects when aborted, even if its source never listens, and when it returns no list or an object without a value", async () => {
    const { s } = profiles();
    const handle = s.get("profile", {
      optionSources: [
        { key: "slow", path: "city", search: () => new Promise<string[]>(() => {}) },
        { key: "broken", path: "reviewers[]", search: () => "Amsterdam" as never },
        { key: "unnamed", path: "plan", search: () => [{ id: "free", name: "Free" }] as never },
      ],
    });

    const controller = new AbortController();
    const pending = handle.field("city").search!("ams", { signal: controller.signal });
    controller.abort("superseded");
    await expect(pending).rejects.toBe("superseded");
    await expect(handle.field("reviewers").search!("a")).rejects.toThrow(
      "The `search` of option source `broken` must return a list.",
    );
    // An object without a `value` would vanish from the list unseen.
    await expect(handle.field("plan").search!("f")).rejects.toThrow(
      "The `search` of option source `unnamed` must return values, or objects with a `value`.",
    );
  });

  test("lookup gives the schema's own choice first, and else the one its source finds", async () => {
    const { s } = profiles();
    const calls: unknown[] = [];
    const handle = s.get("profile", {
      optionSources: [
        citySource(calls),
        { key: "plans", path: "plan", lookup: () => ({ title: "From the source" }) },
        { key: "people", path: "reviewers[]", lookup: (user: string) => user === "user-2" },
      ],
    });
    const view = handle.withInput({ country: "nl" });

    expect(await view.field("city").lookup("Utrecht")).toEqual({
      value: "Utrecht",
      title: "Utrecht",
      local: true,
    });
    expect(await view.field("city").lookup("Atlantis")).toBeUndefined();
    expect(await handle.field("plan").lookup("free")).toEqual({ value: "free", title: "Free" });
    // A value the schema lists is the schema's choice, title or not, and its source is never asked.
    expect(await handle.field("plan").lookup("pro")).toEqual({ value: "pro" });
    expect(await handle.field("reviewers").lookup("user-2")).toEqual({ value: "user-2" });
    expect(await handle.field("country").lookup("nl")).toEqual({ value: "nl" });
    expect(await s.get("profile").field("city").lookup("Utrecht")).toBeUndefined();
    expect(calls).toEqual([
      ["Utrecht", "nl", "nl"],
      ["Atlantis", "nl", "nl"],
    ]);
  });
});

describe("flattenIssues", () => {
  test("groups messages by field, with the value's own under formErrors", () => {
    const { s } = setup();
    const issues = [
      ...s.validate("signUp", { displayName: "A", items: [{}] }).issues!,
      ...s.validate("coupon", "x").issues!,
    ];

    expect(flattenIssues(issues)).toEqual({
      formErrors: ["Enter the 8 letters and digits printed on the coupon"],
      fieldErrors: {
        email: ["Tell us your email address"],
        displayName: ["Use at least 2 characters"],
        "items.0.name": ['Value at "items.0.name" is required.'],
      },
    });
  });
});

describe("the instance", () => {
  test("an SDK older than the peer range is refused by the release it needs", () => {
    const { FIRST_SDK_RELEASE } = jest.requireActual("./store");
    const manifest = jest.requireActual("../package.json");
    expect(manifest.peerDependencies["@featurevisor/sdk"]).toBe(`^${FIRST_SDK_RELEASE}`);

    // The module API of v4.24, which keeps no extensions.
    const older = {
      addModule: (module: { setup: (api: unknown) => void }) => module.setup({ read: () => {} }),
    };
    expect(() => createSchemas(older as never)).toThrow(
      `needs @featurevisor/sdk ${FIRST_SDK_RELEASE} or later`,
    );
  });

  test("several instances on one SDK instance share its module", () => {
    const { f } = setup();

    expect(() => createSchemas(f)).not.toThrow();
    expect(createSchemas(f).isValid("coupon", "ABCD1234")).toBe(true);
  });

  test("two copies of the package, such as its CommonJS and ES module builds, share an SDK instance without a duplicate module", () => {
    const errors: string[] = [];
    const f = createFeaturevisor({
      datafile: datafile(),
      logLevel: "error",
      onDiagnostic: (diagnostic) => errors.push(diagnostic.code),
    });
    let copy: typeof import("./index") | undefined;
    jest.isolateModules(() => {
      copy = require("./index");
    });

    expect(copy!.createSchemas).not.toBe(createSchemas);
    expect(createSchemas(f).isValid("coupon", "ABCD1234")).toBe(true);
    expect(copy!.createSchemas(f).isValid("coupon", "ABCD1234")).toBe(true);
    expect(copy!.createSchemas(f).isValid("coupon", "abcd1234")).toBe(false);
    expect(errors).toEqual([]);
  });

  test("the SDK instance finds the first one made, unless another asks for it or it stays out", () => {
    const codes: string[] = [];
    const f = createFeaturevisor({
      datafile: datafile(),
      logLevel: "warn",
      onDiagnostic: (diagnostic) => void codes.push(diagnostic.code),
    });
    expect(f.getExtension("schemas")).toBeUndefined();

    createSchemas(f, { register: false });
    expect(f.getExtension("schemas")).toBeUndefined();

    const first: Schemas = createSchemas(f);
    expect(f.getExtension("schemas")).toBe(first);
    createSchemas(f, { register: false });
    expect(codes).toEqual([]);

    createSchemas(f);
    expect(f.getExtension("schemas")).toBe(first);
    expect(f.getExtension("schemas")).toBe(first);
    expect(codes).toEqual(["duplicate_extension"]);

    const chosen = createSchemas(f, { register: true });
    expect(f.getExtension("schemas")).toBe(chosen);
    first.close();
    expect(f.getExtension("schemas")).toBe(chosen);
    chosen.close();
    expect(f.getExtension("schemas")).toBeUndefined();
    const next = createSchemas(f);
    expect(f.getExtension("schemas")).toBe(next);
    expect(codes).toEqual(["duplicate_extension"]);
  });

  test("a child gets the instance's options, worded for its own context", () => {
    const f = createFeaturevisor({
      datafile: datafile(),
      context: { locale: "en" },
      logLevel: "fatal",
    });
    const words: Record<string, string> = { en: "Too short", nl: "Te kort" };
    const options: SchemasOptions = {
      translate: (issue, { context }) =>
        issue.code === "minLength" ? words[String(context.locale)] : undefined,
    };
    const s = createSchemas(f, options);
    const child = f.spawn({ locale: "nl" });
    const own = child.getExtension("schemas")!;
    const message = (schemas: Schemas) =>
      schemas
        .validate("signUp", { email: "ada@example.com", displayName: "A" })
        .issues!.map((issue) => issue.message);

    expect(own).not.toBe(s);
    expect(child.getExtension("schemas")).toBe(own);
    expect(message(s)).toEqual(["Too short"]);
    expect(message(own)).toEqual(["Te kort"]);
    // The options are one object, so what the application changes in it reaches children too.
    words.nl = "Te weinig";
    expect(message(own)).toEqual(["Te weinig"]);
  });

  test("one made on a child has options of its own, which only the child sees", () => {
    const f = createFeaturevisor({ datafile: datafile(), logLevel: "fatal" });
    const s = createSchemas(f);
    const child = f.spawn();
    const own = createSchemas(child, { messages: { minLength: "Meer" } });

    expect(child.getExtension("schemas")).toBe(own);
    expect(f.getExtension("schemas")).toBe(s);
    expect(f.spawn().getExtension("schemas")).not.toBe(own);
    own.close();
    // Without one of its own, the child is given the instance's again.
    expect(child.getExtension("schemas")).not.toBe(own);
    expect(child.getExtension("schemas")!.isValid("coupon", "ABCD1234")).toBe(true);
  });

  test("a child's schemas follow its changes, and stop with it", () => {
    const f = createFeaturevisor({ datafile: datafile(), logLevel: "fatal" });
    createSchemas(f);
    const child = f.spawn();
    const { subscribe } = getInternals(child.getExtension("schemas")!);
    let changes = 0;
    subscribe(() => changes++);

    child.setContext({ country: "nl" });
    child.setStickyFeatures({});
    f.setDatafile({ ...datafile(), revision: "2" });
    expect(changes).toBe(3);

    // What a child answers follows its instance's context too.
    f.setContext({ plan: "pro" });
    expect(changes).toBe(4);

    child.close();
    f.setDatafile({ ...datafile(), revision: "3" });
    f.setContext({ plan: "free" });
    child.setContext({ country: "de" });
    expect(changes).toBe(4);
  });

  test("children compile no schema again", () => {
    const f = createFeaturevisor({ datafile: datafile(), logLevel: "fatal" });
    createSchemas(f);
    const store = getStore(f);
    const children = [getStore(f.spawn()), getStore(f.spawn({ country: "nl" }))];

    for (const child of children)
      expect(child.resolve("signUp")!.validate).toBe(store.resolve("signUp")!.validate);
  });

  test("refuses a closed instance, saying so", async () => {
    const f = createFeaturevisor({ datafile: datafile(), logLevel: "fatal" });
    await f.close();

    expect(() => createSchemas(f)).toThrow(
      "@featurevisor/schemas cannot use an SDK instance that is closed.",
    );
  });

  test("a pattern compiles once per datafile, whichever schemas, mutations and views carry it", () => {
    const source = "^[a-z]+-once$";
    const slug = (hash: string) => ({ hash, type: "string", pattern: source }) as DatafileSchema;
    const form = {
      hash: "o1",
      type: "object",
      properties: { slug: { type: "string", pattern: source } },
      mutations: [
        {
          key: "short",
          conditions: [{ input: "slug", operator: "exists" }],
          operations: [{ op: "set", path: ["properties", "slug", "maxLength"], value: 20 }],
        },
      ],
    } as unknown as DatafileSchema;
    const { f, s } = setup(undefined, datafile({ first: slug("f1"), second: slug("s1"), form }));
    const spy = jest.spyOn(globalThis, "RegExp");
    const compiled = () => spy.mock.calls.filter(([pattern]) => pattern === source).length;

    try {
      expect(s.isValid("first", "a-once")).toBe(true);
      expect(s.isValid("second", "b-once")).toBe(true);
      expect(s.isValid("form", { slug: "c-once" })).toBe(true);
      expect(s.get("form").withInput({ slug: "d-once" }).field("slug").isValid("d-once")).toBe(
        true,
      );
      expect(compiled()).toBe(1);

      f.setDatafile(datafile({ first: slug("f2") }, "2"));
      expect(s.isValid("first", "e-once")).toBe(true);
      expect(compiled()).toBe(2);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("hardening", () => {
  test("a type the engine does not know fails every value, an inherited name included", () => {
    const { s } = setup(
      undefined,
      datafile({
        inherited: { hash: "i1", type: "constructor" } as unknown as DatafileSchema,
        unknown: { hash: "u1", type: "null" } as unknown as DatafileSchema,
      }),
    );

    expect(s.validate("inherited", 42).issues).toEqual([
      {
        message: "Value must be constructor (got number).",
        path: [],
        code: "type",
        params: { type: "constructor", received: "number" },
        schema: "inherited",
      },
    ]);
    expect(codes(s.validate("unknown", null).issues)).toEqual([["type", ""]]);
  });

  test("a required key must be the value's own, never inherited", () => {
    const { s } = setup(
      undefined,
      datafile({
        named: {
          type: "object",
          properties: { constructor: { type: "string" as const } },
          required: ["constructor"],
        },
      }),
    );

    expect(codes(s.validate("named", {}).issues)).toEqual([["required", "constructor"]]);
    expect(s.isValid("named", { constructor: "Ada" })).toBe(true);
  });

  test("annotations and a choice's entry can never set a prototype, nor a choice's value", () => {
    // JSON reads `__proto__` as an own key, as a datafile does.
    const { plan, plans } = JSON.parse(
      '{"plan":{"hash":"p1","enum":["free"],"annotations":{"__proto__":{"polluted":true},"options":{"free":{"title":"Free","value":"paid","__proto__":{"polluted":true}}}}},' +
        '"plans":{"hash":"p2","type":"object","properties":{"plan":{"schema":"plan","annotations":{"title":"Plan","__proto__":{"polluted":true}}}}}}',
    );
    const { s } = setup(undefined, datafile({ plan, plans }));
    const option = s.get("plan").option("free") as Record<string, unknown>;

    expect(option.value).toBe("free");
    expect(option.title).toBe("Free");
    // A field's annotations merge over the referenced schema's, and the schema's own are copied.
    for (const made of [
      option,
      s.get("plan").annotations,
      s.get("plans").field("plan").annotations,
    ]) {
      expect(Object.getPrototypeOf(made)).toBe(Object.prototype);
      expect((made as Record<string, unknown>).polluted).toBeUndefined();
    }
    expect(s.get("plans").field("plan").annotations.title).toBe("Plan");
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  test("a form name can never reach a prototype", () => {
    const { s } = setup(
      undefined,
      datafile({
        labels: {
          type: "object",
          additionalProperties: { type: "object", additionalProperties: { type: "string" } },
        },
      }),
    );
    const data = new URLSearchParams("__proto__.polluted=yes&en.title=Hello");

    const value = s.get("labels").fromFormData(data) as Record<string, unknown>;

    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(value, "__proto__")).toBe(false);
    expect(value).toEqual({ en: { title: "Hello" } });
  });

  test("a JSON value's __proto__ key stays its own key, and reaches no prototype", () => {
    const { s } = setup(
      undefined,
      datafile({
        labels: {
          hash: "l1",
          type: "object",
          additionalProperties: {
            type: "object",
            additionalProperties: { type: "string", trim: true },
          },
        },
      }),
    );
    const given = JSON.parse('{"__proto__":{"polluted":" yes "},"en":{"title":" Hello "}}');

    const result = s.validate("labels", given);
    const payload = s.get("labels").withInput(given).payload as Record<string, unknown>;

    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    for (const value of [(result as { value: Record<string, unknown> }).value, payload]) {
      expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
      expect(Object.prototype.hasOwnProperty.call(value, "__proto__")).toBe(true);
      expect(Object.getOwnPropertyDescriptor(value, "__proto__")!.value).toEqual({
        polluted: "yes",
      });
    }
  });

  test("a Date or a File is not an object, and says what it is", () => {
    const { s } = setup(
      undefined,
      datafile({
        profile: {
          type: "object",
          properties: { name: { type: "string" }, born: { type: "object" } },
        },
      }),
    );

    const result = s.validate("profile", { name: new File(["x"], "x.txt"), born: new Date(0) });

    expect(result.issues!.map(({ path, params }) => [path.join("."), params.received])).toEqual([
      ["name", "file"],
      ["born", "date"],
    ]);
  });

  test("form data reads a field typed only by its listed values", () => {
    const { s } = setup(
      undefined,
      datafile({
        order: { type: "object", properties: { size: { enum: [1, 2, 3] }, gift: { const: true } } },
      }),
    );

    expect(s.get("order").fromFormData(new URLSearchParams("size=2&gift=true"))).toEqual({
      size: 2,
      gift: true,
    });
  });

  test("a oneOf follows a referenced schema that changes, as do constraints through it", () => {
    const { f, s } = setup(
      undefined,
      datafile({
        name: { hash: "n1", type: "string", maxLength: 5 },
        person: {
          hash: "p1",
          type: "object",
          properties: {
            name: { oneOf: [{ schema: "name" }, { const: null }] },
            nick: { schema: "name" },
          },
        },
      }),
    );
    expect(s.isValid("person", { name: 5 })).toBe(false);
    expect(s.get("person").constraints.nick).toEqual({ maxLength: 5 });

    // A partial datafile changes only the referenced schema.
    f.setDatafile(datafile({ name: { hash: "n2", type: "integer", maximum: 9 } }, "2"));

    expect(s.isValid("person", { name: 5 })).toBe(true);
    expect(s.get("person").constraints.nick).toEqual({ max: 9, step: 1 });
  });
});

describe("keys and answers nobody waits for", () => {
  test("flattenIssues gives a field named after an Object.prototype member its own list", () => {
    // JSON reads `__proto__` as an own key, as a request body does.
    const issues = JSON.parse(
      '[{"message":"A","path":["constructor"],"code":"additionalProperties","params":{}},' +
        '{"message":"B","path":["__proto__"],"code":"additionalProperties","params":{}},' +
        '{"message":"C","path":["constructor"],"code":"additionalProperties","params":{}}]',
    );
    const { fieldErrors } = flattenIssues(issues);

    expect(Object.keys(fieldErrors)).toEqual(["constructor", "__proto__"]);
    expect(fieldErrors.constructor).toEqual(["A", "C"]);
    expect(Object.getPrototypeOf(fieldErrors)).toBe(Object.prototype);
  });

  test("a parse error flattens a request's unknown key named constructor", () => {
    const { s } = setup(
      undefined,
      datafile({
        closed: {
          hash: "x1",
          type: "object",
          properties: { name: { type: "string" } },
        },
      }),
    );
    let error: unknown;
    try {
      s.parse("closed", JSON.parse('{"constructor":1}'));
    } catch (thrown) {
      error = thrown;
    }

    expect(error).toBeInstanceOf(SchemaError);
    expect(Object.keys((error as SchemaError).flattened.fieldErrors)).toEqual(["constructor"]);
  });

  test("a lookup or search under an aborted signal leaves no rejection unhandled", async () => {
    const unhandled: unknown[] = [];
    const listener = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", listener);
    try {
      const { s } = setup(
        undefined,
        datafile({
          profile: { hash: "p1", type: "object", properties: { city: { type: "string" } } },
        }),
      );
      const city = s
        .get("profile", {
          optionSources: [
            {
              key: "cities",
              path: "city",
              lookup: () => Promise.reject(new Error("down")),
              search: () => Promise.reject(new Error("down")),
            },
          ],
        })
        .field("city");
      const controller = new AbortController();
      controller.abort("gone");

      await expect(city.lookup!("Utrecht", { signal: controller.signal })).rejects.toBe("gone");
      await expect(city.search!("Utr", { signal: controller.signal })).rejects.toBe("gone");
      await new Promise((resolve) => setTimeout(resolve, 10));
    } finally {
      process.off("unhandledRejection", listener);
    }

    expect(unhandled).toEqual([]);
  });

  test("a field named __proto__ keeps its own constraints and options", () => {
    const { s } = setup(
      undefined,
      datafile(
        JSON.parse(
          '{"named":{"hash":"n1","type":"object","properties":{"__proto__":{"type":"string","enum":["a","b"],"minLength":1},"name":{"type":"string"}},"required":["__proto__"]}}',
        ),
      ),
    );
    const named = s.get("named");

    expect(Object.keys(named.constraints)).toEqual(["__proto__", "name"]);
    expect((named.constraints as Record<string, unknown>).required).toBeUndefined();
    expect(Object.keys(named.options)).toEqual(["__proto__"]);
    expect(Object.getPrototypeOf(named.options)).toBe(Object.prototype);
  });

  test("a view keeps a field named __proto__, and every other field", () => {
    const { s } = setup(
      undefined,
      datafile(
        JSON.parse(
          '{"odd":{"hash":"o1","type":"object","properties":{"__proto__":{"type":"string","maxLength":3},"name":{"type":"string","minLength":2}},"required":["name"]}}',
        ),
      ),
    );
    const view = s.get("odd").withInput({});

    expect(Object.keys(view.constraints)).toEqual(["__proto__", "name"]);
    expect(view.constraints.name).toEqual({ required: true, minLength: 2 });
    expect(view.fields.map((field) => field.name)).toEqual(["__proto__", "name"]);
    expect(view.field("__proto__").constraints).toEqual({ maxLength: 3 });
    expect(view.renderAs).toBe("object");
  });

  test("an application message that is neither text nor a function is passed over", () => {
    const closed = datafile({
      closed: {
        hash: "x1",
        type: "object",
        properties: { name: { type: "string" } },
      },
    });
    const plain = setup(undefined, closed).s.validate("closed", { extra: 1 }).issues;
    const given = setup({ messages: { additionalProperties: null as never } }, closed).s.validate(
      "closed",
      { extra: 1 },
    ).issues;

    expect(given).toEqual(plain);
  });

  test("a field whose key starts with a digit is the handle field gives", () => {
    const { s } = setup(
      undefined,
      datafile({
        security: {
          hash: "s1",
          type: "object",
          properties: { "2fa": { type: "boolean" }, "2024": { type: "string" } },
        },
      }),
    );
    const security = s.get("security");
    const [first, second] = security.fields;

    // `2024` reads as an index, so its handle is its own, while `2fa` reads as a key.
    expect(first).toBe((security as unknown as { child(key: string): unknown }).child("2024"));
    expect(second).toBe(security.field("2fa"));
  });
});

describe("modules", () => {
  test("context a module adds reaches mutations, issue entries and views, as it reaches flags", () => {
    const seen: unknown[] = [];
    const f = createFeaturevisor({
      datafile: {
        ...datafile({
          signUp: {
            hash: "s1",
            type: "object",
            properties: { taxId: { type: "string" }, name: { type: "string" } },
            required: [],
            mutations: [
              {
                key: "dutch",
                conditions: [{ attribute: "country", operator: "equals", value: "nl" }],
                operations: [{ op: "appendUnique", path: ["required"], value: "taxId" }],
              },
            ] as never,
            issues: [
              {
                key: "noAda",
                conditions: ["dutch", { input: "name", operator: "equals", value: "Ada" }],
                path: "name",
                message: "Pick another name",
              },
            ] as never,
          },
        }),
        segments: {
          dutch: { conditions: [{ attribute: "country", operator: "equals", value: "nl" }] },
        },
      } as DatafileContent,
      logLevel: "fatal",
      modules: [
        {
          name: "geo",
          beforeEvaluation: (options) => {
            const { type, key } = options as unknown as { type: string; key?: string };
            seen.push([type, key]);
            return { ...options, context: { ...options.context, country: "nl" } };
          },
        },
      ],
    });
    const s = createSchemas(f);

    // The entry about the name reads no field, so a missing VAT number does not hold it back.
    expect(codes(s.validate("signUp", { name: "Ada" }).issues)).toEqual([
      ["required", "taxId"],
      ["refine", "name"],
    ]);
    expect(codes(s.validate("signUp", { name: "Ada", taxId: "x" }).issues)).toEqual([
      ["refine", "name"],
    ]);
    expect(s.get("signUp").withInput({}).field("taxId").constraints.required).toBe(true);
    // One evaluation per validation and per view, each the schema's own.
    expect(
      (seen as [string, string][]).every(([type, key]) => type === "schema" && key === "signUp"),
    ).toBe(true);
  });
});

describe("schemas that fail closed", () => {
  // Errors reach onDiagnostic only at their own level or below.
  function failing(schemas: Record<string, DatafileSchema>) {
    const diagnostics: { code: string; details: unknown }[] = [];
    const f = createFeaturevisor({
      datafile: datafile(schemas),
      logLevel: "error",
      onDiagnostic: (diagnostic) =>
        diagnostics.push({ code: diagnostic.code, details: diagnostic.details }),
    });
    return { s: createSchemas(f), diagnostics };
  }

  test("a schema that references itself compiles, and its handles describe it", () => {
    const { s } = setup(
      undefined,
      datafile({
        list: {
          hash: "l1",
          type: "array",
          items: { oneOf: [{ schema: "list" }, { type: "string", maxLength: 3 }] },
        },
        folder: {
          hash: "f1",
          type: "object",
          properties: {
            name: { type: "string" },
            children: { type: "array", items: { schema: "folder" } },
          },
          required: ["name"],
        },
      }),
    );
    expect(s.isValid("list", ["a", ["b", ["c"]]])).toBe(true);
    expect(codes(s.validate("list", ["a", ["long"]]).issues)).toEqual([["maxLength", "1.0"]]);
    expect(codes(s.validate("folder", { name: "a", children: [{}] }).issues)).toEqual([
      ["required", "children.0.name"],
    ]);
    const folder = s.get("folder");
    expect(folder.field("children[].name").constraints.required).toBe(true);
    expect(folder.field("children[].children[].name").constraints.required).toBe(true);
    expect(folder.reads).toEqual([]);
  });

  test("renderAs stops where a schema comes back to itself, in a schema's handle, a field's and a view", () => {
    const { s } = setup(
      undefined,
      datafile({
        nested: { hash: "n1", type: "array", items: { schema: "nested" } },
        holder: { hash: "h1", type: "object", properties: { tree: { schema: "nested" } } },
        maybe: { hash: "m1", oneOf: [{ schema: "maybe" }, { const: null }] },
      }),
    );

    expect(s.isValid("nested", [[], [[]]])).toBe(true);
    expect(s.get("nested").renderAs).toBe("list");
    expect(s.get("nested").field("[]").renderAs).toBe("list");
    expect(s.get("holder").field("tree").renderAs).toBe("list");
    expect(s.get("nested").withInput([]).renderAs).toBe("list");
    expect(s.get("maybe").renderAs).toBeUndefined();
    expect(s.get("maybe").constraints).toEqual({});
  });

  test("a value nested more than 128 references deep fails closed, and the diagnostic says so", () => {
    const reported: string[] = [];
    const f = createFeaturevisor({
      datafile: datafile({
        tree: {
          hash: "t1",
          type: "object",
          properties: {
            name: { type: "string" },
            children: { type: "array", items: { schema: "tree" } },
          },
        },
      }),
      logLevel: "error",
      onDiagnostic: (diagnostic) => reported.push(`${diagnostic.code}: ${diagnostic.message}`),
    });
    const s = createSchemas(f);
    // Each level below the root reaches its node through one reference.
    const nest = (levels: number) => {
      let node: Record<string, unknown> = { name: "leaf" };
      for (let level = 0; level < levels; level++) node = { name: "node", children: [node] };
      return node;
    };

    expect(s.isValid("tree", nest(128))).toBe(true);
    const issues = s.validate("tree", nest(130)).issues!;
    expect(issues.map(({ code, params }) => [code, params])).toEqual([["refineError", {}]]);
    expect(issues[0].path).toEqual(Array.from({ length: 129 }, () => ["children", 0]).flat());
    expect(reported).toEqual([
      'schema_reference_depth: Schema "tree" fails the value closed, since its references nest more than 128 deep in the value, or come back to it at the same value.',
    ]);
  });

  test("a mutation that cannot be applied fails validation closed, and leaves what a form sees alone", () => {
    const { s, diagnostics } = failing({
      profile: {
        hash: "p1",
        type: "object",
        properties: { name: { type: "string", maxLength: 10 } },
        mutations: [
          {
            key: "broken",
            conditions: "*",
            operations: [{ op: "explode", path: ["properties", "name", "maxLength"], value: 3 }],
          },
        ] as never,
      },
    });
    expect(codes(s.validate("profile", { name: "Ada" }).issues)).toEqual([["refineError", ""]]);
    expect(codes(s.validate("profile", { name: "Grace" }).issues)).toEqual([["refineError", ""]]);
    expect(diagnostics.map(({ code }) => code)).toEqual(["schema_mutation_error"]);
    const profile = s.get("profile");
    expect(profile.field("name").constraints.maxLength).toBe(10);
    expect(profile.withInput({ name: "Ada" }).field("name").constraints.maxLength).toBe(10);
  });

  test.each([
    [
      "a set under a field that is not there",
      { op: "set", path: ["properties", "nickname", "maxLength"], value: 3 },
    ],
    ["a set past the end of a list", { op: "set", path: ["required", 2], value: "name" }],
    [
      "a set by a selector that finds nothing",
      {
        op: "set",
        path: ["oneOf", { select: { property: "const", values: ["c"] } }],
        value: { const: "d" },
      },
    ],
    [
      "an append to a list that is not there",
      { op: "append", path: ["properties", "name", "enum"], value: "Ada" },
    ],
    [
      "an append to what is not a list",
      { op: "append", path: ["properties", "name", "maxLength"], value: 3 },
    ],
    ["a remove past the end of a list", { op: "remove", path: ["required", 1] }],
    [
      "a remove of a key that is not there",
      { op: "remove", path: ["properties", "name", "pattern"] },
    ],
    [
      "a removeValue from a list that is not there",
      { op: "removeValue", path: ["properties", "name", "enum"], value: "Ada" },
    ],
    [
      "a before at an index that is not there",
      { op: "before", path: ["required", 4], value: "name" },
    ],
  ])("%s fails the value closed, and a view keeps the node as it is", (_, operation) => {
    const { s, diagnostics } = failing({
      profile: {
        hash: "p1",
        type: "object",
        properties: {
          name: { type: "string", maxLength: 10 },
          plan: { oneOf: [{ const: "a" }, { const: "b" }] },
        },
        required: ["name"],
        mutations: [
          {
            key: "reachesNothing",
            conditions: [{ input: "name", operator: "equals", value: "Ada" }],
            operations: [operation],
          },
        ] as never,
      },
    });
    expect(codes(s.validate("profile", { name: "Ada" }).issues)).toEqual([["refineError", ""]]);
    expect(codes(s.validate("profile", { name: "Ada" }).issues)).toEqual([["refineError", ""]]);
    // A value the mutation does not match passes.
    expect(s.validate("profile", { name: "Grace" }).issues).toBeUndefined();
    expect(diagnostics.map(({ code }) => code)).toEqual(["schema_mutation_error"]);
    const view = s.get("profile").withInput({ name: "Ada" });
    expect(view.field("name").constraints).toEqual({ required: true, maxLength: 10 });
    expect(view.constraints.required).toBeUndefined();
  });

  test("a mutation past a reference that reaches nothing there fails the reference's value closed", () => {
    const { s, diagnostics } = failing({
      order: {
        hash: "o1",
        type: "object",
        properties: { address: { schema: "address" } },
        mutations: [
          {
            key: "reachesNothing",
            conditions: "*",
            operations: [
              {
                op: "set",
                path: ["properties", "address", "properties", "zip", "minLength"],
                value: 4,
              },
            ],
          },
        ] as never,
      },
      address: { hash: "a1", type: "object", properties: { city: { type: "string" } } },
    });
    expect(codes(s.validate("order", { address: { city: "Leiden" } }).issues)).toEqual([
      ["refineError", "address"],
    ]);
    expect(s.validate("address", { city: "Leiden" }).issues).toBeUndefined();
    expect(diagnostics.map(({ code }) => code)).toEqual(["schema_mutation_error"]);
  });

  test("operations that add what they set, and later ones that reach it, apply", () => {
    const { s, diagnostics } = failing({
      profile: {
        hash: "p1",
        type: "object",
        properties: { name: { type: "string" } },
        mutations: [
          {
            key: "nickname",
            conditions: "*",
            operations: [
              { op: "set", path: ["properties", "nickname"], value: { type: "string" } },
              { op: "set", path: ["properties", "nickname", "maxLength"], value: 3 },
              { op: "set", path: ["required"], value: [] },
              { op: "set", path: ["required", 0], value: "nickname" },
              { op: "appendUnique", path: ["required"], value: "name" },
            ],
          },
        ] as never,
      },
    });
    expect(codes(s.validate("profile", { nickname: "Adaline" }).issues)).toEqual([
      ["required", "name"],
      ["maxLength", "nickname"],
    ]);
    expect(diagnostics).toEqual([]);
  });

  test("a mutation or an entry whose conditions hold a construct the SDK does not read fails the node closed", () => {
    const within = [{ input: "age", operator: "within", value: [18, 99] }];
    const { s, diagnostics } = failing({
      adult: {
        hash: "a1",
        type: "object",
        properties: { age: { type: "integer" } },
        // A tightening rule from a newer release, which would otherwise not match and let anyone through.
        mutations: [
          {
            key: "minimumAge",
            conditions: within,
            operations: [{ op: "set", path: ["properties", "age", "minimum"], value: 18 }],
          },
        ],
      },
      member: {
        hash: "m1",
        type: "object",
        properties: { name: { type: "string" }, address: { schema: "address2" } },
        issues: [
          { key: "tooYoung", conditions: JSON.stringify(within), path: "name", message: "No" },
        ],
      },
      address2: { hash: "a2", type: "object", properties: { city: { type: "string" } } },
    } as never);

    expect(codes(s.validate("adult", { age: 12 }).issues)).toEqual([["refineError", ""]]);
    expect(codes(s.validate("member", { name: "Ada" }).issues)).toEqual([["refineError", ""]]);
    expect(diagnostics).toEqual([
      {
        code: "schema_keyword_unsupported",
        details: { schemaKey: "adult", keyword: "conditions", construct: "operator within" },
      },
      {
        code: "schema_keyword_unsupported",
        details: { schemaKey: "member", keyword: "conditions", construct: "operator within" },
      },
    ]);
  });

  test("a pattern that does not compile with u fails every value, once reported", () => {
    const { s, diagnostics } = failing({
      slug: { hash: "s1", type: "string", pattern: "^[a-z\\_]+$" },
    });
    expect(codes(s.validate("slug", "a_b").issues)).toEqual([["pattern", ""]]);
    expect(codes(s.validate("slug", "c").issues)).toEqual([["pattern", ""]]);
    expect(diagnostics).toEqual([
      { code: "schema_pattern_unsupported", details: { pattern: "^[a-z\\_]+$" } },
    ]);
  });
});

describe("conveniences", () => {
  test("renderAs says what a field's rules render it as", () => {
    const { s } = setup(
      undefined,
      datafile({
        signUp,
        address,
        form: {
          hash: "f1",
          type: "object",
          properties: {
            name: { type: "string" },
            startsAt: { type: "string", format: "date-time" },
            birthDate: { type: "string", format: "date" },
            appVersion: { type: "string", format: "semver" },
            age: { type: "integer" },
            plan: { oneOf: [{ const: "free" }, { const: "pro" }] },
            fixed: { const: "web" },
            nickname: { oneOf: [{ type: "string" }, { const: null }] },
            payment: { oneOf: [{ type: "string" }, { type: "integer" }] },
            notes: { type: "array" },
          },
        },
      }),
    );
    const field = (path: string) => s.get("form").field(path).renderAs;

    expect(s.get("form").renderAs).toBe("object");
    expect(field("name")).toBe("text");
    expect(field("startsAt")).toBe("date-time");
    expect(field("birthDate")).toBe("date");
    expect(field("appVersion")).toBe("version");
    expect(field("age")).toBe("number");
    expect(field("plan")).toBe("select");
    expect(field("fixed")).toBe("select");
    expect(field("nickname")).toBe("text");
    expect(field("payment")).toBeUndefined();
    expect(field("notes")).toBe("list");
    expect(s.get("signUp").field("country").renderAs).toBe("select");
    expect(s.get("signUp").field("marketingConsent").renderAs).toBe("boolean");
    expect(s.get("signUp").field("tags").renderAs).toBe("multiselect");
    expect(s.get("signUp").field("items").renderAs).toBe("list");
    expect(s.get("signUp").field("address").renderAs).toBe("object");
    expect(s.get("missing").renderAs).toBeUndefined();
  });

  test("a box to tick renders as boolean, and a yes or no question as a select", () => {
    const { s } = setup(
      undefined,
      datafile({
        terms: {
          hash: "t1",
          type: "object",
          properties: {
            acceptTerms: { const: true },
            onlyYes: { enum: [true] },
            either: { enum: [true, false, null] },
            yesOrNo: { type: "boolean", enum: [true, false] },
            plan: { enum: ["free", "pro"] },
          },
        },
      }),
    );
    const terms = s.get("terms");

    expect(terms.field("acceptTerms").renderAs).toBe("boolean");
    expect(terms.field("onlyYes").renderAs).toBe("boolean");
    // Two answers to choose from are a question, which no unticked box can answer.
    expect(terms.field("either").renderAs).toBe("select");
    expect(terms.field("yesOrNo").renderAs).toBe("select");
    expect(terms.field("plan").renderAs).toBe("select");
  });

  test("a oneOf of consts reports enum, with its values, as an enum does", () => {
    const { s } = setup(
      undefined,
      datafile({ plan: { hash: "p1", oneOf: [{ const: "free" }, { const: "pro" }] } }),
    );

    expect(s.validate("plan", "pro")).toEqual({ value: "pro" });
    expect(s.validate("plan", "gold").issues![0]).toMatchObject({
      code: "enum",
      params: { options: ["free", "pro"] },
    });
    expect(s.get("plan").options).toEqual([{ value: "free" }, { value: "pro" }]);
  });

  test("parse gives the value, or throws a SchemaError with the issues", async () => {
    const { s } = setup();

    expect(s.parse("coupon", "ABCD1234")).toBe("ABCD1234");
    expect(s.get("coupon").parse("ABCD1234")).toBe("ABCD1234");

    let thrown: unknown;
    try {
      s.parse("signUp", { email: "nope" });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(SchemaError);
    expect(thrown).toBeInstanceOf(Error);
    const error = thrown as SchemaError;
    expect(error.name).toBe("SchemaError");
    expect(error.schema).toBe("signUp");
    expect(error.message).toBe('signUp: 2 issues. Value at "displayName" is required.');
    expect(error.flattened.fieldErrors).toEqual({
      email: ["Enter an email like ada@example.com"],
      displayName: ['Value at "displayName" is required.'],
    });

    const free = s.get("coupon", {
      refine: [{ key: "unused", check: async (code: string) => code !== "USED1234" }],
    });
    await expect(free.parse("ABCD1234")).resolves.toBe("ABCD1234");
    await expect(free.parse("USED1234")).rejects.toBeInstanceOf(SchemaError);
  });

  test("a handle with a check that can wait answers with a promise, also when the rules fail first", async () => {
    const { s } = setup();
    const free = s.get("coupon", {
      refine: [{ key: "unused", check: async (code: string) => code !== "USED1234" }],
    });
    // The pattern fails, so the check never runs, and the answer is still a promise.
    const early = free.validate("bad");
    expect(early).toBeInstanceOf(Promise);
    expect(codes((await early).issues)).toEqual([["pattern", ""]]);
    expect(free.isValid("bad")).toBeInstanceOf(Promise);
    await expect(free.parse("bad")).rejects.toBeInstanceOf(SchemaError);

    // A check that is not written async answers at once until it first answers with a promise.
    let later = false;
    const sometimes = s.get("coupon", {
      refine: [
        {
          key: "unused",
          check: (code: string) => (later ? Promise.resolve(code !== "USED1234") : true),
        },
      ],
    });
    expect(sometimes.validate("ABCD1234")).toEqual({ value: "ABCD1234" });
    later = true;
    await sometimes.validate("ABCD1234");
    later = false;
    expect(sometimes.validate("bad")).toBeInstanceOf(Promise);

    // A lookup always can wait.
    const looked = s.get("coupon", {
      optionSources: [{ key: "codes", path: "", lookup: () => true }],
    });
    expect(looked.validate("bad")).toBeInstanceOf(Promise);
  });

  test("instanceof recognises a SchemaError from another copy of the package", () => {
    // As the CommonJS and ES module builds would make side by side.
    const other = Object.assign(new Error("signUp: 1 issue."), {
      [Symbol.for("@featurevisor/schemas/SchemaError")]: true,
    });
    expect(other instanceof SchemaError).toBe(true);
    expect(new Error("nope") instanceof SchemaError).toBe(false);
    expect((null as unknown as object) instanceof SchemaError).toBe(false);

    class Own extends SchemaError {}
    expect(new Own("signUp", []) instanceof Own).toBe(true);
    expect(new SchemaError("signUp", []) instanceof Own).toBe(false);
    expect(new Own("signUp", []) instanceof SchemaError).toBe(true);
  });

  test("another datafile with the same revision is read for its own nodes", () => {
    const named = {
      hash: "n1",
      type: "object",
      properties: { name: { type: "string", minLength: 2 } },
    } as DatafileSchema;
    const { f, s } = setup(undefined, datafile({ named }));
    expect(s.validate("named", { name: " A" }).issues).toBeUndefined();

    // As a test's fixtures often do, both say revision 1.
    const trimmed = {
      ...named,
      properties: { name: { type: "string", minLength: 2, trim: true } },
    } as DatafileSchema;
    f.setDatafile(datafile({ named: trimmed }));
    expect(codes(s.validate("named", { name: " A" }).issues)).toEqual([["minLength", "name"]]);
  });

  test("a node a later datafile shares follows the schemas it references", () => {
    const form = {
      hash: "f1",
      type: "object",
      properties: { colour: { oneOf: [{ schema: "red" }, { schema: "blue" }] } },
    } as DatafileSchema;
    const first = {
      form,
      red: { hash: "r1", const: "red" } as DatafileSchema,
      blue: { hash: "b1", const: "blue" } as DatafileSchema,
    };
    const { f, s } = setup(undefined, datafile(first));
    expect(codes(s.validate("form", { colour: "green" }).issues)).toEqual([["enum", "colour"]]);

    // The same `form` object, with the schemas it references changed.
    f.setDatafile(
      datafile(
        {
          ...first,
          red: { hash: "r2", type: "string", minLength: 2 } as DatafileSchema,
          blue: { hash: "b2", type: "number" } as DatafileSchema,
        },
        "2",
      ),
    );
    expect(s.validate("form", { colour: "green" }).issues).toBeUndefined();
  });

  test("a handle that answers with a promise rejects it for an error before its checks", async () => {
    const { s } = setup({
      translate: () => {
        throw new Error("no words");
      },
    });
    const free = s.get("coupon", { refine: [{ key: "unused", check: async () => true }] });
    const answer = free.validate("bad");
    expect(answer).toBeInstanceOf(Promise);
    await expect(answer).rejects.toThrow("no words");
  });

  test("a row far past the end of its list is judged alone, at once", () => {
    const rows = {
      hash: "w1",
      type: "object",
      properties: {
        items: {
          type: "array",
          items: {
            type: "object",
            properties: { name: { type: "string", trim: true, minLength: 2 } },
          },
        },
      },
    } as DatafileSchema;
    const { s } = setup(undefined, datafile({ rows }));
    const view = s.get("rows").withInput({ items: [{ name: "Ada" }] });
    const started = Date.now();
    const result = view.field("items.900000000.name").validate(" x ") as SchemaResult<unknown>;
    expect(Date.now() - started).toBeLessThan(1000);
    expect(codes(result.issues)).toEqual([["minLength", ""]]);
  });

  test("a version follows the context an issue's params read", () => {
    const capped = {
      hash: "c1",
      type: "object",
      properties: { amount: { type: "number" } },
      issues: [
        {
          key: "cap",
          path: "amount",
          conditions: { input: "amount", operator: "greaterThan", value: 5 },
          message: "Max is {limit}",
          params: { limit: { attribute: "cap" } },
        },
      ],
    } as unknown as DatafileSchema;
    const { f, s } = setup(undefined, datafile({ capped }));
    f.setContext({ cap: 10 });
    const view = s.get("capped").withInput({ amount: 7 });
    const before = view.version;
    f.setContext({ cap: 20 });
    expect(view.version).not.toBe(before);
    expect(s.validate("capped", { amount: 7 }).issues![0].message).toBe("Max is 20");
  });

  test("a form's messages are keyed by field paths, nested or written out", () => {
    const { s } = setup();
    const written = s.get("signUp", {
      messages: { displayName: { minLength: "Too short" }, "address.city": { required: "City!" } },
    });
    const nested = s.get("signUp", {
      messages: {
        displayName: { minLength: "Too short" },
        address: { city: { required: "City!" } },
      },
    });
    for (const handle of [written, nested]) {
      expect(handle.field("displayName").validate("A").issues![0].message).toBe("Too short");
    }
    const withAddress = { displayName: "A", address: { zip: "1012" } };
    expect(written.validate(withAddress).issues).toEqual(nested.validate(withAddress).issues);
    expect(
      written.validate(withAddress).issues!.find(({ path }) => path.join(".") === "address.city")!
        .message,
    ).toBe("City!");
  });

  test("a handle's method refuses options it does not take, naming the shape it does", () => {
    const { s } = setup();
    const signUp = s.get("signUp");
    const message =
      'validate takes its options as { context, signal }, and "country" is not one of them. A context goes in { context: { ... } }.';

    // A context passed where { context } belongs would otherwise turn a market's rules off unseen.
    expect(() => signUp.validate(valid, { country: "de" } as never)).toThrow(
      new TypeError(message),
    );
    expect(() => signUp.isValid(valid, { country: "de" } as never)).toThrow(TypeError);
    expect(() => signUp.parse(valid, { country: "de" } as never)).toThrow(TypeError);
    expect(() => signUp.withInput({}, { country: "de" } as never)).toThrow(
      new TypeError(
        'withInput takes its options as { context }, and "country" is not one of them. A context goes in { context: { ... } }.',
      ),
    );
    expect(() => signUp.startingValues(undefined, { locale: "nl", plan: "paid" } as never)).toThrow(
      /startingValues takes its options as \{ context \}, and "locale", "plan" are not one of them/,
    );
    expect(() => signUp.fromFormData("", "nl" as never)).toThrow(
      new TypeError("fromFormData takes its options as { context }, not string."),
    );
    expect(() => signUp.lookup("x", { context: {}, retries: 2 } as never)).toThrow(TypeError);
    // The shapes they take pass, as does none at all.
    expect(signUp.validate(valid, { context: { country: "de" } }).issues).toBeUndefined();
    expect(signUp.validate(valid, undefined).issues).toBeUndefined();
  });

  test("keys and has tell which schemas the datafile has", () => {
    const { f, s } = setup();

    // In name order by code point, as every SDK lists them, whatever order the datafile has.
    expect(s.keys()).toEqual(["address", "coupon", "signUp"]);
    expect(s.has("coupon")).toBe(true);
    expect(s.has("missing")).toBe(false);

    f.setDatafile(datafile({ coupon }, "2"), true);
    expect(s.keys()).toEqual(["coupon"]);
    expect(s.has("signUp")).toBe(false);
  });

  test("subscribe calls back when a datafile changes the schema, through a reference too", () => {
    const { f, s } = setup();
    const calls: string[] = [];
    const stopSignUp = s.get("signUp").subscribe(() => calls.push("signUp"));
    s.get("signUp")
      .field("address.city")
      .subscribe(() => calls.push("city"));
    s.get("coupon").subscribe(() => calls.push("coupon"));

    // Unchanged hashes call nothing.
    f.setDatafile(datafile(undefined, "2"));
    expect(calls).toEqual([]);

    // A referenced schema's change changes the hash of the schemas that reference it.
    f.setDatafile(
      datafile(
        { signUp: { ...signUp, hash: "s2" }, address: { ...address, hash: "a2" }, coupon },
        "3",
      ),
    );
    expect(calls).toEqual(["signUp", "city"]);

    stopSignUp();
    f.setDatafile(datafile({ signUp: { ...signUp, hash: "s3" }, address, coupon }, "4"));
    expect(calls).toEqual(["signUp", "city", "city"]);

    s.close();
    f.setDatafile(datafile({ signUp, address, coupon: { ...coupon, hash: "c2" } }, "5"));
    expect(calls).toEqual(["signUp", "city", "city"]);
  });

  test("subscribe calls back when the version changes, a context the rules read included", () => {
    const order = {
      hash: "o1",
      type: "object",
      properties: {
        deposit: { type: "integer", maximum: { attribute: "depositLimit", ifMissing: "skip" } },
      },
    };
    const { f, s } = setup(undefined, datafile({ order } as never));
    const handle = s.get("order");
    const calls: string[] = [];
    const stop = handle.subscribe(() => calls.push(handle.version));
    const before = handle.version;

    // An attribute nothing reads changes nothing.
    f.setContext({ locale: "de" });
    expect(calls).toEqual([]);
    f.setContext({ depositLimit: 500 });
    expect(calls).toEqual([handle.version]);
    expect(handle.version).not.toBe(before);
    expect(handle.constraints).toEqual({ deposit: { max: 500, step: 1 } });
    f.setContext({ depositLimit: 500 });
    expect(calls).toHaveLength(1);

    stop();
    f.setContext({ depositLimit: 100 });
    expect(calls).toHaveLength(1);
  });

  test("formAction answers with issues and what was typed, or runs the action", async () => {
    const { s } = setup(
      undefined,
      datafile({
        profile: {
          hash: "p1",
          type: "object",
          properties: {
            name: { type: "string", minLength: 2 },
            avatar: { type: "string" },
            newsletter: { type: "boolean" },
          },
          required: ["name"],
        },
      }),
    );
    const saved: unknown[] = [];
    const action = formAction(s.get("profile"), (value, { previousState }) => {
      saved.push(value);
      return { profileId: "profile-1", previouslyOk: previousState.ok };
    });

    const failed = new FormData();
    failed.append("name", "A");
    failed.append("avatar", new File(["x"], "avatar.png"));
    const first = await action(initialFormState, failed);
    expect(first.ok).toBe(false);
    expect(Object.keys(first.errors.fieldErrors)).toEqual(["name", "avatar"]);
    // A file cannot travel back from a server action, so what was typed leaves it out.
    expect(first.values).toEqual({ name: "A", newsletter: false });
    expect(saved).toEqual([]);

    const passed = new FormData();
    passed.append("name", "Ada");
    const second = await action(first, passed);
    expect(second).toEqual({
      ok: true,
      errors: { formErrors: [], fieldErrors: {} },
      profileId: "profile-1",
      previouslyOk: false,
    });
    expect(saved).toEqual([{ name: "Ada", newsletter: false }]);
    expect(Object.isFrozen(initialFormState.errors.formErrors)).toBe(true);
  });

  test("a valid value answers with what was checked, however it is asked for", async () => {
    const { s } = setup(
      undefined,
      datafile({
        account: {
          hash: "a2",
          type: "object",
          properties: {
            name: { type: "string", minLength: 2, trim: true },
            nickname: { type: "string", minLength: 2, blank: "absent" },
            accountType: { type: "string", enum: ["personal", "business"] },
            taxId: { type: "string", pattern: "^NL", excluded: true },
          },
          required: ["name"],
          mutations: [
            {
              key: "business",
              conditions: [{ input: "accountType", operator: "equals", value: "business" }],
              operations: [{ op: "set", path: ["properties", "taxId", "excluded"], value: false }],
            },
          ],
        } as unknown as DatafileSchema,
      }),
    );
    const account = s.get("account");
    const sent = { name: " Ada ", nickname: "", accountType: "personal", taxId: { any: "thing" } };
    const given = JSON.stringify(sent);
    const checked = { name: "Ada", accountType: "personal" };

    expect(s.validate("account", sent)).toEqual({ value: checked });
    expect(s.parse("account", sent)).toEqual(checked);
    expect(account.parse(sent)).toEqual(checked);
    expect(account["~standard"].validate(sent)).toEqual({ value: checked });
    expect(account.withInput(sent).parse(sent)).toEqual(checked);
    expect(account.withInput(sent).payload).toEqual(checked);
    // The value sent is never changed, and one read as it is comes back itself.
    expect(JSON.stringify(sent)).toBe(given);
    expect(account.parse(checked)).toBe(checked);

    // With a check in code that waits, too.
    const free = s.get("account", {
      refine: [{ key: "free", path: "name", check: async (name: unknown) => name === "Ada" }],
    } as never) as any;
    expect(await free.validate(sent)).toEqual({ value: checked });
    expect(await free.parse(sent)).toEqual(checked);

    // A field answers as the object around it would hold it: trimmed, or nothing where it is not there.
    const { name, nickname, taxId } = Object.fromEntries(
      account.withInput(sent).fields.map((field) => [field.name, field]),
    );
    expect(name.parse(" Ada ")).toBe("Ada");
    expect(nickname.parse("  ")).toBeUndefined();
    expect(taxId.parse("<script>")).toBeUndefined();
    const business = account.withInput({ ...sent, accountType: "business" });
    expect(business.field("taxId" as never).parse("NL1")).toBe("NL1");
    expect(() => account.parse({ ...sent, accountType: "business" })).toThrow(SchemaError);
  });

  test("formAction hands the action what was checked, never a field the schema left out", async () => {
    const { s } = setup(
      undefined,
      datafile({
        account: {
          hash: "a1",
          type: "object",
          properties: {
            name: { type: "string", minLength: 2, trim: true },
            accountType: { type: "string", enum: ["personal", "business"] },
            taxId: { type: "string", pattern: "^NL", excluded: true },
          },
          mutations: [
            {
              key: "business",
              conditions: [{ input: "accountType", operator: "equals", value: "business" }],
              operations: [{ op: "set", path: ["properties", "taxId", "excluded"], value: false }],
            },
            {
              key: "partner",
              conditions: [{ attribute: "partner", operator: "equals", value: true }],
              operations: [{ op: "set", path: ["properties", "taxId", "excluded"], value: false }],
            },
          ],
        } as unknown as DatafileSchema,
      }),
    );
    const saved: unknown[] = [];
    const save = (value: unknown) => void saved.push(value);
    const submit = formAction(s.get("account"), save);

    // A request can name a field the form never showed, and nothing checked what it holds.
    const personal = new URLSearchParams("name= Ada &accountType=personal&taxId=<script>");
    expect((await submit(initialFormState, personal)).ok).toBe(true);
    const business = new URLSearchParams("name=Ada&accountType=business&taxId=NL1");
    expect((await submit(initialFormState, business)).ok).toBe(true);
    expect(saved).toEqual([
      { name: "Ada", accountType: "personal" },
      { name: "Ada", accountType: "business", taxId: "NL1" },
    ]);

    // The request's context decides what applies, as it did for the rules.
    const partner = formAction(s.get("account"), save, { context: { partner: true } });
    await partner(initialFormState, new URLSearchParams("name=Ada&accountType=personal&taxId=NL2"));
    expect(saved[2]).toEqual({ name: "Ada", accountType: "personal", taxId: "NL2" });
  });

  test("formAction validates with the request's context, and never sends omitted fields back", async () => {
    const { s } = setup({
      // The instance's context says nl, so a request's context has to reach the message.
      messages: {
        minimum: (_params, { context }) => (context.locale === "en" ? "Too young" : "Te jong"),
      },
    });
    const accounts = s.get("signUp");
    const data = new URLSearchParams("email=a@b.c&displayName=Ada&age=5&items[0].name=Pen");

    const english = formAction(accounts, () => undefined, {
      context: async (formData) => ({ locale: String(formData.get("lang") || "en") }),
      omit: ["email", "items[].name"],
    });
    const state = await english(initialFormState, data);

    expect(state.errors.fieldErrors).toEqual({ age: ["Too young"] });
    expect(state.values).toEqual({
      displayName: "Ada",
      age: 5,
      items: [{}],
      marketingConsent: false,
    });

    const dutch = await formAction(accounts, () => undefined)(initialFormState, data);
    expect(dutch.errors.fieldErrors).toEqual({ age: ["Te jong"] });
  });
});

describe("what a handle tells a form", () => {
  const account = {
    hash: "acc1",
    type: "object",
    properties: {
      accountType: { type: "string", enum: ["personal", "business"] },
      taxId: { type: "string" },
      price: { type: "integer" },
      deposit: { type: "integer" },
      email: { type: "string" },
      phone: { type: "string" },
      address: { schema: "address" },
      guests: {
        type: "array",
        items: {
          type: "object",
          properties: {
            kind: { type: "string" },
            email: { type: "string" },
            age: { type: "integer" },
          },
          required: ["kind"],
          mutations: [
            {
              key: "adultEmail",
              conditions: [{ input: "kind", operator: "equals", value: "adult" }],
              operations: [{ op: "appendUnique", path: ["required"], value: "email" }],
            },
          ],
        },
      },
    },
    required: ["accountType"],
    mutations: [
      {
        key: "business",
        conditions: [{ input: "accountType", operator: "equals", value: "business" }],
        operations: [
          { op: "appendUnique", path: ["required"], value: "taxId" },
          { op: "set", path: ["properties", "taxId", "minLength"], value: 8 },
        ],
      },
    ],
    issues: [
      {
        key: "depositAbovePrice",
        conditions: [
          { input: "deposit", operator: "greaterThanOrEquals", valueFrom: { input: "price" } },
        ],
        path: "deposit",
        message: "The deposit must be below the price",
      },
      {
        key: "contactMissing",
        conditions: [
          { input: "email", operator: "notExists" },
          { input: "phone", operator: "notExists" },
        ],
        path: "email",
        message: "Give a phone number or an email",
      },
      {
        key: "contactMissing",
        conditions: [
          { input: "email", operator: "notExists" },
          { input: "phone", operator: "notExists" },
        ],
        path: "phone",
        message: "Give a phone number or an email",
      },
    ],
  } as unknown as DatafileSchema;
  const data = () => datafile({ account, address });

  test("hash is the schema's, for a field's handle too, and undefined without the schema", () => {
    const { s } = setup(undefined, data());

    expect(s.get("account").hash).toBe("acc1");
    expect(s.get("account").field("guests").hash).toBe("acc1");
    expect(s.get("account").withInput({}).hash).toBe("acc1");
    expect(s.get("missing").hash).toBeUndefined();
  });

  test("dependents are the fields whose rules read a field, matching now or not", () => {
    const { s } = setup(undefined, data());
    const handle = s.get("account");

    expect(handle.dependents("accountType")).toEqual(["taxId"]);
    expect(handle.dependents("price")).toEqual(["deposit"]);
    expect(handle.dependents("deposit")).toEqual([]);
    // One frozen list while it says the same, so it can be a memoized field's prop.
    const taxId = handle.dependents("accountType");
    expect(() => (taxId as string[]).push("mine")).toThrow(TypeError);
    expect(handle.dependents("accountType")).toBe(taxId);
    expect(handle.withInput({ accountType: "business" }).dependents("accountType")).toBe(taxId);
    expect(handle.dependents("nothing")).toBe(handle.dependents("email2"));
    expect(handle.dependents("email")).toEqual(["phone"]);
    expect(handle.dependents("phone")).toEqual(["email"]);
    expect(handle.dependents("nothing")).toEqual([]);
  });

  test("a long chain of fields that decide about one another is followed at once, in any order", () => {
    const names = Array.from({ length: 200 }, (_, at) => `field${at}`);
    const mutations = names.slice(1).map((name, at) => ({
      key: `hides ${name}`,
      conditions: [{ input: names[at], operator: "exists" }],
      operations: [{ op: "set", path: ["properties", name, "excluded"], value: true }],
    }));
    const chain = (listed: typeof mutations) => {
      const properties = Object.fromEntries(names.map((name) => [name, { type: "string" }]));
      const schema = { hash: "c1", type: "object", properties, required: [], mutations: listed };
      return setup(undefined, datafile({ chain: schema } as never)).s.get("chain");
    };

    // Counted rather than timed, so a slow machine gives the same answer as a fast one.
    const { add } = Set.prototype;
    for (const handle of [chain(mutations), chain([...mutations].reverse())]) {
      let steps = 0;
      Set.prototype.add = function (value) {
        steps++;
        return add.call(this, value);
      };
      let found: ReadonlyArray<string>;
      try {
        found = handle.dependents(names[0]);
      } finally {
        Set.prototype.add = add;
      }
      expect(found).toEqual(names.slice(1));
      // Three for each pair of fields, where carrying every step's fields through the others
      // takes over a hundred, and more the longer the chain is.
      const pairs = (names.length * (names.length - 1)) / 2;
      expect(steps).toBeGreaterThan(pairs);
      expect(steps).toBeLessThan(5 * pairs);
    }
  });

  test("a row's dependents are that row's fields, in any path form", () => {
    const { s } = setup(undefined, data());
    const handle = s.get("account");

    expect(handle.dependents("guests[].kind")).toEqual(["guests[].email"]);
    expect(handle.dependents("guests.2.kind")).toEqual(["guests.2.email"]);
    expect(handle.dependents("guests[2].kind")).toEqual(["guests.2.email"]);
    expect(handle.field("guests").dependents("[].kind")).toEqual(["[].email"]);
    expect(handle.field("guests.1").dependents("kind")).toEqual(["email"]);
  });

  test("a key of an open object has that key's dependents, and a listed key its own", () => {
    const text = (min: number) => ({
      type: "object",
      properties: { text: { type: "string" }, note: { type: "string" } },
      required: [],
      mutations: [
        {
          key: "noted",
          conditions: [{ input: "text", operator: "exists" }],
          operations: [{ op: "set", path: ["properties", "note", "minLength"], value: min }],
        },
      ],
    });
    const { s } = setup(
      undefined,
      datafile({
        page: {
          hash: "p1",
          type: "object",
          properties: {
            titles: {
              type: "object",
              properties: { en: { type: "string" } },
              additionalProperties: text(2),
            },
            rows: { type: "array", items: { type: "object", additionalProperties: text(3) } },
          },
          required: ["titles"],
        },
      } as never),
    );
    const handle = s.get("page");

    expect(handle.dependents("titles.*.text")).toEqual(["titles.*.note"]);
    expect(handle.dependents("titles.nl.text")).toEqual(["titles.nl.note"]);
    expect(handle.dependents('titles["nl.be"].text')).toEqual(['titles["nl.be"].note']);
    expect(handle.dependents("rows.1.nl.text")).toEqual(["rows.1.nl.note"]);
    expect(handle.field("titles").dependents("nl.text")).toEqual(["nl.note"]);
    // `en` is a field of its own, which none of the others' rules are about.
    expect(handle.dependents("titles.en.text")).toEqual([]);
  });

  test("a field of an optional open object decides whether a key it requires is asked for", () => {
    const { s } = setup(
      undefined,
      datafile({
        page: {
          hash: "p2",
          type: "object",
          properties: {
            titles: {
              type: "object",
              properties: { en: { type: "string" } },
              additionalProperties: { type: "string" },
              required: ["nl"],
            },
          },
        },
      } as never),
    );
    const handle = s.get("page");

    expect(handle.validate({}).issues).toBeUndefined();
    expect(handle.validate({ titles: { en: "Home" } }).issues).toHaveLength(1);
    expect(handle.dependents("titles.en")).toEqual(["titles.nl"]);
    expect(handle.dependents("titles.de")).toEqual(["titles.en", "titles.nl"]);
  });

  test("progress lists the fields required now and those without a value, rows by index", () => {
    const { s } = setup(undefined, data());
    const view = s.get("account").withInput({
      accountType: "business",
      guests: [{ kind: "adult" }, { kind: "child" }, {}],
      address: { zip: "1011" },
    });

    expect(view.progress).toEqual({
      required: [
        "accountType",
        "taxId",
        "address.city",
        "guests.0.kind",
        "guests.0.email",
        "guests.1.kind",
        "guests.2.kind",
      ],
      missing: ["taxId", "address.city", "guests.0.email", "guests.2.kind"],
    });
    // A view keeps its answer, and describing validates nothing.
    expect(view.progress).toBe(view.progress);
  });

  test("progress follows the mutations that match, and a field's handle is relative to it", () => {
    const { s } = setup(undefined, data());
    const personal = s.get("account").withInput({ accountType: "personal" });

    expect(personal.progress).toEqual({ required: ["accountType"], missing: [] });
    expect(
      s
        .get("account")
        .withInput({ guests: [{ kind: "adult" }] })
        .field("guests").progress,
    ).toEqual({
      required: ["0.kind", "0.email"],
      missing: ["0.email"],
    });
    // Without an input, what the value itself requires, all missing.
    expect(s.get("account").progress).toEqual({
      required: ["accountType"],
      missing: ["accountType"],
    });
    expect(s.get("missing").progress).toEqual({ required: [], missing: [] });
  });
});

describe("numbers and keys that belong together", () => {
  const form: DatafileSchema = {
    hash: "n1",
    type: "object",
    properties: {
      below: { type: "integer", minimum: -7, maximum: 23, multipleOf: 5 },
      open: { type: "integer", exclusiveMinimum: 5, exclusiveMaximum: 10 },
      tight: { type: "integer", minimum: 8, exclusiveMinimum: 5 },
      decimal: { type: "number", exclusiveMinimum: 0.5 },
      street: { type: "string" },
      city: { type: "string" },
    },
    dependentRequired: { street: ["city"] },
  };

  test("constraints give the lowest and highest values the rules take", () => {
    const { s } = setup(undefined, datafile({ form }));

    expect(s.get("form").constraints).toEqual({
      below: { min: -5, max: 20, step: 5 },
      open: { min: 6, max: 9, step: 1 },
      tight: { min: 8, step: 1 },
      // A decimal above 0.5 can come as close to it as it likes.
      decimal: { min: 0.5 },
      street: {},
      city: {},
    });
  });

  test("a field another brings is required in a view, and validated alone says which", () => {
    const { s } = setup(undefined, datafile({ form }));
    const handle = s.get("form");
    const typed = handle.withInput({ street: "Markt" });

    expect(handle.field("city").constraints).toEqual({});
    expect(typed.field("city").constraints).toEqual({ required: true });
    expect(handle.field("city").validate(undefined).issues).toBeUndefined();
    expect(typed.field("city").validate(undefined).issues).toEqual([
      expect.objectContaining({
        code: "required",
        params: { key: "city", dependentOn: "street" },
      }),
    ]);
    expect(handle.reads).toEqual(["street"]);
    expect(handle.dependents("street")).toEqual(["city"]);
  });
});

describe("an open object's keys", () => {
  const listing = {
    hash: "l1",
    type: "object",
    properties: {
      title: {
        type: "object",
        additionalProperties: { type: "string", minLength: 1, maxLength: 5 },
        required: ["en"],
        messages: {
          en: { required: "Write it in English at least" },
          "*": { maxLength: "Keep it under {maxLength} characters" },
        },
      },
    },
    required: ["title"],
  };

  test("a required key is worded by its own key, and a value by *, alike in the whole value and a field's handle", () => {
    const { s } = setup(undefined, datafile({ listing } as never));
    const handle = s.get("listing");
    const message = (issues: ReadonlyArray<SchemaIssue> | undefined) => issues![0].message;

    expect(message(handle.validate({ title: {} }).issues)).toBe("Write it in English at least");
    expect(message(handle.field("title.en").validate(undefined).issues)).toBe(
      "Write it in English at least",
    );
    expect(
      message(handle.withInput({ title: {} }).field("title.en").validate(undefined).issues),
    ).toBe("Write it in English at least");
    expect(message(handle.validate({ title: { en: "Houses" } }).issues)).toBe(
      "Keep it under 5 characters",
    );
    expect(message(handle.field("title.en").validate("Houses").issues)).toBe(
      "Keep it under 5 characters",
    );
    // A form's messages win over the schema's, in the same shape.
    const worded = s.get("listing", {
      messages: { title: { en: { required: "English, please" }, "*": { maxLength: "Shorter" } } },
    });
    expect(message(worded.validate({ title: {} }).issues)).toBe("English, please");
    expect(message(worded.field("title.en").validate(undefined).issues)).toBe("English, please");
    expect(message(worded.validate({ title: { en: "Houses" } }).issues)).toBe("Shorter");
    expect(message(worded.field("title.en").validate("Houses").issues)).toBe("Shorter");
  });
});

describe("progress", () => {
  const application = {
    hash: "a1",
    type: "object",
    properties: {
      applicant: {
        type: "object",
        properties: { firstName: { type: "string" }, lastName: { type: "string" } },
        required: ["firstName", "lastName"],
      },
      scopes: { type: "array", items: { type: "string", enum: ["read", "write"] } },
      delivery: { type: "string", enum: ["standard", "express"] },
    },
    required: ["applicant", "scopes", "delivery"],
    mutations: [
      {
        key: "germany",
        conditions: [{ input: "delivery", operator: "equals", value: "overnight" }],
        operations: [],
      },
    ],
  };

  test("counts the fields that take a value, an empty list and a value that is no longer a choice as missing", () => {
    const { s } = setup(undefined, datafile({ application } as never));
    const handle = s.get("application");

    // A required object nothing was entered for counts its own fields, never itself.
    expect(handle.withInput({}).progress).toEqual({
      required: ["scopes", "delivery", "applicant.firstName", "applicant.lastName"],
      missing: ["scopes", "delivery", "applicant.firstName", "applicant.lastName"],
    });
    expect(
      handle.withInput({ applicant: { firstName: "Ada" }, scopes: [], delivery: "overnight" })
        .progress,
    ).toEqual({
      required: ["scopes", "delivery", "applicant.firstName", "applicant.lastName"],
      missing: ["scopes", "delivery", "applicant.lastName"],
    });
    expect(
      handle.withInput({
        applicant: { firstName: "Ada", lastName: "Lovelace" },
        scopes: ["write", "admin"],
        delivery: "express",
      }).progress.missing,
    ).toEqual([]);
  });

  test("counts inside the values of an open object, in name order after the fields it lists", () => {
    const label = { type: "object", properties: { text: { type: "string" } }, required: ["text"] };
    const { s } = setup(
      undefined,
      datafile({
        page: {
          hash: "p1",
          type: "object",
          properties: { labels: { type: "object", properties: { nl: label } } },
        },
        titles: {
          hash: "t1",
          type: "object",
          properties: { en: label },
          additionalProperties: label,
          required: ["en", "fr"],
        },
      } as never),
    );

    expect(
      s.get("titles").withInput({ nl: { text: "Thuis" }, de: {}, en: {}, "nl.be": {} }).progress,
    ).toEqual({
      required: ["fr", "en.text", "de.text", "nl.text", '["nl.be"].text'],
      missing: ["fr", "en.text", "de.text", '["nl.be"].text'],
    });
  });

  test("counts inside a schema that holds itself, at every depth the value reaches", () => {
    const { s } = setup(
      undefined,
      datafile({
        comment: {
          hash: "c1",
          type: "object",
          properties: {
            text: { type: "string" },
            replies: { type: "array", items: { schema: "comment" } },
          },
          required: ["text"],
        },
        chain: {
          hash: "c2",
          type: "object",
          properties: { name: { type: "string" }, next: { schema: "chain" } },
          required: ["name", "next"],
        },
      } as never),
    );

    expect(
      s.get("comment").withInput({
        text: "Hello",
        replies: [{ replies: [{ text: "Hi", replies: [{}] }] }],
      }).progress.missing,
    ).toEqual(["replies.0.text", "replies.0.replies.0.replies.0.text"]);
    // One that always requires itself has no end, so what nothing was entered for is not followed.
    expect(s.get("chain").withInput({ next: { name: "b" } }).progress.missing).toEqual(["name"]);
  });
});

describe("progress and choices a lookup gives", () => {
  test("a choice a lookup took away counts as missing", () => {
    const shipping = {
      hash: "p2",
      type: "object",
      properties: {
        country: { type: "string" },
        service: {
          type: "string",
          enum: {
            lookup: { table: { de: ["sameDay"], nl: ["overnight", "sameDay"] } },
            key: { input: "country" },
          },
        },
        services: {
          type: "array",
          items: { type: "string", enum: ["overnight", "sameDay"] },
          maxItems: { lookup: { table: { de: 1, nl: 2 } }, key: { input: "country" } },
        },
      },
      required: ["country", "service"],
    };
    const { s } = setup(undefined, datafile({ shipping } as never));
    const handle = s.get("shipping");

    expect(handle.withInput({ country: "nl", service: "overnight" }).progress.missing).toEqual([]);
    expect(handle.withInput({ country: "de", service: "overnight" }).progress.missing).toEqual([
      "service",
    ]);
    expect(handle.withInput({ country: "de", service: "sameDay" }).progress.missing).toEqual([]);
    // With no country yet the lookup has no list, so any choice is one.
    expect(handle.withInput({ service: "overnight" }).progress.missing).toEqual(["country"]);
  });
});

describe("an optional object nobody filled in", () => {
  const joint = {
    hash: "j1",
    type: "object",
    properties: {
      name: { type: "string" },
      coApplicant: {
        type: "object",
        properties: {
          firstName: { type: "string", blank: "absent" },
          lastName: { type: "string", blank: "absent" },
          sameAddress: { type: "boolean", annotations: { default: true } },
        },
        required: ["firstName", "lastName"],
      },
    },
    required: ["name"],
  };

  test("starts only from a saved record, never from the defaults inside it", () => {
    const { s } = setup(undefined, datafile({ joint } as never));
    const handle = s.get("joint");

    expect(handle.startingValues()).toEqual({});
    expect(
      handle.validate({ ...(handle.startingValues() as object), name: "Ada" }).issues,
    ).toBeUndefined();
    expect(handle.startingValues({ name: "Ada" })).toEqual({ name: "Ada" });
    expect(handle.startingValues({ name: "Ada", coApplicant: { firstName: "Bea" } })).toEqual({
      name: "Ada",
      coApplicant: { firstName: "Bea", sameAddress: true },
    });
    // The object's own handle starts with its defaults.
    expect(handle.field("coApplicant").startingValues()).toEqual({ sameAddress: true });
  });

  test("left with no values once read, it is not there, in validate and in form data alike", () => {
    const { s } = setup(undefined, datafile({ joint } as never));
    const handle = s.get("joint");
    const blank = { name: "Ada", coApplicant: { firstName: "", lastName: " " } };

    expect(handle.validate(blank)).toEqual({ value: { name: "Ada" } });
    expect(handle.withInput(blank).payload).toEqual({ name: "Ada" });
    expect(handle.fromFormData("name=Ada&coApplicant.firstName=&coApplicant.lastName=")).toEqual({
      name: "Ada",
    });
    // A value that is false is a value, so the object is there and its fields are missing.
    expect(
      codes(handle.validate({ name: "Ada", coApplicant: { sameAddress: false } }).issues),
    ).toEqual([
      ["required", "coApplicant.firstName"],
      ["required", "coApplicant.lastName"],
    ]);
  });
});

describe("what a form starts with", () => {
  const schemas = {
    profile: {
      hash: "p1",
      type: "object",
      properties: {
        country: { type: "string", annotations: { default: "nl" } },
        topics: {
          type: "array",
          items: { type: "string" },
          annotations: { default: ["news"] },
        },
        seats: { type: "integer", annotations: { default: { attribute: "seats" } } },
        rows: {
          type: "array",
          items: {
            type: "object",
            properties: { role: { type: "string", annotations: { default: "reader" } } },
          },
        },
      },
    },
    // Two defaults that answer each other never settle, and still answer.
    loop: {
      hash: "l1",
      type: "object",
      properties: { side: { type: "string", annotations: { default: "left" } } },
      mutations: [
        {
          key: "other",
          conditions: [{ input: "side", operator: "equals", value: "left" }],
          operations: [
            { op: "set", path: ["properties", "side", "annotations", "default"], value: "right" },
          ],
        },
      ],
    },
    // Keys an object allows are kept, each read by its own rules.
    open: {
      hash: "o1",
      type: "object",
      properties: { name: { type: "string" } },
      additionalProperties: true,
    },
  } as never;
  const start = () => setup({}, { ...datafile(), schemas }).s;

  test("is a copy, so a form that changes it changes nothing every handle shares", () => {
    const profile = start().get("profile");
    const first = profile.startingValues() as { topics: string[] };
    first.topics.push("mine");
    expect(profile.startingValues()).toEqual({ country: "nl", topics: ["news"] });
    expect(profile.annotations).toEqual({});
  });

  test("reads defaults in the context given, a view's, or the instance's", () => {
    const profile = start().get("profile");
    expect(profile.startingValues(undefined, { context: { seats: 4 } })).toMatchObject({
      seats: 4,
    });
    const view = profile.withInput({}, { context: { seats: 5 } });
    expect(view.startingValues()).toMatchObject({ seats: 5 });
    expect(view.field("seats").startingValues()).toBe(5);
    // What a new row starts with.
    expect(profile.field("rows[]").startingValues()).toEqual({ role: "reader" });
  });

  test("keeps what an open object allows, and gives nothing of a record before the schema is there", () => {
    const s = start();
    const record = JSON.parse('{"name":"Ada","__proto__":{"admin":true},"note":null,"age":3}');
    const values = s.get("open").startingValues(record) as object;
    expect(JSON.stringify(values)).toBe('{"name":"Ada","__proto__":{"admin":true},"age":3}');
    expect((values as { admin?: boolean }).admin).toBeUndefined();
    expect(s.get("nowhere").startingValues(record)).toEqual({});
  });

  test("starts a schema that comes back to itself one level deep, and as deep as a saved value", () => {
    const name = { type: "string", annotations: { default: "new" } };
    const tree = {
      hash: "t1",
      type: "object",
      properties: {
        name,
        child: { schema: "tree" },
        other: { oneOf: [{ schema: "tree" }, { const: null }] },
        children: { type: "array", items: { schema: "tree" } },
      },
    };
    const { s } = setup({}, { ...datafile(), schemas: { tree } as never });
    const handle = s.get("tree");
    expect(handle.startingValues()).toEqual({ name: "new" });
    expect(handle.field("child").startingValues()).toEqual({ name: "new" });
    expect(handle.field("children[]").startingValues()).toEqual({ name: "new" });
    // An optional object saved empty starts as one nothing was saved for, while a row is a value.
    expect(handle.startingValues({ child: { id: 1 }, other: {}, children: [{}] })).toEqual({
      name: "new",
      child: { name: "new" },
      children: [{ name: "new" }],
    });
    expect(handle.startingValues({ other: { name: "old" } })).toEqual({
      name: "new",
      other: { name: "old" },
    });
    // No deeper than validating goes, which a value that holds itself would otherwise never end.
    const cyclic: Record<string, unknown> = { name: "a" };
    cyclic.child = cyclic;
    expect(handle.startingValues(cyclic)).toMatchObject({ name: "a", child: { name: "a" } });
  });

  test("leaves what a default holds of the schema it is in as written, however many rows it has", () => {
    const tree = {
      hash: "t1",
      type: "object",
      properties: {
        label: { type: "string", annotations: { default: "new" } },
        children: {
          type: "array",
          items: { schema: "tree" },
          annotations: { default: [{ label: "a" }, {}] },
        },
      },
    };
    const { s } = setup({}, { ...datafile(), schemas: { tree } as never });
    const start = { label: "new", children: [{ label: "a" }, {}] };
    expect(s.get("tree").startingValues()).toEqual(start);
    // What was saved is filled in, and its own default is again as written.
    expect(s.get("tree").startingValues({ children: [{}] })).toEqual({
      label: "new",
      children: [start],
    });
  });

  test("answers though two defaults depend on each other", () => {
    expect(["left", "right"]).toContain(
      (start().get("loop").startingValues() as { side: string }).side,
    );
  });
});

describe("schemas and values a datafile lint never checked can hold", () => {
  const schemas = (more: object) => setup({}, { ...datafile(), schemas: more as never }).s;

  test("a path back through a nullable branch names no field, rather than never ending", () => {
    const s = schemas({
      loop: { hash: "l", oneOf: [{ schema: "loop" }, { const: null }] },
      form: { hash: "f", type: "object", properties: { x: { schema: "loop" } } },
    });
    const field = s.get("form").field("x.y");
    expect(field.validate(1).issues).toMatchObject([{ code: "schemaNotFound" }]);
    expect(field.constraints).toEqual({});
  });

  test("lists of values too deep for any schema are compared without running out of stack", () => {
    const s = schemas({ list: { hash: "l", type: "array", uniqueItems: true, items: {} } });
    let deep: unknown = [];
    for (let index = 0; index < 20000; index++) deep = [deep];
    expect(s.validate("list", [deep, deep]).issues).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: "uniqueItems" })]),
    );
  });

  test("conditions written as text that starts with white space are read for what they read", () => {
    const s = schemas({
      form: {
        hash: "f",
        type: "object",
        properties: { a: { type: "string" }, b: { type: "string" } },
        mutations: [
          {
            key: "m",
            conditions: ' {"input":"a","operator":"exists"}',
            operations: [{ op: "set", path: ["properties", "b", "minLength"], value: 5 }],
          },
        ],
      },
    });
    expect(s.get("form").reads).toEqual(["a"]);
    expect(s.get("form").dependents("a")).toEqual(["b"]);
  });
});

describe("a view's own context", () => {
  const schemas = {
    order: {
      hash: "o1",
      type: "object",
      properties: {
        total: { type: "integer", maximum: { attribute: "cap" } },
        lang: { type: "string", annotations: { default: { attribute: "lang" } } },
      },
    },
    plain: { hash: "p1", type: "object", properties: { total: { type: "integer" } } },
  } as never;

  test("stays for what is made from the view, under what that is given", () => {
    const order = setup({}, { ...datafile(), schemas }).s.get("order");
    const view = order.withInput({ total: 5 }, { context: { cap: 1, lang: "nl" } });
    expect(view.startingValues(undefined, { context: { cap: 9 } })).toEqual({ lang: "nl" });
    expect(view.withInput({}).field("total").constraints).toEqual({ max: 1, step: 1 });
    expect(view.withInput({}, { context: { cap: 3 } }).field("total").constraints).toEqual({
      max: 3,
      step: 1,
    });
  });

  test("is part of its version, for a schema that reads the context and no other", () => {
    const { s } = setup({}, { ...datafile(), schemas });
    const versionOf = (key: string, cap: number) =>
      s.get(key).withInput({ total: 5 }, { context: { cap, lang: "nl" } }).version;
    expect(versionOf("order", 1)).not.toBe(versionOf("order", 2));
    expect(versionOf("order", 1)).toBe(versionOf("order", 1));
    expect(versionOf("plain", 1)).toBe(s.get("plain").version);
  });

  test("changes with what the schema's rules read, never with another attribute, and holds no context", () => {
    const signUp = {
      hash: "s1",
      type: "object",
      properties: { displayName: { type: "string", maxLength: 10 } },
      mutations: [
        {
          key: "paying",
          conditions: "payingAccounts",
          operations: [{ op: "set", path: ["properties", "displayName", "maxLength"], value: 80 }],
        },
      ],
    };
    const f = createFeaturevisor({
      datafile: {
        ...datafile({ signUp } as never),
        segments: {
          payingAccounts: {
            hash: "g1",
            conditions: [{ attribute: "plan", operator: "in", value: ["paid", "enterprise"] }],
          },
        },
      } as DatafileContent,
      logLevel: "fatal",
      context: { plan: "free", email: "user-1@example.com" },
    });
    const handle = createSchemas(f).get("signUp");
    const free = handle.version;

    // The locale is read by nothing, so a language switch asks nothing again.
    f.setContext({ locale: "nl" });
    expect(handle.version).toBe(free);
    // From free to paid changes what the segment answers.
    f.setContext({ plan: "paid" });
    const paid = handle.version;
    expect(paid).not.toBe(free);
    // From paid to enterprise answers the same.
    f.setContext({ plan: "enterprise" });
    expect(handle.version).toBe(paid);
    // No attribute's value is ever in it, in a view's context either.
    const view = handle.withInput({}, { context: { email: "user-2@example.com", plan: "free" } });
    expect(view.version).toBe(free);
    expect(view.version).not.toMatch(/example|free|paid/);
  });
});

describe("the default wording of a titled field", () => {
  const issue = (node: object, value: unknown, options = {}) => {
    const schema = {
      hash: "t1",
      type: "object",
      properties: { field: node },
      annotations: { title: "The form" },
    };
    const { s } = setup(options, { ...datafile(), schemas: { form: schema } as never });
    const [whole] = s.validate("form", { field: value }).issues || [];
    const [own] = s.get("form").field("field").validate(value).issues || [];
    return [whole?.message, own?.message];
  };
  const titled = (node: object) => ({ ...node, annotations: { title: "Amount" } });

  test.each([
    [{ type: "integer" }, "5", "Amount must be a whole number."],
    [{ type: "number" }, "5", "Amount must be a number."],
    [{ type: "string" }, 5, "Amount must be text."],
    [{ type: "boolean" }, "on", "Amount must be yes or no."],
    [{ type: "object" }, 5, "Amount is not valid."],
    [{ type: "boolean", const: true }, false, "Amount is required."],
    [{ type: "string", const: "yes" }, "no", "Amount must be yes."],
    [{ type: "string", enum: ["a", "b"] }, "c", "Amount must be one of a, b."],
    [{ type: "string", enum: [] }, "c", "Amount is not one of its choices."],
    [{ type: "integer", minimum: 5 }, 1, "Amount must be at least 5."],
    [{ type: "integer", maximum: 5 }, 9, "Amount must be at most 5."],
    [{ type: "integer", exclusiveMinimum: 5 }, 5, "Amount must be more than 5."],
    [{ type: "integer", exclusiveMaximum: 5 }, 5, "Amount must be less than 5."],
    [{ type: "integer", multipleOf: 5 }, 6, "Amount must be a multiple of 5."],
    [{ type: "string", minLength: 1 }, "", "Amount must be at least 1 character long."],
    [{ type: "string", maxLength: 2 }, "abc", "Amount must be at most 2 characters long."],
    [{ type: "string", pattern: "^a$" }, "b", "Amount is not in the expected format."],
    [{ type: "string", format: "date" }, "b", "Amount must be a date such as 2026-01-31."],
    [{ type: "array", minItems: 1 }, [], "Amount must have at least 1 item."],
    [{ type: "array", maxItems: 1 }, ["a", "b"], "Amount must have at most 1 item."],
    [{ type: "array", uniqueItems: true }, ["a", "a"], "Amount must not have the same item twice."],
    [{ oneOf: [{ type: "string" }, { type: "boolean" }] }, 5, "Amount is not valid."],
  ])("%j", (node, value, message) => {
    expect(issue(titled(node), value)).toEqual([message, message]);
  });

  test("an item without a title of its own takes its list's, in the whole value, a field's handle and a check", () => {
    const schema = {
      hash: "t1",
      type: "object",
      properties: {
        domains: {
          type: "array",
          items: { type: "string", pattern: "^[a-z.]+$" },
          annotations: { title: "Allowed domains" },
        },
        scopes: {
          type: "array",
          items: { type: "string", enum: ["read", "write"], annotations: { title: "Scope" } },
          annotations: { title: "Scopes" },
        },
        grid: {
          type: "array",
          items: { type: "array", items: { type: "integer" } },
          annotations: { title: "Grid" },
        },
      },
    };
    const { s } = setup({}, { ...datafile(), schemas: { form: schema } as never });
    const issues = s.validate("form", {
      domains: ["ok", "Bad!"],
      scopes: ["admin"],
      grid: [[1, "x"]],
    }).issues!;
    expect(
      issues.map(({ path, params, message }) => [path.join("."), params.title, message]),
    ).toEqual([
      ["domains.1", "Allowed domains", "Allowed domains is not in the expected format."],
      ["scopes.0", "Scope", "Scope must be one of read, write."],
      ["grid.0.1", "Grid", "Grid must be a whole number."],
    ]);
    const handle = s.get("form", {
      refine: [{ key: "known", path: "domains[]", check: () => false }],
    });
    expect(handle.field("domains.1").validate("Bad!").issues![0].params.title).toBe(
      "Allowed domains",
    );
    expect(
      handle
        .withInput({ domains: ["Bad!"] })
        .field("domains.0")
        .validate("Bad!").issues![0].message,
    ).toBe("Allowed domains is not in the expected format.");
    expect(
      (handle.validate({ domains: ["ok"] }) as SchemaResult<unknown>).issues!.map(
        ({ params }) => params,
      ),
    ).toEqual([{ refine: "known", title: "Allowed domains" }]);
    expect(handle.field("domains.0").validate("ok").issues![0].params).toEqual({
      refine: "known",
      title: "Allowed domains",
    });
  });

  test("names the path, and what was found, where a field has no title", () => {
    expect(issue({ type: "integer", minimum: 5 }, 1)).toEqual([
      'Value at "field" must be at least 5 (got 1).',
      "Value must be at least 5 (got 1).",
    ]);
    // A form's own title names no field.
    const { s } = setup(
      {},
      {
        ...datafile(),
        schemas: {
          form: { hash: "1", type: "object", annotations: { title: "The form" } },
        } as never,
      },
    );
    expect(s.validate("form", 5).issues![0].message).toBe("Value must be an object (got number).");
  });

  test("a function that answers no text leaves the wording to the next message", () => {
    const silent = { messages: { type: () => undefined as never } };
    expect(issue(titled({ type: "integer" }), "5", silent)[0]).toBe(
      "Amount must be a whole number.",
    );
    expect(issue({ type: "integer", annotations: { title: "  " } }, "5")[0]).toBe(
      'Value at "field" must be an integer (got string).',
    );
  });

  test("every other wording still wins over it", () => {
    const node = { ...titled({ type: "integer", minimum: 5 }), messages: { minimum: "{title}!" } };
    expect(issue(node, 1)[0]).toBe("Amount!");
    expect(issue(titled({ type: "integer" }), "5", { messages: { type: "No {title}" } })[0]).toBe(
      "No Amount",
    );
  });
});

describe("dependents of a change to one use of a schema", () => {
  test("names what the schema's own mutations require, which the change undoes", () => {
    const when = (input: string) => [{ input, operator: "exists" }];
    const schemas = {
      account: {
        hash: "a1",
        type: "object",
        properties: { guest: { type: "boolean" }, holder: { schema: "person" } },
        mutations: [
          {
            key: "guest",
            conditions: when("guest"),
            operations: [{ op: "set", path: ["properties", "holder", "required"], value: [] }],
          },
        ],
      } as never,
      person: {
        hash: "p1",
        type: "object",
        properties: {
          name: { type: "string" },
          phone: { type: "string" },
          sms: { type: "boolean" },
        },
        required: ["name"],
        mutations: [
          {
            key: "sms",
            conditions: when("sms"),
            operations: [{ op: "appendUnique", path: ["required"], value: "phone" }],
          },
        ],
      } as never,
    };
    const { s } = setup({}, { ...datafile(), schemas });
    const account = s.get("account");
    const codes = (value: object) =>
      (account.validate(value).issues || []).map(({ path }) => path.join("."));

    expect(codes({ holder: { sms: true } })).toEqual(["holder.name", "holder.phone"]);
    expect(codes({ guest: true, holder: { sms: true } })).toEqual([]);
    expect([...account.dependents("guest")].sort()).toEqual(["holder.name", "holder.phone"]);
  });
});

describe("issues a server sends", () => {
  test("an issue survives JSON, and places as a validation's own does, beside one with a server's code", () => {
    const { s } = setup();
    const handle = s.get("signUp");
    const { issues } = handle.validate({ email: "nope", displayName: "A", items: [{ name: "" }] });
    const taken = { path: ["email"], code: "taken", message: "That email is in use", params: {} };

    const received = JSON.parse(JSON.stringify(issues)) as typeof issues;
    expect(received).toEqual(issues);
    for (const issue of issues!) {
      expect(Object.keys(issue).sort()).toEqual(["code", "message", "params", "path", "schema"]);
    }

    const placed = orderIssues([taken, ...received!], handle);
    expect(placed.slice(0, 3).map(({ code, path }) => [code, path.join(".")])).toEqual([
      ["minLength", "displayName"],
      ["taken", "email"],
      ["pattern", "email"],
    ]);
    expect(flattenIssues([taken]).fieldErrors).toEqual({ email: ["That email is in use"] });
  });
});

describe("orderIssues", () => {
  test("orders issues as the form reads, whole value first, fields in order, rows by index", () => {
    const { s } = setup();
    const handle = s.get("signUp");
    const result = handle.validate({
      tags: ["new", "new"],
      items: [{ quantity: 0 }, { name: "Tea", quantity: 0 }],
      email: "nope",
      unknownKey: 1,
      displayName: "A",
    });
    const ordered = orderIssues(result.issues!, handle);

    // Name order by code point, since signUp has no `order`, and an unknown key last.
    expect(ordered.map(({ code, path }) => [code, path.join(".")])).toEqual([
      ["minLength", "displayName"],
      ["pattern", "email"],
      ["required", "items.0.name"],
      ["minimum", "items.0.quantity"],
      ["minimum", "items.1.quantity"],
      ["uniqueItems", "tags"],
      ["additionalProperties", "unknownKey"],
    ]);
    expect(orderIssues([], handle)).toEqual([]);
  });

  test("follows a schema's `order`, and keeps issues at one place as they came", () => {
    const form: DatafileSchema = {
      hash: "o1",
      type: "object",
      properties: { a: { type: "string", minLength: 3, pattern: "^x" }, b: { type: "string" } },
      required: ["a", "b"],
      annotations: { order: ["b", "a"] },
    };
    const { s } = setup(undefined, datafile({ form }));
    const handle = s.get("form");
    const result = handle.validate({ a: "y" });

    expect(
      orderIssues(result.issues!, handle).map(({ code, path }) => [code, path.join(".")]),
    ).toEqual([
      ["required", "b"],
      ["minLength", "a"],
      ["pattern", "a"],
    ]);
  });
});

describe("a row by its index", () => {
  test("field(number) reads a whole number as a row index, and refuses any other number", () => {
    const { s } = setup();
    const items = s.get("signUp").field("items");

    expect(items.field(1).path).toBe("items.1");
    expect(items.field(0).path).toBe("items.0");
    expect(items.field(1)).toBe(items.field("1"));
    expect(codes(items.field(0).validate({ quantity: 1 }).issues)).toEqual([["required", "name"]]);
    for (const wrong of [1.5, -1, NaN, Infinity, 1e10])
      expect(() => items.field(wrong as never)).toThrow(TypeError);
    for (const wrong of [undefined, null, {}, true])
      expect(() => items.field(wrong as never)).toThrow(
        "field takes a path as text, or a row's index as a whole number",
      );
  });
});

describe("the instance's own validate", () => {
  test("s.validate, s.isValid and s.parse take options as a handle's methods do", async () => {
    const { s } = setup();
    const withChecks = setup({
      translate: (issue) => (issue.code === "required" ? "Nodig" : undefined),
    }).s;

    expect(s.validate("coupon", "ABCD1234", { context: { plan: "paid" } })).toEqual({
      value: "ABCD1234",
    });
    expect(s.isValid("coupon", "x", { context: {} })).toBe(false);
    expect(s.parse("coupon", "ABCD1234", { context: {} })).toBe("ABCD1234");
    expect(withChecks.validate("signUp", {}).issues![0].message).toBe("Nodig");
    // A context passed where the options belong would turn rules off without a word.
    expect(() => s.validate("coupon", "x", { plan: "paid" } as never)).toThrow(
      'validate takes its options as { context, signal }, and "plan" is not one of them.',
    );
    expect(() => s.isValid("coupon", "x", { country: "nl" } as never)).toThrow(TypeError);
    expect(() => s.parse("coupon", "x", { country: "nl" } as never)).toThrow(TypeError);
    expect(() => s.validate("coupon", "x", null as never)).toThrow(
      "validate takes its options as { context, signal }, not null.",
    );
    const aborted = new AbortController();
    aborted.abort();
    expect(s.validate("coupon", "ABCD1234", { signal: aborted.signal })).toEqual({
      value: "ABCD1234",
    });
  });
});

describe("an open object that allows any value", () => {
  const open = {
    hash: "o1",
    type: "object",
    properties: {
      name: { type: "string" },
      extra: { type: "object", additionalProperties: true },
      payment: {
        type: "object",
        oneOf: [
          {
            type: "object",
            properties: { method: { const: "card" }, token: { type: "string" } },
          },
          {
            type: "object",
            properties: { method: { const: "bank" }, iban: { type: "string" } },
          },
        ],
      },
    },
  } as unknown as DatafileSchema;

  test("its keys are fields of any value, read from form data as text", () => {
    const { s } = setup(undefined, datafile({ open }));
    const handle = s.get("open");

    const field = handle.field("extra.colour");
    expect(field.validate("red")).toEqual({ value: "red" });
    expect(field.validate({ any: [1] })).toEqual({ value: { any: [1] } });
    expect(field.constraints).toEqual({});
    expect(handle.field("extra.*").validate(5)).toEqual({ value: 5 });
    expect(handle.fromFormData("name=Ada&extra.colour=red&extra.size=5&extra.a.b=1")).toEqual({
      name: "Ada",
      extra: { colour: "red", size: "5" },
    });
    // Before a variant is chosen any key is allowed, but no name the variants lack is read.
    expect(handle.fromFormData("payment.other=x&payment.iban=NL1")).toEqual({
      payment: { iban: "NL1" },
    });
    expect(handle.field("payment.other").validate("x").issues![0].code).toBe("schemaNotFound");
  });
});

describe("keys a path would read otherwise", () => {
  const club = {
    hash: "k1",
    type: "object",
    properties: {
      labels: {
        type: "object",
        additionalProperties: { type: "boolean" },
        required: ["member.joined", "2024"],
      },
      odd: {
        type: "object",
        properties: {
          "a.b": { type: "string", minLength: 2 },
          "x]y": { type: "string" },
          '"q"': { type: "string" },
          "*": { type: "string" },
          "": { type: "string" },
          note: { type: "string" },
        },
        required: ["a.b", "*"],
        dependentRequired: { "a.b": ["note"] },
      },
    },
    required: ["labels"],
  } as unknown as DatafileSchema;

  test("are quoted wherever a path is written, so every path reads back as the same field", async () => {
    const { s } = setup(undefined, datafile({ club }));
    const handle = s.get("club");

    const joined = handle.field('labels["member.joined"]');
    expect(joined.path).toBe('labels["member.joined"]');
    expect(handle.field(joined.path)).toBe(joined);
    expect(handle.field(joined.path).validate(true)).toEqual({ value: true });
    expect(handle.field('labels["2024"]').path).toBe('labels["2024"]');
    expect(handle.field('odd["x]y"]').path).toBe('odd["x]y"]');
    // Quotes read as themselves after a dot, so only brackets quote a key.
    expect(handle.field("odd['\"q\"']").path).toBe('odd."q"');
    expect(handle.field('odd["\\"q\\""]').name).toBe('"q"');
    expect(handle.field('odd."q"').name).toBe('"q"');
    expect(handle.field('odd["*"]').path).toBe('odd["*"]');
    expect(handle.field('odd[""]').path).toBe('odd[""]');
    expect(handle.field("odd").fields.find((field) => field.name === "a.b")!.path).toBe(
      'odd["a.b"]',
    );
    expect(handle.field("labels.*").path).toBe("labels.*");
    expect(handle.field("labels.plain").path).toBe("labels.plain");
    const missing = handle.field('odd["nope.x"]').validate("x").issues![0];
    expect(missing.params.field).toBe('odd["nope.x"]');

    const issues = handle.validate({ labels: {}, odd: { "a.b": "x" } }).issues!;
    const flat = flattenIssues(issues).fieldErrors;
    expect(Object.keys(flat).sort()).toEqual(
      ['labels["2024"]', 'labels["member.joined"]', 'odd["*"]', 'odd["a.b"]', "odd.note"].sort(),
    );
    for (const key of Object.keys(flat)) expect(handle.field(key).path).toBe(key);
    expect(issues.find((issue) => issue.code === "minLength")!.message).toBe(
      'Value at "odd[\\"a.b\\"]" must be at least 2 characters long (got 1).',
    );

    // A form's messages take the quoted path.
    const worded = s.get("club", {
      messages: { 'labels["member.joined"]': { required: "Say when they joined" } },
    });
    expect(
      worded.validate({ labels: { 2024: true } }).issues!.map((issue) => issue.message),
    ).toContain("Say when they joined");

    // What a form posts under a quoted name, and what formAction answers, name the same field.
    const action = formAction(handle, () => ({}));
    const state = await action(initialFormState, new URLSearchParams('labels["2024"]=on'));
    expect(Object.keys(state.errors.fieldErrors)).toEqual(['labels["member.joined"]']);
    expect(state.values).toEqual({ labels: { 2024: true } });

    expect(handle.reads).toContain('odd["a.b"]');
    // What it brings, and the object's own fields, since it decides whether the object holds a value.
    const dependents = handle.dependents('odd["a.b"]');
    expect(dependents).toEqual(expect.arrayContaining(["odd.note", 'odd["x]y"]', 'odd[""]']));
    for (const dependent of dependents) expect(handle.field(dependent).path).toBe(dependent);
    expect(handle.withInput({ labels: {}, odd: { note: "x" } }).progress.required).toEqual([
      'labels["member.joined"]',
      'labels["2024"]',
      'odd["a.b"]',
      'odd["*"]',
    ]);
    expect(Object.keys(handle.field("odd").constraints as object)).toContain('["a.b"]');
  });
});

describe("checks in a variant the context does not offer", () => {
  const order = {
    hash: "v1",
    type: "object",
    properties: {
      payment: {
        type: "object",
        oneOf: [
          {
            type: "object",
            properties: { method: { const: "card" }, token: { type: "string" } },
            required: ["method"],
          },
          {
            type: "object",
            properties: { method: { const: "paypal" } },
            required: ["method"],
          },
        ],
      },
    },
    mutations: [
      {
        key: "invoice",
        conditions: [{ attribute: "accountType", operator: "equals", value: "business" }],
        operations: [
          {
            op: "append",
            path: ["properties", "payment", "oneOf"],
            value: {
              type: "object",
              properties: {
                method: { const: "invoice" },
                vatNumber: { type: "string" },
                company: { type: "string" },
              },
              required: ["method", "vatNumber"],
            },
          },
        ],
      },
    ],
  } as unknown as DatafileSchema;

  test("do not run, as they do not run behind a rule issue", async () => {
    const { s } = setup(undefined, datafile({ order }));
    const calls: string[] = [];
    const handle = s.get("order", {
      refine: [
        {
          key: "vatValid",
          path: "payment.vatNumber",
          check: async (vat) => {
            calls.push(`vat ${vat}`);
            return false;
          },
          message: "This VAT number is not registered",
        },
      ],
      optionSources: [
        {
          key: "companies",
          path: "payment.company",
          lookup: async (company) => {
            calls.push(`company ${company}`);
            return undefined;
          },
        },
      ],
    });
    const invoice = { payment: { method: "invoice", vatNumber: "NL1", company: "Acme" } };

    const guest = await handle.validate(invoice);
    expect(guest.issues!.map(({ code, path }) => [code, path.join(".")])).toEqual([
      ["enum", "payment.method"],
    ]);
    expect(calls).toEqual([]);

    const business = await handle.validate(invoice, { context: { accountType: "business" } });
    expect(business.issues!.map(({ code, path }) => [code, path.join(".")])).toEqual([
      ["enum", "payment.company"],
      ["refine", "payment.vatNumber"],
    ]);
    expect(calls.sort()).toEqual(["company Acme", "vat NL1"]);
  });
});

describe("an error while a check's issue is worded", () => {
  const broken = () => {
    throw new Error("wording broke");
  };
  const setups: [string, Parameters<typeof createSchemas>[1], object][] = [
    ["the application's translate", { translate: broken }, {}],
    ["the application's message", { messages: { refine: broken } }, {}],
    ["a form's message", undefined, { messages: { displayName: { refine: broken } } }],
  ];

  test.each(setups)(
    "reaches the caller, as a rule's issue does, from %s",
    async (_name, options, form) => {
      const diagnostics: string[] = [];
      const f = createFeaturevisor({
        datafile: datafile(),
        logLevel: "error",
        onDiagnostic: ({ code }) => diagnostics.push(code),
      });
      const s = createSchemas(f, options);
      const given = (check: () => unknown) =>
        s.get("signUp", {
          ...form,
          refine: [{ key: "free", path: "displayName", check }],
        } as never);

      expect(() => given(() => false).validate(valid)).toThrow("wording broke");
      expect(() => given(() => ({ params: { name: "Ada" } })).validate(valid)).toThrow(
        "wording broke",
      );
      await expect(given(async () => false).validate(valid)).rejects.toThrow("wording broke");
      // It is the wording that failed, never the check, so nothing says the check broke.
      expect(diagnostics).toEqual([]);
    },
  );

  test("leaves no other check's rejection unhandled", async () => {
    const { s } = setup({ translate: broken });
    const unhandled: unknown[] = [];
    const listen = (error: unknown) => unhandled.push(error);
    process.on("unhandledRejection", listen);
    const handle = s.get("signUp", {
      refine: [
        {
          key: "later",
          path: "email",
          check: () => new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 5)),
        },
        { key: "now", path: "displayName", check: () => false },
      ],
    });

    await expect((async () => handle.validate(valid))()).rejects.toThrow("wording broke");
    await new Promise((resolve) => setTimeout(resolve, 30));
    process.off("unhandledRejection", listen);
    expect(unhandled).toEqual([]);
  });
});

describe("a check's signal and params", () => {
  test("a signal already aborted calls no check that can answer later, and the validation rejects", async () => {
    const { s } = setup();
    let calls = 0;
    const later = s.get("signUp", {
      refine: [{ key: "free", path: "displayName", check: async () => (calls++, true) }],
    });
    const now = s.get("signUp", {
      refine: [{ key: "free", path: "displayName", check: () => (calls++, true) }],
    });
    const controller = new AbortController();
    controller.abort();
    const { signal } = controller;

    await expect(later.validate(valid, { signal })).rejects.toBe(signal.reason);
    expect(calls).toBe(0);
    // Checks that answer at once ask no API, so a handle of only those answers as ever.
    expect(now.validate(valid, { signal })).toEqual({ value: valid });
    expect(calls).toBe(1);
    // Rules that fail first leave no check to run, so the validation answers.
    expect(codes((await later.validate({}, { signal })).issues)).toEqual([
      ["required", "email"],
      ["required", "displayName"],
    ]);
  });

  test("params a check gives hold JSON values, and anything else fails it closed, saying why", () => {
    const errors: unknown[] = [];
    const f = createFeaturevisor({
      datafile: datafile(),
      logLevel: "error",
      onDiagnostic: (diagnostic) => {
        if (diagnostic.code === "schema_check_error") errors.push(diagnostic.originalError);
      },
    });
    const s = createSchemas(f);
    const given = (key: string, params: Record<string, unknown>) =>
      s.get("signUp", {
        refine: [
          { key, path: "displayName", check: () => ({ params }), message: "{name} is taken" },
        ],
      });

    const fine = given("fine", { name: "Ada", similar: ["Ada1", { n: 2, ok: true, none: null }] });
    expect((fine.validate(valid) as SchemaResult<unknown>).issues![0]).toMatchObject({
      code: "refine",
      message: "Ada is taken",
    });
    expect(errors).toEqual([]);
    const cases = [
      [{ when: new Date(0) }, "when"],
      [{ name: "Ada", call: () => 1 }, "call"],
      [{ nested: { at: [1, undefined] } }, "nested"],
      [{ count: NaN }, "count"],
    ] as const;
    cases.forEach(([params, name], index) => {
      const issue = (given(`wrong${index}`, params).validate(valid) as SchemaResult<unknown>)
        .issues![0];
      expect(issue.code).toBe("refineError");
      expect(String(errors[index])).toBe(
        `TypeError: Check "wrong${index}" gave params that hold more than JSON values, at ${name}.`,
      );
    });
  });
});

describe("a datafile that keeps its revision", () => {
  test("changes version, constraints and answers when a segment the rules read changes", () => {
    const order = {
      hash: "q1",
      type: "object",
      properties: { qty: { type: "integer", maximum: 10 } },
      mutations: [
        {
          key: "free",
          conditions: "free",
          operations: [{ op: "set", path: ["properties", "qty", "maximum"], value: 2 }],
        },
      ],
    };
    const first = {
      ...datafile({ order } as never),
      segments: {
        free: {
          hash: "f1",
          conditions: [{ attribute: "plan", operator: "equals", value: "free" }],
        },
      },
    } as DatafileContent;
    const f = createFeaturevisor({ datafile: first, context: { plan: "pro" }, logLevel: "fatal" });
    const s = createSchemas(f);
    const handle = s.get("order");
    const before = handle.version;
    expect(handle.constraints).toEqual({ qty: { max: 10, step: 1 } });
    expect(handle.validate({ qty: 5 })).toEqual({ value: { qty: 5 } });

    f.setDatafile({
      ...first,
      segments: {
        free: { hash: "f2", conditions: [{ attribute: "plan", operator: "equals", value: "pro" }] },
      },
    } as DatafileContent);

    expect(handle.version).not.toBe(before);
    expect(handle.constraints).toEqual({ qty: { max: 2, step: 1 } });
    expect(codes(handle.validate({ qty: 5 }).issues)).toEqual([["maximum", "qty"]]);
  });
});

describe("an open object's value issue", () => {
  test("carries the key in its params, so a message can name it", () => {
    const labels = {
      hash: "l1",
      type: "object",
      properties: {
        labels: {
          type: "object",
          additionalProperties: {
            type: "object",
            properties: { text: { type: "string", maxLength: 3 } },
            required: ["text"],
          },
          messages: { "*": { type: "Give {key} a label" } },
        },
        sizes: { type: "object", additionalProperties: { type: "integer", maximum: 9 } },
      },
    };
    const { s } = setup(undefined, datafile({ labels } as never));
    const handle = s.get("labels");

    const issues = handle.validate({
      labels: { colour: 5, size: { text: "long" } },
      sizes: { s: 10 },
    }).issues!;
    expect(issues.map(({ code, path, params }) => [code, path.join("."), params])).toEqual([
      ["type", "labels.colour", { type: "object", received: "number", key: "colour" }],
      ["maxLength", "labels.size.text", { maxLength: 3, length: 4 }],
      ["maximum", "sizes.s", { maximum: 9, value: 10, key: "s" }],
    ]);
    expect(issues[0].message).toBe("Give colour a label");
    expect(handle.field("sizes.m").validate(12).issues![0].params).toEqual({
      maximum: 9,
      value: 12,
      key: "m",
    });
  });
});

describe("the mutation a discriminator's issue names", () => {
  const variant = (kind: string, extra: object = {}) => ({
    type: "object",
    properties: { kind: { type: "string", const: kind }, ...extra },
    required: ["kind"],
  });
  const attribution = (mutations: object[]) =>
    ({
      hash: JSON.stringify(mutations),
      type: "object",
      properties: { kind: { type: "string" } },
      oneOf: [
        variant("a", { months: { type: "integer", maximum: 6 } }),
        variant("b"),
        variant("e"),
      ],
      required: ["kind"],
      mutations,
    }) as never;
  const named = (mutations: object[], value: object = {}) => {
    const { s } = setup(undefined, datafile({ attribution: attribution(mutations) }));
    return s
      .validate("attribution", value)
      .issues!.map(({ code, path, mutation }) => [code, path.join("."), mutation]);
  };
  const always = (op: string, path: unknown[], value?: unknown) => ({
    key: "changed",
    conditions: "*",
    operations: [{ op, path, ...(value === undefined ? {} : { value }) }],
  });

  test("is only one that changed which variants there are", () => {
    // Changing what is inside a branch changes nothing a missing discriminator is about.
    expect(named([always("set", ["oneOf", 0, "properties", "months", "maximum"], 2)])).toEqual([
      ["required", "kind", undefined],
    ]);
    expect(named([always("set", ["oneOf", 1, "properties", "note"], { type: "string" })])).toEqual([
      ["required", "kind", undefined],
    ]);
    // Adding, removing or replacing a branch changes which variants there are.
    expect(named([always("append", ["oneOf"], variant("c"))])).toEqual([
      ["required", "kind", "changed"],
    ]);
    expect(named([always("remove", ["oneOf", 1])])).toEqual([["required", "kind", "changed"]]);
    expect(named([always("set", ["oneOf", 1], variant("d"))])).toEqual([
      ["required", "kind", "changed"],
    ]);
    // A rule inside a branch the value chose still names what changed it.
    expect(
      named([always("set", ["oneOf", 0, "properties", "months", "maximum"], 2)], {
        kind: "a",
        months: 3,
      }),
    ).toEqual([["maximum", "months", "changed"]]);
  });
});

describe("what a form starts with from an empty optional object", () => {
  test("an optional object saved with no value once read starts as one nothing was saved for", () => {
    const partner = {
      hash: "pa1",
      type: "object",
      properties: {
        name: { type: "string", blank: "absent" },
        relationship: {
          type: "string",
          enum: ["spouse", "partner"],
          annotations: { default: "spouse" },
        },
        consent: { type: "boolean" },
        note: { type: "string", excluded: true },
      },
      required: ["name", "relationship"],
    };
    const person = {
      hash: "pe1",
      type: "object",
      properties: {
        name: { type: "string" },
        co: partner,
        ref: { schema: "partner" },
        maybe: { oneOf: [{ schema: "partner" }, { const: null }] },
        rows: { type: "array", items: { type: "object", properties: { extra: partner } } },
      },
    };
    const { s } = setup(undefined, datafile({ person, partner } as never));
    const handle = s.get("person");

    for (const empty of [{}, { name: "" }, { name: "  ", consent: undefined }]) {
      const saved = { name: "A", co: empty, ref: empty, maybe: empty, rows: [{ extra: empty }] };
      const start = handle.startingValues(saved);
      expect(start).toEqual({ name: "A", rows: [{}] });
      expect(handle.validate(start)).toEqual({ value: start });
    }
    // One that holds a value starts from it, with the defaults it lacks.
    expect(handle.startingValues({ co: { name: "B" } })).toEqual({
      co: { name: "B", relationship: "spouse" },
    });
    // An excluded field starts with its value, for when it applies, so one that holds only
    // excluded values keeps them.
    expect(handle.startingValues({ co: { note: "kept" }, ref: { name: "", note: "x" } })).toEqual({
      co: { note: "kept", relationship: "spouse" },
      ref: { name: "", note: "x", relationship: "spouse" },
    });
  });
});

describe("readOnly on an object", () => {
  test("makes its fields read only, as excluded reaches them", () => {
    const account = {
      hash: "ac1",
      type: "object",
      properties: { iban: { type: "string" }, holder: { type: "string" } },
    };
    const hire = {
      hash: "h1",
      type: "object",
      properties: {
        name: { type: "string" },
        bank: { schema: "account" },
        locked: {
          type: "object",
          properties: { since: { type: "string" }, deep: { schema: "account" } },
          annotations: { readOnly: true },
        },
      },
      mutations: [
        {
          key: "managerReview",
          conditions: [{ attribute: "role", operator: "equals", value: "manager" }],
          operations: [
            { op: "set", path: ["properties", "bank", "annotations"], value: { readOnly: true } },
          ],
        },
      ],
    };
    const { s } = setup(undefined, datafile({ hire, account } as never));
    const handle = s.get("hire");

    expect(handle.field("locked.since").annotations.readOnly).toBe(true);
    expect(handle.field("locked.deep.iban").annotations.readOnly).toBe(true);
    expect(handle.field("locked").fields.map((field) => field.annotations.readOnly)).toEqual([
      true,
      true,
    ]);
    expect(handle.field("bank.iban").annotations.readOnly).toBeUndefined();
    expect(handle.field("name").annotations.readOnly).toBeUndefined();

    const manager = handle.withInput({}, { context: { role: "manager" } });
    expect(manager.field("bank").annotations.readOnly).toBe(true);
    expect(manager.field("bank.iban").annotations.readOnly).toBe(true);
    expect(manager.field("bank").fields.map((field) => field.annotations.readOnly)).toEqual([
      true,
      true,
    ]);
    expect(handle.withInput({}).field("bank.iban").annotations.readOnly).toBeUndefined();
  });
});

describe("a change to a group or a list, and a handle's checks", () => {
  const contacts = {
    hash: "con1",
    type: "object",
    properties: {
      contact: { type: "string" },
      summary: { type: "string" },
      notifications: {
        type: "object",
        properties: { sms: { type: "boolean" }, phone: { type: "string" } },
        mutations: [
          {
            key: "smsOn",
            conditions: [{ input: "sms", operator: "equals", value: true }],
            operations: [{ op: "appendUnique", path: ["required"], value: "phone" }],
          },
        ],
      },
      invites: {
        type: "array",
        items: {
          type: "object",
          properties: { name: { type: "string" }, email: { type: "string" } },
          mutations: [
            {
              key: "named",
              conditions: [{ input: "name", operator: "exists" }],
              operations: [{ op: "appendUnique", path: ["required"], value: "email" }],
            },
          ],
        },
      },
      emergencyContacts: {
        type: "array",
        items: { type: "object", properties: { primary: { type: "boolean" } } },
      },
    },
    mutations: [
      {
        key: "smsContact",
        conditions: [{ input: "notifications.sms", operator: "equals", value: true }],
        operations: [{ op: "appendUnique", path: ["required"], value: "contact" }],
      },
    ],
  };
  const { s } = setup(undefined, datafile({ contacts } as never));
  const handle = s.get("contacts", {
    refine: [
      {
        key: "uniqueEmail",
        path: "invites[].email",
        reads: ["invites[].email"],
        check: () => true,
      },
      { key: "summaryFits", path: "summary", reads: ["invites[].email"], check: () => true },
      {
        key: "onePrimary",
        path: "emergencyContacts",
        reads: ["emergencyContacts[].primary"],
        check: (rows: Array<{ primary?: boolean }>) =>
          rows.filter((row) => row.primary).length === 1,
      },
      {
        key: "rowFits",
        path: "emergencyContacts[]",
        reads: ["emergencyContacts[].primary"],
        check: (row: { primary?: boolean }) => row.primary !== undefined,
      },
      { key: "needsContact", path: "emergencyContacts", reads: ["contact"], check: () => false },
    ],
  });

  test("dependents of a group or a list are what reads a field inside it", () => {
    // What reads a field inside the group, bar the fields inside the group itself. The check on
    // the emergency contacts reads `contact`, so it waits while that one is required and missing.
    expect(handle.dependents("notifications.sms")).toEqual([
      "contact",
      "notifications.phone",
      "emergencyContacts",
    ]);
    expect(handle.dependents("notifications")).toEqual(["contact", "emergencyContacts"]);
    expect(handle.dependents("notifications.phone")).toEqual(["notifications.sms"]);
    // The unique email check names every row, so it stays for a row, and goes for the list.
    expect(handle.dependents("invites")).toEqual(["summary"]);
    expect(handle.dependents("invites.0")).toEqual(["invites[].email", "summary"]);
    // A name makes its row's email required, which the checks that read every email wait for.
    expect(handle.dependents("invites.1.name")).toEqual([
      "invites.1.email",
      "invites[].email",
      "summary",
    ]);
    expect(handle.dependents("invites.1.email")).toEqual(["invites[].email", "summary"]);
    expect(handle.dependents("nothing.here")).toEqual([]);
    // One frozen list while it says the same.
    expect(handle.dependents("invites.1")).toBe(handle.dependents("invites.0"));
    expect(handle.dependents("invites")).toBe(handle.dependents("invites"));
  });

  test("a check that reads one key or one row follows that one, and one that reads all follows each", () => {
    const text = { type: "string" };
    const { s } = setup(
      undefined,
      datafile({
        page: {
          hash: "p1",
          type: "object",
          properties: {
            total: text,
            note: text,
            titles: { type: "object", properties: { en: text }, additionalProperties: text },
            rows: { type: "array", items: { type: "object", properties: { text } } },
          },
        },
      } as never),
    );
    const check = () => true;
    const page = s.get("page", {
      refine: [
        { key: "one", path: "total", reads: ["titles.nl", "rows.1.text"], check },
        { key: "each", path: "note", reads: ["titles.*"], check },
        { key: "alike", path: "titles.*", reads: ["titles.*"], check },
      ],
    });
    const of = (path: string) =>
      page.dependents(path).filter((dependent) => dependent !== "titles.en");
    expect(of("titles.nl")).toEqual(["total", "note", "titles.*"]);
    expect(of("titles.en")).toEqual(["note", "titles.*"]);
    expect(of('titles["*"]')).toEqual(["note", "titles.*"]);
    expect(of("titles")).toEqual(["total", "note"]);
    expect(of("rows.1.text")).toEqual(["total"]);
    expect(of("rows.0.text")).toEqual([]);
    expect(of("rows")).toEqual(["total"]);
  });

  test("a check waits for its own field and those it reads, so it follows what changes their rules", () => {
    const text = { type: "string" };
    const whenBusiness = (...operations: unknown[]) => ({
      key: "business",
      conditions: [{ input: "kind", operator: "equals", value: "business" }],
      operations,
    });
    const { s } = setup(
      undefined,
      datafile({
        order: {
          hash: "o1",
          type: "object",
          required: [],
          properties: {
            kind: text,
            billing: { type: "object", properties: { zip: text } },
            shipping: { type: "object", properties: { zip: text } },
            total: text,
            note: text,
            gift: text,
          },
          mutations: [
            whenBusiness(
              { op: "append", path: ["required"], value: "billing" },
              {
                op: "set",
                path: ["properties", "shipping"],
                value: { type: "object", properties: { zip: { ...text, maxLength: 4 } } },
              },
            ),
          ],
          issues: [
            {
              key: "told",
              conditions: [{ input: "shipping.zip", operator: "equals", value: "x" }],
              path: "gift",
              message: "No",
            },
          ],
        },
      } as never),
    );
    const check = () => true;
    const order = s.get("order", {
      refine: [
        // A missing group is no reason to wait for what reads a field inside it, where a group
        // whose rules change has rules of that field change too.
        { key: "billed", path: "total", reads: ["billing.zip"], check },
        { key: "shipped", path: "note", reads: ["shipping.zip"], check },
      ],
    });
    expect(order.dependents("kind")).toEqual(["billing", "shipping", "gift", "note"]);
  });

  test("a mutation that requires a key of an optional group makes the other keys matter to it", () => {
    const { s } = setup(
      undefined,
      datafile({
        page: {
          hash: "p2",
          type: "object",
          properties: {
            kind: { type: "string" },
            titles: {
              type: "object",
              required: [],
              additionalProperties: { type: "string", blank: "absent" },
            },
          },
          mutations: [
            {
              key: "local",
              conditions: [{ input: "kind", operator: "equals", value: "local" }],
              operations: [
                { op: "append", path: ["properties", "titles", "required"], value: "nl" },
              ],
            },
          ],
        },
      } as never),
    );
    const page = s.get("page");
    const codes = (titles: object) =>
      (page.validate({ kind: "local", titles }).issues || []).map(({ path }) => path.join("."));
    // Without a title there are no titles, so none is asked for.
    expect(codes({ fr: "Bonjour" })).toEqual(["titles.nl"]);
    expect(codes({ fr: "" })).toEqual([]);
    expect(page.dependents("titles.fr")).toEqual(["titles.nl"]);
  });

  test("a field's handle runs a check that reads only inside the field", () => {
    const rows = [{ primary: true }, { primary: true }];
    expect(
      handle
        .field("emergencyContacts")
        .validate(rows)
        .issues?.map((issue) => issue.code),
    ).toEqual(["refine"]);
    expect(handle.field("emergencyContacts").validate([{ primary: true }]).issues).toBeUndefined();
    // A row's handle does not hold the other rows that `[]` names, so it runs none of them.
    const one = [{ primary: true }, {}];
    const issues = handle.field("emergencyContacts").validate(one).issues!;
    expect(issues.map((issue) => issue.path)).toEqual([[1]]);
    // A row's handle does not hold the other rows that a read of `[]` names, so it runs none of them.
    expect(handle.field("emergencyContacts.1").validate({}).issues).toBeUndefined();
  });
});

describe("a path as it is written", () => {
  const table = {
    hash: "t1",
    type: "object",
    properties: {
      grid: { type: "array", items: { type: "array", items: { type: "string" } } },
      labels: { type: "object", additionalProperties: { type: "string" } },
    },
  } as DatafileSchema;
  const rows = {
    hash: "r1",
    type: "array",
    items: { type: "object", properties: { name: { type: "string" } } },
  } as DatafileSchema;
  const handles = () => setup({}, datafile({ table, rows })).s;

  test.each([
    ["grid[1][1]", "grid.1.1"],
    ["grid[0][1]", "grid.0.1"],
    ['labels["a.b"]', 'labels["a.b"]'],
    ["labels['a]b']", 'labels["a]b"]'],
    ["labels['it\\'s']", "labels.it's"],
    ["labels['a\\nb']", "labels.anb"],
    ["labels[ab", "labels.ab"],
    ["grid[10", "grid.10"],
  ])("`%s` names the field `%s`", (written, path) => {
    expect(handles().get("table").field(written).path).toBe(path);
  });

  test("a list's own rows are written by their index alone", () => {
    const handle = handles().get("rows");
    expect(handle.field("[0]").path).toBe("0");
    expect(handle.field("[0].name").path).toBe("0.name");
    expect(handle.field("[]").path).toBe("[]");
  });
});

describe("a field named like something every object inherits", () => {
  test("is left out of what is read, as any field is", () => {
    const form = {
      hash: "f1",
      type: "object",
      properties: {
        constructor: { type: "string", blank: "absent" },
        toString: { type: "string", excluded: true },
      },
    } as unknown as DatafileSchema;
    const { s } = setup({}, datafile({ form }));

    expect(s.validate("form", { constructor: " ", toString: "x" })).toEqual({ value: {} });
  });
});

describe("names in the order of their code points", () => {
  const ordered = (keys: string[], annotations?: object) => {
    const properties = Object.fromEntries(keys.map((key) => [key, { type: "string" }]));
    const form = { hash: "o1", type: "object", properties, annotations } as DatafileSchema;
    return setup({}, datafile({ form }))
      .s.get("form")
      .fields.map((field) => field.name);
  };

  test("a name comes before the longer names that start with it", () => {
    expect(ordered(["ab", "a", "abc"])).toEqual(["a", "ab", "abc"]);
    expect(ordered(["abc", "ab", "a"])).toEqual(["a", "ab", "abc"]);
  });

  test("a character beyond the first plane is one character, after every one within it", () => {
    expect(ordered(["\u{1F600}b", "\u{1F600}a", "\uFF5E"])).toEqual([
      "\uFF5E",
      "\u{1F600}a",
      "\u{1F600}b",
    ]);
    expect(ordered(["\u{1F600}a", "\u{1F600}b"])).toEqual(["\u{1F600}a", "\u{1F600}b"]);
  });

  test("an object that can be null keeps the order its branch gives", () => {
    const address = {
      type: "object",
      properties: { a: { type: "string" }, b: { type: "string" } },
      annotations: { order: ["b", "a"] },
    };
    const form = {
      hash: "o1",
      type: "object",
      properties: { address: { oneOf: [address, { const: null }] } },
    } as DatafileSchema;
    const { s } = setup({}, datafile({ form }));

    expect(
      s
        .get("form")
        .field("address")
        .fields.map((field) => field.name),
    ).toEqual(["b", "a"]);
  });
});

describe("ordering issues at and below one field", () => {
  const form = {
    hash: "f1",
    type: "object",
    properties: {
      tags: { type: "array", items: { type: "string" } },
      email: { type: "string" },
    },
  } as DatafileSchema;
  const ordered = (paths: PathKey[][]) =>
    orderIssues(
      paths.map((path, index) => ({ path, index })),
      setup({}, datafile({ form })).s.get("form"),
    ).map(({ index }) => index);

  test("a field's issues come before those inside it, and otherwise as they came", () => {
    expect(ordered([["tags", 0], ["tags"], ["email"], ["email"], []])).toEqual([4, 2, 3, 1, 0]);
  });

  test("keys under one the schema does not describe stay as they came", () => {
    expect(
      ordered([
        ["extra", "zip"],
        ["extra", "email"],
      ]),
    ).toEqual([0, 1]);
  });
});

describe("a check and the fields it reads", () => {
  const order = {
    hash: "o1",
    type: "object",
    properties: {
      total: { type: "integer" },
      note: { type: "string", maxLength: 1 },
      address: {
        type: "object",
        properties: { city: { type: "string" }, zip: { type: "string" } },
      },
      lines: {
        type: "array",
        maxItems: 2,
        items: {
          type: "object",
          properties: { qty: { type: "integer" }, sku: { type: "string" } },
        },
      },
      labels: { type: "object", additionalProperties: { type: "string" } },
    },
  } as DatafileSchema;
  const runs = (read: string, value: object) => {
    let asked = 0;
    const check = () => {
      asked++;
      return true;
    };
    setup({}, datafile({ order }))
      .s.get("order", { refine: [{ key: "sum", path: "total", reads: [read], check }] })
      .validate({ total: 1, ...value });
    return asked === 1;
  };

  test.each([
    ["address", { address: { city: 1 } }],
    ["address.zip", { address: { zip: 1 } }],
    ["lines.1.qty", { lines: [{}, { qty: "x" }] }],
    ["lines[].qty", { lines: [{}, { qty: "x" }] }],
    ["lines[]", { lines: [{ qty: "x" }] }],
    ["labels.*", { labels: { a: 1 } }],
    ["labels.a", { labels: { a: 1 } }],
  ])("it waits while `%s` has an issue", (read, value) => {
    expect(runs(read, value)).toBe(false);
  });

  test.each([
    ["address.zip", { note: "long" }],
    ["address.zip", { address: { city: 1 } }],
    ["lines.1.qty", { lines: [{ qty: "x" }, {}] }],
    ["lines[].qty", { lines: [{ sku: 1 }] }],
    ["lines[].qty", { lines: [{}, {}, {}] }],
    ["address.zip", { labels: { zip: 1 } }],
    ["lines[]", { lines: [{}, {}, {}] }],
    ["labels.a", { labels: { b: 1 } }],
  ])("it runs while the issue is beside or above `%s`", (read, value) => {
    expect(runs(read, value)).toBe(true);
  });
});

describe("messages for places in lists and open objects", () => {
  const form = {
    hash: "f1",
    type: "object",
    properties: {
      address: {
        type: "object",
        properties: { city: { type: "string" }, zip: { type: "string" } },
        required: ["city", "zip"],
      },
      lines: {
        type: "array",
        items: { type: "object", properties: { qty: { type: "integer", minimum: 1 } } },
      },
      labels: { type: "object", additionalProperties: { type: "integer" } },
      tags: { type: "array", items: { type: "string" } },
    },
    required: ["address"],
  } as DatafileSchema;
  const value = {
    address: {},
    lines: [{ qty: 0 }],
    labels: { a: "x" },
    tags: [1],
  };

  test.each([
    ["lines.0.qty", "labels.*", "tags.0"],
    ["lines[].qty", "labels.*", "tags[]"],
  ])("a form names them by path, such as `%s`, `%s` and `%s`", (line, label, tag) => {
    const { s } = setup({}, datafile({ form }));
    const messages: FieldMessages = {
      "address.city": { required: "Which city?" },
      "address.zip": { required: "Which postcode?" },
      [line]: { minimum: "Order one" },
      [label]: { type: "Numbers only" },
      [tag]: { type: "Words only" },
    };

    expect(
      s
        .get("form", { messages })
        .validate(value)
        .issues!.map((issue) => issue.message),
    ).toEqual(["Which city?", "Which postcode?", "Order one", "Numbers only", "Words only"]);
  });

  test("a function that answers no text leaves the wording to the next in line", () => {
    const { s } = setup(
      { messages: { required: () => undefined as never, type: () => 5 as never } },
      datafile({ form }),
    );
    const handle = s.get("form", {
      messages: { "address.city": { required: () => null as never } },
    });

    expect(handle.validate({ address: { zip: 1 } }).issues!.map((issue) => issue.message)).toEqual([
      'Value at "address.city" is required.',
      'Value at "address.zip" must be a string (got number).',
    ]);
  });
});

describe("the default wording of an untitled field", () => {
  const form = {
    hash: "f1",
    type: "object",
    properties: {
      at: { type: "string", format: "date-time" },
      release: { type: "string", format: "semver" },
      choice: { enum: [1, 2, null] },
      none: { type: "string", enum: [] },
      name: { type: "string" },
      meta: { type: "object" },
    },
  } as DatafileSchema;

  test("names what was expected", () => {
    const { s } = setup({}, datafile({ form }));
    const handle = s.get("form", { refine: [{ key: "taken", path: "name", check: () => false }] });

    expect(
      handle
        .validate({ at: "x", release: "x", choice: 3, none: "x", name: "x", meta: { a: {} } })
        .issues!.map((issue) => issue.message),
    ).toEqual([
      'Value at "at" must be a timestamp such as 2026-01-31T09:00:00Z.',
      'Value at "release" must be a version such as 1.2.3.',
      'Value at "choice" must be one of 1, 2, null.',
      'Value at "none" is not one of its choices.',
      'Value at "meta.a" must be a string, number, boolean or null (got object).',
      'Value at "name" is not valid.',
    ]);
  });

  test("a check's params that are not text are written as JSON", () => {
    const { s } = setup({}, datafile({ form }));
    const handle = s.get("form", {
      refine: [
        {
          key: "span",
          path: "name",
          check: () => ({ params: { range: { from: 1 }, most: 3, open: false, none: null } }),
          message: "{range} {most} {open} {none}",
        },
      ],
    });

    expect(handle.validate({ name: "x" }).issues![0].message).toBe('{"from":1} 3 false null');
  });
});

describe("variants as a form and validation see them", () => {
  const card = {
    type: "object",
    properties: {
      method: { type: "string", const: "card" },
      amount: { type: "number", maximum: 5 },
      token: { type: "string" },
    },
    required: ["token"],
  };
  const bank = {
    type: "object",
    properties: { method: { type: "string", const: "bank" }, iban: { type: "string" } },
  };
  const order = (pay: object) =>
    ({ hash: "o1", type: "object", properties: { pay } }) as unknown as DatafileSchema;
  const of = (pay: object, more: Record<string, DatafileSchema> = {}) =>
    setup({}, datafile({ order: order(pay), ...more }));
  const shared = {
    type: "object",
    properties: {
      method: { type: "string", enum: ["bank", "card"] },
      amount: { type: "number" },
    },
    required: ["method"],
    additionalProperties: true,
    oneOf: [card, bank],
  };

  test("the node's own say of a field stands until a variant is chosen", () => {
    const handle = of(shared).s.get("order");

    expect(handle.field("pay.method").options).toEqual([{ value: "bank" }, { value: "card" }]);
    expect(handle.field("pay.amount").constraints).toEqual({});
    expect(handle.field("pay").field("method").constraints).toEqual({ required: true });
  });

  test("a field the node and a variant both require is reported once", () => {
    const { s } = of(shared);

    expect(codes(s.validate("order", { pay: { amount: 1 } }).issues)).toEqual([
      ["required", "pay.method"],
    ]);
  });

  test("a node that allows other keys allows them in every variant", () => {
    const { s } = of(shared);
    const value = { pay: { method: "bank", extra: 1 } };

    expect(s.validate("order", value)).toEqual({ value });
    const chosen = s.get("order").withInput(value);
    expect(chosen.field("pay.extra").validate("x")).toEqual({ value: "x" });
    expect(codes(s.get("order").field("pay.extra").validate("x").issues)).toEqual([
      ["schemaNotFound", ""],
    ]);
  });

  test("an optional object with variants that holds nothing is not there", () => {
    const { s } = of({ oneOf: [card, bank] });

    expect(s.validate("order", { pay: {} })).toEqual({ value: {} });
  });

  test("two shapes beside null are not variants", () => {
    const { s } = of({ oneOf: [card, bank, { const: null }] });

    expect(s.validate("order", { pay: null }).issues).toBeUndefined();
    expect(codes(s.validate("order", { pay: { method: "card" } }).issues)).toEqual([
      ["oneOf", "pay"],
    ]);
    expect(s.get("order").field("pay").fields).toEqual([]);
  });

  test.each([
    ["the constant null", null],
    ["a list as its constant", ["card"]],
  ])("a field holding %s tells no variants apart", (_name, constant) => {
    const other = {
      type: "object",
      properties: { method: { const: constant }, note: { type: "string" } },
    };
    const { s } = of({ oneOf: [other, bank] });

    expect(codes(s.validate("order", { pay: { note: 1 } }).issues)).toEqual([["oneOf", "pay"]]);
    expect(s.get("order").field("pay").fields).toEqual([]);
  });

  test("a path into shapes that nothing tells apart names no field", () => {
    const { s } = of({
      oneOf: [{ type: "object", properties: { a: { type: "string" } } }, { type: "string" }],
    });

    expect(codes(s.get("order").field("pay.a").validate("x").issues)).toEqual([
      ["schemaNotFound", ""],
    ]);
  });

  test("variants can be told apart by schemas that hold their constants", () => {
    const branch = (method: object, field: string) => ({
      type: "object",
      properties: { method, [field]: { type: "string" } },
      required: ["method", field],
    });
    const { s } = of(
      {
        oneOf: [
          branch({ schema: "card", messages: { enum: "Pay by card or bank." } }, "token"),
          branch({ schema: "bank" }, "iban"),
        ],
      },
      {
        card: { hash: "k1", type: "string", const: "card" },
        bank: { hash: "k2", type: "string", const: "bank", messages: { required: "Choose." } },
      } as Record<string, DatafileSchema>,
    );
    const said = (pay: object) =>
      (s.validate("order", { pay }).issues || []).map(({ path, message }) => [
        path.join("."),
        message,
      ]);

    expect(said({ method: "card", token: "t" })).toEqual([]);
    expect(said({ method: "bank", iban: "i" })).toEqual([]);
    expect(said({ method: "bank" })).toEqual([["pay.iban", 'Value at "pay.iban" is required.']]);
    expect(said({ method: "cash" })).toEqual([["pay.method", "Pay by card or bank."]]);
    expect(s.get("order").field("pay.method").options).toEqual([
      { value: "card" },
      { value: "bank" },
    ]);
  });

  test("a new datafile that changes one variant's constant is followed", () => {
    const referred = (kind: string) => ({
      type: "object",
      properties: { method: { schema: kind }, token: { type: "string" } },
    });
    const pay = { oneOf: [bank, referred("cardKind"), referred("walletKind")] };
    const kind = (hash: string, value: string) =>
      ({ hash, type: "string", const: value }) as DatafileSchema;
    const data = (cardKind: DatafileSchema) =>
      datafile({ order: order(pay), cardKind, walletKind: kind("w1", "wallet") });
    const { f, s } = setup({}, data(kind("k1", "card")));
    const handle = s.get("order");
    expect(handle.validate({ pay: { method: "card" } }).issues).toBeUndefined();

    // Merged, so the schema of the other constant stays the object it was.
    f.setDatafile({ ...data(kind("k2", "credit")), schemas: { cardKind: kind("k2", "credit") } });
    expect(handle.validate({ pay: { method: "credit" } }).issues).toBeUndefined();
    expect(handle.field("pay.method").options).toEqual([
      { value: "bank" },
      { value: "credit" },
      { value: "wallet" },
    ]);
  });

  // A variant's own mutation, over fields the node shares with every variant.
  const changed = (operations: object[]) =>
    of({
      type: "object",
      properties: {
        coupon: { type: "string" },
        note: { type: "string" },
        memo: { type: "string" },
      },
      required: ["coupon"],
      dependentRequired: { coupon: ["memo"] },
      oneOf: [
        {
          ...card,
          mutations: [
            {
              key: "gift",
              conditions: [{ input: "note", operator: "equals", value: "gift" }],
              operations,
            },
          ],
        },
        bank,
      ],
    }).s.get("order");
  const said = (handle: ReturnType<typeof changed>, value: object) =>
    (handle.validate({ pay: { method: "card", ...value } }).issues || []).map((issue) => [
      issue.code,
      issue.path.join("."),
      issue.mutation,
    ]);

  test("a variant's mutation that removes its `required` leaves what the node requires", () => {
    const handle = changed([{ op: "remove", path: ["required"] }]);

    expect(said(handle, {})).toEqual([
      ["required", "pay.coupon", undefined],
      ["required", "pay.token", undefined],
    ]);
    expect(said(handle, { note: "gift" })).toEqual([["required", "pay.coupon", undefined]]);
    expect(handle.dependents("pay.note")).toContain("pay.token");
  });

  test("a variant's mutation that sets its `required` is named by the fields it lists", () => {
    const handle = changed([{ op: "set", path: ["required"], value: ["amount"] }]);

    expect(said(handle, { note: "gift" })).toEqual([
      ["required", "pay.coupon", undefined],
      ["required", "pay.amount", "gift"],
    ]);
    expect(said(handle, {})).toEqual([
      ["required", "pay.coupon", undefined],
      ["required", "pay.token", undefined],
    ]);
    expect(handle.dependents("pay.note")).toEqual(
      expect.arrayContaining(["pay.amount", "pay.token"]),
    );
  });

  test.each([
    ["sets", [{ op: "set", path: ["properties"], value: { method: card.properties.method } }]],
    ["removes", [{ op: "remove", path: ["properties"] }]],
  ])("a variant's mutation that %s its `properties` keeps the shared fields", (_, ops) => {
    const handle = changed(ops);
    const view = handle.withInput({ pay: { method: "card", note: "gift" } });

    expect(view.field("pay").fields.map((field) => field.name)).toContain("coupon");
    expect(view.field("pay").fields.map((field) => field.name)).not.toContain("token");
  });

  test("a variant's mutation can require fields together, and close the variant", () => {
    const together = changed([
      { op: "set", path: ["dependentRequired"], value: { note: ["amount"] } },
    ]);
    expect(said(together, { coupon: "c", token: "t" })).toEqual([
      ["required", "pay.memo", undefined],
    ]);
    expect(said(together, { coupon: "c", note: "gift", token: "t" })).toEqual([
      ["required", "pay.memo", undefined],
      ["required", "pay.amount", "gift"],
    ]);

    const closed = changed([{ op: "set", path: ["additionalProperties"], value: false }]);
    expect(said(closed, { note: "gift", token: "t", other: 1 })).toEqual([
      ["required", "pay.coupon", undefined],
      ["additionalProperties", "pay.other", undefined],
    ]);
  });
});

describe("what is read before the rules see it", () => {
  const of = (form: object, options?: Parameters<typeof createSchemas>[1], context = {}) => {
    const made = setup(options, datafile({ form: { hash: "r1", ...form } as DatafileSchema }));
    made.f.setContext(context);
    return made.s;
  };
  const when = (input: string, value: string, operations: object[]) => ({
    key: `${input} ${value}`,
    conditions: [{ input, operator: "equals", value }],
    operations,
  });

  test("an optional object nobody filled in is not there beside fields that are no objects", () => {
    const s = of({
      type: "object",
      properties: {
        name: { type: "string" },
        address: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
      },
    });

    expect(s.validate("form", { name: "a", address: {} })).toEqual({ value: { name: "a" } });
  });

  test("a key added to an open object is still there when the form opens again", () => {
    const page = { type: "object", properties: { title: { type: "string", blank: "absent" } } };
    const s = of({
      type: "object",
      properties: { cover: page, pages: { type: "object", additionalProperties: page } },
    });
    const saved = { cover: { title: "" }, pages: { en: { title: "Hello" }, nl: { title: "" } } };

    expect(s.get("form").startingValues(saved)).toEqual({ pages: saved.pages });
    expect(s.get("form").startingValues({ pages: { nl: {} } })).toEqual({ pages: { nl: {} } });
  });

  test("a group nobody filled in asks for no other, and one that is asked for does", () => {
    const group = (field: string) => ({
      type: "object",
      properties: { [field]: { type: "string" } },
      required: [field],
    });
    const s = of({
      type: "object",
      properties: {
        code: { type: "string", blank: "absent" },
        billing: group("name"),
        shipping: group("street"),
        contact: group("phone"),
      },
      dependentRequired: { code: ["shipping"], billing: ["shipping"], shipping: ["contact"] },
    });
    const untouched = { billing: {}, shipping: {}, contact: {} };

    expect(s.validate("form", untouched)).toEqual({ value: {} });
    expect(s.validate("form", { ...untouched, code: " " })).toEqual({ value: {} });
    expect(codes(s.validate("form", { ...untouched, billing: { name: "Ada" } }).issues)).toEqual([
      ["required", "shipping.street"],
      ["required", "contact.phone"],
    ]);
  });

  test("a mutation is matched against the value as it is read", () => {
    const s = of({
      type: "object",
      properties: { a: { type: "string", trim: true }, b: { type: "string" } },
      mutations: [
        when("a", "x", [{ op: "set", path: ["properties", "b", "excluded"], value: true }]),
      ],
    });

    expect(s.validate("form", { a: " x ", b: "y" })).toEqual({ value: { a: "x" } });
  });

  test("a field with mutations is trimmed only where its rules say so", () => {
    const limited = {
      key: "limit",
      conditions: [{ attribute: "plan", operator: "equals", value: "free" }],
      operations: [{ op: "set", path: ["maxLength"], value: 5 }],
    };
    const s = of(
      {
        type: "object",
        properties: {
          plain: { type: "string", mutations: [limited] },
          clean: { type: "string", trim: true, mutations: [limited] },
        },
      },
      undefined,
      { plan: "free" },
    );

    expect(s.validate("form", { plain: " a ", clean: " a " })).toEqual({
      value: { plain: " a ", clean: "a" },
    });
  });

  test("a field that a mutation brings is trimmed, whichever others come with it", () => {
    const s = of({
      type: "object",
      properties: { kind: { type: "string" } },
      mutations: [
        when("kind", "named", [
          {
            op: "set",
            path: ["properties"],
            value: {
              kind: { type: "string" },
              code: { type: "string" },
              name: { oneOf: [{ type: "string", trim: true }, { const: null }] },
            },
          },
        ]),
      ],
    });

    expect(s.validate("form", { kind: "named", name: " a " })).toEqual({
      value: { kind: "named", name: "a" },
    });
  });

  test("a list that nothing changes is the list that was given", () => {
    const s = of({
      type: "object",
      properties: {
        tags: { type: "array", items: { type: "string", trim: true } },
        note: { type: "string", trim: true },
      },
    });
    const value = { tags: ["a"], note: " b " };

    const result = s.validate("form", value) as { value: typeof value };
    expect(result.value.tags).toBe(value.tags);
  });

  const company = {
    type: "object",
    properties: { kind: { type: "string" }, vat: { type: "string" } },
    mutations: [
      when("kind", "personal", [
        { op: "set", path: ["properties", "vat", "excluded"], value: true },
      ]),
    ],
  };
  const missing = (path: string) => ({
    key: path,
    conditions: [{ input: path, operator: "notExists" }],
    path,
    message: "Missing",
  });

  test("an `issues` entry says nothing about a field that is excluded, however deep", () => {
    const form = {
      type: "object",
      properties: { company, firm: { schema: "company" }, kind: { type: "string" } },
      issues: [missing("company.vat"), missing("firm.vat")],
    };
    const made = setup(
      {},
      datafile({
        form: { hash: "r1", ...form } as unknown as DatafileSchema,
        company: { hash: "c1", ...company } as unknown as DatafileSchema,
      }),
    );
    const paths = (kind: string) =>
      codes(made.s.validate("form", { company: { kind }, firm: { kind } }).issues);

    expect(paths("personal")).toEqual([]);
    expect(paths("business")).toEqual([
      ["refine", "company.vat"],
      ["refine", "firm.vat"],
    ]);
  });

  test("an `issues` entry reports on the chosen variant's fields, and on an open object's keys", () => {
    const variant = (method: string, field: string) => ({
      type: "object",
      properties: { method: { type: "string", const: method }, [field]: { type: "string" } },
    });
    const s = of({
      type: "object",
      properties: {
        pay: { type: "object", oneOf: [variant("card", "token"), variant("bank", "iban")] },
        labels: { type: "object", additionalProperties: { type: "string" } },
      },
      issues: [missing("pay.token"), missing("pay.iban"), missing("labels.team")],
    });

    expect(codes(s.validate("form", { pay: { method: "card" }, labels: {} }).issues)).toEqual([
      ["refine", "pay.token"],
      ["refine", "labels.team"],
    ]);
  });
});

describe("the constraints and choices rules imply", () => {
  const of = (node: object, more: Record<string, object> = {}) =>
    setup(
      {},
      datafile({
        ...(more as Record<string, DatafileSchema>),
        form: {
          hash: "c1",
          type: "object",
          properties: { p: node },
          required: ["p"],
        } as unknown as DatafileSchema,
      }),
    )
      .s.get("form")
      .field("p");

  test.each([
    ["a box that must be ticked", { type: "boolean", const: true }, "boolean", { required: true }],
    ["a box that must stay empty", { const: false }, "boolean", {}],
    ["a box that must stay empty, listed", { enum: [false] }, "boolean", {}],
    ["a box that may be null", { enum: [true, null] }, "boolean", {}],
    ["a yes or no question", { enum: [true, false] }, "select", { required: true }],
    ["a choice of a yes and a word", { enum: [true, "later"] }, "select", { required: true }],
    ["a choice listing null", { type: "string", enum: ["a", null] }, "select", {}],
  ])("%s", (_name, node, renderAs, constraints) => {
    const field = of(node);

    expect(field.renderAs).toBe(renderAs);
    expect(field.constraints).toStrictEqual(constraints);
  });

  test.each([
    [{ type: "number", minimum: 1 }, { min: 1 }],
    [{ type: "number", maximum: 1 }, { max: 1 }],
    [{ type: "number", exclusiveMinimum: 1 }, { min: 1 }],
    [{ type: "integer" }, { step: 1 }],
    [
      { type: "integer", maximum: 10, exclusiveMaximum: 8 },
      { max: 7, step: 1 },
    ],
    [
      { type: "integer", multipleOf: 5, exclusiveMinimum: -3 },
      { min: 0, step: 5 },
    ],
    [{ type: "string", maxLength: 3 }, { maxLength: 3 }],
    [{ type: "string", minLength: 3 }, { minLength: 3 }],
    [{ type: "array", items: { type: "string" } }, { multiple: true }],
  ])("%j carries only the attributes it has", (node, attributes) => {
    // A required list with nothing chosen reads as `[]`, so only the others must be filled in.
    const required = node.type === "array" ? {} : { required: true };

    expect(of(node).constraints).toStrictEqual({ ...required, ...attributes });
  });

  test("an empty text is null for a choice that lists null", () => {
    const form = of({ enum: [1, null] });
    expect(form.validate(null).issues).toBeUndefined();
    const { s } = setup(
      {},
      datafile({
        form: {
          hash: "c1",
          type: "object",
          properties: { p: { enum: [1, null] } },
        } as unknown as DatafileSchema,
      }),
    );

    expect(s.get("form").fromFormData("p=")).toEqual({ p: null });
  });

  test("a constant beside other shapes is not the null of a nullable field", () => {
    const field = of({ oneOf: [{ const: "none" }, { type: "integer", minimum: 5 }] });

    expect(field.constraints).toEqual({ required: true });
    expect(field.renderAs).toBeUndefined();
  });

  test("an object need not say its type", () => {
    const field = of({ properties: { a: { type: "string" } } });

    expect(field.renderAs).toBe("object");
    expect(field.fields.map((each) => each.name)).toEqual(["a"]);
  });

  test("a list of lists of itself has no choices", () => {
    const { s } = setup(
      {},
      datafile({
        nest: { hash: "n1", type: "array", items: { schema: "nest" } } as DatafileSchema,
      }),
    );

    expect(s.get("nest").options).toEqual([]);
  });

  test("a list's constant item is a choice without the item's annotations", () => {
    const item = { const: "beta", annotations: { title: "Beta" } };

    expect(of({ type: "array", items: item }).options).toEqual([{ value: "beta" }]);
  });
});
