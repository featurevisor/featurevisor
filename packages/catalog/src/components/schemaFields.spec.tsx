import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

import { generateSchemaExample } from "./insights";
import { SchemaChoices, SchemaFields, SchemaOverview, SchemaValue } from "./schemaFields";
import { AllowedValues, getTypeName } from "./schemaRules";
import { getStructure, SchemaTable } from "./variables";
import { getEntityRoute } from "../entityTypes";

function render(element: React.ReactElement) {
  return renderToStaticMarkup(<MemoryRouter>{element}</MemoryRouter>);
}

/** The text of an element, with tags and runs of space collapsed, as a person reads it. */
function text(html: string) {
  return (
    html
      // Where a long name may break is no space
      .replace(/<wbr\s*\/?>/g, "")
      .replace(/<[^>]+>/g, " ")
      .replace(/&quot;/g, '"')
      .replace(/&#x27;/g, "'")
      .replace(/\s+/g, " ")
      .trim()
  );
}

const profileForm = {
  type: "object",
  properties: {
    bio: { type: "string", maxLength: 500, annotations: { title: "About you", input: "textarea" } },
    displayName: {
      type: "string",
      minLength: 2,
      maxLength: 40,
      annotations: {
        placeholder: "Ada Lovelace",
        title: "Display name",
        examples: ["Ada", "Grace"],
      },
    },
    country: {
      type: "string",
      enum: ["GB", "BE"],
      annotations: {
        title: "Country",
        options: {
          GB: { title: "United Kingdom", flag: "gb" },
          BE: { title: "Belgium", hidden: true },
        },
      },
    },
    address: {
      type: "object",
      annotations: { title: "Billing address", order: ["city", "street"] },
      properties: { street: { type: "string" }, city: { type: "string", minLength: 1 } },
      required: ["city"],
    },
    plan: { schema: "plan", annotations: { title: "Plan" } },
    members: {
      type: "array",
      maxItems: 10,
      items: { type: "object", properties: { email: { type: "string", format: "date-time" } } },
    },
    nickname: { oneOf: [{ type: "string", maxLength: 20 }, { const: null }] },
  },
  required: ["displayName", "country"],
  annotations: { title: "Your profile", submitLabel: "Save", order: ["displayName", "country"] },
};

describe("a schema's structure on its Overview", () => {
  test("each field reads its name, type and title, then its rules in words and its other annotations", () => {
    const fields = text(render(<SchemaFields schema={profileForm} />));

    expect(fields).toContain(
      "displayName string required Display name 2 to 40 characters placeholder Ada Lovelace examples Ada Grace",
    );
    expect(fields).toContain("bio string About you up to 500 characters input textarea");
    expect(fields).not.toContain("—");
  });

  test("choices show their titles and what they carry, and fields follow the form's order", () => {
    const fields = text(render(<SchemaFields schema={profileForm} />));

    expect(fields).toContain(
      "country string required Country value title flag hidden GB United Kingdom gb BE Belgium true",
    );
    // `order` lists displayName and country first, then the rest come as written.
    expect(fields.indexOf("displayName string")).toBeLessThan(fields.indexOf("country string"));
    expect(fields.indexOf("country string")).toBeLessThan(fields.indexOf("bio string"));
  });

  test("the root's annotations head the card, its title first", () => {
    const fields = text(render(<SchemaFields schema={profileForm} />));

    expect(
      fields.startsWith(
        "Your profile submitLabel Save Fields in the order its order annotation lists.",
      ),
    ).toBe(true);
  });

  test("limits that are read, exclusive bounds, multiples, formats and keys that go together, in words", () => {
    const schema = {
      type: "object",
      properties: {
        total: { type: "integer", minimum: { variable: "minimumOrderTotal" }, multipleOf: 5 },
        rate: { type: "number", exclusiveMinimum: 0, exclusiveMaximum: { attribute: "topRate" } },
        name: { type: "string", format: "semver", maxLength: { attribute: "limits.name" } },
        kind: {
          type: "string",
          enum: { lookup: { variable: "documentKinds" }, key: { input: "country" } },
        },
        address: {
          type: "object",
          properties: { street: { type: "string" }, city: { type: "string" } },
          dependentRequired: { street: ["city"] },
        },
      },
    };
    const fields = text(render(<SchemaFields schema={schema} />));

    expect(fields).toContain("at least variable minimumOrderTotal a multiple of 5");
    expect(fields).toContain("above 0 below attribute topRate");
    expect(fields).toContain("up to attribute limits.name characters a version");
    expect(fields).toContain("one of variable documentKinds by field country");
    expect(fields).toContain("city string required with street");
  });

  test("variants show the choice with the fields they share, then each one's own", () => {
    const branch = (value: string, title: string, properties: object, required: string[]) => ({
      type: "object",
      annotations: { title },
      properties: { method: { const: value }, ...properties },
      required: ["method", ...required],
    });
    const payment = {
      type: "object",
      properties: { amount: { type: "integer", minimum: 1 } },
      required: ["amount"],
      messages: { iban: { pattern: "Check the account number" } },
      oneOf: [
        {
          ...branch("card", "Card", { cardToken: { type: "string" } }, ["cardToken"]),
          dependentRequired: { cardToken: ["amount"] },
        },
        branch("bank", "Bank transfer", { iban: { type: "string", pattern: "^NL" } }, []),
      ],
      mutations: [
        {
          key: "big",
          conditions: "*",
          mutate: { "oneOf[1].properties.iban.minLength": 10 },
        },
      ],
    };
    const fields = text(render(<SchemaFields schema={payment} />));

    expect(fields).toMatch(/method required .*card Card .*bank Bank transfer/);
    expect(fields).toMatch(/amount integer required at least 1/);
    expect(fields).toMatch(
      /When method is card amount required with cardToken cardToken string required/,
    );
    expect(fields).toMatch(
      /When method is bank iban string matches \^NL When it fails pattern Check the account number Changes under big/,
    );

    const nested = text(
      render(<SchemaFields schema={{ type: "object", properties: { payment } }} />),
    );
    expect(nested).toMatch(/payment .*amount.*When method is card.*When method is bank/);
    expect(generateSchemaExample(payment, () => undefined)).toEqual({
      amount: 1,
      method: "card",
      cardToken: "example",
    });
  });

  test("a change to one use of a schema shows at that use", () => {
    const fields = text(
      render(
        <SchemaFields
          schema={{
            type: "object",
            properties: {
              holder: { schema: "person" },
              guests: { type: "array", items: { schema: "person" } },
            },
            mutations: [
              {
                key: "guestRules",
                conditions: "*",
                mutate: {
                  "properties.guests.items.properties.contact.enum": ["email"],
                  "properties.guests.items.required": ["name"],
                  "properties.guests.items.properties.name.maxLength": 40,
                },
              },
            ],
          }}
        />,
      ),
    );

    expect(fields.match(/Changes under guestRules/g)).toHaveLength(1);
    expect(fields.indexOf("guests")).toBeLessThan(fields.indexOf("Changes under"));
  });

  test("a limit that is read says what goes while there is nothing to read", () => {
    const fields = text(
      render(
        <SchemaFields
          schema={{
            type: "object",
            properties: {
              seats: {
                type: "integer",
                minimum: 1,
                maximum: { attribute: "seatLimit", ifMissing: "skip" },
              },
              guests: {
                type: "array",
                items: { type: "string" },
                minItems: { variable: "fewest", ifMissing: { value: 2 } },
              },
            },
          }}
        />,
      ),
    );

    expect(fields).toContain("at least 1 at most attribute seatLimit , if there is one");
    expect(fields).toContain("at least variable fewest items, or else 2");
  });

  test("says which fields are left out, and how one reads what people enter", () => {
    const fields = text(
      render(
        <SchemaFields
          schema={{
            type: "object",
            properties: {
              company: { type: "string", minLength: 2, excluded: true, trim: true },
              password: { type: "string", blank: "value" },
              city: { type: "string", blank: "absent", excluded: false, trim: false },
            },
          }}
        />,
      ),
    );

    expect(fields).toContain(
      "at least 2 characters white space around it ignored left out until a mutation includes it",
    );
    expect(fields).toContain("empty counts as entered");
    expect(fields.match(/left out|white space|empty counts/g)).toHaveLength(3);
  });

  test("nested objects and the items of a list show their fields inside, by their own names", () => {
    const fields = text(render(<SchemaFields schema={profileForm} />));

    // The address's own order puts city first.
    expect(fields).toContain(
      "address object Billing address city string required at least 1 character street string",
    );
    expect(fields).toContain("members object[] up to 10 items Each item email string a timestamp");
    expect(fields).not.toContain("address.city");
    // A reference links to its schema, and a nullable field says so.
    expect(fields).toContain("plan plan Plan");
    expect(fields).toContain("nickname string or null up to 20 characters");
  });

  test("a schema that is one value shows its type and rules, and a oneOf each branch", () => {
    expect(text(render(<SchemaValue schema={{ type: "string", pattern: "^[A-Z]{8}$" }} />))).toBe(
      "string matches ^[A-Z]{8}$",
    );
    expect(
      text(
        render(
          <SchemaValue schema={{ oneOf: [{ type: "string" }, { type: "integer", minimum: 1 }] }} />,
        ),
      ),
    ).toBe("one of string integer at least 1");
    expect(text(render(<SchemaValue schema={{ type: "string", enum: ["light", "dark"] }} />))).toBe(
      "string light dark",
    );
  });

  test("a schema that is a list of choices shows one row each", () => {
    const plan = {
      oneOf: [
        { const: "free", annotations: { title: "Free", price: 0 } },
        { const: "pro", annotations: { title: "Pro", price: 12, tone: "blue" } },
      ],
    };

    expect(text(render(<SchemaChoices schema={plan} />))).toBe(
      "value title price tone free Free 0 pro Pro 12 blue",
    );
  });

  test("messages show by issue code, the outermost wording winning, as validation chooses", () => {
    const fields = text(
      render(
        <SchemaFields
          schema={{
            type: "object",
            properties: {
              email: {
                type: "string",
                messages: { pattern: "Inner wording", required: "Own wording" },
              },
              address: {
                type: "object",
                properties: { city: { type: "string" } },
              },
              members: {
                type: "array",
                items: { type: "object", properties: { email: { type: "string" } } },
              },
            },
            messages: {
              additionalProperties: "{key} is not part of a sign up",
              email: { pattern: "Outer wording" },
              address: { city: { required: "Which city?" } },
              members: { "[]": { email: { pattern: "Each member's email" } } },
            },
          }}
        />,
      ),
    );

    expect(fields).toContain("When it fails additionalProperties {key} is not part of a sign up");
    expect(fields).toContain(
      "email string When it fails pattern Outer wording required Own wording",
    );
    expect(fields).toContain("city string When it fails required Which city?");
    expect(fields).toContain("email string When it fails pattern Each member's email");
  });

  test("mutations and issues link from the fields they change or report on to their tabs", () => {
    const html = render(
      <SchemaFields
        schema={{
          type: "object",
          properties: {
            taxId: { type: "string" },
            password: { type: "string" },
            confirmPassword: { type: "string" },
            members: {
              type: "array",
              items: {
                type: "object",
                properties: { role: { type: "string" }, email: { type: "string" } },
                required: ["role"],
                mutations: [
                  {
                    key: "adminEmail",
                    conditions: "*",
                    mutate: { "required:appendUnique": "email" },
                  },
                ],
              },
            },
          },
          mutations: {
            staging: [
              {
                key: "business",
                conditions: { input: "accountType", operator: "equals", value: "business" },
                mutate: {
                  "required:appendUnique": "taxId",
                  "properties.nickname": { type: "string" },
                },
                mutations: [
                  {
                    key: "germanBusiness",
                    conditions: "*",
                    mutate: { "properties.taxId.pattern": "^DE" },
                  },
                ],
              },
            ],
            production: [
              {
                key: "business",
                conditions: "*",
                mutate: { "required:appendUnique": "taxId" },
              },
            ],
          },
          issues: [
            {
              key: "group",
              conditions: "*",
              issues: [
                {
                  key: "passwordsDiffer",
                  conditions: "*",
                  path: "confirmPassword",
                  message: "The passwords do not match",
                },
              ],
            },
          ],
        }}
      />,
    );
    const fields = text(html);

    expect(fields).toContain("taxId string Changes under business germanBusiness");
    expect(fields).toContain("confirmPassword string Checked by passwordsDiffer");
    // A nested node's own mutation reaches the row inside it.
    expect(fields).toContain("email string Changes under adminEmail");
    // A field a mutation adds has no row, so the header names it.
    expect(fields).toContain("Adds nickname under business");
    expect(fields).not.toContain("Checked by group");
    // Each link opens its card on the Mutations tab, in the first environment that lists it, or on the Issues tab.
    expect(html).toContain('href="/mutations/staging#mutation-business"');
    expect(html).toContain('href="/mutations/staging#mutation-germanbusiness"');
    expect(html).toContain('href="/mutations#mutation-members-adminemail"');
    expect(html).toContain('href="/issues#issue-passwordsdiffer"');
    expect(html).toContain(
      'data-tip="Mutation business in staging, production, on the Mutations tab"',
    );
    expect(html).toContain('data-tip="Issue passwordsDiffer, on the Issues tab"');
  });

  test("the header names the vocabularies the annotations and choices follow", () => {
    const html = render(
      <SchemaFields
        schema={{
          type: "object",
          annotationsSchema: { schema: "formAnnotations" },
          optionSchema: { type: "object", properties: { flag: { type: "string" } } },
          properties: { name: { type: "string" } },
        }}
      />,
    );

    expect(text(html)).toContain(
      "Annotations follow formAnnotations Choices follow an inline vocabulary",
    );
    expect(html).toContain('href="/schemas/formAnnotations"');
  });

  test("a field names the vocabulary beside its choices", () => {
    const fields = text(
      render(
        <SchemaFields
          schema={{
            type: "object",
            properties: {
              plan: {
                type: "string",
                enum: ["free", "pro"],
                optionSchema: { schema: "planOption" },
              },
              sizes: {
                type: "array",
                items: {
                  type: "string",
                  enum: ["s", "m"],
                  optionSchema: { type: "object", properties: { inStock: { type: "boolean" } } },
                },
              },
              gift: {
                oneOf: [
                  {
                    type: "string",
                    enum: ["small", "large"],
                    optionSchema: { schema: "giftOption" },
                  },
                  { const: null },
                ],
              },
              country: { type: "string", enum: ["nl", "de"] },
            },
          }}
        />,
      ),
    );

    expect(fields).toContain("free pro Choices follow planOption");
    expect(fields).toContain("s m Choices follow an inline vocabulary");
    expect(fields).toContain("Choices follow giftOption");
    // A list without one names none.
    expect(fields.match(/follow/g)).toHaveLength(3);
  });

  test("a oneOf field lists its branches, and a flat object says what it holds", () => {
    const fields = text(
      render(
        <SchemaFields
          schema={{
            type: "object",
            properties: {
              reference: {
                oneOf: [
                  { type: "string", maxLength: 8 },
                  { type: "integer", minimum: 1 },
                ],
              },
              labels: { type: "object" },
            },
          }}
        />,
      ),
    );

    expect(fields).toContain("reference one of string up to 8 characters integer at least 1");
    expect(fields).toContain("labels object any keys, holding text, numbers, booleans or null");
  });

  test("the example value takes a field's own examples first", () => {
    expect(
      generateSchemaExample(
        {
          type: "object",
          properties: {
            name: { type: "string", annotations: { examples: ["Ada", "Grace"] } },
            email: { type: "string" },
          },
        },
        () => undefined,
      ),
    ).toEqual({ name: "Ada", email: "example" });
  });

  test("the example value leaves out what does not apply, and a default only an application can read", () => {
    expect(
      generateSchemaExample(
        {
          type: "object",
          properties: {
            kind: { type: "string", enum: ["personal", "business"] },
            company: { type: "string", excluded: true },
            country: {
              type: "string",
              annotations: { default: { attribute: "country" }, examples: ["nl"] },
            },
          },
        },
        () => undefined,
      ),
    ).toEqual({ kind: "personal", country: "nl" });
  });

  test("a variable's table has a column for what is allowed and why only when a row fills it", () => {
    const table = (name: Record<string, unknown>) =>
      text(render(<SchemaTable schema={{ type: "object", properties: { name } }} />));

    const filled = table({ type: "string", maxLength: 20, description: "In full" });
    expect(filled).toContain(
      "Name Type Allowed Description name string up to 20 characters In full",
    );
    expect(filled).not.toContain("Annotations");
    expect(table({ type: "string" })).toMatch(/^Name Type name string/);
  });

  test("a variable's table leaves out no property, however it is said", () => {
    const rows = text(
      render(
        <SchemaTable
          schema={{
            type: "object",
            required: ["address"],
            additionalProperties: true,
            properties: {
              address: {
                type: "object",
                description: "Where it goes",
                properties: { city: { oneOf: [{ type: "string" }, { const: null }] } },
              },
              extra: { type: "object" },
              id: { oneOf: [{ type: "string", maxLength: 8 }, { type: "integer" }] },
              size: { oneOf: [{ const: "s" }, { const: "m" }] },
              links: {
                type: "array",
                maxItems: 3,
                items: { type: "object", properties: { url: { type: "string" } } },
              },
              tags: { type: "array", items: { type: "string", enum: ["new", "sale"] } },
            },
          }}
        />,
      ),
    );

    expect(rows).toMatch(/^any other keys too Name/);
    expect(rows).toContain("address object required Where it goes");
    expect(rows).toContain("city string or null");
    expect(rows).toContain("extra object any keys, holding text, numbers, booleans or null");
    expect(rows).toContain("id one of string up to 8 characters integer");
    expect(rows).toContain("size choice s m");
    expect(rows).toContain("links object[] up to 3 items");
    expect(rows).toContain("url string");
    expect(rows).toContain("tags string[] new sale");
  });

  test("one value takes a few words rather than a table", () => {
    expect(getStructure({ type: "string" })).toBeUndefined();
    expect(getStructure({ type: "object" })).toBeUndefined();
    expect(getStructure({ schema: "colour" })).toBeUndefined();
    expect(getStructure({ type: "string", enum: ["eur"] })).toBe("words");
    // Forms are told apart once one of them says more than its type
    expect(getStructure({ oneOf: [{ type: "string" }, { type: "integer" }] })).toBeUndefined();
    expect(getTypeName({ oneOf: [{ type: "string" }, { type: "integer" }] })).toBe(
      "string or integer",
    );
    expect(getStructure({ oneOf: [{ type: "string", maxLength: 8 }, { type: "integer" }] })).toBe(
      "words",
    );
    expect(getStructure({ type: "array", items: { type: "string" }, maxItems: 2 })).toBe("words");
    expect(getStructure({ type: "object", properties: { a: { type: "string" } } })).toBe("parts");
    expect(
      text(render(<AllowedValues node={{ type: "integer", minimum: 1, enum: [1, 2] }} />)),
    ).toBe("at least 1 1 2");
  });

  test("the Overview of a list of choices keeps the Set in its links", () => {
    const html = render(
      <SchemaOverview
        schema={{
          oneOf: [{ const: "free" }, { const: "pro" }],
          annotationsSchema: { schema: "planAnnotations" },
        }}
        setKey="web"
      />,
    );

    expect(html).toContain(`href="${getEntityRoute("schema", "planAnnotations", "web")}"`);
  });

  test("an order key the properties lack, or only inherit, lists no field", () => {
    const fields = text(
      render(
        <SchemaFields
          schema={{
            type: "object",
            annotations: { order: ["toString", "constructor", "name"] },
            properties: { name: { type: "string" } },
          }}
        />,
      ),
    );

    expect(fields).toContain("name string");
    expect(fields).not.toContain("toString");
  });

  test("the Overview finds mutations however deep the schema goes", () => {
    let node: Record<string, unknown> = {
      type: "object",
      mutations: [{ key: "deepest", conditions: "*", mutate: { "required:appendUnique": "x" } }],
      properties: { x: { type: "string" } },
    };
    for (let depth = 0; depth < 15; depth++) node = { type: "object", properties: { next: node } };
    const html = render(<SchemaFields schema={node} />);

    expect(html).toContain("#mutation-");
    expect(html).toContain("deepest");
  });
});
