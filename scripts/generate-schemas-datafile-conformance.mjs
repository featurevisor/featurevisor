import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { createFeaturevisor } from "../packages/sdk/node-esm/index.js";
import { createSchemas, flattenIssues, orderIssues } from "../packages/schemas/node-esm/index.js";

// Builds the probe project with the CLI and records @featurevisor/schemas's
// answers on the datafile it writes, so ports test against what applications
// receive: conditions as JSON text, default messages, titles and mutations.
// Run after building the packages. `--check` compares without writing.
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const project = join(root, "scripts", "fixtures", "schemas-datafile-project");
const output = join(root, "conformance", "schemas-datafile.json");

const cli = (args) =>
  spawnSync(process.execPath, [join(root, "packages", "cli", "bin.js"), ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 120_000,
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
  });

// The fixture must be a project lint accepts, or ports test against a datafile no project builds.
const lint = cli(["lint", `--root-directory-path=${project}`]);
assert.equal(lint.status, 0, `The fixture project fails lint:\n${lint.stdout}${lint.stderr}`);

const build = cli([
  "build",
  "--print",
  `--root-directory-path=${project}`,
  "--environment=production",
  "--target=web",
  "--no-state-files",
  "--revision-from-hash",
]);
assert.equal(build.status, 0, build.stderr || build.stdout);
const datafile = JSON.parse(build.stdout);

const cases = [
  ["signUp", {}, {}],
  ["signUp", { accountType: "business", displayName: "A" }, {}],
  ["signUp", { accountType: "business", displayName: "Ada", taxId: "x" }, {}],
  ["signUp", { accountType: "business", displayName: "Ada", taxId: "DE123456789" }, {}],
  ["signUp", { accountType: "personal", displayName: "Ada", extra: 1 }, {}],
  ["signUp", { accountType: "other", displayName: 5 }, {}],
  ["signUp", { accountType: "personal", displayName: "😀😀" }, {}],
  ["checkout", { billingCountry: "nl", shippingCountry: "de" }, { plan: "paid" }],
  ["checkout", { billingCountry: "nl", shippingCountry: "de" }, { plan: "free" }],
  ["checkout", { billingCountry: "nl", shippingCountry: "nl" }, { plan: "paid" }],
  ["delivery", { country: "nl", express: true, document: "driversLicense", city: "Delft" }, {}],
  ["delivery", { country: "nl", express: true, document: "idCard", city: "Delft" }, {}],
  ["delivery", { country: "nl", express: true, street: "Markt", city: "Delft" }, {}],
  ["delivery", { insured: false }, {}],
  // One schema referenced twice: each use is validated in its own place.
  [
    "checkout",
    {
      billingCountry: "nl",
      billing: { city: "Amsterdam", country: "NL" },
      shipping: { country: "FR" },
    },
    {},
  ],
  ["register", { password: "short", confirmPassword: "x" }, {}],
  [
    "register",
    {
      password: "long enough",
      confirmPassword: "long enough",
      billingCountry: "nl",
      shippingCountry: "de",
    },
    { country: "nl" },
  ],
  [
    "register",
    {
      password: "long enough",
      confirmPassword: "long enough",
      billingCountry: "nl",
      shippingCountry: "de",
    },
    { country: "de" },
  ],
  ["register", { confirmPassword: "x" }, {}],
  // Rules that count, formats, and keys that bring others, each with its words.
  [
    "booking",
    {
      checkIn: "2026-02-30",
      rooms: 0,
      deposit: 700,
      rating: 5,
      email: "ada",
      reference: "1",
      street: "Markt",
      guests: [{ idNumber: "1" }],
    },
    {},
  ],
  [
    "booking",
    {
      checkIn: "2026-02-28",
      rooms: 1,
      deposit: 1000,
      rating: 4.5,
      email: "ada@example.com",
      reference: "BK-2026",
      street: "Markt",
      city: "Delft",
      postcode: "2611",
      guests: [{}],
    },
    {},
  ],
  // Objects told apart by one field, with the fields they share.
  ["payment", { amount: 5 }, {}],
  ["payment", { method: "cash", amount: 0 }, {}],
  ["payment", { method: "card", amount: 5, iban: "12" }, {}],
  ["payment", { method: "bank", amount: 5000, iban: "12" }, {}],
  // Two uses of one schema, one with changes of its own.
  ["household", { home: { country: "FR" }, holiday: { country: "FR" } }, {}],
  ["household", { moving: true, home: { city: "Ee" }, holiday: { city: "Ee" } }, {}],
  // Fields left empty, text with white space around it, and fields that do not apply.
  [
    "membership",
    {
      accountType: "personal",
      companyName: "Acme",
      nickname: "",
      seats: null,
      password: "",
      billing: { city: 5 },
      guests: [{ email: " " }],
    },
    {},
  ],
  [
    "membership",
    {
      accountType: "business",
      companyName: " Acme ",
      nickname: "  ",
      billing: { country: "nl" },
      guests: [{ email: " " }],
    },
    {},
  ],
  ["membership", { accountType: "business", companyName: " A " }, {}],
  // Limits from a variable, a part of one, the context and a table, and several on one field, in order.
  ["order", { total: 1200, deposit: 100000 }, {}],
  ["order", { total: 1200, deposit: 501 }, { country: "nl", depositLimit: 500 }],
  ["order", { insured: 5000 }, {}],
  ["order", { insured: 5001 }, {}],
  // A number in a message is written as JavaScript writes it: the shortest digits, then zeros.
  ["order", { insured: 73786976294838206464 }, {}],
  ["order", { insured: 123456789012345683968 }, {}],
  ["order", { insured: 1e21 }, {}],
  ["order", { country: "us", documentKind: "idCard" }, {}],
  ["order", { country: "fr", documentKind: "anything" }, {}],
  ["order", { payment: "giftCard", discount: 11 }, { country: "nl" }],
  ["order", { discount: 21 }, { country: "nl" }],
  ["order", { discount: 31 }, {}],
  // A titled field's own words, and a path for one without a title, at every depth.
  [
    "subscription",
    {
      country: "be",
      amount: 1.5,
      newsletter: "yes",
      topics: ["news", "weather"],
      notify: { email: 1 },
      readers: [{}, { email: 5 }, { email: "a" }],
      labels: { a: 1 },
      referrer: 5,
      other: true,
    },
    {},
  ],
  ["missing", {}, {}],
];

const plain = (value) => JSON.parse(JSON.stringify(value));

const results = cases.map(([schema, value, context]) => {
  const f = createFeaturevisor({ datafile, context, logLevel: "fatal" });
  const s = createSchemas(f);
  const result = s.validate(schema, value);
  const issues = plain(result.issues || []);
  // The issues by field, as every SDK flattens them and serialises them for a response.
  return { schema, value, context, issues, flattened: plain(flattenIssues(issues)) };
});

const f = createFeaturevisor({ datafile, logLevel: "fatal" });
const s = createSchemas(f);
const describe = (handle) => ({
  path: handle.path,
  fieldKeys: plain(handle.fieldKeys()),
  constraints: plain(handle.constraints),
  options: plain(handle.options),
  renderAs: handle.renderAs === undefined ? null : handle.renderAs,
  reads: plain(handle.reads),
  annotations: plain(handle.annotations),
  hash: handle.hash === undefined ? null : handle.hash,
  // What each field the handle's rules read leads a form to validate again.
  dependents: Object.fromEntries(
    handle.reads.map((read) => [read, plain(handle.dependents(read))]),
  ),
  progress: plain(handle.progress),
  excluded: handle.excluded,
  // Null for a field that starts with nothing.
  startingValues: plain(handle.startingValues() ?? null),
  // Null outside a view, which has nothing to send.
  payload: handle.payload === undefined ? null : plain(handle.payload),
});
const signUp = s.get("signUp");
const business = signUp.withInput({ accountType: "business" });
const bank = s.get("payment").withInput({ method: "bank", amount: 5000, cardToken: "a" });
const moving = s.get("household").withInput({ moving: true });
const membership = s.get("membership").withInput({
  accountType: "personal",
  companyName: "Acme",
  nickname: "",
  seats: null,
  password: "",
  billing: { city: 5 },
  guests: [{ email: " " }],
});
const memberBusiness = s.get("membership").withInput({
  accountType: "business",
  companyName: " Acme ",
  nickname: "  ",
  billing: { country: "nl" },
  guests: [{ email: " " }],
});
const booking = s.get("booking");
// What a street and a kind of document bring is required only once each is typed.
const bookingStreet = booking.withInput({ street: "Markt", guests: [{ idType: "passport" }, {}] });
const order = s.get("order");
const dutchOrder = order.withInput(
  { country: "nl", payment: "giftCard" },
  { context: { country: "nl", depositLimit: 500 } },
);
const members = {
  signUp: describe(signUp),
  accountType: describe(signUp.field("accountType")),
  displayName: describe(signUp.field("displayName")),
  taxId: describe(signUp.field("taxId")),
  businessTaxId: describe(business.field("taxId")),
  newsletter: describe(signUp.field("newsletter")),
  businessNewsletter: describe(business.field("newsletter")),
  business: describe(business),
  // `billing` and `shipping` both reference `address`, so each lists its own constraints and options.
  checkout: describe(s.get("checkout")),
  register: describe(s.get("register")),
  // Fields no order lists come in name order by code point: a UTF-16 sort would put the emoji first.
  profile: describe(s.get("profile")),
  delivery: describe(s.get("delivery")),
  deliveryExpress: describe(s.get("delivery").withInput({ country: "nl", express: true })),
  payment: describe(s.get("payment")),
  paymentIban: describe(s.get("payment").field("iban")),
  paymentBank: describe(bank),
  paymentBankMethod: describe(bank.field("method")),
  household: describe(s.get("household")),
  householdHoliday: describe(s.get("household").field("holiday")),
  householdMoving: describe(moving),
  membership: describe(membership),
  membershipCompany: describe(membership.field("companyName")),
  membershipBusiness: describe(memberBusiness),
  membershipBusinessCompany: describe(memberBusiness.field("companyName")),
  membershipGuest: describe(memberBusiness.field("guests.0")),
  // withInput on a field of a view keeps the view's input, so a business's billing applies,
  // and on a field with no view around it, nothing around it excludes the field.
  membershipBusinessBilling: describe(
    memberBusiness.field("billing").withInput({ country: "nl", city: 5 }),
  ),
  membershipBilling: describe(s.get("membership").field("billing").withInput({ city: 5 })),
  booking: describe(booking),
  bookingCheckIn: describe(booking.field("checkIn")),
  bookingStreet: describe(bookingStreet),
  bookingStreetCity: describe(bookingStreet.field("city")),
  bookingStreetGuest: describe(bookingStreet.field("guests.0")),
  subscription: describe(s.get("subscription")),
  subscriptionReader: describe(s.get("subscription").field("readers[]")),
  subscriptionNotify: describe(s.get("subscription").field("notify")),
  order: describe(order),
  dutchOrder: describe(dutchOrder),
  dutchOrderKind: describe(dutchOrder.field("documentKind")),
  // A handle outside a view applies the mutations that read the context alone, here the Dutch
  // cap on discounts, and none that reads the input.
  orderInNl: describe(
    createSchemas(
      createFeaturevisor({ datafile, context: { country: "nl" }, logLevel: "fatal" }),
    ).get("order"),
  ),
};

// What a form starts with from a saved record, and by the context.
const starts = [
  ["signUp", undefined, {}],
  // A key the schema lacks is left out, and a field saved as nothing starts empty.
  ["signUp", { id: 7, email: "a@b.co", accountType: null, displayName: "Ada" }, {}],
  ["membership", { accountType: "business", guests: [{ id: 1, email: "x@y.z" }, {}] }, {}],
  ["household", { moving: true, people: [{ name: "Ada", age: 3 }], extra: 1 }, {}],
  ["delivery", undefined, { country: "nl" }],
  ["order", { total: 5, payment: null }, { country: "nl" }],
  // Defaults for what is missing, at every depth, and none for what was saved as nothing.
  ["subscription", undefined, {}],
  ["subscription", undefined, { country: "nl" }],
  ["subscription", { country: "us" }, {}],
  // No record at all, which a saved one of null is too.
  ["subscription", null, {}],
  [
    "subscription",
    {
      id: 7,
      newsletter: null,
      topics: null,
      notify: { sms: true, push: true },
      address: {},
      readers: [{ id: 1, email: "a@b.co" }, { role: "owner" }, null],
      labels: { colour: "red", size: null },
    },
    {},
  ],
  // Not what the schema describes, which validating says.
  ["checkout", { billing: "no", shipping: [] }, {}],
  ["missing", { a: 1 }, {}],
].map(([schema, saved, context]) => ({
  schema,
  ...(saved === undefined ? {} : { saved }),
  context,
  startingValues: plain(
    createSchemas(createFeaturevisor({ datafile, logLevel: "fatal" }))
      .get(schema)
      .startingValues(saved, { context }),
  ),
}));

// Form data as a browser posts it, read by each schema's types, with the field or the input it is read under.
const forms = [
  // Text stays text, a number is one where it reads as one, and an unchecked box is false.
  ["subscription", "country=nl&language=nl&amount=12&newsletter=on&notify.sms=true&other=1"],
  ["subscription", "amount= 12 &newsletter=false&notify.email=false&greeting= Hi "],
  ["subscription", "amount=12px&newsletter=maybe&country="],
  ["subscription", "amount=1e3&amount=2"],
  // A fraction for an integer is a number, which the field's type then refuses.
  ["subscription", "amount=1.5"],
  // An integer reads a sign and digits alone, so fifty five thousand written with a point, a
  // comma or an exponent stays text, which its type refuses. A number reads a point and an exponent.
  ["booking", "rooms=55.000&deposit=1e3&rating=4.5"],
  ["booking", "rooms= +2 &deposit=00500&rating=.5e1"],
  ["booking", "rooms=5.&deposit=1,000&rating=4,5"],
  // A number no number can hold stays its text, rather than another number.
  ["subscription", "amount=12345678901234567890"],
  ["subscription", "amount=1e999"],
  ["subscription", ""],
  // Several values of one name, a list by index, and by brackets.
  ["subscription", "topics=news&topics=offers"],
  ["subscription", "topics=news"],
  ["subscription", "topics[]=news&topics[]=offers"],
  // An item of a list of values is a value, so an empty one named by its index keeps its
  // place, while a name given again adds no item for an empty text.
  ["subscription", "topics.0=&topics.3=news&topics=&topics=offers"],
  // Rows come in index order, whatever the names' order, numbered from 0, so a removed row
  // leaves no gap, and a row whose inputs were all empty stays as an empty object.
  ["subscription", "readers.1.email=b&readers.0.email=a&readers.1.role=owner"],
  ["subscription", "readers[0].email=a&readers[0][role]=owner&readers[2].email=c&amount=1"],
  ["subscription", "readers.4.email=&readers.9.email=b"],
  // A far index is one row, since rows are no more than the names posted.
  ["subscription", "readers.5000000.email=a&amount=1"],
  ["subscription", "readers.3.email=a"],
  // An open object's keys, a key with a dot quoted in brackets, and names that reach for a
  // prototype, which are left out.
  ["subscription", "labels.colour=red&labels.__proto__=x&__proto__.admin=true&constructor=1"],
  ["subscription", 'labels["member.joined"]=yes&labels.prototype=x&labels.constructor=y'],
  // The fields a choice brings, and those of a variant.
  ["signUp", "accountType=business&taxId=DE123456789&email=a@b.co&newsletter=on"],
  ["payment", "method=bank&amount=500&iban=NL1&cardToken="],
  ["booking", "checkIn=2026-12-24&rooms=2&guests.0.idType=passport&street=Markt"],
  ["household", "moving=on&home.city=Delft&people.0.name=Ada&people.0.age=36"],
  // Clearing a field that takes null sets it to null.
  ["subscription", "referrer=&language="],
  ["subscription", "referrer=A"],
  ["order", "country=nl&total=1500&express=on&payment=giftCard"],
  // A raw body as a server receives it, decoded as URLSearchParams decodes it: a plus is a
  // space, a bad escape stays as written, bytes that are not UTF-8 read as U+FFFD, and an
  // empty pair is no field.
  ["subscription", "greeting=Hello+there%21&country=n%6C"],
  ["subscription", "greeting=%C3%28&language=%E2%82"],
  ["subscription", "greeting=100%&amount=1&&language=nl&="],
].map(([schema, query]) => {
  const handle = createSchemas(createFeaturevisor({ datafile, logLevel: "fatal" })).get(schema);
  const data = new URLSearchParams(query);
  return {
    schema,
    body: query,
    data: [...data.entries()],
    value: plain(handle.fromFormData(data)),
  };
});

// Issues a server adds of its own, such as from a unique index, merged with a validation's,
// ordered as the form reads and flattened by field, as every SDK lets a server do.
const merged = [
  [
    "signUp",
    { accountType: "business", displayName: "A" },
    [{ path: ["displayName"], code: "taken", message: "That name is taken" }],
  ],
  [
    "subscription",
    { amount: "x", readers: [{}, { email: 5 }] },
    [
      { path: ["readers", 0, "email"], code: "taken", message: "That reader is taken" },
      { path: [], code: "limit", message: "Try again later" },
    ],
  ],
].map(([schema, value, extra]) => {
  const handle = createSchemas(createFeaturevisor({ datafile, logLevel: "fatal" })).get(schema);
  const own = extra.map((issue) => ({ ...issue, params: {}, schema: "" }));
  const ordered = orderIssues([...own, ...(handle.validate(value).issues || [])], handle);
  return {
    schema,
    value,
    extra,
    ordered: ordered.map(({ path, code }) => [path, code]),
    flattened: plain(flattenIssues(ordered)),
  };
});

// A field far past the end of its list, as a request can name, judged alone in a view and at once.
const farIndexes = [
  ["subscription", { readers: [{ email: "a@b.co" }] }, "readers.900000000.email", "   "],
  ["subscription", { readers: [{ email: "a@b.co" }] }, "readers.900000000", {}],
  ["subscription", { readers: [{ email: "a@b.co" }] }, "readers.1.email", 5],
  ["subscription", { readers: [{ email: "a@b.co" }] }, "readers.999999999.email", 5],
  ["subscription", { readers: [{ email: "a@b.co" }] }, "readers.1000000000.email", "a@b.co"],
  ["subscription", { readers: [{ email: "a@b.co" }] }, "readers.01.email", "a@b.co"],
].map(([schema, input, field, value]) => {
  const handle = createSchemas(createFeaturevisor({ datafile, logLevel: "fatal" }))
    .get(schema)
    .withInput(input)
    .field(field);
  return { schema, input, field, value, issues: plain(handle.validate(value).issues || []) };
});

// A field of a view validated with its value in place: the entries of the objects around it
// whose path is the field, or inside it, judge the view's whole input, and wait for the issues
// of shape of the fields they read, as validating the whole value does. Entries about other
// fields do not report at the field.
const viewFields = [
  ["register", { password: "lovelace1" }, "confirmPassword", "lovelace2"],
  ["register", { password: "lovelace1" }, "confirmPassword", "lovelace1"],
  ["register", { password: 5 }, "confirmPassword", "lovelace2"],
  ["register", { password: "short" }, "confirmPassword", "lovelace2"],
  ["register", { password: "lovelace1", confirmPassword: "other" }, "password", "lovelace2"],
  ["delivery", { city: "Delft", document: "passport" }, "insured", true],
  ["delivery", { city: "Delft", document: "id" }, "insured", true],
].map(([schema, input, field, value]) => {
  const handle = createSchemas(createFeaturevisor({ datafile, logLevel: "fatal" }))
    .get(schema)
    .withInput(input)
    .field(field);
  return { schema, input, field, value, issues: plain(handle.validate(value).issues || []) };
});

// A message's last step, which a translation plugs into: here it answers the code and the
// message, and nothing for `required`, which keeps the message chosen.
const translations = [
  ["signUp", { accountType: "business", displayName: "A" }],
  ["subscription", { amount: "x", country: "fr" }],
].map(([schema, value]) => {
  const s = createSchemas(createFeaturevisor({ datafile, logLevel: "fatal" }), {
    translate: (issue) =>
      issue.code === "required" ? undefined : `${issue.code}|${issue.message}`,
  });
  return {
    schema,
    value,
    messages: (s.validate(schema, value).issues || []).map((issue) => issue.message),
  };
});

// Another datafile with the same revision, as tests often set, read for its own schemas.
const sameRevision = (schemas) => ({
  schemaVersion: "4",
  revision: "1",
  segments: {},
  features: {},
  schemas,
});
const named = {
  hash: "n1",
  type: "object",
  properties: { name: { type: "string", minLength: 2 } },
};
const updates = (() => {
  const first = sameRevision({ named });
  const second = sameRevision({
    named: {
      ...named,
      hash: "n2",
      properties: { name: { type: "string", minLength: 2, trim: true } },
    },
  });
  const f = createFeaturevisor({ datafile: first, logLevel: "fatal" });
  const s = createSchemas(f);
  const handle = s.get("named");
  const steps = [];
  for (const datafile of [first, second]) {
    f.setDatafile(datafile, true);
    steps.push({
      datafile,
      schema: "named",
      value: { name: " A" },
      issues: plain(handle.validate({ name: " A" }).issues || []),
    });
  }
  return steps;
})();

// Form data under mutations, on a datafile of its own: card and PayPal for everyone, an invoice
// for business accounts, a segment, and Klarna with a birth date where the order ships to
// Germany, read from what was posted. Each is a variant a mutation appends, so its fields are
// read only once the context or what was read says it applies.
const formsUnderMutations = (() => {
  const variant = (method, properties, required) => ({
    type: "object",
    properties: { method: { type: "string", const: method }, ...properties },
    required: ["method", ...required],
  });
  const datafile = {
    schemaVersion: "4",
    revision: "1",
    segments: {
      business: {
        hash: "b1",
        conditions: [{ attribute: "accountType", operator: "equals", value: "business" }],
      },
    },
    features: {},
    schemas: {
      checkout: {
        hash: "c1",
        type: "object",
        properties: { country: { type: "string" }, payment: { schema: "payment" } },
        required: ["payment"],
        mutations: [
          {
            key: "klarna",
            conditions: [{ input: "country", operator: "equals", value: "de" }],
            operations: [
              {
                op: "append",
                path: ["properties", "payment", "oneOf"],
                value: variant(
                  "klarna",
                  { birthDate: { type: "string" }, newsletter: { type: "boolean" } },
                  ["birthDate"],
                ),
              },
            ],
          },
        ],
      },
      payment: {
        hash: "p1",
        oneOf: [
          variant("card", { cardToken: { type: "string" } }, ["cardToken"]),
          variant("paypal", {}, []),
        ],
        mutations: [
          {
            key: "invoice",
            conditions: "business",
            operations: [
              {
                op: "append",
                path: ["oneOf"],
                value: variant(
                  "invoice",
                  { company: { type: "string" }, seats: { type: "integer" } },
                  ["company"],
                ),
              },
            ],
          },
        ],
      },
    },
  };
  const invoice = "payment.method=invoice&payment.company=Acme&payment.seats=5";
  const klarna = "payment.method=klarna&payment.birthDate=1990-01-31";
  const cases = [
    ["checkout", invoice, {}],
    ["checkout", invoice, { accountType: "business" }],
    ["checkout", `country=de&${klarna}`, {}],
    ["checkout", `country=nl&${klarna}`, {}],
    ["payment", "method=invoice&company=Acme&seats=5", { accountType: "business" }],
  ].map(([schema, body, context]) => ({
    schema,
    body,
    context,
    value: plain(
      createSchemas(createFeaturevisor({ datafile, logLevel: "fatal" }))
        .get(schema)
        .fromFormData(body, { context }),
    ),
  }));
  return { datafile, cases };
})();

// An open object's keys, on a datafile of its own: a key it requires is worded by its own key and
// a value by "*", alike when the whole value is validated and when a field's handle validates
// one, so the browser's field check and the server say the same.
const openKeys = (() => {
  const datafile = {
    schemaVersion: "4",
    revision: "1",
    segments: {},
    features: {},
    schemas: {
      listing: {
        hash: "l1",
        type: "object",
        properties: {
          title: {
            type: "object",
            additionalProperties: { type: "string", maxLength: 5 },
            required: ["en"],
            messages: {
              en: { required: "Write it in English at least" },
              "*": { maxLength: "Keep it under {maxLength} characters" },
            },
          },
        },
        required: ["title"],
      },
    },
  };
  const s = createSchemas(createFeaturevisor({ datafile, logLevel: "fatal" }));
  const handle = s.get("listing");
  const issues = (result) => plain(result.issues || []);
  const cases = [
    { schema: "listing", value: { title: {} } },
    { schema: "listing", value: { title: { en: "Houses" } } },
    { schema: "listing", field: "title.en" },
    { schema: "listing", field: "title.en", value: "Houses" },
    { schema: "listing", input: { title: {} }, field: "title.en" },
  ].map((each) => {
    const field =
      each.field && (each.input ? handle.withInput(each.input) : handle).field(each.field);
    return { ...each, issues: issues((field || handle).validate(each.value)) };
  });
  return { datafile, cases };
})();

// What every SDK's constants name: each issue code, and each kind a field renders as.
const typesSource = readFileSync(join(root, "packages", "schemas", "src", "types.ts"), "utf8");
const unionOf = (name) => {
  const found = typesSource.match(new RegExp(`export type ${name} =([^;]+);`));
  assert.ok(found, `No ${name} in types.ts`);
  return [...found[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
};
const codes = { issues: unionOf("IssueCode"), renderAs: unionOf("RenderAs") };

// Field paths as forms write them, with what a handle names each.
const paths = [
  "readers[0].email",
  'readers.1["role"]',
  "readers[]",
  "notify[email]",
  "labels[\"'b'\"]",
  "labels[''b'']",
  'labels["""b"""]',
  "labels[x.y]",
  "labels.a.b",
].map((field) => {
  const handle = createSchemas(createFeaturevisor({ datafile, logLevel: "fatal" }))
    .get("subscription")
    .field(field);
  return { schema: "subscription", field, path: handle.path, name: handle.name };
});

const fixture = {
  kind: "featurevisor.schemas-datafile",
  schemaVersion: 1,
  datafile,
  cases: results,
  starts,
  forms,
  paths,
  members,
  merged,
  farIndexes,
  viewFields,
  formsUnderMutations,
  openKeys,
  translations,
  updates,
  codes,
};
const text = `${JSON.stringify(fixture, null, 2)}\n`;

if (process.argv.includes("--check")) {
  assert.equal(readFileSync(output, "utf8"), text, "conformance/schemas-datafile.json is stale");
  console.log("conformance/schemas-datafile.json is current");
} else {
  writeFileSync(output, text);
  console.log(`Wrote ${cases.length} cases to conformance/schemas-datafile.json`);
}
