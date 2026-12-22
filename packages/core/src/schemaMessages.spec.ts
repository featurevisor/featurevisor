import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { getProjectConfig } from "./config/projectConfig";
import { Datasource } from "./datasource";
import { lintProject } from "./linter/lintProject";
import { listSchemaMessages } from "./list/schemaMessages";
import { getSchemaMessages, getSchemaTitles } from "./schemaMessages";

const entry = (key: string, rest: object) => ({
  key,
  conditions: [{ input: "email", operator: "exists" }],
  ...rest,
});

const signUp = {
  description: "A sign up form",
  type: "object",
  properties: {
    email: { type: "string", minLength: 3, messages: { minLength: "Longer than {minLength}" } },
    discount: { type: "integer", maximum: 30 },
    guests: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string", maxLength: 40, messages: { maxLength: "Shorter" } },
        },
        issues: [entry("guestName", { path: "name", message: "Guest name" })],
      },
      messages: { "[]": { required: "A guest is empty" } },
    },
    payment: {
      oneOf: [{ type: "string", messages: { type: "Not text" } }, { type: "integer" }],
    },
    labels: {
      type: "object",
      additionalProperties: { type: "string", messages: { type: "A label is text" } },
    },
    // Worded under its own key.
    billing: { schema: "address" },
  },
  messages: { discount: { maximum: "At most {maximum}" } },
  mutations: {
    staging: [],
    production: [
      {
        key: "market",
        conditions: "*",
        mutate: [
          { "messages.discount.maximum": "At most {maximum} here" },
          { "messages.email": { required: "We need an email" } },
          { "properties.vat": { type: "string", messages: { required: "We need a VAT number" } } },
          { "properties.guests.items.properties.name.messages.maxLength": "Much shorter" },
          { "properties.discount.maximum": 20 },
        ],
        mutations: [
          {
            key: "inner",
            conditions: "*",
            mutate: { messages: { type: "Not a form" } },
          },
        ],
      },
    ],
  },
  issues: [
    entry("group", {
      issues: [
        entry("contact", {
          path: ["email", "discount"],
          params: { price: { input: "discount" }, class: "deferred" },
          message: "Give {price}",
        }),
      ],
    }),
  ],
};

describe("getSchemaMessages", () => {
  it("finds every message a schema file holds, with the field it words and its place in the file", () => {
    expect(
      getSchemaMessages(signUp).map(({ field, code, path: at, message, ...rest }) => [
        field,
        rest.entry ?? code,
        message,
        at.join("."),
        rest.mutation,
        rest.environment,
      ]),
    ).toEqual([
      [
        "discount",
        "maximum",
        "At most {maximum}",
        "messages.discount.maximum",
        undefined,
        undefined,
      ],
      [
        "email",
        "minLength",
        "Longer than {minLength}",
        "properties.email.messages.minLength",
        undefined,
        undefined,
      ],
      [
        "guests[]",
        "required",
        "A guest is empty",
        "properties.guests.messages.[].required",
        undefined,
        undefined,
      ],
      [
        "guests[].name",
        "maxLength",
        "Shorter",
        "properties.guests.items.properties.name.messages.maxLength",
        undefined,
        undefined,
      ],
      [
        "guests[].name",
        "guestName",
        "Guest name",
        "properties.guests.items.issues.0.message",
        undefined,
        undefined,
      ],
      [
        "payment",
        "type",
        "Not text",
        "properties.payment.oneOf.0.messages.type",
        undefined,
        undefined,
      ],
      [
        "labels.*",
        "type",
        "A label is text",
        "properties.labels.additionalProperties.messages.type",
        undefined,
        undefined,
      ],
      [
        "discount",
        "maximum",
        "At most {maximum} here",
        "mutations.production.0.mutate.0.messages.discount.maximum",
        "market",
        "production",
      ],
      [
        "email",
        "required",
        "We need an email",
        "mutations.production.0.mutate.1.messages.email.required",
        "market",
        "production",
      ],
      [
        "vat",
        "required",
        "We need a VAT number",
        "mutations.production.0.mutate.2.properties.vat.messages.required",
        "market",
        "production",
      ],
      [
        "guests[].name",
        "maxLength",
        "Much shorter",
        "mutations.production.0.mutate.3.properties.guests.items.properties.name.messages.maxLength",
        "market",
        "production",
      ],
      [
        "",
        "type",
        "Not a form",
        "mutations.production.0.mutations.0.mutate.messages.type",
        "inner",
        "production",
      ],
      ["email", "contact", "Give {price}", "issues.0.issues.0.message", undefined, undefined],
      ["discount", "contact", "Give {price}", "issues.0.issues.0.message", undefined, undefined],
    ]);
  });
});

const titled = {
  type: "object",
  annotations: { title: "form.title" },
  properties: {
    plan: {
      type: "string",
      enum: ["free", "team"],
      annotations: {
        title: "plan.title",
        options: { free: { title: "plan.free" }, team: { title: "plan.team" } },
      },
    },
    seats: {
      oneOf: [
        { const: 3, annotations: { title: "seats.few" } },
        { const: null, annotations: { title: "seats.none" } },
      ],
    },
    extras: {
      type: "array",
      items: {
        type: "string",
        enum: ["sso"],
        annotations: { options: { sso: { title: "extras.sso" } } },
      },
    },
    payment: {
      type: "object",
      oneOf: [
        {
          type: "object",
          properties: { method: { type: "string", const: "card" } },
          annotations: { title: "payment.card" },
        },
        {
          type: "object",
          properties: { method: { type: "string", const: "bank" } },
          annotations: { title: "payment.bank" },
        },
      ],
    },
  },
  mutations: [
    {
      key: "business",
      conditions: [{ input: "plan", operator: "equals", value: "team" }],
      mutate: [
        { "properties.plan.annotations.title": "plan.business" },
        { "properties.plan.annotations.options.team": { title: "plan.businessTeam" } },
        { "properties.vat": { type: "string", annotations: { title: "vat.title" } } },
      ],
    },
  ],
};

describe("getSchemaTitles", () => {
  it("finds every title of a field or a choice, with its place in the file", () => {
    expect(
      getSchemaTitles(titled).map(({ field, choice, title, path: at, mutation }) => [
        field,
        choice,
        title,
        at.join("."),
        mutation,
      ]),
    ).toEqual([
      ["", undefined, "form.title", "annotations.title", undefined],
      ["plan", undefined, "plan.title", "properties.plan.annotations.title", undefined],
      ["plan", "free", "plan.free", "properties.plan.annotations.options.free.title", undefined],
      ["plan", "team", "plan.team", "properties.plan.annotations.options.team.title", undefined],
      ["seats", "3", "seats.few", "properties.seats.oneOf.0.annotations.title", undefined],
      ["seats", "null", "seats.none", "properties.seats.oneOf.1.annotations.title", undefined],
      [
        "extras[]",
        "sso",
        "extras.sso",
        "properties.extras.items.annotations.options.sso.title",
        undefined,
      ],
      [
        "payment",
        "card",
        "payment.card",
        "properties.payment.oneOf.0.annotations.title",
        undefined,
      ],
      [
        "payment",
        "bank",
        "payment.bank",
        "properties.payment.oneOf.1.annotations.title",
        undefined,
      ],
      [
        "plan",
        undefined,
        "plan.business",
        "mutations.0.mutate.0.properties.plan.annotations.title",
        "business",
      ],
      [
        "plan",
        "team",
        "plan.businessTeam",
        "mutations.0.mutate.1.properties.plan.annotations.options.team.title",
        "business",
      ],
      [
        "vat",
        undefined,
        "vat.title",
        "mutations.0.mutate.2.properties.vat.annotations.title",
        "business",
      ],
    ]);
  });
});

describe("listSchemaMessages", () => {
  it("lists titles beside messages, with the choice a title names", () => {
    const listed = listSchemaMessages([{ key: "workspace", ...titled } as never]);

    expect(listed.find(({ message }) => message === "plan.team")).toEqual({
      schema: "workspace",
      field: "plan",
      code: "title",
      choice: "team",
      message: "plan.team",
      params: [],
    });
    expect(listed.find(({ message }) => message === "vat.title")).toEqual({
      schema: "workspace",
      field: "vat",
      code: "title",
      mutation: "business",
      message: "vat.title",
      params: [],
    });
    expect(listed).toHaveLength(12);
  });

  it("names the choice of a variant written in a file of its own", () => {
    const variant = (kind: string) => ({
      type: "object",
      annotations: { title: `plan.${kind}` },
      properties: { kind: { type: "string", const: kind } },
      required: ["kind"],
    });
    const listed = listSchemaMessages([
      { key: "company", ...variant("company") },
      {
        key: "form",
        type: "object",
        oneOf: [variant("person"), { schema: "company", annotations: { title: "plan.company" } }],
      },
    ] as never);

    expect(
      listed
        .filter(({ schema }) => schema === "form")
        .map(({ choice, message }) => [choice, message]),
    ).toEqual([
      ["person", "plan.person"],
      ["company", "plan.company"],
    ]);
  });

  it("gives the params each message may use", () => {
    const listed = listSchemaMessages([{ key: "signUp", ...signUp } as never]);

    expect(listed.find(({ code }) => code === "maximum")).toEqual({
      schema: "signUp",
      field: "discount",
      code: "maximum",
      message: "At most {maximum}",
      params: ["maximum", "value", "title"],
    });
    expect(listed.find((item) => item.entry === "contact")).toEqual({
      schema: "signUp",
      field: "email",
      code: "refine",
      entry: "contact",
      message: "Give {price}",
      params: ["refine", "title", "price", "class"],
    });
  });

  it("lists a message several environments hold once, and one that differs for each", () => {
    const issues = (message: string) => [entry("contact", { path: "email", message })];
    const schema = {
      key: "signUp",
      type: "object",
      properties: { email: { type: "string" } },
      issues: { dev: issues("One"), staging: issues("One"), production: issues("Two") },
    };

    expect(
      listSchemaMessages([schema as never]).map(({ message, environments }) => [
        message,
        environments,
      ]),
    ).toEqual([
      ["One", ["dev", "staging"]],
      ["Two", ["production"]],
    ]);
  });
});

describe("schemaMessagePattern", () => {
  async function lint(config: object) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-schema-messages-"));
    const files = {
      "featurevisor.config.js": `module.exports = ${JSON.stringify({ tags: ["web"], ...config })};`,
      "schemas/signUp.yml": `description: A sign up form
type: object
properties:
  email:
    type: string
  phone:
    type: string
    annotations:
      title: Phone number
required: [email]
messages:
  email:
    required: signUp.email.required
issues:
  - key: contact
    conditions:
      - input: email
        operator: equals
        value: none
    path: [email, phone]
    message: Give an email or a phone number
`,
    };
    try {
      for (const [file, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        fs.writeFileSync(path.join(root, file), content);
      }
      const projectConfig = getProjectConfig(root);
      const datasource = new Datasource(projectConfig, root);
      const deps = { rootDirectoryPath: root, projectConfig, datasource, options: {} };
      const result = await lintProject(deps as never, { json: true });
      return result.errors.map(({ code, message, path: at }) => ({
        code,
        message,
        at: at.join("."),
      }));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }

  it("reports a sentence where a key belongs, once at its place in the file", async () => {
    expect(await lint({ schemaMessagePattern: "^[a-z][A-Za-z0-9]*(\\.[A-Za-z0-9]+)+$" })).toEqual([
      {
        code: "schema_message_pattern",
        message:
          'Message "Give an email or a phone number" does not match the project\'s schemaMessagePattern, ^[a-z][A-Za-z0-9]*(\\.[A-Za-z0-9]+)+$',
        at: "issues.0.message",
      },
      {
        code: "schema_message_pattern",
        message:
          'Title "Phone number" does not match the project\'s schemaMessagePattern, ^[a-z][A-Za-z0-9]*(\\.[A-Za-z0-9]+)+$',
        at: "properties.phone.annotations.title",
      },
    ]);
  });

  it("takes any text without it", async () => {
    expect(await lint({})).toEqual([]);
  });

  it.each(["(", "", 3])(
    "refuses %j in the project's configuration",
    async (schemaMessagePattern) => {
      await expect(lint({ schemaMessagePattern })).rejects.toThrow("Invalid schemaMessagePattern");
    },
  );
});
