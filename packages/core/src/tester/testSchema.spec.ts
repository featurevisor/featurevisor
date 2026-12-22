import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { getProjectConfig } from "../config/projectConfig";
import { Datasource } from "../datasource";
import { lintProject } from "../linter/lintProject";
import { listEntities } from "../list";
import { createTestReport } from "./report";
import { testProject } from "./testProject";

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
    minLength: 2
  taxId:
    type: string
  password:
    type: string
  confirmPassword:
    type: string

required: [accountType, displayName]

mutations:
  dev:
    - key: shortNames
      conditions: "*"
      mutate:
        properties.displayName.minLength: 1

    - key: business
      conditions:
        input: accountType
        operator: equals
        value: business
      mutate:
        required:appendUnique: taxId

    - key: dutch
      conditions:
        attribute: country
        operator: equals
        value: nl
      mutate:
        properties.displayName.minLength: 3

  production:
    - key: business
      conditions:
        input: accountType
        operator: equals
        value: business
      mutate:
        required:appendUnique: taxId

    - key: dutch
      conditions:
        attribute: country
        operator: equals
        value: nl
      mutate:
        properties.displayName.minLength: 3

issues:
  - key: passwordsDiffer
    conditions:
      input: confirmPassword
      operator: notEquals
      valueFrom:
        input: password
    path: confirmPassword
    message: The passwords do not match
`;

function createProject(files: Record<string, string>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-schema-tests-"));
  const all: Record<string, string> = {
    "featurevisor.config.js": `module.exports = ${JSON.stringify({
      tags: ["web"],
      environments: ["dev", "production"],
    })};`,
    "attributes/country.yml": "description: Country\ntype: string\n",
    "schemas/signUp.yml": signUp,
    "targets/web.yml": "description: Web\ntag: web\n",
    "targets/api.yml": "description: API\nincludeFeatures:\n  - none\n",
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

async function run(spec: string, files: Record<string, string> = {}) {
  const { root, projectConfig, datasource } = createProject({
    "tests/schemas/signUp.spec.yml": spec,
    ...files,
  });
  try {
    const deps = { rootDirectoryPath: root, projectConfig, datasource, options: {} };
    const lint = await lintProject(deps as any, { json: true });
    const report = createTestReport();
    await testProject(deps as any, { json: true, report });
    return {
      lint: lint.errors.map(({ path: at, message }) => [at.join("."), message]),
      passed: report.passed,
      assertions: report.results.flatMap((result) =>
        result.cases.map((entry) => ({
          passed: entry.passed,
          errors: entry.errors.map((error) => error.message),
        })),
      ),
    };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

describe("schema specs", () => {
  test("assertions validate values with the package, by environment, context and mutation", async () => {
    const result = await run(`schema: signUp

assertions:
  - description: A complete sign up
    environment: production
    value:
      accountType: personal
      displayName: Ada
    expectedToBeValid: true

  - description: A name of one letter passes in dev only
    environment: dev
    value:
      accountType: personal
      displayName: A
    expectedToBeValid: true

  - description: A business without a tax ID names its mutation
    environment: production
    value:
      accountType: business
      displayName: Ada
    expectedIssues:
      - path: [taxId]
        code: required
        mutation: business

  - description: Dutch names are longer
    environment: production
    context:
      country: nl
    value:
      accountType: personal
      displayName: Ad
    expectedIssues:
      - path: [displayName]
        code: minLength
        mutation: dutch

  - description: Passwords that differ
    environment: production
    value:
      accountType: personal
      displayName: Ada
      password: a
      confirmPassword: b
    expectedIssues:
      - path: [confirmPassword]
        params:
          refine: passwordsDiffer
        message: The passwords do not match
`);

    expect(result.lint).toEqual([]);
    expect(result.assertions).toEqual(Array(5).fill({ passed: true, errors: [] }));
    expect(result.passed).toBe(true);
  });

  test("expectedConstraints compares what a form reads, by context and mutation", async () => {
    const result = await run(`schema: signUp

assertions:
  - description: A business needs a tax ID, and a person does not
    environment: production
    matrix:
      accountType: [personal, business]
      shortest: [2]
    value:
      accountType: \${{ accountType }}
    expectedConstraints:
      - path: [accountType]
        required: true
      - path: [displayName]
        required: true
        minLength: \${{ shortest }}

  - description: A business needs a tax ID
    environment: production
    value:
      accountType: business
    expectedConstraints:
      - path: [taxId]
        required: true

  - description: Dutch names are longer
    environment: production
    context:
      country: nl
    value:
      accountType: personal
    expectedConstraints:
      - path: [displayName]
        minLength: 3
      - path: [taxId]
        required: false

  - description: Wrong on purpose
    environment: production
    value:
      accountType: personal
    expectedConstraints:
      - path: [taxId]
        required: true
`);

    expect(result.lint).toEqual([]);
    expect(result.assertions.slice(0, 4)).toEqual(Array(4).fill({ passed: true, errors: [] }));
    expect(result.assertions[4]).toEqual({
      passed: false,
      errors: [
        'The constraints differ from expectedConstraints:\n       ["taxId"] required: expected true, found false',
      ],
    });
  });

  test("expectedConstraints compares a list's minItems and maxItems, read ones included", async () => {
    const files = {
      "variables/maxInvites.yml": "description: Most invites\ntype: integer\ndefaultValue: 5\n",
      "schemas/team.yml": `description: A team

tags:
  - web

type: object

properties:
  invites:
    type: array
    items:
      type: string
    minItems: 1
    maxItems:
      variable: maxInvites
`,
    };
    const result = await run(
      `schema: team

assertions:
  - description: Between one invite and the plan's most
    environment: production
    value: {}
    expectedConstraints:
      - path: [invites]
        multiple: true
        minItems: 1
        maxItems: 5

  - description: A plan with fewer seats
    environment: production
    stickyVariables:
      maxInvites: \${{ most }}
    matrix:
      most: [2]
    value: {}
    expectedConstraints:
      - path: [invites]
        maxItems: \${{ most }}

  - description: Wrong on purpose
    environment: production
    value: {}
    expectedConstraints:
      - path: [invites]
        minItems: 2
        maxItems: 20
`,
      files,
    );

    expect(result.lint).toEqual([]);
    expect(result.assertions.slice(0, 2)).toEqual(Array(2).fill({ passed: true, errors: [] }));
    expect(result.assertions[2]).toEqual({
      passed: false,
      errors: [
        'The constraints differ from expectedConstraints:\n       ["invites"] minItems: expected 2, found 1\n       ["invites"] maxItems: expected 20, found 5',
      ],
    });

    const wrong = await run(
      `schema: team

assertions:
  - environment: production
    value: {}
    expectedConstraints:
      - path: [invites]
        maxItems: lots
`,
      files,
    );
    expect(wrong.lint).toEqual([
      [
        "assertions.0.expectedConstraints.0.maxItems",
        "Expected a matrix placeholder such as ${{ at }}",
      ],
    ]);
  });

  test("expectedConstraints reaches a key a path would read otherwise, such as one with a dot", async () => {
    const files = {
      "schemas/club.yml": `description: A club

tags:
  - web

type: object

properties:
  labels:
    type: object
    required:
      - member.joined
      - "2024"
    additionalProperties:
      type: object
      properties:
        since:
          type: string
          minLength: 4
      required:
        - since
`,
    };
    const result = await run(
      `schema: club

assertions:
  - description: The labels' own fields, by keys a path would read otherwise
    environment: production
    value:
      labels: {}
    expectedConstraints:
      - path: [labels, member.joined, since]
        required: true
        minLength: 4

      - path: [labels, "2024", since]
        required: true
        minLength: 4
`,
      files,
    );

    expect(result.lint).toEqual([]);
    expect(result.assertions).toEqual([{ passed: true, errors: [] }]);
  });

  test("expectedConstraints fails on a path that names no field", async () => {
    const files = {
      "schemas/order.yml": `description: An order

tags:
  - web

type: object

properties:
  name:
    type: string
  items:
    type: array
    items:
      type: object
      properties:
        note:
          type: string
  labels:
    type: object
    additionalProperties:
      type: string
  extras:
    type: object
    additionalProperties: true
  payment:
    type: object
    oneOf:
      - type: object
        properties:
          method:
            const: card
          cardToken:
            type: string
      - type: object
        properties:
          method:
            const: bank
          iban:
            type: string
`,
    };
    const spec = (paths: string[]) => `schema: order

assertions:
  - environment: production
    value:
      name: Ada
      extras:
        colour: red
      payment:
        method: card
    expectedConstraints:
${paths.map((at) => `      - path: ${at}\n        required: false`).join("\n")}
`;

    const named = await run(
      spec([
        "[]",
        "[name]",
        "[items, 7, note]",
        "[labels, any]",
        "[extras, colour]",
        "[payment, cardToken]",
        // Another variant's field, which is excluded now and still a field.
        "[payment, iban]",
      ]),
      files,
    );
    expect(named.assertions).toEqual([{ passed: true, errors: [] }]);

    const unnamed = await run(
      spec([
        "[nmae]",
        "[items, 7, nte]",
        "[name, 0]",
        "[name, first]",
        "[items, note]",
        "[extras, size]",
        "[payment, nope]",
      ]),
      files,
    );
    expect(unnamed.assertions).toEqual([
      {
        passed: false,
        errors: [
          [
            "The constraints differ from expectedConstraints:",
            '["nmae"] names no field',
            '["items",7,"nte"] names no field',
            '["name",0] names no field',
            '["name","first"] names no field',
            '["items","note"] names no field',
            '["extras","size"] names no field',
            '["payment","nope"] names no field',
          ].join("\n       "),
        ],
      },
    ]);
  });

  test("expectedExcluded lists every field the view leaves out, rows and another variant's included", async () => {
    const booking = `description: A booking

tags:
  - web

type: object

properties:
  accountType:
    type: string
    enum: [personal, business]
  company:
    type: string
    excluded: true
  payment:
    type: object
    oneOf:
      - type: object
        properties:
          method:
            type: string
            const: card
          cardToken:
            type: string
        required: [method]
      - type: object
        properties:
          method:
            type: string
            const: bank
          iban:
            type: string
        required: [method]
  guests:
    type: array
    items:
      type: object
      properties:
        idType:
          type: string
          enum: [passport, id]
        passportNumber:
          type: string
        visa:
          type: object
          properties:
            number:
              type: string
      mutations:
        - key: idCard
          conditions:
            input: idType
            operator: equals
            value: id
          mutate:
            properties.passportNumber.excluded: true
            properties.visa.excluded: true

mutations:
  - key: business
    conditions:
      input: accountType
      operator: equals
      value: business
    mutate:
      properties.company.excluded: false
`;
    const result = await run(
      `schema: booking

assertions:
  - description: A person's company does not apply, nor an ID card holder's passport, nor anything inside it
    environment: production
    value:
      accountType: personal
      payment:
        method: bank
        cardToken: tok_1
      guests:
        - idType: id
          visa:
            number: V1
        - idType: passport
    expectedExcluded:
      - [company]
      - [payment, cardToken]
      - [guests, 0, passportNumber]
      - [guests, 0, visa]

  - description: A business with no guests leaves nothing out
    environment: production
    value:
      accountType: business
      guests: []
    expectedExcluded: []

  - description: Wrong on purpose
    environment: production
    value:
      accountType: business
      guests:
        - idType: id
    expectedExcluded:
      - [company]
`,
      { "schemas/booking.yml": booking },
    );

    expect(result.lint).toEqual([]);
    expect(result.assertions.slice(0, 2)).toEqual(Array(2).fill({ passed: true, errors: [] }));
    expect(result.assertions[2]).toEqual({
      passed: false,
      errors: [
        'The excluded fields differ from expectedExcluded:\n       missing: ["company"]\n       unexpected: ["guests",0,"passportNumber"]\n       unexpected: ["guests",0,"visa"]',
      ],
    });
  });

  test("expectedExcluded walks the rows of a schema that is a list", async () => {
    const result = await run(
      `schema: guests

assertions:
  - environment: production
    value:
      - kind: child
        age: 7
      - kind: adult
    expectedExcluded:
      - [1, age]

  - description: Wrong on purpose
    environment: production
    value:
      - kind: adult
    expectedExcluded: []
`,
      {
        "schemas/guests.yml": `description: The guests of a booking

tags:
  - web

type: array

items:
  type: object
  properties:
    kind:
      type: string
      enum:
        - adult
        - child
    age:
      type: integer
      excluded: true
  mutations:
    - key: child
      conditions:
        - input: kind
          operator: equals
          value: child
      mutate:
        properties.age.excluded: false
`,
      },
    );

    expect(result.lint).toEqual([]);
    expect(result.assertions).toEqual([
      { passed: true, errors: [] },
      {
        passed: false,
        errors: ['The excluded fields differ from expectedExcluded:\n       unexpected: [0,"age"]'],
      },
    ]);
  });

  test("sticky values say what a flag and a variable the schema reads answer", async () => {
    const files = {
      "attributes/userId.yml": "description: User\ntype: string\n",
      "features/strictNames.yml": `description: Longer names
tags: [web]
bucketBy: userId
rules:
  dev:
    - key: everyone
      conditions: "*"
      percentage: 0
  production:
    - key: everyone
      conditions: "*"
      percentage: 0
`,
      "variables/longestName.yml": "description: Longest\ntype: integer\ndefaultValue: 5\n",
      "schemas/team.yml": `description: A team
type: object
properties:
  name:
    type: string
    maxLength:
      variable: longestName
mutations:
  - key: strict
    conditions:
      feature: strictNames
    mutate:
      properties.name.minLength: 4
`,
    };
    const result = await run(
      `schema: team

assertions:
  - description: Nothing is switched on
    environment: production
    value: { name: Ada }
    expectedToBeValid: true

  - description: The stricter rule, once it is on
    environment: production
    stickyFeatures:
      strictNames:
        enabled: true
    value: { name: Ada }
    expectedIssues:
      - path: [name]
        code: minLength
        mutation: strict

  - description: A limit of \${{ limit }}
    environment: production
    matrix:
      limit: [2, 1]
    stickyVariables:
      longestName: \${{ limit }}
    value: { name: Ada }
    expectedIssues:
      - path: [name]
        code: maxLength
`,
      files,
    );
    expect(result.lint).toEqual([]);
    expect(result.assertions).toEqual(Array(4).fill({ passed: true, errors: [] }));

    const wrong = await run(
      `schema: team

assertions:
  - environment: production
    stickyFeatures: { strictName: { enabled: true } }
    stickyVariables: { longest: 2 }
    value: { name: Ada }
    expectedToBeValid: true
`,
      files,
    );
    expect(wrong.lint).toEqual([
      [
        "assertions.0.stickyFeatures.strictName",
        'Unknown feature "strictName". Did you mean "strictNames"?',
      ],
      ["assertions.0.stickyVariables.longest", 'Unknown variable "longest"'],
    ]);
  });

  test("a path written as text says what it takes, and the spec fails without running", async () => {
    const result = await run(`schema: signUp

assertions:
  - description: A path as text
    environment: production
    value:
      accountType: personal
    expectedConstraints:
      - path: taxId
        required: true
`);
    const message = "A `path` in expectedConstraints is a list, such as [address, city].";
    expect(result.lint).toEqual([["assertions.0.expectedConstraints.0.path", message]]);
    // The spec fails on its own with what lint says, and validates nothing.
    expect(result.assertions).toEqual([
      {
        passed: false,
        errors: [
          `tests/schemas/signUp.spec.yml, assertions.0.expectedConstraints.0.path: ${message}`,
        ],
      },
    ]);
  });

  test("lint asks for at least one expectation and one constraint to compare", async () => {
    const result = await run(`schema: signUp

assertions:
  - description: Nothing to compare
    value:
      accountType: personal
    expectedConstraints:
      - path: [taxId]
`);

    expect(result.lint).toEqual(
      expect.arrayContaining([
        [
          "assertions.0.expectedConstraints.0",
          "Name at least one constraint to compare, such as `required: true`.",
        ],
      ]),
    );
  });

  test("a failing assertion says what differs", async () => {
    const result = await run(`schema: signUp

assertions:
  - description: Expected valid, but the name is short
    environment: production
    value:
      accountType: personal
      displayName: A
    expectedToBeValid: true

  - description: Expected another issue
    environment: production
    value:
      accountType: business
      displayName: A
    expectedIssues:
      - path: [taxId]
        code: required

  - description: The API target delivers no schema
    environment: production
    target: api
    value:
      accountType: personal
      displayName: Ada
    expectedToBeValid: true
`);

    expect(result.passed).toBe(false);
    expect(result.assertions.map(({ passed }) => passed)).toEqual([false, false, false]);
    expect(result.assertions[0].errors[0]).toContain(
      "Expected the value to be valid, and it has an issue:",
    );
    expect(result.assertions[1].errors[0]).toBe(
      'The issues differ from expectedIssues:\n       unexpected: {"path":["displayName"],"code":"minLength","message":"Value at \\"displayName\\" must be at least 2 characters long (got 1).","params":{"minLength":2,"length":1}}',
    );
    expect(result.assertions[2].errors[0]).toBe(
      'Target "api" does not deliver schema "signUp". Tag the schema for it, or list it in its includeSchemas.',
    );
  });

  test("each assertion is a case to rerun, and native runners' execution documents leave schema specs out", async () => {
    const { root, projectConfig, datasource } = createProject({
      "tests/schemas/signUp.spec.yml": `schema: signUp

assertions:
  - description: First
    environment: production
    value: { accountType: personal, displayName: Ada }
    expectedToBeValid: true
  - description: Second
    environment: production
    value: { accountType: personal, displayName: A }
    expectedToBeValid: false
`,
    });
    try {
      const deps = (options: Record<string, unknown>) =>
        ({ rootDirectoryPath: root, projectConfig, datasource, options }) as any;
      const [one] = await listEntities<any>(
        deps({ case: JSON.stringify([null, "schema", "schemas.signUp", 1, null]) }),
        "test",
      );
      expect(one.assertions.map((assertion: any) => assertion.description)).toEqual([
        "Assertion #2: Second",
      ]);
      // Runners without a schemas package never see schema specs.
      expect(
        await listEntities(deps({ executionProtocol: true, applyMatrix: true }), "test"),
      ).toEqual([]);
      // A runner that asks for them gets every case, with its identity.
      const [spec] = await listEntities<any>(
        deps({
          executionProtocol: true,
          applyMatrix: true,
          executionMetadata: true,
          withSchemas: true,
        }),
        "test",
      );
      expect(spec.schema).toBe("signUp");
      expect(spec._test.entityType).toBe("schema");
      expect(spec.assertions.map((assertion: any) => assertion._case.id)).toEqual([
        JSON.stringify([null, "schema", "schemas.signUp", 0, null]),
        JSON.stringify([null, "schema", "schemas.signUp", 1, null]),
      ]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("a matrix runs one case per combination, in every field", async () => {
    const result = await run(`schema: signUp

assertions:
  - description: \${{ accountType }} accounts in \${{ environment }}
    matrix:
      environment: [dev, production]
      accountType: [personal, business]
    environment: \${{ environment }}
    value:
      accountType: \${{ accountType }}
      displayName: Ada
      taxId: DE123456789
    expectedToBeValid: true

  - description: A name of one letter in \${{ environment }}
    matrix:
      environment: [dev, production]
      valid: [true]
    environment: \${{ environment }}
    value:
      accountType: personal
      displayName: A
    expectedToBeValid: \${{ valid }}
`);

    expect(result.lint).toEqual([]);
    // The second assertion fails in production, where names need two characters.
    expect(result.assertions.map(({ passed }) => passed)).toEqual([
      true,
      true,
      true,
      true,
      true,
      false,
    ]);
  });

  test("lint checks schema specs", async () => {
    const result = await run(`schema: singUp

assertions:
  - description: No environment
    value: {}
    expectedToBeValid: true
  - environment: production
    expectedToBeValid: true
    expectedIssues:
      - code: required
  - environment: production
    value: {}
`);

    expect(result.lint).toEqual(
      expect.arrayContaining([
        ["schema", 'Unknown schema "singUp". Did you mean "signUp"?'],
        ["assertions.0.environment", expect.stringContaining("Add environment.")],
        ["assertions.1.value", "Add the `value` to validate."],
        [
          "assertions.1.expectedIssues",
          "`expectedToBeValid: true` leaves no issue to expect. Remove one of the two.",
        ],
        [
          "assertions.2.expectedToBeValid",
          "Add `expectedToBeValid`, `expectedIssues`, `expectedConstraints` or `expectedExcluded`.",
        ],
      ]),
    );
  });

  describe("a mutation that repoints a reference", () => {
    const form = (next: string) => `description: A form

tags:
  - web

type: object

properties:
  kind:
    type: string
  address:
    schema: address

mutations:
  production:
    - key: rich
      conditions:
        input: kind
        operator: equals
        value: rich
      mutate:
        properties.address.schema: ${next}
`;
    const files = {
      "schemas/address.yml":
        "description: An address\n\ntype: object\n\nproperties:\n  city:\n    type: string\n",
      "schemas/addressNext.yml":
        "description: The next address\n\ntype: object\n\nproperties:\n  street:\n    type: string\n",
    };

    test("a target delivers the schema it points to, so a spec with the target passes", async () => {
      const result = await run(
        `schema: signUp

assertions:
  - environment: production
    value:
      accountType: personal
      displayName: Ada
    expectedToBeValid: true
`,
        {
          ...files,
          "schemas/form.yml": form("addressNext"),
          "tests/schemas/form.spec.yml": `schema: form

assertions:
  - description: A rich form takes the next address
    environment: production
    target: web
    value:
      kind: rich
      address:
        street: Main Street
    expectedToBeValid: true

  - description: The next address has its own rules
    environment: production
    target: web
    value:
      kind: rich
      address:
        street: 5
    expectedIssues:
      - path: [address, street]
        code: type
`,
        },
      );

      expect(result.lint).toEqual([]);
      expect(result.assertions).toEqual(Array(3).fill({ passed: true, errors: [] }));
    });

    test("lint checks the patterns of the schema it points to, which the target delivers", async () => {
      const { root, projectConfig, datasource } = createProject({
        ...files,
        "schemas/addressNext.yml":
          'description: The next address\n\ntype: object\n\nproperties:\n  street:\n    type: string\n    pattern: "^(?=[A-Z])"\n',
        "schemas/form.yml": form("addressNext"),
      });
      try {
        const deps = { rootDirectoryPath: root, projectConfig, datasource, options: {} };
        const lint = await lintProject(deps as any, { json: true });

        expect(lint.errors.map(({ key, code, path: at }) => [key, code, at.join(".")])).toEqual([
          ["addressNext", "unportable_regex", "properties.street.pattern"],
        ]);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });

    test("a key no schema has fails lint as an unknown reference", async () => {
      const result = await run(
        `schema: signUp

assertions:
  - environment: production
    value:
      accountType: personal
      displayName: Ada
    expectedToBeValid: true
`,
        { ...files, "schemas/form.yml": form("adressNext") },
      );

      expect(result.lint).toEqual([
        [
          "mutations.production.0",
          'With mutation "rich", the schema fails: Unknown schema "adressNext" (at properties.address.schema)',
        ],
      ]);
    });
  });

  test("an assertion whose datafile lacks the schema says why", async () => {
    const result = await run(
      `schema: signUp

assertions:
  - description: A target that builds schema 2
    environment: production
    target: legacy
    value:
      accountType: personal
      displayName: Ada
    expectedToBeValid: true
`,
      {
        "targets/legacy.yml": 'description: Legacy\nschemaVersion: "2"\ntag: web\n',
        "schemas/broken.yml": "description: Broken\ntype: [object\n",
        "tests/schemas/broken.spec.yml": `schema: broken

assertions:
  - description: Without a target
    environment: production
    value: {}
    expectedToBeValid: true
`,
      },
    );

    expect(result.assertions.map(({ errors }) => errors)).toEqual([
      [
        'The datafile for environment "production" lacks schema "broken", since its file could not be read. Run lint to see why.',
      ],
      [
        'Target "legacy" builds datafiles with schema "2", which carry no schemas. Test schema "signUp" without a target, or with one that builds schema "4".',
      ],
    ]);
  });
});
