import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { createFeaturevisor } from "@featurevisor/sdk";
import { createSchemas } from "@featurevisor/schemas";

import { getProjectConfig } from "../config/projectConfig";
import { Datasource } from "../datasource";
import { getCustomDatafile } from "../builder/buildDatafile";
import { generateTypeScriptCodeForProject } from "../generate-code/typescript";
import { lintProject } from "./lintProject";
import { schemaVaries } from "./schemaMutations";

const signUp = `description: A sign up form

tags:
  - web

type: object

properties:
  accountType:
    type: string
    enum: [personal, business]
  displayName:
    type: string
    maxLength: 40
  country:
    type: string
    enum: [GB, NL]
  taxId:
    type: string

required: [accountType, displayName]

mutations:
  dev:
    - key: longerNames
      conditions: "*"
      mutate:
        properties.displayName.maxLength: 60
        properties.country.enum:append: DE

  staging:
    - key: longerNames
      conditions: "*"
      mutate:
        properties.displayName.maxLength: 60

  production:
    - key: business
      conditions:
        input: accountType
        operator: equals
        value: business
      mutate:
        required:appendUnique: taxId
        properties.taxId.pattern: "^[A-Z]{2}[0-9]{9}$"
    - key: payingAccounts
      conditions: paying
      mutate:
        properties.displayName.maxLength: 80
    - key: dutch
      conditions: country == 'nl'
      mutate:
        properties.displayName.minLength: 3
`;

/** Indents condition lines written for a list at the root by one more level, for a list under an environment. */
const indent = (text: string) => text.replace(/^/gm, "  ");

function createProject(files: Record<string, string> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-schema-mutations-"));
  const all: Record<string, string> = {
    "featurevisor.config.js": `module.exports = ${JSON.stringify({
      tags: ["web"],
      environments: ["dev", "staging", "production"],
      conditionExpressions: true,
    })};`,
    "attributes/userId.yml": "description: User\ntype: string\n",
    "attributes/plan.yml": "description: Plan\ntype: string\n",
    "attributes/country.yml": "description: Country\ntype: string\n",
    "segments/paying.yml": "description: Paying accounts\nconditions: plan == 'paid'\n",
    "segments/unused.yml": "description: Not read by anything\nconditions: plan == 'free'\n",
    "schemas/signUp.yml": signUp,
    "targets/web.yml": "description: Web\ntag: web\n",
    ...files,
  };
  for (const [file, content] of Object.entries(all)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  }
  const projectConfig = getProjectConfig(root);
  const datasource = new Datasource(projectConfig, root);
  return { root, projectConfig, datasource };
}

async function lint(files: Record<string, string> = {}) {
  const { root, projectConfig, datasource } = createProject(files);
  try {
    const deps = { rootDirectoryPath: root, projectConfig, datasource, options: {} };
    const result = await lintProject(deps as any, { json: true });
    return result.errors.map(({ key, message, path: at }) => ({ key, at: at.join("."), message }));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/** Errors with their codes, and where an expression holds them, their place in it. */
async function lintCoded(files: Record<string, string> = {}) {
  const { root, projectConfig, datasource } = createProject(files);
  try {
    const deps = { rootDirectoryPath: root, projectConfig, datasource, options: {} };
    const result = await lintProject(deps as any, { json: true });
    return result.errors.map(({ key, code, message, path: at, line, column }) => ({
      key,
      code,
      at: at.join("."),
      message,
      ...(line !== undefined ? { line, column } : {}),
    }));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

describe("schemas per environment and under conditions", () => {
  test("a schema with mutations by environment lints clean", async () => {
    expect(await lint()).toEqual([]);
  });

  test("each environment's datafile holds its own mutations, those that always apply already applied", async () => {
    const { root, projectConfig, datasource } = createProject();
    try {
      const build = (environment: string) =>
        getCustomDatafile({ projectConfig, datasource, environment, tag: "web", revision: "1" });
      const dev = (await build("dev")).schemas!.signUp as any;
      const staging = (await build("staging")).schemas!.signUp as any;
      const production = await build("production");
      const prod = production.schemas!.signUp as any;

      expect(dev.properties.displayName.maxLength).toBe(60);
      expect(dev.properties.country.enum).toEqual(["GB", "NL", "DE"]);
      expect(staging.properties.displayName.maxLength).toBe(60);
      expect(staging.properties.country.enum).toEqual(["GB", "NL"]);
      expect(prod.properties.displayName.maxLength).toBe(40);
      // `*` mutations before any other apply when the datafile is built, so dev and staging have none left.
      expect("mutations" in dev).toBe(false);
      expect("mutations" in staging).toBe(false);
      expect(new Set([dev.hash, staging.hash, prod.hash]).size).toBe(3);

      // Mutations reach the datafile compiled, with expressions expanded into trees.
      expect(prod.mutations.map((mutation: any) => mutation.key)).toEqual([
        "business",
        "payingAccounts",
        "dutch",
      ]);
      // Conditions are written as features' are, here as JSON text, the project's default.
      const conditions = (mutation: any) => JSON.parse(mutation.conditions);
      expect({ ...prod.mutations[0], conditions: conditions(prod.mutations[0]) }).toEqual({
        key: "business",
        conditions: { input: "accountType", operator: "equals", value: "business" },
        operations: [
          { op: "appendUnique", path: ["required"], value: "taxId" },
          { op: "set", path: ["properties", "taxId", "pattern"], value: "^[A-Z]{2}[0-9]{9}$" },
        ],
      });
      expect(conditions(prod.mutations[2])).toEqual({
        attribute: "country",
        operator: "equals",
        value: "nl",
      });
      // The segments mutations read come along, and no others.
      expect(Object.keys(production.segments)).toEqual(["paying"]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("generated types come from production's version, or the environment named", async () => {
    const { root, projectConfig, datasource } = createProject();
    try {
      const generate = async (environment?: string) => {
        const out = path.join(root, `generated-${environment || "default"}`);
        fs.mkdirSync(out, { recursive: true });
        await generateTypeScriptCodeForProject(
          { rootDirectoryPath: root, projectConfig, datasource, options: {} } as any,
          out,
          { environment },
        );
        return fs.readFileSync(path.join(out, "schemas.ts"), "utf8");
      };

      expect(await generate()).toContain('country?: "GB" | "NL"');
      expect(await generate("dev")).toContain('country?: "GB" | "NL" | "DE"');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("lint checks every environment's list and every mutation", async () => {
    const errors = await lint({
      "schemas/broken.yml": `description: Broken in every way

type: object

properties:
  name:
    type: string
    minLength: 2
  age:
    type: integer

mutations:
  qa:
    - key: longer
      conditions: "*"
      mutate:
        properties.name.minLength: 3

  dev:
    - key: longer
      conditions: "*"
      mutate:
        properties.nam.minLength: 3

  staging:
    - key: short
      conditions: "*"
      mutate:
        properties.name.maxLength: 1

  production:
    - key: older
      conditions:
        input: agee
        operator: greaterThan
        value: 18
      mutate:
        properties.age.type: string
    - key: older
      conditions: unknownSegment
      mutate:
        properties.age.minimum: 18
`,
      "variables/form.yml": `description: Uses a schema that varies

schema: signUp

defaultValue:
  accountType: personal
  displayName: Ada
`,
    });

    expect(errors.map(({ key, at }) => `${key} ${at}`)).toEqual([
      "form schema",
      "broken mutations.qa",
      "broken mutations.dev.0.mutate.properties.nam.minLength",
      // A maxLength below minLength, which two checks find, is said once.
      "broken mutations.staging.0",
      "broken mutations.production.0.conditions.input",
      "broken mutations.production.0.mutate.properties.age.type",
      "broken mutations.production.1.key",
      "broken mutations.production.1.conditions",
    ]);
    const messages = errors.map(({ message }) => message);
    expect(messages).toEqual(
      expect.arrayContaining([
        'Unknown environment "qa". Environments: dev, staging, production.',
        '`properties.nam.minLength` reaches nothing: `properties.nam` is not there. Did you mean "name"? A mutation changes what exists, and creates no objects on the way.',
        "`input('agee')` names no field of this node, whose fields are name, age. Paths are relative to the node a mutation or an issue sits on.",
        expect.stringContaining("A mutation cannot change a `type`"),
        'Mutation key "older" is used twice in this node.',
        expect.stringContaining('With mutation "short", the schema fails:'),
        expect.stringContaining("a variable's schema stays the same everywhere"),
      ]),
    );
  });

  test("valueFrom compares one field with another, and value is always a value", async () => {
    const shipping = (conditions: string) => ({
      "schemas/shipping.yml": `description: Shipping

tags:
  - web

type: object

properties:
  billingCountry:
    type: string
  shippingCountry:
    type: string
  customsDescription:
    type: string

required: [billingCountry]

mutations:
  production:
    - key: shipsAbroad
      conditions:
        input: shippingCountry
${indent(conditions)}
      mutate:
        required:appendUnique: customsDescription
`,
    });
    const found = async (conditions: string) =>
      (await lint(shipping(conditions))).map(({ at, message }) => ({ at, message }));
    const at = "mutations.production.0.conditions";

    expect(
      await found("      operator: notEquals\n      valueFrom:\n        input: billingCountry"),
    ).toEqual([]);
    expect(
      await found("      operator: notEquals\n      valueFrom:\n        input: billing"),
    ).toEqual([
      {
        at: `${at}.valueFrom.input`,
        message:
          "`input('billing')` names no field of this node, whose fields are billingCountry, shippingCountry, customsDescription. Paths are relative to the node a mutation or an issue sits on.",
      },
    ]);
    expect(
      await found("      operator: notEquals\n      value:\n        input: billingCountry"),
    ).toEqual([
      {
        at: `${at}.value`,
        message:
          "A value is text, a number, a boolean, null or a list. To compare with another field, use `valueFrom: { input: ... }`.",
      },
    ]);
    expect(
      await found(
        "      operator: notEquals\n      value: GB\n      valueFrom:\n        input: billingCountry",
      ),
    ).toEqual([
      { at: `${at}.valueFrom`, message: "A condition takes `value` or `valueFrom`, not both." },
    ]);
    expect(
      await found("      operator: matches\n      valueFrom:\n        input: billingCountry"),
    ).toEqual([
      {
        at: `${at}.valueFrom`,
        message:
          "`matches` never takes its pattern from `valueFrom`, since a pattern from a user is one nobody reviewed.",
      },
    ]);
    expect(
      await found("      operator: exists\n      valueFrom:\n        input: billingCountry"),
    ).toEqual([
      { at: `${at}.valueFrom`, message: 'when operator is "exists", valueFrom is not needed' },
    ]);
  });

  test("valueFrom compares a field with an attribute or a variable, checking both types", async () => {
    const booking = (conditions: string) => ({
      "attributes/currentDate.yml": "description: Now\ntype: string\nformat: date-time\n",
      "attributes/maxGuests.yml": "description: Most guests\ntype: integer\n",
      "variables/maxNights.yml": "description: Most nights\ntype: integer\ndefaultValue: 30\n",
      "schemas/booking.yml": `description: Booking

tags:
  - web

type: object

properties:
  checkIn:
    type: string
    format: date-time
  nights:
    type: integer
  guests:
    type: integer

issues:
  - key: check
    conditions:
${conditions}
    path: checkIn
    message: Not allowed
`,
    });
    const found = async (conditions: string) =>
      (await lint(booking(conditions))).map(({ at, message }) => ({ at, message }));
    const at = "issues.0.conditions";

    expect(
      await found(
        "      input: checkIn\n      operator: before\n      valueFrom:\n        attribute: currentDate",
      ),
    ).toEqual([]);
    expect(
      await found(
        "      input: nights\n      operator: greaterThan\n      valueFrom:\n        variable: maxNights",
      ),
    ).toEqual([]);
    expect(
      await found(
        "      input: nights\n      operator: greaterThan\n      valueFrom:\n        attribute: currentDate",
      ),
    ).toEqual([
      {
        at: `${at}.valueFrom`,
        message:
          'attribute "currentDate" is not a number, so `greaterThan` cannot compare with it.',
      },
    ]);
    expect(
      await found(
        "      input: guests\n      operator: greaterThan\n      valueFrom:\n        attribute: missing",
      ),
    ).toEqual([
      {
        at: `${at}.valueFrom.attribute`,
        message: expect.stringContaining('No attribute is called "missing".'),
      },
    ]);
    // An attribute or a variable on the left, a field on the other side, is an issue's
    // read of the value too, and both types are checked.
    expect(
      await found(
        "      attribute: maxGuests\n      operator: lessThan\n      valueFrom:\n        input: guests",
      ),
    ).toEqual([]);
    expect(
      await found(
        "      variable: maxNights\n      operator: lessThan\n      valueFrom:\n        input: nights",
      ),
    ).toEqual([]);
    expect(
      await found(
        "      attribute: maxGuests\n      operator: lessThan\n      valueFrom:\n        input: checkIn",
      ),
    ).toEqual([
      {
        at: `${at}.valueFrom`,
        message: expect.stringContaining('field "checkIn"'),
      },
    ]);
  });

  test("valueFrom reaches the datafile as written", async () => {
    const { root, projectConfig, datasource } = createProject({
      "schemas/signUp.yml": `description: A sign up form

tags:
  - web

type: object

properties:
  billingCountry:
    type: string
  shippingCountry:
    type: string
  customsDescription:
    type: string

required: [billingCountry]

mutations:
  production:
    - key: shipsAbroad
      conditions:
        input: shippingCountry
        operator: notEquals
        valueFrom:
          input: billingCountry
      mutate:
        required:appendUnique: customsDescription
`,
    });
    try {
      const datafile = await getCustomDatafile({
        projectConfig,
        datasource,
        environment: "production",
        tag: "web",
        revision: "1",
      });
      const mutation = (datafile.schemas!.signUp as any).mutations[0];
      expect(JSON.parse(mutation.conditions)).toEqual({
        input: "shippingCountry",
        operator: "notEquals",
        valueFrom: { input: "billingCountry" },
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("input(...) in expressions compiles to input leaves and valueFrom", async () => {
    const shipping = (conditions: string) => ({
      "schemas/shipping.yml": `description: Shipping

tags:
  - web

type: object

properties:
  billingCountry:
    type: string
  shippingCountry:
    type: string
  customsDescription:
    type: string

required: [billingCountry]

mutations:
  production:
    - key: shipsAbroad
      conditions: ${conditions}
      mutate:
        required:appendUnique: customsDescription
`,
    });
    const located = async (conditions: string) => {
      const { root, projectConfig, datasource } = createProject(shipping(conditions));
      try {
        const deps = { rootDirectoryPath: root, projectConfig, datasource, options: {} };
        const result = await lintProject(deps as any, { json: true });
        return result.errors.map(({ message, line, column, endColumn }) => ({
          message,
          line,
          column,
          endColumn,
        }));
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    };

    const clean = "input('shippingCountry') != input('billingCountry') and plan == 'paid'";
    expect(await located(clean)).toEqual([]);
    const { root, projectConfig, datasource } = createProject(shipping(clean));
    try {
      const datafile = await getCustomDatafile({
        projectConfig,
        datasource,
        environment: "production",
        tag: "web",
        revision: "1",
      });
      expect(JSON.parse((datafile.schemas!.shipping as any).mutations[0].conditions)).toEqual([
        {
          input: "shippingCountry",
          operator: "notEquals",
          valueFrom: { input: "billingCountry" },
        },
        { attribute: "plan", operator: "equals", value: "paid" },
      ]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }

    // A path that names no field points at the call that reads it, on the conditions line.
    const conditionsLine = 21;
    const conditionsColumn = "      conditions: ".length + 1;
    const wrong = "input('shippingCountry') != input('billing')";
    expect(await located(wrong)).toEqual([
      {
        message:
          "`input('billing')` names no field of this node, whose fields are billingCountry, shippingCountry, customsDescription. Paths are relative to the node a mutation or an issue sits on.",
        line: conditionsLine,
        column: conditionsColumn + wrong.indexOf("input('billing')"),
        endColumn: conditionsColumn + wrong.length,
      },
    ]);
    expect(await located("input('shippingCountry') matches input('billingCountry')")).toEqual([
      expect.objectContaining({
        message:
          "`matches` never takes its pattern from `input(...)`, since a pattern from a user is one nobody reviewed.",
      }),
    ]);
  });

  test("input(...) anywhere but a schema's mutations says where it goes", async () => {
    const errors = await lint({
      "features/checkout.yml": `description: Checkout

tags:
  - web

bucketBy: userId

rules:
  dev:
    - key: everyone
      conditions: "*"
      percentage: 100
  staging:
    - key: everyone
      conditions: "*"
      percentage: 100
  production:
    - key: inputs
      conditions: input('accountType') == 'business'
      percentage: 100
`,
    });

    expect(errors.map(({ key, message }) => ({ key, message }))).toEqual([
      {
        key: "checkout",
        message:
          "`input` reads the value a schema validates, so it goes only in a schema's mutations and issues.",
      },
    ]);
  });

  test("a schema's expressions need a project that allows them", async () => {
    const errors = await lint({
      "featurevisor.config.js": `module.exports = ${JSON.stringify({
        tags: ["web"],
        environments: ["dev", "staging", "production"],
      })};`,
      "segments/paying.yml":
        "description: Paying accounts\nconditions:\n  attribute: plan\n  operator: equals\n  value: paid\n",
      "segments/unused.yml": "description: Not read\nconditions: '*'\n",
      "schemas/signUp.yml": `description: A sign up form

type: object

properties:
  password:
    type: string
  confirmPassword:
    type: string

mutations:
  production:
    - key: differs
      conditions: input('password') != input('confirmPassword')
      mutate:
        properties.confirmPassword.maxLength: 0
`,
    });

    expect(errors.map(({ key, message }) => ({ key, message }))).toEqual([
      { key: "signUp", message: "Condition expressions are not allowed in this project." },
    ]);
  });

  test("input stays in schemas, and a project can narrow it further", async () => {
    const config = (allowedConditions?: unknown) => ({
      "featurevisor.config.js": `module.exports = ${JSON.stringify({
        tags: ["web"],
        environments: ["dev", "staging", "production"],
        conditionExpressions: true,
        ...(allowedConditions ? { allowedConditions } : {}),
      })};`,
    });
    const segment = {
      "segments/business.yml":
        "description: Business\nconditions: input('accountType') == 'business'\n",
    };
    const variable = {
      "variables/limit.yml": `description: Limit

type: integer

defaultValue: 1

overrides:
  production:
    - key: business
      conditions:
        input: accountType
        operator: equals
        value: business
      value: 2
`,
    };
    const where =
      "`input` reads the value a schema validates, so it goes only in a schema's mutations and issues.";

    expect(
      (await lint({ ...config(), ...segment })).map(({ key, message }) => [key, message]),
    ).toEqual([["business", where]]);
    expect(
      (await lint({ ...config(), ...variable })).map(({ key, message }) => [key, message]),
    ).toEqual([["limit", where]]);
    // A project can keep schema mutations to segments, leaving input out.
    expect(
      (await lint(config({ schemas: ["segment"] }))).map(({ key, at, message }) => [
        key,
        at,
        message,
      ]),
    ).toEqual([
      [
        "signUp",
        "mutations.production.0.conditions",
        'Input conditions are not allowed in schema mutations and issues. Remove this condition, or allow "input" in allowedConditions.schemas.',
      ],
      [
        "signUp",
        "mutations.production.2.conditions",
        'Attribute conditions are not allowed in schema mutations and issues. Move this condition into a segment and reference the segment, or allow "attribute" in allowedConditions.schemas.',
      ],
    ]);
    expect(await lint(config({ schemas: ["segment", "input", "attribute"] }))).toEqual([]);
  });

  test("an environment without a list inherits one as rules do, and [] means none", async () => {
    const files = {
      "featurevisor.config.js": `module.exports = ${JSON.stringify({
        tags: ["web"],
        environments: ["dev", "staging", "production"],
        inheritEnvironments: { dev: { from: "staging" } },
        conditionExpressions: true,
      })};`,
      "schemas/signUp.yml": `description: A sign up form

tags:
  - web

type: object

properties:
  name:
    type: string
    maxLength: 40

mutations:
  staging:
    - key: paidNames
      conditions: plan == 'paid' and input('name') exists
      mutate:
        properties.name.maxLength: 80

  production: []
`,
    };
    expect(await lint(files)).toEqual([]);

    const { root, projectConfig, datasource } = createProject(files);
    try {
      const build = async (environment: string) =>
        (
          await getCustomDatafile({
            projectConfig,
            datasource,
            environment,
            tag: "web",
            revision: "1",
          })
        ).schemas!.signUp as any;
      const dev = await build("dev");
      // Dev has no list, so it uses staging's, with its expression compiled.
      expect(dev.mutations.map((mutation: any) => mutation.key)).toEqual(["paidNames"]);
      expect(JSON.parse(dev.mutations[0].conditions)).toEqual([
        { attribute: "plan", operator: "equals", value: "paid" },
        { input: "name", operator: "exists" },
      ]);
      expect("mutations" in (await build("production"))).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("issues report when their conditions match, and reach the datafile compiled", async () => {
    const files = {
      "segments/netherlands.yml": "description: Dutch\nconditions: country == 'nl'\n",
      "schemas/checkout.yml": `description: Checkout

tags:
  - web

type: object

properties:
  billingCountry:
    type: string
  shippingCountry:
    type: string

required: [billingCountry]

issues:
  - key: dutchShippingCountry
    conditions: netherlands and input('shippingCountry') != input('billingCountry')
    path: shippingCountry
    message: We ship Dutch orders to the billing country only
`,
    };
    expect(await lint(files)).toEqual([]);

    const { root, projectConfig, datasource } = createProject(files);
    try {
      const datafile = await getCustomDatafile({
        projectConfig,
        datasource,
        environment: "production",
        tag: "web",
        revision: "1",
      });
      const entry = (datafile.schemas!.checkout as any).issues[0];
      expect({ ...entry, conditions: JSON.parse(entry.conditions) }).toEqual({
        key: "dutchShippingCountry",
        conditions: [
          "netherlands",
          {
            input: "shippingCountry",
            operator: "notEquals",
            valueFrom: { input: "billingCountry" },
          },
        ],
        path: "shippingCountry",
        message: "We ship Dutch orders to the billing country only",
      });
      // The segment its conditions read comes along.
      expect(Object.keys(datafile.segments)).toContain("netherlands");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("an entry on several fields with params lints, and builds one datafile entry per path", async () => {
    const files = {
      "schemas/contact.yml": `description: How to reach someone

tags:
  - web

type: object

properties:
  email:
    type: string
  phone:
    type: string
  name:
    type: string

issues:
  - key: contactMissing
    conditions:
      - input: email
        operator: notExists
      - input: phone
        operator: notExists
    path: [email, phone]
    params:
      name:
        input: name
      group: contact
    message: Give {name} a phone number or an email
`,
    };
    expect(await lint(files)).toEqual([]);

    const { root, projectConfig, datasource } = createProject(files);
    try {
      const datafile = await getCustomDatafile({
        projectConfig,
        datasource,
        environment: "production",
        tag: "web",
        revision: "1",
      });
      const entries = (datafile.schemas!.contact as any).issues;
      expect(
        entries.map(({ key, path, params, message }: any) => [key, path, params, message]),
      ).toEqual([
        [
          "contactMissing",
          "email",
          { name: { input: "name" }, group: "contact" },
          "Give {name} a phone number or an email",
        ],
        [
          "contactMissing",
          "phone",
          { name: { input: "name" }, group: "contact" },
          "Give {name} a phone number or an email",
        ],
      ]);

      // Released runtimes report each copy, and this one fills the params.
      const f = createFeaturevisor({ datafile, logLevel: "fatal" });
      const result = createSchemas(f).validate("contact", { name: "Ada" });
      expect(result.issues!.map(({ path, message, params }) => [path, message, params])).toEqual([
        [
          ["email"],
          "Give Ada a phone number or an email",
          { name: "Ada", group: "contact", refine: "contactMissing" },
        ],
        [
          ["phone"],
          "Give Ada a phone number or an email",
          { name: "Ada", group: "contact", refine: "contactMissing" },
        ],
      ]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("lint checks an entry's path list and params", async () => {
    const errors = await lint({
      "schemas/contact.yml": `description: How to reach someone

type: object

properties:
  email:
    type: string
  phone:
    type: string

issues:
  - key: unknownField
    conditions: input('email') == null
    path: [email, fax]
    message: Unknown
  - key: unknownRead
    conditions: input('email') == null
    params:
      who:
        input: nme
    message: Hello {who}
  - key: unknownPlaceholder
    conditions: input('email') == null
    message: Hello {nobody}, see {refine}
  - key: grouping
    conditions: input('phone') == null
    params:
      group: contact
    issues:
      - key: nested
        conditions: input('email') == null
        message: Nested
`,
      "schemas/reserved.yml": `description: Params a schema cannot set

type: object

properties:
  email:
    type: string

issues:
  - key: twice
    conditions: input('email') == null
    path: [email, email]
    message: Twice
  - key: reserved
    conditions: input('email') == null
    params:
      title: Mine
    message: Reserved
  - key: named
    conditions: input('email') == null
    params:
      $price: 5
    message: Named
`,
    });
    const byFile = (file: string) =>
      errors.filter(({ key }) => key === file).map(({ at, message }) => [at, message]);
    expect(byFile("contact")).toEqual(
      expect.arrayContaining([
        [
          "issues.0.path.1",
          "`fax` names no field of this node, whose fields are email, phone. An issue's path is relative to the node it sits on.",
        ],
        [
          "issues.1.params.who.input",
          "`nme` names no field of this node, whose fields are email, phone. A param reads a field relative to the node the issue sits on.",
        ],
        [
          "issues.2.message",
          'Placeholder "{nobody}" is neither a param of this issue nor one every issue carries. Use {refine}, {title}, add it to `params`, or write {{ and }} for literal braces.',
        ],
        [
          "issues.3.params",
          "An issue's `params` fill its `message`, so an entry that only groups others takes none. Set them on the entries it groups.",
        ],
      ]),
    );
    expect(byFile("reserved")).toEqual(
      expect.arrayContaining([
        ["issues.0.path.1", "`email` is listed twice. Each field is named once."],
        [
          "issues.1.params.title",
          "`title` is a param every issue carries already, so an entry cannot set it. Give the value another name.",
        ],
        // A placeholder is an identifier, as message definitions will write them too.
        [
          "issues.2.params.$price",
          'Param "$price" must be a name a message can write as a placeholder, such as `price`, with letters, digits and underscores.',
        ],
      ]),
    );
  });

  test("lint checks every issue entry", async () => {
    const errors = await lint({
      "schemas/broken.yml": `description: Broken issues

type: object

properties:
  password:
    type: string
  confirmPassword:
    type: string
  code:
    type: string
    issues:
      - key: onString
        conditions:
          input: code
          operator: exists
        message: Never

issues:
  - key: differs
    conditions:
      input: confirmPassword
      operator: notEquals
      valueFrom:
        input: pasword
    path: confirmPassword
    message: The passwords do not match
  - key: differs
    conditions: paying
    path: confirmPasword
    message: Everyone fails
`,
      "schemas/silent.yml": `description: An issue without a message

type: object

properties:
  password:
    type: string

issues:
  - key: noMessage
    conditions:
      input: password
      operator: notExists
`,
      "variables/form.yml": `description: Uses a schema with issues

schema: broken

defaultValue:
  password: a
`,
    });

    expect(errors.map(({ key, at, message }) => [key, at, message])).toEqual(
      expect.arrayContaining([
        ["form", "schema", expect.stringContaining("a variable's schema stays the same")],
        [
          "silent",
          "issues.0.message",
          "An issue needs a `message`, or `issues` nested under it, which it groups under its conditions.",
        ],
      ]),
    );
    const messages = errors
      .filter(({ key }) => key === "broken")
      .map(({ at, message }) => [at, message]);
    expect(messages).toEqual(
      expect.arrayContaining([
        [
          "properties.code.issues",
          "`issues` goes on object nodes only, since its entries compare an object's fields.",
        ],
        [
          "issues.0.conditions.valueFrom.input",
          "`input('pasword')` names no field of this node, whose fields are password, confirmPassword, code. Paths are relative to the node a mutation or an issue sits on.",
        ],
        ["issues.1.key", 'Issue key "differs" is used twice in this node.'],
        [
          "issues.1.conditions",
          "An issue's conditions read at least one `input`, or it would fail every value for everyone they match. They say when a value fails, such as `input('confirmPassword') != input('password')`.",
        ],
        [
          "issues.1.path",
          "`confirmPasword` names no field of this node, whose fields are password, confirmPassword, code. An issue's path is relative to the node it sits on.",
        ],
      ]),
    );
  });

  test("the flags and global variables a delivered schema's conditions read come along", async () => {
    const files = {
      "features/strictNames.yml": `description: Stricter names, rolling out

bucketBy: userId

conditions:
  - feature: namesV2

rules:
  dev:
    - key: everyone
      conditions: "*"
      percentage: 100
  staging:
    - key: everyone
      conditions: "*"
      percentage: 100
  production:
    - key: everyone
      conditions: "*"
      percentage: 100
`,
      "features/namesV2.yml": `description: The new name rules

bucketBy: userId

rules:
  dev:
    - key: everyone
      conditions: "*"
      percentage: 100
  staging:
    - key: everyone
      conditions: "*"
      percentage: 100
  production:
    - key: everyone
      conditions: "*"
      percentage: 100
`,
      "features/unrelated.yml": `description: Read by nothing

bucketBy: userId

rules:
  dev:
    - key: everyone
      conditions: "*"
      percentage: 100
  staging:
    - key: everyone
      conditions: "*"
      percentage: 100
  production:
    - key: everyone
      conditions: "*"
      percentage: 100
`,
      "variables/relaxedNames.yml":
        "description: Relaxed names\n\ntype: boolean\n\ndefaultValue: false\n",
      "schemas/profile.yml": `description: A profile

tags:
  - web

type: object

properties:
  name:
    type: string
    maxLength: 40

mutations:
  production:
    - key: strict
      conditions:
        feature: strictNames
      mutate:
        properties.name.pattern: "^[A-Za-z ]+$"
    - key: relaxed
      conditions:
        variable: relaxedNames
        operator: equals
        value: true
      mutate:
        properties.name.maxLength: 80
`,
      "targets/web.yml": "description: Web\ntag: web\n",
    };
    expect(await lint(files)).toEqual([]);

    const { root, projectConfig, datasource } = createProject(files);
    try {
      const datafile = await getCustomDatafile({
        projectConfig,
        datasource,
        environment: "production",
        tag: "web",
        revision: "1",
      });
      // None of them is tagged web, so before this a target left them out and the conditions never matched.
      expect(Object.keys(datafile.features).sort()).toEqual(["namesV2", "strictNames"]);
      expect(Object.keys(datafile.variables || {})).toEqual(["relaxedNames"]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("an input's operator and value suit the field it reads", async () => {
    const leaf = (conditions: string) => ({
      "schemas/typed.yml": `description: Typed fields

type: object

properties:
  age:
    type: integer
  name:
    type: string
  tags:
    type: array
    items:
      type: string
  start:
    type: string
    format: date-time
  end:
    type: string
    format: date-time

mutations:
  production:
    - key: probe
      conditions:
${indent(conditions)}
      mutate:
        properties.name.maxLength: 10
`,
    });
    const found = async (conditions: string) =>
      (await lint(leaf(conditions))).map(({ at, message }) => [at, message]);
    const at = "mutations.production.0.conditions";

    expect(await found("      input: age\n      operator: startsWith\n      value: x")).toEqual([
      [`${at}.value`, 'Operator "startsWith" can only be used with string-like fields.'],
    ]);
    expect(await found("      input: name\n      operator: greaterThan\n      value: 3")).toEqual([
      [`${at}.value`, 'Operator "greaterThan" can only be used with integer or number fields.'],
    ]);
    expect(await found("      input: age\n      operator: equals\n      value: x")).toEqual([
      [
        `${at}.value`,
        'Value does not match the schema of field "age", which takes a whole number.',
      ],
    ]);
    expect(await found("      input: name\n      operator: includes\n      value: a")).toEqual([
      [`${at}.value`, 'Operator "includes" can only be used with array fields.'],
    ]);
    // Text that is not a date never matches before or after, so a rule written so would report every value or none.
    expect(
      await found("      input: name\n      operator: after\n      value: 2026-01-01"),
    ).toEqual([
      [`${at}.value`, 'Operator "after" can only be used with fields of format date or date-time.'],
    ]);
    expect(
      await found(
        "      input: name\n      operator: before\n      valueFrom:\n        input: end",
      ),
    ).toEqual([
      [
        `${at}.value`,
        'Operator "before" can only be used with fields of format date or date-time.',
      ],
    ]);
    expect(
      await found("      input: end\n      operator: after\n      valueFrom:\n        input: name"),
    ).toEqual([
      [
        `${at}.valueFrom.input`,
        'Field "name" is of another type, so "after" cannot compare "end" with it.',
      ],
    ]);
    expect(
      await found(
        "      input: age\n      operator: equals\n      valueFrom:\n        input: name",
      ),
    ).toEqual([
      [
        `${at}.valueFrom.input`,
        'Field "name" is of another type, so "equals" cannot compare "age" with it.',
      ],
    ]);
    expect(
      await found("      input: name\n      operator: in\n      valueFrom:\n        input: age"),
    ).toEqual([
      [
        `${at}.valueFrom.input`,
        'Field "age" is not an array, so "in" cannot compare "name" with it.',
      ],
    ]);
    expect(
      await found(
        "      input: tags\n      operator: includes\n      valueFrom:\n        input: age",
      ),
    ).toEqual([
      [
        `${at}.valueFrom.input`,
        'Field "age" is of another type than its items, so "includes" cannot compare "tags" with it.',
      ],
    ]);
    // Comparisons that suit their fields lint clean.
    for (const conditions of [
      "      input: end\n      operator: after\n      valueFrom:\n        input: start",
      "      input: name\n      operator: in\n      valueFrom:\n        input: tags",
      "      input: tags\n      operator: includes\n      valueFrom:\n        input: name",
      "      input: age\n      operator: greaterThanOrEquals\n      value: 18",
    ]) {
      expect(await found(conditions)).toEqual([]);
    }
  });

  test("an input leaf's value and flags take what its operator needs, as an attribute leaf's do", async () => {
    const leaf = (conditions: string) => ({
      "schemas/named.yml": `description: A name

type: object

properties:
  name:
    type: string

mutations:
  production:
    - key: probe
      conditions:
${indent(conditions)}
      mutate:
        properties.name.maxLength: 10
`,
    });
    const found = async (conditions: string) =>
      (await lintCoded(leaf(conditions))).map(({ at, message, code }) => ({ at, message, code }));
    const at = "mutations.production.0.conditions";

    expect(await found("      input: name\n      operator: matches\n      value: (a+)+$")).toEqual([
      {
        at: `${at}.value`,
        message:
          'when operator is "matches", value repeats the group "(a+)+", whose repetitions can split the same text in many ways. Most SDKs then take exponential time on short inputs. Make each repetition start or end with a distinct character.',
        code: "regex_backtracking",
      },
    ]);
    expect(
      await found("      input: name\n      operator: notMatches\n      value: (?<x>a)\\k<x>"),
    ).toEqual([
      {
        at: `${at}.value`,
        message:
          'when operator is "notMatches", value must not use lookaround, named groups, noncapturing groups, atomic groups, or inline mode groups in the cross-SDK regex subset',
        code: "unportable_regex",
      },
    ]);
    expect(
      await found(
        "      input: name\n      operator: matches\n      value: ^a\n      regexFlags: gy",
      ),
    ).toEqual([
      {
        at: `${at}.regexFlags`,
        message: "regexFlags must contain unique characters from the cross-SDK set: g, i, m, s",
        code: "custom",
      },
    ]);
    expect(
      await found("      input: name\n      operator: equals\n      value: a\n      regexFlags: i"),
    ).toEqual([
      {
        at: `${at}.regexFlags`,
        message: 'when operator is neither "matches" nor "notMatches", regexFlags are not needed',
        code: "custom",
      },
    ]);
    expect(await found("      input: name\n      operator: in\n      value: abc")).toEqual([
      {
        at: `${at}.value`,
        message: 'when operator is "in", value must be a list of strings or of numbers',
        code: "custom",
      },
    ]);
    expect(await found("      input: name\n      operator: exists\n      value: abc")).toEqual([
      {
        at: `${at}.value`,
        message: 'when operator is "exists", value is not needed',
        code: "custom",
      },
    ]);
    // Beside valueFrom, flags are still for the pattern operators only.
    expect(
      await found(
        "      input: name\n      operator: equals\n      valueFrom:\n        input: name\n      regexFlags: i",
      ),
    ).toEqual([
      {
        at: `${at}.regexFlags`,
        message: 'when operator is neither "matches" nor "notMatches", regexFlags are not needed',
        code: "custom",
      },
    ]);
    // Leaves that suit their operators lint clean.
    for (const conditions of [
      "      input: name\n      operator: matches\n      value: ^[a-z]+$\n      regexFlags: i",
      "      input: name\n      operator: in\n      value: [ada, grace]",
      "      input: name\n      operator: exists",
    ]) {
      expect(await found(conditions)).toEqual([]);
    }
  });

  test("an input leaf's pattern keeps to the strict rules, in trees and in expressions, and an attribute's does not", async () => {
    const form = (conditions: string) => ({
      "schemas/named.yml": `description: A name

type: object

properties:
  name:
    type: string

mutations:
  production:
    - key: probe
      conditions: ${conditions}
      mutate:
        properties.name.maxLength: 10
`,
    });
    const found = async (conditions: string) =>
      (await lintCoded(form(conditions))).map(({ code, message, line, column }) => ({
        code,
        message,
        line,
        column,
      }));
    const line = 12;
    const column = "      conditions: ".length + 1;

    const strict =
      'repeats the group "(a{1,3})+", whose repetitions can split the same text in many ways. Most SDKs then take exponential time on short inputs. Make each repetition start or end with a distinct character.';
    expect(await found("{ input: name, operator: matches, value: '^(a{1,3})+$' }")).toEqual([
      {
        code: "regex_backtracking",
        message: `when operator is "matches", value ${strict}`,
        line: undefined,
        column: undefined,
      },
    ]);
    // An expression's leaf is reported at its place in the expression.
    const expression = "input('name') matches /^(a{1,3})+$/";
    expect(await found(`"${expression}"`)).toEqual([
      expect.objectContaining({
        code: "regex_backtracking",
        line,
        column: column + 1 + expression.indexOf("/^"),
      }),
    ]);
    expect(await found(`"input('name') matches /(?<x>a)\\\\k<x>/"`)).toEqual([
      expect.objectContaining({ code: "unportable_regex", line }),
    ]);
    // The context is the application's own, so an attribute's pattern keeps the rules features have.
    expect(await found('"country matches /^(a{1,3})+$/"')).toEqual([]);
  });

  test("a delivered schema's input leaf patterns keep to what every SDK reads alike, each reported once", async () => {
    const form = (tags: string, conditions: string) => ({
      "schemas/named.yml": `description: A name
${tags}
type: object

properties:
  name:
    type: string

issues:
  - key: probe
    conditions: ${conditions}
    path: name
    message: Not that name
`,
    });
    const found = async (tags: string, conditions: string) =>
      (await lintCoded(form(tags, conditions))).map(({ code, at, message, line }) => ({
        code,
        at,
        message,
        line,
      }));
    const web = "\ntags:\n  - web\n";

    // `\\b` is in the conditions' subset, and outside what delivered patterns keep to.
    const boundary = "\"input('name') matches /\\\\bword\\\\b/\"";
    expect(await found("", boundary)).toEqual([]);
    expect(await found(web, boundary)).toEqual([
      {
        code: "unportable_regex",
        at: "issues.0.conditions.value",
        message:
          'The pattern of `matches` must not use `\\b`, since SDKs count different characters as letters at a word boundary in the cross-SDK regex subset, since target "web" delivers this schema to applications.',
        line: 14,
      },
    ]);
    // Condition lint reports a pattern that backtracks, so delivery does not report it again.
    expect(await found(web, "\"input('name') matches /^(a|b|ab)*c$/\"")).toEqual([
      expect.objectContaining({ code: "regex_backtracking", at: "issues.0.conditions.value" }),
    ]);
  });

  test("a mutation cannot change a node's type, by its own path or in a node it writes", async () => {
    const errors = await lint({
      "schemas/product.yml": `description: A product form

type: object

properties:
  kind:
    type: string
    enum: [simple, rich]
  age:
    type: string
  type:
    type: string
    enum: [home, work]
  address:
    type: object
    properties:
      city:
        type: string
  home:
    schema: place

messages:
  age:
    type: Enter your age

mutations:
  production:
    - key: wording
      conditions: input('kind') == 'simple'
      mutate:
        messages.age.type: Enter your age in years
    - key: fieldNamedType
      conditions: input('kind') == 'simple'
      mutate:
        properties.type:
          type: string
          enum: [home]
        properties.type.maxLength: 4
    - key: sameType
      conditions: input('kind') == 'rich'
      mutate:
        properties.age:
          type: string
          maxLength: 3
        properties.home:
          schema: placeNext
    - key: ownType
      conditions: input('kind') == 'rich'
      mutate:
        properties.age.type: number
    - key: field
      conditions: input('kind') == 'rich'
      mutate:
        properties.age:
          type: number
    - key: inside
      conditions: input('kind') == 'rich'
      mutate:
        properties.address:
          type: object
          properties:
            city:
              type: number
    - key: reference
      conditions: input('kind') == 'rich'
      mutate:
        properties.home.schema: name
`,
      "schemas/place.yml":
        "description: A place\n\ntype: object\n\nproperties:\n  city:\n    type: string\n",
      "schemas/placeNext.yml":
        "description: A newer place\n\ntype: object\n\nproperties:\n  city:\n    type: string\n",
      "schemas/name.yml": "description: A name\n\ntype: string\n",
    });

    const rule =
      "A mutation cannot change a `type`, so a field's type is the same whatever matches, for reading form data and for generated types.";
    expect(errors.filter(({ key }) => key === "product")).toEqual([
      { key: "product", at: "mutations.production.3.mutate.properties.age.type", message: rule },
      {
        key: "product",
        at: "mutations.production.4.mutate.properties.age",
        message: `${rule} It writes type "number" at \`properties.age\`, which has type "string".`,
      },
      {
        key: "product",
        at: "mutations.production.5.mutate.properties.address",
        message: `${rule} It writes type "number" at \`properties.address.properties.city\`, which has type "string".`,
      },
      {
        key: "product",
        at: "mutations.production.6.mutate.properties.home.schema",
        message: `${rule} It writes type "string" at \`properties.home\`, which has type "object".`,
      },
    ]);
  });

  test("a mutation that cannot apply is reported at its mutate, and the rest of the file is still checked", async () => {
    const errors = await lint({
      "schemas/form.yml": `description: A form

type: object

properties:
  name:
    type: string
    maxLength: 10
  tags:
    type: array
    items:
      type: string

required: [name]

mutations:
  production:
    - key: appendToNumber
      conditions: input('name') exists
      mutate:
        properties.name.maxLength:append: 3
    - key: keyOfList
      conditions: input('name') exists
      mutate:
        required.first: name
    - key: nothing
      conditions: input('name') exists
      mutate: null
    - key: number
      conditions: input('name') exists
      mutate: 5
    - key: group
      conditions: input('name') exists
      mutate:
        properties.name.maxLength: 20
      mutations:
        - key: appendLater
          conditions: input('name') exists
          mutate:
            properties.name.maxLength:append: 1
    - key: checkedStill
      conditions: input('name') exists
      mutate:
        properties.tags.minItems: -1
`,
    });

    const notMap =
      "`mutate` must be a map from paths to the values they set, such as `properties.displayName.maxLength: 60`, or a list of such maps.";
    expect(errors.filter(({ key }) => key === "form")).toEqual([
      {
        key: "form",
        at: "mutations.production.0.mutate",
        message:
          'With mutation "appendToNumber", `properties.name.maxLength:append` cannot apply, since what it reaches is not a list.',
      },
      {
        key: "form",
        at: "mutations.production.1.mutate",
        message:
          'With mutation "keyOfList", `required.first` cannot apply, since what it reaches is not a map.',
      },
      { key: "form", at: "mutations.production.2.mutate", message: notMap },
      { key: "form", at: "mutations.production.3.mutate", message: notMap },
      {
        key: "form",
        at: "mutations.production.4.mutations.0.mutate",
        message:
          'With mutation "appendLater", `properties.name.maxLength:append` cannot apply, since what it reaches is not a list.',
      },
      // The mutations after one that cannot apply are still checked.
      {
        key: "form",
        at: "mutations.production.5",
        message:
          'With mutation "checkedStill", the schema fails: Must be a whole number of zero or more. (at properties.tags.minItems)',
      },
    ]);
  });

  test("a mutation that cannot apply after the others is reported at its own mutate", async () => {
    const errors = await lint({
      "schemas/form.yml": `description: A form

type: object

properties:
  name:
    type: string
    enum: [a, b]

mutations:
  production:
    - key: replaced
      conditions: input('name') exists
      mutate:
        properties.name.enum: c
    - key: appended
      conditions: input('name') exists
      mutate:
        properties.name.enum:append: c
`,
    });
    expect(errors.filter(({ key }) => key === "form")).toEqual([
      expect.objectContaining({ at: "mutations.production.0" }),
      {
        key: "form",
        at: "mutations.production.1.mutate",
        message:
          'With every mutation applied, `properties.name.enum:append` of mutation "appended" cannot apply, since what it reaches is not a list.',
      },
    ]);
  });

  test("a mutation that reaches nothing once the others have applied, or past a list's end, is reported", async () => {
    const errors = await lint({
      "schemas/form.yml": `description: A form

type: object

properties:
  name:
    type: string
    pattern: ^[a-z]+$
  plan:
    oneOf:
      - const: a
      - const: b

required: [name]

mutations:
  production:
    - key: relaxed
      conditions: input('name') exists
      mutate:
        properties.name.pattern:remove: true
    - key: stricter
      conditions: input('name') exists
      mutate:
        properties.name.pattern: ^[a-z]{2,}$
    - key: farItem
      conditions: input('name') exists
      mutate:
        required[2]: plan
    - key: nextItem
      conditions: input('name') exists
      mutate:
        required[1]: plan
`,
    });
    expect(errors.filter(({ key }) => key === "form")).toEqual([
      {
        key: "form",
        at: "mutations.production.2.mutate.required[2]",
        message:
          "`required[2]` reaches nothing: `required[2]` is not there. The list has 1 item, so a new one goes at `required[1]`. A mutation changes what exists, and creates no objects on the way.",
      },
    ]);
  });

  test("a mutation that reaches what another took away, with every mutation applied, is reported", async () => {
    const errors = await lint({
      "schemas/form.yml": `description: A form

type: object

properties:
  name:
    type: string
    pattern: ^[a-z]+$

mutations:
  production:
    - key: relaxed
      conditions: input('name') exists
      mutate:
        properties.name.pattern:remove: true
    - key: lengthOnly
      conditions: input('name') exists
      mutate:
        properties.name:remove: true
    - key: stricter
      conditions: input('name') exists
      mutate:
        properties.name.minLength: 2
`,
    });
    expect(errors.filter(({ key }) => key === "form")).toEqual([
      {
        key: "form",
        at: "mutations.production.2.mutate",
        message:
          'With every mutation applied, `properties.name.minLength` of mutation "stricter" cannot apply, since `properties.name` is not there.',
      },
    ]);
  });

  test("a list of mutations that is not one says so", async () => {
    const errors = await lint({
      "schemas/form.yml": `description: A form

type: object

properties:
  name:
    type: string
    mutations: null

mutations: null
`,
    });
    const message =
      "`mutations` must be a list of mutations, or at a schema's root a list per environment.";
    expect(errors.filter(({ key }) => key === "form")).toEqual([
      { key: "form", at: "properties.name.mutations", message },
      { key: "form", at: "mutations", message },
    ]);
  });

  test("names no path can address or objects inherit are reserved in schemas, and attributes keep their rules", async () => {
    const errors = await lintCoded({
      "schemas/form.yml": `description: A form

type: object

annotationsSchema:
  type: object
  properties:
    help.text:
      type: string

properties:
  name:
    type: string
  "2024":
    type: string
  address.city:
    type: string
  toString:
    type: string

mutations:
  production:
    - key: v1.2
      conditions: input('name') exists
      mutate:
        properties.valueOf:
          type: string
    - key: tags
      conditions: input('name') exists
      mutate:
        properties.tags:
          type: object
          properties:
            "*":
              type: string

issues:
  - key: "[name]"
    conditions: input('name') == 'x'
    path: name
    message: Not that name
`,
      "schemas/2024.yml": "description: A year\n\ntype: string\n",
      "schemas/toString.yml": "description: Text\n\ntype: string\n",
      "schemas/forms/signUp.yml": "description: Namespaced\n\ntype: string\n",
      "attributes/profile.yml": `description: A profile

type: object

properties:
  "2024":
    type: string
  a*b:
    type: string
`,
    });

    expect(errors.map(({ key, at, code, message }) => ({ key, at, code, message }))).toEqual([
      {
        key: "2024",
        at: "",
        code: "reserved_name",
        message:
          'Schema key "2024" is reserved because a name of digits only reads as a list index in paths, and as a number in YAML. Choose another name.',
      },
      {
        key: "form",
        at: "properties.2024",
        code: "reserved_name",
        message:
          'Field name "2024" is reserved because a name of digits only reads as a list index in paths, and as a number in YAML. Choose another name.',
      },
      {
        key: "form",
        at: "properties.address.city",
        code: "reserved_name",
        message:
          'Field name "address.city" is reserved because "." has a meaning of its own in paths, so no path can name it. Choose another name.',
      },
      {
        key: "form",
        at: "properties.toString",
        code: "reserved_name",
        message:
          'Field name "toString" is reserved because JavaScript objects inherit it. Choose another name.',
      },
      {
        key: "form",
        at: "annotationsSchema.properties.help.text",
        code: "reserved_name",
        message:
          'Field name "help.text" is reserved because "." has a meaning of its own in paths, so no path can name it. Choose another name.',
      },
      {
        key: "form",
        at: "mutations.production.0.key",
        code: "reserved_name",
        message:
          'Mutation key "v1.2" is reserved because "." has a meaning of its own in paths, so no path can name it. Choose another name.',
      },
      {
        key: "form",
        at: "issues.0.key",
        code: "reserved_name",
        message:
          'Issue key "[name]" is reserved because "[" has a meaning of its own in paths, so no path can name it. Choose another name.',
      },
      // Fields a mutation adds, by its path or in a node it writes.
      {
        key: "form",
        at: "mutations.production.0",
        code: "reserved_name",
        message:
          'With mutation "v1.2", the schema fails: Field name "valueOf" is reserved because JavaScript objects inherit it. Choose another name. (at properties.valueOf)',
      },
      {
        key: "form",
        at: "mutations.production.1",
        code: "reserved_name",
        message:
          'With mutation "tags", the schema fails: Field name "*" is reserved because "*" has a meaning of its own in paths, so no path can name it. Choose another name. (at properties.tags.properties.*)',
      },
      {
        key: "toString",
        at: "",
        code: "reserved_name",
        message:
          'Schema key "toString" is reserved because JavaScript objects inherit it. Choose another name.',
      },
    ]);
  });

  test("nested mutations and issues lint clean, and reach the datafile flat", async () => {
    const files = {
      "schemas/checkout.yml": `description: Checkout

tags:
  - web

type: object

properties:
  accountType:
    type: string
    enum: [personal, business]
  country:
    type: string
  taxId:
    type: string
  shippingCountry:
    type: string
  billingCountry:
    type: string

required: [accountType]

mutations:
  production:
    - key: business
      conditions: input('accountType') == 'business'
      mutate:
        required:appendUnique: taxId
      mutations:
        - key: germanBusiness
          conditions: input('country') == 'DE'
          mutate:
            properties.taxId.pattern: "^DE[0-9]{9}$"

    - key: paying
      conditions: paying
      mutations:
        - key: payingVat
          conditions: input('accountType') == 'business'
          mutate:
            properties.taxId.minLength: 11

issues:
  - key: dutch
    conditions: country == 'nl'
    issues:
      - key: shipsElsewhere
        conditions: input('shippingCountry') != input('billingCountry')
        path: shippingCountry
        message: We ship Dutch orders to the billing country only
`,
    };
    expect(await lint(files)).toEqual([]);

    const { root, projectConfig, datasource } = createProject(files);
    try {
      const datafile = await getCustomDatafile({
        projectConfig,
        datasource,
        environment: "production",
        tag: "web",
        revision: "1",
      });
      const checkout = datafile.schemas!.checkout as any;
      const conditions = (entry: any) => JSON.parse(entry.conditions);

      // A child comes after its parent, its conditions joined with its parent's, and a parent that only groups applies nothing.
      expect(checkout.mutations.map((mutation: any) => mutation.key)).toEqual([
        "business",
        "germanBusiness",
        "payingVat",
      ]);
      expect(conditions(checkout.mutations[1])).toEqual([
        { input: "accountType", operator: "equals", value: "business" },
        { input: "country", operator: "equals", value: "DE" },
      ]);
      expect(conditions(checkout.mutations[2])).toEqual([
        "paying",
        { input: "accountType", operator: "equals", value: "business" },
      ]);
      expect(checkout.issues.map((entry: any) => entry.key)).toEqual(["shipsElsewhere"]);
      expect(conditions(checkout.issues[0])).toEqual([
        { attribute: "country", operator: "equals", value: "nl" },
        { input: "shippingCountry", operator: "notEquals", valueFrom: { input: "billingCountry" } },
      ]);

      // The package validates the flat lists, and an issue names the nested mutation that set its rule.
      const f = createFeaturevisor({ datafile, logLevel: "fatal" });
      const s = createSchemas(f);
      const german = { accountType: "business", country: "DE", taxId: "NL123456789" };
      expect(
        s.validate("checkout", german).issues!.map(({ code, mutation }) => [code, mutation]),
      ).toEqual([["pattern", "germanBusiness"]]);
      expect(s.validate("checkout", { ...german, country: "GB" }).issues).toBeUndefined();
      const shipping = { accountType: "personal", shippingCountry: "DE", billingCountry: "NL" };
      expect(s.validate("checkout", shipping).issues).toBeUndefined();
      expect(
        s
          .validate("checkout", shipping, { context: { country: "nl" } })
          .issues!.map(({ params }) => params.refine),
      ).toEqual(["shipsElsewhere"]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("lint checks nested mutations after the ones around them, and keys across the tree", async () => {
    const errors = await lint({
      "schemas/form.yml": `description: A form

type: object

properties:
  name:
    type: string
  password:
    type: string

mutations:
  production:
    - key: named
      conditions: input('name') exists
      mutate:
        properties.nickname:
          type: string
      mutations:
        - key: shortNickname
          conditions: input('name') == 'Ada'
          mutate:
            properties.nickname.maxLength: 3
        - key: named
          conditions: plan == 'paid'
          mutate:
            properties.nickame.maxLength: 9
        - key: nothing
          conditions: plan == 'free'

issues:
  - key: dutch
    conditions: country == 'nl'
    path: name
    issues:
      - key: guardOnly
        conditions: plan == 'paid'
        message: Everyone fails
`,
    });

    expect(errors.map(({ at, message }) => [at, message])).toEqual([
      [
        "mutations.production.0.mutations.1.key",
        'Mutation key "named" is used twice in this node.',
      ],
      [
        "mutations.production.0.mutations.1.mutate.properties.nickame.maxLength",
        '`properties.nickame.maxLength` reaches nothing: `properties.nickame` is not there. Did you mean "nickname"? A mutation changes what exists, and creates no objects on the way.',
      ],
      [
        "mutations.production.0.mutations.2.mutate",
        "A mutation needs a `mutate`, or `mutations` nested under it, which it groups under its conditions.",
      ],
      [
        "issues.0.path",
        "An issue's `path` says where its `message` goes, so an entry that only groups others takes none.",
      ],
      [
        "issues.0.issues.0.conditions",
        "An issue's conditions read at least one `input`, or it would fail every value for everyone they match. They say when a value fails, such as `input('confirmPassword') != input('password')`.",
      ],
    ]);
  });

  test("a mutation cannot change mutations or issues, while a field may be named either", async () => {
    const errors = await lint({
      "schemas/form.yml": `description: A form

type: object

properties:
  issues:
    type: string
  invites:
    type: array
    items:
      type: object
      properties:
        role:
          type: string
        name:
          type: string

messages:
  issues:
    required: Say what went wrong

mutations:
  dev:
    - key: devRows
      conditions: "*"
      mutate:
        properties.invites.items.mutations:append:
          key: adminName
          conditions:
            - input: role
              operator: equals
              value: admin
          mutate:
            properties.name.minLength: 5

  production:
    - key: rows
      conditions: input('issues') exists
      mutate:
        properties.invites.items.issues:append:
          key: named
          conditions: input('name') == 'Ada'
          path: name
          message: Ada is taken
        properties.issues.maxLength: 9
        messages.issues.required: Tell us what went wrong
    - key: team
      conditions: plan == 'paid'
      mutate:
        properties.team:
          type: object
          properties:
            size:
              type: number
          mutations:
            - key: big
              conditions: input('size') > 9
              mutate:
                properties.size.maximum: 99
`,
    });

    const message =
      "A mutation cannot change `mutations` or `issues`, which apply when validating as the datafile compiles them. Write them on the node they belong to, where their conditions read its fields.";
    expect(
      errors.filter(({ key }) => key === "form").map(({ at, message }) => [at, message]),
    ).toEqual([
      ["mutations.dev.0.mutate.properties.invites.items.mutations:append", message],
      ["mutations.production.0.mutate.properties.invites.items.issues:append", message],
      ["mutations.production.1.mutate.properties.team", message],
    ]);
  });

  test("mutations and issues are a list for every environment, or at the root a list per environment", async () => {
    const withoutEnvironments = await lint({
      "featurevisor.config.js": `module.exports = ${JSON.stringify({ tags: ["web"], conditionExpressions: true })};`,
      "schemas/signUp.yml": `description: A sign up form\n\ntype: object\n\nmutations:\n  dev: []\n\nissues:\n  dev: []\n`,
    });
    expect(withoutEnvironments.map(({ message }) => message)).toEqual([
      "Listing mutations by environment needs a project with environments, so this schema's `mutations` are a list. In a project with sets, each set has its own schema files.",
      "Listing issues by environment needs a project with environments, so this schema's `issues` are a list. In a project with sets, each set has its own schema files.",
    ]);

    // At the root, a list is the same in every environment, and a map lists them per environment.
    const lists = await lint({
      "schemas/form.yml": `description: A form

type: object

properties:
  name:
    type: string
  email:
    type: string

mutations:
  - key: everywhere
    conditions: "*"
    mutate:
      properties.name.maxLength: 80

issues:
  - key: nameIsEmail
    conditions: input('name') == input('email')
    path: name
    message: Choose another name
`,
      "schemas/account.yml": `description: An account

type: object

properties:
  name:
    type: string
  email:
    type: string

mutations:
  production: []

issues:
  staging:
    - key: nameIsEmail
      conditions: input('name') == input('email')
      path: name
      message: Choose another name

  production: []
`,
    });
    expect(lists).toEqual([]);

    const misplaced = await lint({
      "schemas/form.yml": `description: A form

type: object

properties:
  name:
    type: string
    mutations:
      production: []
  address:
    type: object
    properties:
      city:
        type: string
    issues:
      production: []

issues:
  qa: []
`,
    });
    expect(misplaced.map(({ at, message }) => [at, message])).toEqual([
      ["issues.qa", 'Unknown environment "qa". Environments: dev, staging, production.'],
      [
        "properties.name.mutations",
        "Only a schema's root lists its mutations by environment. A field's mutations are a list, the same in every environment.",
      ],
      [
        "properties.address.issues",
        "Only a schema's root lists its issues by environment. A field's issues are a list, the same in every environment.",
      ],
    ]);
  });

  test("each environment's list of issues is checked as any list", async () => {
    const errors = await lint({
      "schemas/form.yml": `description: A form

type: object

properties:
  name:
    type: string

issues:
  staging:
    - key: nameTaken
      conditions: input('nickname') exists
      path: name
      message: Taken

  production:
    - key: nameTaken
      conditions: input('name') == 'Ada'
      path: nickname
      message: Taken
`,
    });
    expect(errors.map(({ at }) => at)).toEqual([
      "issues.staging.0.conditions.input",
      "issues.production.0.path",
    ]);
  });

  test("an input leaf goes only in a schema's mutations", async () => {
    const errors = await lint({
      "features/checkout.yml": `description: Checkout

tags:
  - web

bucketBy: userId

rules:
  dev:
    - key: everyone
      conditions: "*"
      percentage: 100
  staging:
    - key: everyone
      conditions: "*"
      percentage: 100
  production:
    - key: inputs
      conditions:
        input: accountType
        operator: equals
        value: business
      percentage: 100
`,
    });

    expect(errors.map(({ key, message }) => ({ key, message }))).toEqual([
      {
        key: "checkout",
        message:
          "`input` reads the value a schema validates, so it goes only in a schema's mutations and issues.",
      },
    ]);
  });
});

describe("what mutations write", () => {
  const profile = `description: A profile

tags:
  - web

type: object

properties:
  country:
    type: string

mutations:
  production:
    - key: withAddress
      conditions: input('country') == 'de'
      mutate:
        properties.address:
          schema: address
`;
  const address = `description: An address

type: object

properties:
  city:
    type: string
  postcode:
    type: string

required: [city]
`;

  test("a schema a mutation references is delivered with the one it changes", async () => {
    const { root, projectConfig, datasource } = createProject({
      "schemas/profile.yml": profile,
      "schemas/address.yml": address,
    });
    try {
      const datafile = await getCustomDatafile({
        projectConfig,
        datasource,
        environment: "production",
        tag: "web",
        revision: "1",
      });
      expect(Object.keys(datafile.schemas!).sort()).toEqual(["address", "profile", "signUp"]);

      const s = createSchemas(createFeaturevisor({ datafile, logLevel: "fatal" }));
      expect(s.validate("profile", { country: "de", address: { city: "Berlin" } }).issues).toBe(
        undefined,
      );
      expect(
        // An optional object with nothing in it is not there, so the address holds a postcode.
        (s.validate("profile", { country: "de", address: { postcode: "10115" } }).issues || []).map(
          (issue) => issue.code,
        ),
      ).toEqual(["required"]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("a mutation that references a schema nobody defines fails lint", async () => {
    const errors = await lint({ "schemas/profile.yml": profile });
    expect(errors.filter(({ key }) => key === "profile").length).toBeGreaterThan(0);
  });

  test("a default a mutation breaks is reported even when another field's path reads the same", async () => {
    const errors = await lint({
      "schemas/form.yml": `description: A form

type: object

properties:
  a.properties.b:
    type: number
    annotations:
      default: text
  a:
    type: object
    properties:
      b:
        type: string
        annotations:
          default: long

mutations:
  production:
    - key: short
      conditions: input('a.b') exists
      mutate:
        properties.a.properties.b.maxLength: 1
`,
    });

    expect(
      errors
        .filter(({ key }) => key === "form")
        .map(({ message }) => message)
        .filter((message) => message.includes("does not pass its field's rules")),
    ).toEqual([
      'With mutation "short", the `default` at properties.a.properties.b.annotations.default does not pass its field\'s rules.',
    ]);
  });
});

describe("what a referenced schema already says", () => {
  const vocabulary =
    "description: Words\n\ntype: object\n\nproperties:\n  autocomplete:\n    type: string\n";
  const address = `description: An address

annotationsSchema:
  schema: words

type: object

properties:
  city:
    type: string
    annotations:
      autocomplete: city
      default: 12
  floor:
    type: number
    messages:
      maxLength: Too long
  size:
    type: number
    minLength: 2
  limit:
    type: number
    maximum:
      attribute: plan

required:
  - city
`;
  const order = (mutate: string) => `description: An order

tags:
  - web

type: object

properties:
  billing:
    schema: address

mutations:
  production:
    - key: change
      conditions: "*"
      mutate:
${mutate
  .split("\n")
  .map((line) => `        ${line}`)
  .join("\n")}
`;
  const withAddress = (mutate: string) => ({
    "schemas/words.yml": vocabulary,
    "schemas/address.yml": address,
    "schemas/order.yml": order(mutate),
  });
  /** What lint says of the order, errors and warnings, and of every file with its key. */
  const blamed = async (mutate: string) => {
    const { root, projectConfig, datasource } = createProject(withAddress(mutate));
    try {
      const deps = { rootDirectoryPath: root, projectConfig, datasource, options: {} };
      const result = await lintProject(deps as any, { json: true });
      return [...result.errors, ...result.warnings]
        .filter(({ key }) => key === "order")
        .map(({ message }) => message);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  };

  test("a mutation is not blamed for the content of a schema it goes into", async () => {
    // The address has faults of its own, which its own file reports: a default, a read, a rule and a message.
    expect(await blamed("properties.billing.required: []")).toEqual([]);
  });

  test("a mutation that writes a fault into a schema it goes into is still blamed", async () => {
    const messages = await blamed(
      "properties.billing.properties.city.annotations.help: Where\nproperties.billing.properties.city.annotations.title: 5",
    );
    expect(messages).toEqual([
      expect.stringContaining("Unknown annotation `help`"),
      expect.stringContaining("`title` must be text"),
    ]);
  });
});

describe("whose words a mutation may write inside a schema it goes into", () => {
  const words = (names: string[], required: string[] = []) =>
    `description: Words\n\ntype: object\n\nproperties:\n${names
      .map((name) => `  ${name}:\n    type: string\n`)
      .join("")}${required.length > 0 ? `\nrequired: [${required.join(", ")}]\n` : ""}`;
  const address = (vocabulary: string) => `description: An address
${vocabulary}
type: object

properties:
  city:
    type: string
    annotations:
      autocomplete: city
`;
  const order = (mutate: string) => `description: An order

tags:
  - web

annotationsSchema:
  schema: outerWords

type: object

properties:
  billing:
    schema: address
    annotations:
      tone: plain

mutations:
  production:
    - key: change
      conditions: "*"
      mutate:
        ${mutate}
`;
  const blamed = async (address: string, mutate: string, vocabularies = {}) => {
    const { root, projectConfig, datasource } = createProject({
      "schemas/outerWords.yml": words(["tone"]),
      "schemas/innerWords.yml": words(["autocomplete", "hint"]),
      "schemas/needsWords.yml": words(["autocomplete"], ["autocomplete"]),
      "schemas/address.yml": address,
      "schemas/order.yml": order(mutate),
      ...vocabularies,
    });
    try {
      const deps = { rootDirectoryPath: root, projectConfig, datasource, options: {} };
      const result = await lintProject(deps as any, { json: true });
      return [...(result.errors || []), ...(result.warnings || [])]
        .filter(({ key }) => key === "order")
        .map(({ message }) => message);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  };
  const own = address("\nannotationsSchema:\n  schema: innerWords\n");

  test("a word the referenced schema declares passes, and one only the outer file declares does not", async () => {
    expect(await blamed(own, "properties.billing.properties.city.annotations.hint: Where")).toEqual(
      [],
    );
    expect(await blamed(own, "properties.billing.properties.city.annotations.tone: loud")).toEqual([
      expect.stringContaining("Unknown annotation `tone`. `annotationsSchema` declares"),
    ]);
  });

  test("the reference itself keeps the outer file's words", async () => {
    expect(await blamed(own, "properties.billing.annotations.tone: loud")).toEqual([]);
  });

  test("what the referenced schema's vocabulary requires is asked of what a mutation writes", async () => {
    const needs = `description: An address

annotationsSchema:
  schema: needsWords

type: object

annotations:
  autocomplete: address

properties:
  city:
    type: string
    annotations:
      autocomplete: city
`;
    expect(
      await blamed(needs, "properties.billing.properties.city.annotations.tone: loud"),
    ).toEqual([expect.stringContaining("Unknown annotation `tone`")]);
    expect(await blamed(needs, "properties.billing.properties.zip: { type: string }")).toEqual([
      expect.stringContaining("`annotationsSchema` requires `autocomplete`"),
    ]);
  });

  test("a schema without a vocabulary is named", async () => {
    expect(
      await blamed(address(""), "properties.billing.properties.city.annotations.tone: loud"),
    ).toEqual([expect.stringContaining("schema `address` has no `annotationsSchema`")]);
  });
});

describe("a condition that compares with a value a mutation allows", () => {
  const order = (value: string, field = "method") => ({
    "schemas/order.yml": `description: An order

type: object

properties:
  method:
    type: string
    enum: [card, bank]
  size:
    type: integer
    maximum: 5
  note:
    schema: word
  plan:
    type: string
    enum: [free, paid]

mutations:
  production:
    - key: more
      conditions: "*"
      mutate:
        properties.method.enum:append: cash
        properties.size.maximum: 9
        properties.note.enum:append: two

issues:
  - key: odd
    conditions:
      - input: ${field}
        operator: equals
        value: ${value}
    message: No
`,
    "schemas/word.yml": "description: A word\n\ntype: string\nenum: [one]\n",
  });
  const messages = async (files: Record<string, string>) =>
    (await lint(files)).map(({ message }) => message);

  test("passes, as does one above a limit a mutation raises", async () => {
    expect(await messages(order("cash"))).toEqual([]);
    expect(await messages(order("8", "size"))).toEqual([]);
    expect(await messages(order("two", "note"))).toEqual([]);
  });

  test("still has to be of the field's type", async () => {
    expect(await messages(order("3"))).toEqual([
      expect.stringContaining('Value does not match the schema of field "method"'),
    ]);
  });

  test("is checked in full where no mutation writes the field", async () => {
    expect(await messages(order("fere", "plan"))).toEqual([
      expect.stringContaining('Value does not match the schema of field "plan"'),
    ]);
  });
});

describe("what lint says to common mistakes", () => {
  const messages = async (body: string) =>
    (
      await lint({
        "schemas/order.yml": `description: An order\n\ntype: object\n\n${body}`,
      })
    ).map(({ message }) => message);
  const fields =
    "properties:\n  method:\n    type: string\n    enum: [card, bank]\n  size:\n    type: integer\n    maximum: 5\n  code:\n    type: string\n    minLength: 2\n";
  const issue = (input: string, value: string, operator = "equals") =>
    `${fields}issues:\n  - key: odd\n    conditions:\n      - input: ${input}\n        operator: ${operator}\n        value: ${value}\n    message: No\n`;
  const mismatch = (field: string, taken: string) => [
    `Value does not match the schema of field "${field}", which takes ${taken}.`,
  ];

  test("a value the field never takes names the rule and what it takes", async () => {
    expect(await messages(issue("method", "cash"))).toEqual(mismatch("method", '"card" or "bank"'));
    expect(await messages(issue("size", "9"))).toEqual(mismatch("size", "at most 5"));
    expect(await messages(issue("size", "x"))).toEqual(mismatch("size", "a whole number"));
    expect(await messages(issue("code", "x"))).toEqual(mismatch("code", "at least 2 characters"));
    expect(await messages(issue("method", "[card, cash]", "in"))).toEqual([
      'Value at index 1 does not match the schema of field "method", which takes "card" or "bank".',
    ]);
  });

  test("many choices are cut to a few", async () => {
    const many = "properties:\n  country:\n    type: string\n    enum: [a, b, c, d, e, f, g, h]\n";
    expect(
      await messages(
        `${many}issues:\n  - key: odd\n    conditions:\n      - input: country\n        operator: equals\n        value: x\n    message: No\n`,
      ),
    ).toEqual(mismatch("country", '"a", "b", "c", "d", "e" or 3 more'));
  });

  test("a mutation or an issue without its dash is told it is a list", async () => {
    expect(
      await messages(
        `${fields}mutations:\n  key: a\n  conditions: "*"\n  mutate:\n    properties.size.maximum: 9\n`,
      ),
    ).toEqual(["`mutations` is a list. Start each mutation with `- key:`."]);
    expect(
      await messages(`${fields}issues:\n  key: a\n  conditions: "*"\n  message: No\n`),
    ).toEqual(["`issues` is a list. Start each issue with `- key:`."]);
  });

  test("`required` on a field, or among the fields, is told where it goes", async () => {
    expect(await messages("properties:\n  a:\n    type: string\n    required: true\n")).toEqual([
      "`required` goes on the object, as a list of its field names, such as `required: [a]`.",
    ]);
    for (const keyword of ["required", "issues", "mutations"])
      expect(await messages(`properties:\n  a:\n    type: string\n  ${keyword}: [a]\n`)).toEqual([
        `\`${keyword}\` is read as a field here, since it sits under \`properties\`. Move it out one level.`,
      ]);
  });

  test("an entry without conditions, and an unknown operation, say what to write", async () => {
    expect(await messages(`${fields}issues:\n  - key: a\n    message: No\n`)).toEqual([
      'Missing required `conditions`. Add them, or `"*"` to apply to everyone.',
    ]);
    expect(
      await messages(
        `${fields}mutations:\n  - key: a\n    conditions: "*"\n    mutate:\n      required:push: size\n`,
      ),
    ).toEqual([
      expect.stringContaining(
        'Invalid mutation notation: required:push. An operation is ":append", ":prepend", ":appendUnique", ":removeValue", ":before", ":after" or ":remove"',
      ),
    ]);
  });

  test("other ways to say a value can be null are pointed at `oneOf`", async () => {
    const hint = "To let a value be null, write `oneOf` with a branch `const: null`.";
    for (const rules of [
      "type: string\n    nullable: true",
      'type: [string, "null"]',
      'type: "null"',
      "anyOf:\n      - type: string\n      - type: integer",
    ])
      expect((await messages(`properties:\n  a:\n    ${rules}\n`)).join(" ")).toContain(hint);
  });

  test("fields beside a choice with null are told how to nest", async () => {
    const branch =
      "  - type: object\n    properties:\n      kind:\n        type: string\n        const: a\n";
    expect(
      (
        await messages(`properties:\n  x:\n    type: string\noneOf:\n${branch}  - const: null\n`)
      ).join(" "),
    ).toContain(
      "For a value that can be null, nest them: `oneOf: [{ properties, oneOf }, { const: null }]`.",
    );
  });
});

describe("schemaVaries", () => {
  const to = (...keys: string[]) => ({
    type: "object",
    properties: Object.fromEntries(keys.map((key) => [key, { schema: key }])),
  });

  test("answers each schema of a loop the same, whichever is asked first", () => {
    const schemas = () =>
      ({
        a: to("b", "c"),
        b: to("a"),
        c: { type: "string", mutations: [{}] },
        d: to("e"),
        e: to("d"),
      }) as never;
    for (const order of [
      ["a", "b", "d", "e"],
      ["b", "a", "e", "d"],
    ]) {
      const set = schemas();
      expect(order.map((key) => [key, schemaVaries(key, set)])).toEqual(
        order.map((key) => [key, key === "a" || key === "b"]),
      );
    }
  });

  test("walks each schema once for a set of schemas", () => {
    let reads = 0;
    const chain = Object.fromEntries(
      Array.from({ length: 100 }, (_, index) => [
        `s${index}`,
        to(...(index ? [`s${index - 1}`] : [])),
      ]),
    );
    const counted = new Proxy(chain, {
      get: (target, key: string) => (reads++, target[key]),
    }) as never;
    for (const key of Object.keys(chain)) schemaVaries(key, counted);
    expect(reads).toBe(100);
  });
});
