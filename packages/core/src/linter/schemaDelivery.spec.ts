import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { getProjectConfig } from "../config/projectConfig";
import { Datasource } from "../datasource";
import { lintProject } from "./lintProject";

function createProject(files: Record<string, string>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-schemas-lint-"));
  const all: Record<string, string> = {
    "featurevisor.config.js": `module.exports = ${JSON.stringify({ tags: ["web", "mobile"] })};`,
    "attributes/userId.yml": "description: User\ntype: string\n",
    ...files,
  };
  for (const [file, content] of Object.entries(all)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  }
  return root;
}

async function lintWarnings(files: Record<string, string>) {
  const root = createProject(files);
  try {
    const projectConfig = getProjectConfig(root);
    const deps = {
      rootDirectoryPath: root,
      projectConfig,
      datasource: new Datasource(projectConfig, root),
      options: {},
    };
    const result = await lintProject(deps as any, { json: true });
    if (result.errors.length)
      return result.errors.map(({ message }) => ({ code: "error", at: message }));
    return (result.warnings || []).map(({ code, path: at }) => ({ code, at: at.join(".") }));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function lint(files: Record<string, string>) {
  const root = createProject(files);
  try {
    const projectConfig = getProjectConfig(root);
    const deps = {
      rootDirectoryPath: root,
      projectConfig,
      datasource: new Datasource(projectConfig, root),
      options: {},
    };
    const result = await lintProject(deps as any, { json: true });
    return result.errors.map(({ code, key, message, path: at }) => ({ code, key, message, at }));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const signUp = `description: A sign up form

tags:
  - web

type: object

properties:
  email:
    type: string
  displayName:
    type: string
    minLength: 2
  address:
    schema: address
  items:
    type: array
    items:
      type: object
      properties:
        quantity:
          type: integer

required: [email]

messages:
  additionalProperties: "{key} is not part of a sign up"
  email:
    required: Tell us your email address
  displayName:
    minLength: Use at least {minLength} characters
  address:
    city:
      required: Which city should we deliver to?
  items:
    "[]":
      quantity:
        minimum: Order at least {minimum}
`;

const address = `description: An address

type: object

properties:
  city:
    type: string

required: [city]
`;

const webTarget = "description: Web\n\ntag: web\n";

describe("lint: schemas delivered to applications", () => {
  test("a schema with tags, messages and a delivering target lints clean", async () => {
    expect(
      await lint({
        "schemas/signUp.yml": signUp,
        "schemas/address.yml": address,
        "targets/web.yml": webTarget,
      }),
    ).toEqual([]);
  });

  test("tags must be declared and given once", async () => {
    const errors = await lint({
      "schemas/coupon.yml":
        "description: A coupon\n\ntags:\n  - web\n  - desktop\n  - web\n\ntype: string\n",
    });

    expect(errors.map(({ message }) => message)).toEqual(
      expect.arrayContaining(['Unknown tag "desktop"', 'Duplicate tag "web".']),
    );
  });

  test("messages name issue codes, fields and their params", async () => {
    const errors = await lint({
      "schemas/coupon.yml": `description: A coupon

type: object

properties:
  code:
    type: string

messages:
  code:
    tooLong: Too long
    maxLength: Keep it to {max} characters
  missing:
    required: Gone
  "[]":
    required: Not an array
`,
    });

    expect(errors.map(({ message }) => message)).toEqual([
      expect.stringContaining('Unknown issue code "tooLong"'),
      expect.stringContaining('Placeholder "{max}" is not a param of "maxLength"'),
      expect.stringContaining('Unknown field "missing" in messages'),
      expect.stringContaining('"[]" holds the messages of an array\'s items'),
    ]);
  });

  test("a message for an open object's values can name the key each is about", async () => {
    const translations = (messages: string) => `description: Text by locale

type: object

additionalProperties:
  type: object
  properties:
    text:
      type: string
      maxLength: 20

messages:
  "*":
    ${messages}
`;

    expect(await lint({ "schemas/label.yml": translations('type: "{key} needs a text"') })).toEqual(
      [],
    );
    // What sits inside a value is told by its own field, so only the value itself has a key.
    expect(
      (
        await lint({
          "schemas/label.yml": translations('text:\n      maxLength: "{key} is too long"'),
        })
      ).map(({ message }) => message),
    ).toEqual([expect.stringContaining('Placeholder "{key}" is not a param of "maxLength"')]);
  });

  test("an open object words a key it requires under the key, and its values under *", async () => {
    const localizedText = (messages: string) => `description: Text in several languages

type: object

properties:
  en:
    type: string

additionalProperties:
  type: string
  maxLength: 20

required:
  - en
  - nl

dependentRequired:
  nl:
    - de

messages:
${messages}`;
    const lintMessages = async (messages: string) =>
      (await lint({ "schemas/localizedText.yml": localizedText(messages) })).map(
        ({ message, at }) => [at.join("."), message],
      );

    expect(
      await lintMessages(`  en:
    required: Write it in English
  nl:
    required: Write it in Dutch too
  de:
    required: German comes with Dutch
  "*":
    maxLength: Keep it under {maxLength} characters
`),
    ).toEqual([]);
    expect(
      await lintMessages(`  "*":
    required: Write every language
  nl:
    maxLength: Shorter
`),
    ).toEqual([
      [
        "messages.*.required",
        'A missing key is worded under its own key, such as `nl: { required: ... }`, never under "*", which words the values the object allows.',
      ],
      [
        "messages.nl.maxLength",
        '"nl" is a key the object requires, so its own messages word only `required`. Word its value under "*".',
      ],
    ]);
    // A key it does not require has no messages of its own.
    expect(await lintMessages(`  fr:\n    required: French\n`)).toEqual([
      [
        "messages.fr",
        'Unknown field "fr" in messages. A map in `messages` is a field of the node, such as one of its `properties`, a key an open object requires, "[]" for an array\'s items or "*" for an open object\'s values.',
      ],
    ]);
  });

  test("an open object words a key only a mutation requires under the key, in the messages above it too", async () => {
    const localizedText = `description: Text in several languages

type: object

properties:
  en:
    type: string

additionalProperties:
  type: string

required:
  - en

messages:
  en:
    required: Write it in English
  nl:
    required: Write it in Dutch too
  de:
    required: German comes with Dutch

mutations:
  - key: dutchMarketplace
    conditions:
      - attribute: userId
        operator: equals
        value: nl
    mutate:
      required:appendUnique: nl

  - key: dach
    conditions:
      - attribute: userId
        operator: equals
        value: de
    mutate:
      dependentRequired:
        nl:
          - de
`;
    // A schema around it, whose own mutation requires a key of a field's open object.
    const listing = (messages: string) => `description: A listing

type: object

properties:
  title:
    schema: localizedText

  labels:
    type: object
    additionalProperties:
      type: boolean

mutations:
  - key: anniversary
    conditions:
      - attribute: userId
        operator: equals
        value: "1"
    mutate:
      properties.labels.required:
        - member.joined

messages:
${messages}`;
    const lintListing = async (messages: string) =>
      (
        await lint({
          "schemas/localizedText.yml": localizedText,
          "schemas/listing.yml": listing(messages),
        })
      ).map(({ message, at }) => [at.join("."), message]);

    expect(
      await lintListing(`  title:
    nl:
      required: Write the title in Dutch too
  labels:
    member.joined:
      required: Say when they joined
`),
    ).toEqual([]);
    // It still words only the key missing, and a key no mutation requires has no messages.
    expect(
      await lintListing(`  labels:
    member.joined:
      type: Tick it or leave it
    member.left:
      required: Say when they left
`),
    ).toEqual([
      [
        "messages.labels.member.joined.type",
        '"member.joined" is a key the object requires, so its own messages word only `required`. Word its value under "*".',
      ],
      ["messages.labels.member.left", expect.stringContaining('Unknown field "member.left"')],
    ]);
  });

  test("an empty message is an error", async () => {
    const errors = await lint({
      "schemas/coupon.yml": 'description: A coupon\n\ntype: string\n\nmessages:\n  pattern: " "\n',
    });

    expect(errors.map(({ message }) => message)).toEqual(["A message cannot be empty."]);
  });

  test("additionalProperties true lints, for schemas and variables", async () => {
    expect(
      await lint({
        "schemas/request.yml":
          "description: A request\n\ntype: object\n\nproperties:\n  email:\n    type: string\n\nadditionalProperties: true\n",
        "variables/payload.yml":
          "description: Payload\n\nschema: request\n\ndefaultValue:\n  email: ada@example.com\n  extra:\n    nested: [1, 2]\n",
      }),
    ).toEqual([]);
  });

  test("selector patterns must match a schema", async () => {
    const errors = await lint({
      "schemas/address.yml": address,
      "targets/web.yml":
        "description: Web\n\nincludeSchemas:\n  - address\n  - signUp\n\nexcludeSchemas:\n  - legacy*\n",
    });

    expect(errors).toEqual([
      {
        code: "unknown_schema",
        key: "web",
        message: '"signUp" in `includeSchemas` matches no schema.',
        at: ["includeSchemas", 1],
      },
      {
        code: "unknown_schema",
        key: "web",
        message: '"legacy*" in `excludeSchemas` matches no schema.',
        at: ["excludeSchemas", 0],
      },
    ]);
  });

  test("a schema 2 target cannot deliver schemas", async () => {
    const errors = await lint({
      "schemas/signUp.yml": signUp,
      "schemas/address.yml": address,
      "targets/legacy.yml": 'description: Legacy\n\ntag: web\n\nschemaVersion: "2"\n',
    });

    expect(errors).toEqual([
      expect.objectContaining({
        code: "schema_v2_unsupported",
        key: "legacy",
        at: ["schemaVersion"],
      }),
    ]);
  });

  test("delivered patterns must be portable and safe, others need not be", async () => {
    const risky = `description: Risky

type: object

properties:
  slug:
    type: string
    pattern: "(a+)+$"
  word:
    type: string
    pattern: "(?=x)y"
`;
    expect(await lint({ "schemas/risky.yml": risky })).toEqual([]);

    const errors = await lint({
      "schemas/risky.yml": risky,
      "targets/web.yml": "description: Web\n\nincludeSchemas: [risky]\n",
    });
    expect(errors.map(({ code, at }) => ({ code, at }))).toEqual([
      { code: "regex_backtracking", at: ["properties", "slug", "pattern"] },
      { code: "unportable_regex", at: ["properties", "word", "pattern"] },
    ]);
  });

  test("delivered patterns meet the strict backtracking rules, and segments keep the rules they had", async () => {
    const strict = `description: Strict

type: object

properties:
  code:
    type: string
    pattern: "^(a{1,3})+$"
  word:
    type: string
    pattern: "^(a|b|ab)*c$"
  email:
    type: string
    pattern: "^[a-z0-9._%+-]+@[a-z0-9.-]+\\\\.[a-z]{2,}$"
  host:
    type: string
    pattern: "^([a-z]+\\\\.)*[a-z]+$"
  date:
    type: string
    pattern: "^\\\\d{4}-\\\\d{2}-\\\\d{2}$"
  postcode:
    type: string
    pattern: "^([A-Z]{2})?[0-9]{5}$"
`;
    const errors = await lint({
      "schemas/strict.yml": strict,
      "targets/web.yml": "description: Web\n\nincludeSchemas: [strict]\n",
    });
    expect(errors.map(({ code, at, message }) => ({ code, at, message }))).toEqual([
      {
        code: "regex_backtracking",
        at: ["properties", "code", "pattern"],
        message:
          '`pattern` repeats the group "(a{1,3})+", whose repetitions can split the same text in many ways. Most SDKs then take exponential time on short inputs. Make each repetition start or end with a distinct character. Target "web" delivers this schema to applications, which test untrusted input against it.',
      },
      {
        code: "regex_backtracking",
        at: ["properties", "word", "pattern"],
        message:
          '`pattern` repeats the group "(a|b|ab)*", where one alternative can match the start of another, so its repetitions can split the same text in more than one way. Most SDKs can then take exponential time on short inputs. Give each alternative a different first character. Target "web" delivers this schema to applications, which test untrusted input against it.',
      },
    ]);

    // An attribute's pattern in a segment answers as in earlier versions.
    expect(
      await lint({
        "segments/codes.yml": `description: Codes

conditions:
  - attribute: userId
    operator: matches
    value: "^(a{1,3})+$"
  - attribute: userId
    operator: notMatches
    value: "^(a|b|ab)*c$"
`,
      }),
    ).toEqual([]);
  });

  test("a closed object requires only fields it lists, and an open one may require others", async () => {
    const errors = await lint({
      "schemas/signUp.yml": `description: A sign up form

type: object

properties:
  email:
    type: string
  password:
    type: string
  address:
    type: object
    properties:
      city:
        type: string
    required: [city, country]
  extras:
    type: object
    additionalProperties: true
    required: [token]
  labels:
    type: object
    additionalProperties:
      type: string
    required: [en]
  flat:
    type: object
    required: [anything]

required: [emial, password]

mutations:
  - key: more
    conditions:
      input: email
      operator: exists
    mutate:
      required:appendUnique: pasword
`,
    });

    expect(errors.map(({ at, message }) => ({ at: at.join("."), message }))).toEqual([
      {
        at: "properties.address.required.1",
        message:
          'Unknown required field "country". This object takes no keys beyond its `properties`, so no value could have it. Fields: city.',
      },
      {
        at: "required.0",
        message:
          'Unknown required field "emial". Did you mean "email"? This object takes no keys beyond its `properties`, so no value could have it. Fields: email, password, address, extras, labels, flat.',
      },
    ]);

    // Once the authored names are fixed, a mutation that requires another is reported under it.
    const mutated = await lint({
      "schemas/signUp.yml": `description: A sign up form

type: object

properties:
  email:
    type: string
  password:
    type: string

required: [email]

mutations:
  - key: more
    conditions:
      input: email
      operator: exists
    mutate:
      required:appendUnique: pasword
`,
    });
    expect(mutated.map(({ at, message }) => ({ at: at.join("."), message }))).toEqual([
      {
        at: "mutations.0",
        message:
          'With mutation "more", the schema fails: Unknown required field "pasword". Did you mean "password"? This object takes no keys beyond its `properties`, so no value could have it. Fields: email, password. (at required.1)',
      },
    ]);
  });

  test("a vocabulary may require the built in names it cannot declare, and no other unlisted name", async () => {
    const signUp = (required: string) => `description: A sign up form

type: object

annotationsSchema:
  type: object
  properties:
    help:
      type: string
  required: [${required}]

properties:
  plan:
    type: string
    enum: [free, pro]
    optionSchema:
      type: object
      properties:
        price:
          type: number
      required: [title]
    annotations:
      title: Plan
      options:
        free:
          title: Free
        pro:
          title: Pro

annotations:
  title: Sign up
`;
    const profile = `description: A profile

type: object

annotationsSchema:
  schema: formAnnotations

properties:
  name:
    type: string
    annotations:
      title: Name

annotations:
  title: Profile
`;
    const formAnnotations =
      "description: Annotations for forms\n\ntype: object\n\nproperties:\n  help:\n    type: string\n\nrequired: [title]\n";

    expect(
      await lint({
        "schemas/signUp.yml": signUp("title"),
        "schemas/profile.yml": profile,
        "schemas/formAnnotations.yml": formAnnotations,
      }),
    ).toEqual([]);

    const errors = await lint({
      "schemas/signUp.yml": signUp("titel"),
      // A schema no file uses as a vocabulary lists every name it requires.
      "schemas/plain.yml": formAnnotations,
    });
    expect(errors.map(({ key, at, message }) => ({ key, at: at.join("."), message }))).toEqual([
      {
        key: "plain",
        at: "required.0",
        message:
          'Unknown required field "title". This object takes no keys beyond its `properties`, so no value could have it. Fields: help.',
      },
      {
        key: "signUp",
        at: "annotationsSchema.required.0",
        message:
          'Unknown required field "titel". Did you mean "title"? This object takes no keys beyond its `properties`, so no value could have it. Fields: help.',
      },
    ]);
  });

  test("delivered patterns keep to what every SDK reads alike", async () => {
    const patterns = [
      "\\bword\\b",
      "^\\p{L}+$",
      "^\\u0041$",
      "^\\cA$",
      "^\\0$",
      "^[^]$",
      "^[\\b]$",
      "^😀$",
    ];
    const schema = `description: Patterns

type: object

properties:
${patterns.map((pattern, index) => `  p${index}:\n    type: string\n    pattern: ${JSON.stringify(pattern)}\n`).join("")}`;
    expect(await lint({ "schemas/patterns.yml": schema })).toEqual([]);

    const errors = await lint({
      "schemas/patterns.yml": schema,
      "targets/web.yml": "description: Web\n\nincludeSchemas: [patterns]\n",
    });
    expect(errors.map(({ code, at }) => ({ code, at }))).toEqual(
      patterns.map((_, index) => ({
        code: "unportable_regex",
        at: ["properties", `p${index}`, "pattern"],
      })),
    );

    // `$`, `.` and `\\s` stay, since every SDK rewrites them to mean what JavaScript means.
    expect(
      await lint({
        "schemas/postcode.yml":
          'description: A postcode\n\ntype: string\n\npattern: "^\\\\d{4}\\\\s?.{2}$"\n',
        "targets/web.yml": "description: Web\n\nincludeSchemas: [postcode]\n",
      }),
    ).toEqual([]);
  });

  test("schema patterns compile with the u flag, and variables warn until the next major", async () => {
    const errors = await lint({
      "schemas/slug.yml": 'description: A slug\n\ntype: string\n\npattern: "^[a-z\\\\_]+$"\n',
    });
    expect(errors).toHaveLength(1);
    expect(errors[0].at).toEqual(["pattern"]);
    expect(errors[0].message).toContain('Write it as "^[a-z_]+$"');

    const feature = `description: A feature

bucketBy: userId

variablesSchema:
  slug:
    type: string
    pattern: "^[a-z\\\\_]+$"
    defaultValue: a_b

rules:
  - key: everyone
    conditions: "*"
    percentage: 100
`;
    expect(await lintWarnings({ "features/slugs.yml": feature })).toEqual([
      { code: "pattern_without_unicode", at: "variablesSchema.slug.pattern" },
    ]);
    // Meanwhile lint reads the pattern as its rewrite, so values still meet it.
    expect(
      await lint({ "features/slugs.yml": feature.replace("defaultValue: a_b", "defaultValue: A") }),
    ).toEqual([expect.objectContaining({ at: ["variablesSchema", "slug", "defaultValue"] })]);
  });

  test("a schema cannot reference itself without reading deeper into the value", async () => {
    const errors = await lint({
      "schemas/tree.yml": "description: A tree\n\noneOf:\n  - schema: tree\n  - type: string\n",
      "schemas/first.yml": "description: First\n\nschema: second\n",
      "schemas/second.yml": "description: Second\n\nschema: first\n",
      "schemas/list.yml":
        "description: A list\n\ntype: array\n\nitems:\n  oneOf:\n    - schema: list\n    - type: string\n",
    });
    expect(errors.map(({ code, key, at }) => ({ code, key, at }))).toEqual([
      { code: "schema_reference_loop", key: "first", at: ["schema"] },
      { code: "schema_reference_loop", key: "second", at: ["schema"] },
      { code: "schema_reference_loop", key: "tree", at: ["oneOf", 0, "schema"] },
    ]);
    expect(errors[0].message).toContain('Schema "first" references itself through "second"');
  });

  test("lengths count code points, so an emoji counts one", async () => {
    expect(
      await lint({
        "schemas/reaction.yml":
          'description: A reaction\n\ntype: string\n\nmaxLength: 1\n\nenum: ["😀"]\n',
      }),
    ).toEqual([]);
  });

  test("warns about messages that can never show", async () => {
    const warnings = await lintWarnings({
      "schemas/order.yml": `description: An order

type: object

properties:
  quantity:
    type: integer
    minimum: 1
    messages:
      minimum: Order at least {minimum}
  note:
    oneOf:
      - type: string
        maxLength: 3
        messages:
          maxLength: Shorter, please
      - type: string
        minLength: 10
  nickname:
    oneOf:
      - type: string
        maxLength: 10
      - const: null
  code:
    oneOf:
      - type: string
        minLength: 3
      - enum: [1, 2]
    messages:
      minLength: At least {minLength} letters
  mixed:
    oneOf:
      - oneOf:
          - type: string
          - type: integer
      - type: boolean
        messages:
          type: Yes or no

messages:
  quantity:
    maxLength: Too long
    minimum: At least {minimum}
  nickname:
    maxLength: Keep it to {maxLength}
`,
    });

    expect(warnings).toEqual([
      { code: "message_never_shown", at: "messages.quantity.maxLength" },
      { code: "message_worded_twice", at: "properties.quantity.messages.minimum" },
      { code: "message_never_shown", at: "properties.note.oneOf.0.messages.maxLength" },
      // An enum branch takes its values' types, so the value's type selects a branch.
      // A branch that is a oneOf itself takes no one type, so none is selected.
      { code: "message_never_shown", at: "properties.mixed.oneOf.1.messages.type" },
    ]);
  });

  test("warns about {title} in a message where no title fills it", async () => {
    const warnings = await lintWarnings({
      "schemas/address.yml": `description: An address

type: object

annotations:
  title: Address

properties:
  city:
    type: string

required: [city]
`,
      "schemas/order.yml": `description: An order

type: object

properties:
  quantity:
    type: integer
    minimum: 1
    messages:
      minimum: "{title} starts at {minimum}"
  note:
    type: string
    maxLength: 10
    annotations:
      title: Note
    messages:
      maxLength: "{title} is too long"
  billing:
    schema: address
    messages:
      required: "{title} is needed"
  shipping:
    schema: address
  labels:
    type: object
    additionalProperties:
      type: string
      minLength: 2

required: [billing]

messages:
  note:
    minLength: "{title} is too short"
  shipping:
    required: "{title} please"
  labels:
    "*":
      minLength: "{title} needs two letters"

issues:
  - key: noteHoldsQuantity
    conditions:
      input: note
      operator: equals
      value: "1"
    path: note
    message: "{title} is not a quantity"
  - key: quantityTooHigh
    conditions:
      input: quantity
      operator: greaterThan
      value: 99
    path: quantity
    message: "{title} is too high"
  - key: emptyOrder
    conditions:
      input: quantity
      operator: notExists
    message: "{title} has nothing in it"
`,
    });

    // A title of its own, or of the schema a field references, fills it. None at all leaves it empty.
    expect(warnings).toEqual([
      { code: "message_without_title", at: "issues.1.message" },
      { code: "message_without_title", at: "issues.2.message" },
      { code: "message_without_title", at: "messages.labels.*.minLength" },
      { code: "message_without_title", at: "properties.quantity.messages.minimum" },
    ]);
  });

  test("a title around a node fills {title}, and an open object's key fills {key}", async () => {
    const taken = (message: string, indent = "      ") =>
      [
        "issues:",
        "  - key: taken",
        "    conditions:",
        "      input: name",
        "      operator: equals",
        '      value: "1"',
        `    message: "${message}"`,
      ]
        .map((line) => `\n${indent}${line}`)
        .join("");
    const files = (message: string) => ({
      "schemas/order.yml": `description: An order

type: object

properties:
  lines:
    type: array
    annotations:
      title: Lines
    items:
      type: object
      properties:
        name:
          type: string
      messages:
        type: "{title} holds something else"${taken("{title} is taken")}
  codes:
    type: array
    annotations:
      title: Codes
    items:
      type: string
      minLength: 2
  person:
    annotations:
      title: Person
    oneOf:
      - type: object
        properties:
          name:
            type: string${taken("{title} is taken", "        ")}
      - const: null
  labels:
    type: object
    annotations:
      title: Labels
    additionalProperties:
      type: object
      properties:
        name:
          type: string${taken(message)}

messages:
  codes:
    "[]":
      minLength: "{title} needs two letters"
`,
    });

    expect(await lintWarnings(files("{key} is taken"))).toEqual([]);
    // The title of an open object is not that of its values.
    expect(await lintWarnings(files("{title} is taken"))).toEqual([
      {
        code: "message_without_title",
        at: "properties.labels.additionalProperties.issues.0.message",
      },
    ]);
  });

  test("annotations that fit their vocabularies lint clean", async () => {
    const warnings = await lintWarnings({
      "schemas/formAnnotations.yml": `description: What our forms say about a field

type: object

properties:
  placeholder:
    type: string
  input:
    type: string
    enum: [text, email, select]
`,
      "schemas/countryOption.yml": `description: What a country choice carries

type: object

properties:
  flag:
    type: string
  hidden:
    type: boolean
`,
      "schemas/country.yml": `description: Countries we sell to

optionSchema:
  schema: countryOption

oneOf:
  - const: GB
    annotations:
      title: United Kingdom
      flag: gb
  - const: NL
    annotations:
      title: Netherlands
      flag: nl
  - const: null
    annotations:
      title: Prefer not to say
      hidden: true

messages:
  enum: Choose a country from the list
`,
      "schemas/signUp.yml": `description: A sign up form

annotationsSchema:
  schema: formAnnotations

type: object

properties:
  email:
    type: string
    annotations:
      title: Email address
      placeholder: ada@example.com
      input: email
      examples: [ada@example.com]
  plan:
    type: string
    enum: [free, pro]
    optionSchema:
      type: object
      properties:
        badge:
          type: string
    annotations:
      title: Plan
      input: select
      options:
        free:
          title: Free
        pro:
          title: Pro
          badge: popular
  seats:
    enum: [1, 5, null]
    annotations:
      options:
        "1":
          title: Just me
        "5":
          title: A small team
        "null":
          title: Not sure yet
  country:
    schema: country
    annotations:
      title: Country
  address:
    type: object
    properties:
      city:
        type: string
      zip:
        type: string
    annotations:
      order: [zip, city]

required: [email]

annotations:
  title: Create your account
  order: [plan, email]
`,
    });

    expect(warnings).toEqual([]);
  });

  test("annotations are checked against the vocabularies and the built in ones", async () => {
    const errors = await lint({
      "schemas/form.yml": `description: A form

annotationsSchema:
  type: object
  properties:
    placeholder:
      type: string
    title:
      type: string

type: object

properties:
  email:
    type: string
    annotations:
      placeholdr: ada
      placeholder: 3
      title: ""
      examples: [1]
  plan:
    type: string
    enum: [free, pro]
    optionSchema:
      type: object
      properties:
        tone:
          type: string
        value:
          type: string
    annotations:
      options:
        gold:
          title: Gold
        free:
          title: Free
          tone: 1
          value: free
          colour: red
  size:
    type: integer
    annotations:
      options: {}
  mixed:
    enum: [1, "1"]
    annotations:
      options:
        "1":
          title: One
  tier:
    oneOf:
      - const: 1
        annotations:
          title: One
      - const: 1

annotations:
  order: [plan, plan, nope]
`,
    });

    expect(errors.map(({ at }) => at.join("."))).toEqual([
      "annotationsSchema.properties.title",
      "annotations.order.1",
      "annotations.order.2",
      "properties.email.annotations.placeholdr",
      "properties.email.annotations.placeholder",
      "properties.email.annotations.title",
      "properties.email.annotations.examples.0",
      "properties.plan.optionSchema.properties.value",
      "properties.plan.annotations.options.gold",
      "properties.plan.annotations.options.free.tone",
      "properties.plan.annotations.options.free.value",
      "properties.plan.annotations.options.free.colour",
      "properties.size.annotations.options",
      "properties.mixed.annotations.options.1",
      "properties.tier.oneOf.1",
    ]);
    expect(errors.map(({ message }) => message)).toEqual(
      expect.arrayContaining([
        "`title` is built in, so `annotationsSchema` cannot declare it.",
        "Unknown annotation `placeholdr`. `annotationsSchema` declares `placeholder`, `title`.",
        "`placeholder` does not match what `annotationsSchema` declares for it.",
        "Example 1 does not pass the field's own rules.",
        "gold is not one of the `enum`'s values: free, pro.",
        '1 names 1 and "1" at once, so it cannot say which.',
        "1 is a choice already, at `oneOf[0]`.",
        "`order` names nope, which is not a field here. Fields: email, plan, size, mixed, tier.",
      ]),
    );
  });

  test("a default passes its field's rules, as authored and as each mutation leaves them", async () => {
    const errors = await lint({
      "schemas/signUp.yml": `description: A sign up form

tags:
  - web

type: object

annotationsSchema:
  type: object
  properties:
    default:
      type: string

properties:
  country:
    type: string
    enum: [nl, de, be]
    annotations:
      title: Country
      default: nl
  displayName:
    type: string
    minLength: 2
    annotations:
      default: A
  newsletter:
    type: boolean
    annotations:
      default: true

mutations:
  - key: german
    conditions:
      input: newsletter
      operator: equals
      value: false
    mutate:
      properties.country.annotations.default: de
  - key: unknown
    conditions:
      input: newsletter
      operator: equals
      value: false
    mutate:
      properties.newsletter.annotations.default: maybe
  - key: belgian
    conditions:
      input: newsletter
      operator: equals
      value: false
    mutate:
      properties.country.enum: [be]
`,
    });

    // The authored default that fails is reported once, by the annotations check, and each
    // default a mutation breaks once, by the first mutation it fails under. "german" passes.
    expect(errors.map(({ message }) => message)).toEqual([
      "`default` is built in, so `annotationsSchema` cannot declare it.",
      "Default A does not pass the field's own rules.",
      'With mutation "unknown", the `default` at properties.newsletter.annotations.default does not pass its field\'s rules.',
      'With mutation "belgian", the `default` at properties.country.annotations.default does not pass its field\'s rules.',
    ]);
  });

  test("readOnly and deprecated are true or false, without a vocabulary or beside one", async () => {
    const schema = (vocabulary: string, phone: string) => `description: A sign up form

tags:
  - web

type: object
${vocabulary}
properties:
  locked:
    type: boolean
  email:
    type: string
    annotations:
      readOnly: false
  phone:
    type: string
    annotations:
${phone}

mutations:
  - key: lock
    conditions:
      input: locked
      operator: equals
      value: true
    mutate:
      properties.email.annotations.readOnly: true
`;

    expect(
      await lint({
        "schemas/signUp.yml": schema("", "      readOnly: true\n      deprecated: true"),
      }),
    ).toEqual([]);

    // A project that declared them before they were built in, as booleans, changes nothing.
    const declared = `
annotationsSchema:
  type: object
  properties:
    readOnly:
      type: boolean
    deprecated:
      type: string
`;
    const errors = await lint({
      "schemas/signUp.yml": schema(declared, "      readOnly: 'yes'"),
    });
    expect(errors.map(({ at, message }) => [at.join("."), message])).toEqual([
      [
        "annotationsSchema.properties.deprecated",
        "`deprecated` is built in as true or false, so `annotationsSchema` can declare it as a boolean only. Give anything else another name.",
      ],
      ["properties.phone.annotations.readOnly", "`readOnly` must be true or false."],
    ]);
  });

  test("annotations a mutation writes or leaves are checked as authored ones are, each once", async () => {
    const root = createProject({
      "schemas/signUp.yml": `description: A sign up form

tags:
  - web

type: object

annotationsSchema:
  type: object
  properties:
    placeholder:
      type: string

properties:
  name:
    type: string
    annotations:
      title: Name
  kind:
    type: string
    enum: [a, b]
    annotations:
      options:
        a:
          title: A
        b:
          title: B

annotations:
  order: [name, kind]

mutations:
  - key: title
    conditions: { input: name, operator: exists }
    mutate:
      properties.name.annotations.title: 5
  - key: typo
    conditions: { input: name, operator: exists }
    mutate:
      annotations.placeholdr: Typo
  - key: order
    conditions: { input: name, operator: exists }
    mutate:
      annotations.order: [nope, name]
  - key: choice
    conditions: { input: name, operator: exists }
    mutate:
      properties.kind.enum:append: c
`,
      "targets/web.yml": webTarget,
    });
    try {
      const projectConfig = getProjectConfig(root);
      const deps = {
        rootDirectoryPath: root,
        projectConfig,
        datasource: new Datasource(projectConfig, root),
        options: {},
      };
      const result = await lintProject(deps as any, { json: true });
      expect(result.errors.map(({ path: at, message }) => ({ at: at.join("."), message }))).toEqual(
        [
          {
            at: "mutations.0",
            message:
              'With mutation "title", the annotations fail: `title` must be text. (at properties.name.annotations.title)',
          },
          {
            at: "mutations.1",
            message:
              'With mutation "typo", the annotations fail: Unknown annotation `placeholdr`. `annotationsSchema` declares `placeholder`. (at annotations.placeholdr)',
          },
          {
            at: "mutations.2",
            message:
              'With mutation "order", the annotations fail: `order` names nope, which is not a field here. Fields: name, kind. (at annotations.order[0])',
          },
        ],
      );
      // Every mutation applied together finds nothing new, so each finding is reported once.
      expect(
        (result.warnings || []).map(({ code, path: at, message }) => ({
          code,
          at: at.join("."),
          message,
        })),
      ).toEqual([
        {
          code: "option_without_title",
          at: "mutations.3",
          message:
            'With mutation "choice": Some choices have a `title` and c has none, so a list would show titles beside raw values. Give every choice a title, or none. (at properties.kind.annotations.options)',
        },
      ]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("a vocabulary's required names are carried by every node a handle reaches, and by every choice", async () => {
    const errors = await lint({
      "schemas/address.yml": `description: An address

annotationsSchema:
  type: object
  properties:
    help:
      type: string

type: object

properties:
  city:
    type: string

annotations:
  help: Where you live
`,
      "schemas/tone.yml": `description: What a choice carries

type: object

properties:
  tone:
    type: string

required: [tone]
`,
      "schemas/form.yml": `description: A form

annotationsSchema:
  type: object
  properties:
    help:
      type: string
    placeholder:
      type: string
  required: [help]

type: object

properties:
  email:
    type: string
    annotations:
      help: Where we write
  plan:
    type: string
    enum: [free, pro, team]
    optionSchema:
      schema: tone
    annotations:
      help: Pick one
      options:
        free:
          tone: grey
        pro:
          title: Pro
  tier:
    oneOf:
      - const: 1
        annotations:
          tone: blue
      - const: 2
    optionSchema:
      schema: tone
    annotations:
      help: Tiers
  tags:
    type: array
    items:
      type: string
    annotations:
      help: Tags
  address:
    schema: address
  nickname:
    oneOf:
      - type: object
        properties:
          first:
            type: string
      - const: null
    annotations:
      help: Optional

annotations:
  help: The whole form
`,
    });

    // A field beside a reference carries the referenced schema's annotations, and nothing inside a oneOf is reached.
    expect(errors.map(({ at, message }) => [at.join("."), message])).toEqual([
      [
        "properties.plan.annotations.options.pro",
        "`optionSchema` requires `tone`, which this choice does not have.",
      ],
      [
        "properties.plan.enum.2",
        "`optionSchema` requires `tone`, and the choice team has no entry in `options`.",
      ],
      [
        "properties.tier.oneOf.1",
        "`optionSchema` requires `tone`, which this choice does not have.",
      ],
      [
        "properties.tags.items",
        "`annotationsSchema` requires `help`, which this node does not have.",
      ],
    ]);
  });

  test("each list of choices follows its own optionSchema, and one without carries titles only", async () => {
    const errors = await lint({
      "schemas/countryOption.yml": `description: What a country carries

type: object

properties:
  flag:
    type: string
`,
      "schemas/form.yml": `description: A form

type: object

properties:
  country:
    type: string
    enum: [nl, de]
    optionSchema:
      schema: countryOption
    annotations:
      options:
        nl:
          title: Netherlands
          flag: nl
        de:
          title: Germany
          flag: de
  plan:
    type: string
    enum: [free, paid]
    optionSchema:
      type: object
      properties:
        price:
          type: number
      required: [price]
    annotations:
      options:
        free:
          title: Free
          price: 0
        paid:
          title: Paid
          flag: gb
  cycle:
    type: string
    enum: [monthly, yearly]
    annotations:
      options:
        monthly:
          title: Monthly
          tone: grey
  sizes:
    type: array
    items:
      type: string
      enum: [s, m]
      optionSchema:
        type: object
        properties:
          inStock:
            type: boolean
      annotations:
        options:
          s:
            title: Small
            inStock: true
  nickname:
    oneOf:
      - type: string
        enum: [ada, grace]
        optionSchema:
          type: object
          properties:
            emoji:
              type: string
        annotations:
          options:
            ada:
              title: Ada
              emoji: sparkles
      - const: null
`,
    });

    expect(errors.map(({ message, at }) => [at.join("."), message])).toEqual([
      [
        "properties.plan.annotations.options.paid",
        "`optionSchema` requires `price`, which this choice does not have.",
      ],
      [
        "properties.plan.annotations.options.paid.flag",
        "Unknown choice field `flag`. `optionSchema` declares `price`.",
      ],
      [
        "properties.cycle.annotations.options.monthly.tone",
        "`tone` is not a built in choice field, and its list has no `optionSchema` to declare it.",
      ],
    ]);
  });

  test("an optionSchema goes only beside the choices it describes", async () => {
    const errors = await lint({
      "schemas/plan.yml": `description: A plan

type: string

enum: [free, paid]
`,
      "schemas/form.yml": `description: A form

optionSchema:
  type: object

type: object

properties:
  plan:
    schema: plan
    optionSchema:
      type: object
  name:
    type: string
    optionSchema:
      type: object
  address:
    type: object
    optionSchema:
      type: object
    properties:
      country:
        type: string
        enum: [nl, de]
  sizes:
    type: array
    optionSchema:
      type: object
    items:
      type: string
      enum: [s, m]
  nickname:
    oneOf:
      - type: string
        enum: [ada, grace]
      - const: null
    optionSchema:
      type: object
`,
    });

    const misplaced =
      "`optionSchema` goes beside the choices it describes, an `enum` or a `oneOf` of consts, and this node has neither.";
    expect(errors.map(({ message, at }) => [at.join("."), message])).toEqual([
      ["optionSchema", misplaced],
      [
        "properties.plan.optionSchema",
        `${misplaced} A referenced schema's choices follow its own.`,
      ],
      ["properties.name.optionSchema", misplaced],
      ["properties.address.optionSchema", misplaced],
      ["properties.sizes.optionSchema", misplaced],
      ["properties.nickname.optionSchema", misplaced],
    ]);
  });

  test("a mutation cannot change a vocabulary", async () => {
    const errors = await lint({
      "schemas/form.yml": `description: A form

type: object

properties:
  plan:
    type: string
    enum: [free, paid]
    optionSchema:
      type: object
      properties:
        price:
          type: number

mutations:
  - key: cheaper
    conditions: "*"
    mutate:
      properties.plan.optionSchema.properties.price.minimum: 0
`,
    });

    expect(errors.map(({ message }) => message)).toEqual([
      "A mutation cannot change `optionSchema`, a vocabulary lint checks annotations against, which never reaches a datafile.",
    ]);
  });

  test("without a vocabulary only the built in annotations are allowed, and a vocabulary is an object", async () => {
    const errors = await lint({
      "schemas/plain.yml": `description: A plain schema

annotationsSchema:
  type: string

type: string

annotations:
  title: Plain
  placeholder: Type here
`,
    });

    expect(errors.map(({ message }) => message)).toEqual([
      "`annotationsSchema` must be an object schema, whose properties are the names annotations can have.",
      "`placeholder` is not a built in annotation, and this schema has no `annotationsSchema` to declare it.",
    ]);
  });

  test("warns when some choices have a title and others do not, and a choice list words its issue as enum", async () => {
    const warnings = await lintWarnings({
      "schemas/plan.yml": `description: A plan

type: object

properties:
  plan:
    type: string
    enum: [free, pro, team]
    annotations:
      options:
        free:
          title: Free
  tier:
    oneOf:
      - const: 1
        annotations:
          title: One
      - const: 2
    messages:
      enum: Choose a tier
      minLength: Never raised
`,
    });

    expect(warnings).toEqual([
      { code: "option_without_title", at: "properties.plan.annotations.options" },
      { code: "option_without_title", at: "properties.tier.oneOf" },
      { code: "message_never_shown", at: "properties.tier.messages.minLength" },
    ]);
  });

  test("targets take includeAnnotations, and variables' schemas take no annotations", async () => {
    expect(
      await lint({
        "schemas/request.yml": "description: A request\n\ntags:\n  - web\n\ntype: string\n",
        "targets/api.yml": "description: API\n\ntag: web\n\nincludeAnnotations: false\n",
      }),
    ).toEqual([]);

    const errors = await lint({
      "variables/payload.yml":
        "description: Payload\n\ntype: object\n\nproperties:\n  email:\n    type: string\n    annotations:\n      title: Email\n\ndefaultValue:\n  email: ada@example.com\n",
    });
    expect(errors.length).toBeGreaterThan(0);
  });

  test("a nullable field is a oneOf with const null, in schemas and variables", async () => {
    expect(
      await lint({
        "schemas/nickname.yml":
          "description: A nickname\n\noneOf:\n  - type: string\n    maxLength: 10\n  - const: null\n",
        "variables/nickname.yml":
          "description: Nickname\n\nschema: nickname\n\ndefaultValue: null\n",
      }),
    ).toEqual([]);
  });
});
