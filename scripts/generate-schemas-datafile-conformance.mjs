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
const { transfer } = datafile.schemas;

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
  // A variant's own rules that read the fields beside it: a mutation, an issue at a shared field
  // and one worded with another, and a limit looked up by one. A card has none of them, and a
  // shared field that does not apply is absent to them too.
  ["transfer", { amount: 2, currency: "eur", method: "card", cardToken: "a" }, {}],
  ["transfer", { amount: 2, currency: "eur", method: "bank", iban: "NL1" }, {}],
  ["transfer", { amount: 2000, currency: "eur", method: "bank", iban: "NL1" }, {}],
  ["transfer", { amount: 2000, currency: "eur", method: "card" }, {}],
  ["transfer", { amount: 50, currency: "eur", method: "bank", giftNote: "Hi" }, {}],
  ["transfer", { amount: 50, currency: "sek", method: "bank", giftNote: "Hi" }, {}],
  ["transfer", { amount: 50, currency: "eur", method: "bank", fee: 11 }, {}],
  ["transfer", { amount: 50, currency: "sek", method: "bank", fee: 11 }, {}],
  [
    "transfer",
    { amount: 50, currency: "eur", method: "bank", iban: "DE1", receiver: { country: "NL" } },
    {},
  ],
  ["transfer", { amount: "x", currency: "eur", method: "bank", iban: "NL1" }, {}],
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
  // Keys a path would read otherwise are quoted in every path written, and an open object's value
  // issue names its key in params.
  ["subscription", { country: "nl", amount: 5, labels: { "member.joined": 1, 2024: true } }, {}],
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
  ["transfer", { currency: "eur", method: "bank", iban: "NL1" }, "amount", 2],
  ["transfer", { currency: "eur", method: "card" }, "amount", 2],
  ["transfer", { amount: 20, currency: "eur", method: "bank" }, "fee", 11],
  ["transfer", { amount: 20, currency: "sek", method: "bank" }, "fee", 11],
  // An optional object nobody filled in asks for none of its fields, and one with a value for those it requires.
  ["checkout", {}, "billing.city", ""],
  ["checkout", {}, "billing.city", null],
  ["checkout", { billing: { city: "" } }, "billing.city", ""],
  ["checkout", { billing: { country: "NL" } }, "billing.city", ""],
  ["household", {}, "home.city", ""],
  // An entry can report at a field that is empty.
  ["contact", {}, "phone", ""],
  ["contact", {}, "phone", null],
  ["contact", { email: "user-1@example.com" }, "phone", ""],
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

// What each schema a build never writes, or one whose reads have no value, reports beside its
// issues: at the first value, at the same value again and at it once more under a new datafile,
// since each failure is told once for a datafile and a limit left out every time. Telemetry
// counts these by code and details, so every SDK words both alike.
const diagnostics = (() => {
  const text = { type: "string" };
  const limited = (maxLength) => ({ ...text, maxLength });
  const always = (key, ...operations) => ({ key, conditions: "*", operations });
  const schemas = {
    // One pattern in two fields and a referenced schema is told once, whichever carries it.
    patterns: {
      type: "object",
      properties: {
        code: { ...text, pattern: "(" },
        other: { ...text, pattern: "(" },
        more: { schema: "pattern" },
      },
    },
    pattern: { ...text, pattern: "(" },
    mutation: { ...text, mutations: [always("lost", { op: "remove", path: ["pattern"] })] },
    loop: { schema: "loop" },
    keyword: { ...text, startsWith: "a" },
    format: { ...text, format: "duration" },
    operator: {
      ...text,
      mutations: [
        {
          key: "near",
          conditions: [{ attribute: "country", operator: "within", value: "eu" }],
          operations: [],
        },
      ],
    },
    // One schema that fails in two ways tells both.
    both: {
      type: "object",
      properties: { a: { ...text, startsWith: "a" }, b: limited({ attribute: "none" }) },
    },
    gone: { type: "object", properties: { home: { schema: "nowhere" } } },
    missing: limited({ variable: "none" }),
    invalid: limited({ attribute: "word" }),
    lookupNested: limited({ lookup: { table: { a: 1 }, key: { attribute: "word" } } }),
    lookupMissing: limited({ lookup: { table: { a: 1 } }, key: { attribute: "word" } }),
    lookupNoKey: limited({ lookup: { table: { a: 1 } }, key: { attribute: "none" } }),
    fallback: limited({ attribute: "none", ifMissing: { value: 1 } }),
    skipped: limited({ attribute: "none", ifMissing: "skip" }),
  };
  const datafile = (revision) => ({
    schemaVersion: "4",
    revision,
    segments: {},
    features: {},
    variables: {},
    schemas: Object.fromEntries(
      Object.entries(schemas).map(([key, schema]) => [key, { hash: key, ...schema }]),
    ),
  });
  const context = { word: "long" };
  const values = {
    patterns: { code: "a", other: "b", more: "c" },
    both: { a: "a", b: "b" },
    gone: { home: {} },
  };
  const cases = [...Object.keys(schemas), "nowhere"].map((schema) => {
    const value = values[schema] ?? "ab";
    let told = [];
    const f = createFeaturevisor({
      datafile: datafile("1"),
      context,
      logLevel: "debug",
      onDiagnostic: ({ level, code, details }) => {
        if (code.startsWith("schema_")) told.push({ level, code, details });
      },
    });
    const s = createSchemas(f);
    let issues;
    const validate = () => {
      told = [];
      issues = plain(s.validate(schema, value).issues || []);
      return plain(told);
    };
    const first = validate();
    const again = validate();
    f.setDatafile(datafile("2"));
    return { schema, value, first, again, renewed: validate(), issues };
  });
  return { context, first: datafile("1"), second: datafile("2"), cases };
})();

// Form data, fields and starts read by the value, on a datafile of its own: rows and an open
// object's values under their own mutations, a field several variants share, rows of nullable
// objects, optional groups nobody touched, keys of an object that allows any value, boxes and
// questions, readings that go round, quoted keys, read only objects, choices a lookup took away,
// and optional objects saved empty.
const byValue = (() => {
  const giftLine = {
    type: "object",
    properties: {
      kind: { type: "string", enum: ["plain", "gift"] },
      qty: { type: "integer" },
    },
    required: ["kind"],
    mutations: [
      {
        key: "giftLine",
        conditions: [{ input: "kind", operator: "equals", value: "gift" }],
        operations: [
          { op: "set", path: ["properties", "message"], value: { type: "string", minLength: 1 } },
          { op: "set", path: ["properties", "wraps"], value: { type: "integer", minimum: 1 } },
          { op: "set", path: ["properties", "card"], value: { type: "boolean" } },
          { op: "append", path: ["required"], value: "message" },
        ],
      },
    ],
  };
  const answer = {
    type: "object",
    properties: { kind: { type: "string" } },
    oneOf: [
      {
        type: "object",
        properties: { kind: { type: "string", const: "yesNo" }, value: { type: "boolean" } },
        required: ["kind", "value"],
      },
      {
        type: "object",
        properties: { kind: { type: "string", const: "scale" }, value: { type: "integer" } },
        required: ["kind", "value"],
      },
    ],
    required: ["kind"],
  };
  const account = {
    hash: "ac1",
    type: "object",
    properties: { iban: { type: "string" }, holder: { type: "string" } },
  };
  const labelText = {
    type: "object",
    properties: { text: { type: "string" }, note: { type: "string" } },
    required: ["text"],
    mutations: [
      {
        key: "noted",
        conditions: [{ input: "text", operator: "exists" }],
        operations: [{ op: "set", path: ["properties", "note", "minLength"], value: 2 }],
      },
    ],
  };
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
  // Which variant it is, `kind`, is required while there are variants, so a missing one names
  // only a mutation that changes which branches there are.
  const kind = (value, extra = {}) => ({
    type: "object",
    properties: { kind: { type: "string", const: value }, ...extra },
    required: ["kind"],
  });
  const attribution = (hash, operation) => ({
    hash,
    type: "object",
    properties: { kind: { type: "string" } },
    oneOf: [kind("a", { months: { type: "integer", maximum: 6 } }), kind("b"), kind("e")],
    required: ["kind"],
    mutations: [{ key: "changed", conditions: "*", operations: [operation] }],
  });
  const datafile = {
    schemaVersion: "4",
    revision: "1",
    segments: {},
    features: {},
    schemas: {
      insideBranch: attribution("ib1", {
        op: "set",
        path: ["oneOf", 0, "properties", "months", "maximum"],
        value: 2,
      }),
      addsBranch: attribution("ab1", { op: "append", path: ["oneOf"], value: kind("c") }),
      cart: {
        hash: "c1",
        type: "object",
        properties: {
          note: { type: "string" },
          lines: { type: "array", items: giftLine },
          byId: { type: "object", additionalProperties: giftLine },
          delivery: {
            type: "object",
            properties: { slots: { type: "array", minItems: 1, items: { type: "string" } } },
            required: ["slots"],
          },
          marketing: {
            type: "object",
            properties: { consent: { const: true }, channel: { type: "string" } },
          },
          people: {
            type: "array",
            items: {
              oneOf: [
                {
                  type: "object",
                  properties: { name: { type: "string" }, age: { type: "integer" } },
                },
                { const: null },
              ],
            },
          },
          extra: { type: "object", additionalProperties: true },
        },
      },
      questionnaire: {
        hash: "q1",
        type: "object",
        properties: {
          single: answer,
          rows: { type: "array", items: answer },
          payment: {
            type: "object",
            oneOf: [
              {
                type: "object",
                properties: { method: { const: "card" }, number: { type: "integer" } },
                required: ["method", "number"],
              },
              {
                type: "object",
                properties: {
                  method: { const: "bank" },
                  number: { type: "string", pattern: "^[0-9]{4,}$" },
                },
                required: ["method", "number"],
              },
            ],
          },
        },
      },
      answers: {
        hash: "a1",
        type: "object",
        properties: {
          newsletter: { type: "boolean" },
          acceptTerms: { const: true },
          smoker: { enum: [true, false] },
          pregnant: { type: "boolean", enum: [true, false] },
        },
        required: ["smoker", "acceptTerms"],
      },
      choices: {
        hash: "ch1",
        type: "object",
        properties: {
          level: { oneOf: [{ const: 1 }, { const: 2 }, { const: 3 }] },
          agreed: { oneOf: [{ const: true }, { const: false }] },
          size: { oneOf: [{ enum: [1, 2] }, { const: null }] },
          sharedSize: { schema: "sizes" },
          extras: {
            oneOf: [
              { type: "array", items: { type: "string", enum: ["a", "b"] } },
              { const: null },
            ],
          },
          scores: {
            oneOf: [{ const: null }, { type: "array", items: { enum: [1, 2, 3] } }],
          },
          seats: { oneOf: [{ const: 0 }, { type: "integer", minimum: 10 }] },
          mixed: { oneOf: [{ const: 1 }, { const: "one" }] },
          rows: {
            type: "array",
            items: {
              type: "object",
              properties: { level: { oneOf: [{ const: 3 }, { const: null }] } },
            },
          },
        },
      },
      picks: {
        hash: "pk1",
        type: "object",
        properties: {
          tags: {
            oneOf: [{ type: "array", items: { type: "string" } }, { const: null }],
          },
          note: { oneOf: [{ type: "string" }, { const: null }] },
        },
        required: ["tags"],
      },
      sizes: { hash: "sz1", oneOf: [{ oneOf: [{ const: 1 }, { const: 2 }] }, { const: null }] },
      // `b` is a field once `a` is there, and `a` goes once `b` is there, so readings go round.
      turns: {
        hash: "t1",
        type: "object",
        properties: { a: { type: "integer" }, c: { type: "string" } },
        mutations: [
          {
            key: "bringsB",
            conditions: [{ input: "a", operator: "exists" }],
            operations: [{ op: "set", path: ["properties", "b"], value: { type: "integer" } }],
          },
          {
            key: "dropsA",
            conditions: [{ input: "b", operator: "exists" }],
            operations: [{ op: "remove", path: ["properties", "a"] }],
          },
        ],
      },
      club: {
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
              "*": { type: "string" },
              "": { type: "string" },
              note: { type: "string" },
            },
            required: ["a.b", "*"],
            dependentRequired: { "a.b": ["note"] },
          },
        },
        required: ["labels"],
      },
      // Conditions, entries and mutations that read and write keys a path would read otherwise,
      // beside the root and inside an object, which every written path quotes the same way.
      survey: {
        hash: "su1",
        type: "object",
        properties: {
          answers: {
            type: "object",
            properties: {
              2024: { type: "string" },
              2025: { type: "string" },
              "a.b": { type: "string" },
              note: { type: "string" },
            },
            mutations: [
              {
                key: "asksAgain",
                conditions: [{ input: "2024", operator: "exists" }],
                operations: [
                  { op: "set", path: ["properties", "2025", "minLength"], value: 2 },
                  { op: "set", path: ["required"], value: ["a.b"] },
                ],
              },
            ],
            issues: [
              {
                key: "changed",
                conditions: [{ input: "2025", operator: "equals", value: "no" }],
                path: "2024",
                message: "Changed since",
              },
            ],
          },
        },
        mutations: [
          {
            key: "skips",
            conditions: [{ input: "answers.2024", operator: "equals", value: "skip" }],
            operations: [
              {
                op: "set",
                path: ["properties", "answers", "properties", "a.b", "excluded"],
                value: true,
              },
            ],
          },
        ],
      },
      account,
      hire: {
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
              {
                op: "set",
                path: ["properties", "bank", "annotations"],
                value: { readOnly: true },
              },
            ],
          },
        ],
      },
      shipping: {
        hash: "sh1",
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
        },
        required: ["country", "service"],
      },
      // Groups and lists whose fields others read, to see what a change to the whole depends on.
      contacts: {
        hash: "co1",
        type: "object",
        properties: {
          contact: { type: "string" },
          summary: { type: "string" },
          notifications: {
            type: "object",
            properties: {
              sms: { type: "boolean" },
              phone: { type: "string" },
              quiet: {
                type: "object",
                properties: { from: { type: "string" }, to: { type: "string" } },
              },
            },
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
              properties: {
                name: { type: "string" },
                email: { type: "string" },
                address: {
                  type: "object",
                  properties: { city: { type: "string" }, postcode: { type: "string" } },
                  mutations: [
                    {
                      key: "cityGiven",
                      conditions: [{ input: "city", operator: "exists" }],
                      operations: [{ op: "appendUnique", path: ["required"], value: "postcode" }],
                    },
                  ],
                },
              },
              mutations: [
                {
                  key: "named",
                  conditions: [{ input: "name", operator: "exists" }],
                  operations: [{ op: "appendUnique", path: ["required"], value: "email" }],
                },
              ],
            },
          },
        },
        mutations: [
          {
            key: "smsContact",
            conditions: [{ input: "notifications.sms", operator: "equals", value: true }],
            operations: [{ op: "appendUnique", path: ["required"], value: "contact" }],
          },
        ],
        issues: [
          {
            key: "phoneNeedsSummary",
            conditions: [{ input: "notifications.phone", operator: "exists" }],
            path: "summary",
            message: "Say what the phone is for",
          },
        ],
      },
      // A rule that reads a group or a list whole, and groups a parent always requires or not.
      around: {
        hash: "ar1",
        type: "object",
        properties: {
          note: { type: "string" },
          gift: { type: "string" },
          lines: {
            type: "array",
            items: { type: "object", properties: { qty: { type: "number" } } },
          },
          other: {
            type: "object",
            properties: { street: { type: "string" }, city: { type: "string" } },
          },
          billing: {
            type: "object",
            properties: { street: { type: "string" }, city: { type: "string" } },
          },
          maybe: {
            oneOf: [
              {
                type: "object",
                properties: { street: { type: "string" }, city: { type: "string" } },
              },
              { const: null },
            ],
          },
        },
        required: ["billing", "maybe"],
        issues: [
          {
            key: "linesNeedNote",
            conditions: [{ input: "lines", operator: "exists" }],
            path: "note",
            message: "Say what the lines are for",
          },
          {
            key: "otherNeedsGift",
            conditions: [{ input: "other", operator: "exists" }],
            path: "gift",
            message: "Say who the gift is for",
          },
        ],
      },
      transfer,
      // The same, where a mutation writes what the parent requires, so no group is always there.
      aroundChanged: {
        hash: "ar2",
        type: "object",
        properties: {
          note: { type: "string" },
          billing: {
            type: "object",
            properties: { street: { type: "string" }, city: { type: "string" } },
          },
        },
        required: ["billing"],
        mutations: [
          {
            key: "noteGiven",
            conditions: [{ input: "note", operator: "exists" }],
            operations: [{ op: "remove", path: ["required"] }],
          },
        ],
      },
      // Rules under the keys of an open object, one of which it requires without listing it.
      labelled: {
        hash: "la1",
        type: "object",
        properties: {
          titles: {
            type: "object",
            properties: { en: { type: "string" } },
            additionalProperties: labelText,
            required: ["nl"],
          },
          rows: { type: "array", items: { type: "object", additionalProperties: labelText } },
        },
      },
      // Replies hold comments themselves.
      thread: {
        hash: "th1",
        type: "object",
        properties: {
          text: { type: "string" },
          replies: { type: "array", items: { schema: "thread" } },
        },
        required: ["text"],
      },
      sheet: {
        hash: "sh1",
        type: "object",
        properties: {
          grid: { type: "array", items: { type: "array", items: { type: "string" } } },
          people: {
            type: "array",
            items: { type: "object", properties: { email: { type: "string" } } },
          },
          boxes: {
            type: "array",
            items: {
              type: "object",
              properties: {
                lines: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: { kind: { type: "string" } },
                    mutations: [
                      {
                        key: "counted",
                        conditions: [{ input: "kind", operator: "equals", value: "count" }],
                        operations: [
                          { op: "set", path: ["properties", "amount"], value: { type: "integer" } },
                        ],
                      },
                    ],
                  },
                },
              },
            },
          },
          text: { type: "string" },
          number: { type: "number" },
          shapes: {
            oneOf: [
              { type: "array", items: { type: "string" }, maxItems: 0 },
              { type: "array", items: { type: "string" }, minItems: 2 },
            ],
          },
        },
      },
      partner,
      person: {
        hash: "pe1",
        type: "object",
        properties: {
          name: { type: "string" },
          co: partner,
          ref: { schema: "partner" },
          maybe: { oneOf: [{ schema: "partner" }, { const: null }] },
          rows: { type: "array", items: { type: "object", properties: { extra: partner } } },
        },
      },
    },
  };
  const instance = (context = {}) =>
    createSchemas(createFeaturevisor({ datafile, context, logLevel: "fatal" }));
  const forms = [
    [
      "cart",
      "lines.0.kind=plain&lines.0.qty=1&lines.1.kind=gift&lines.1.message=Happy+birthday&lines.1.wraps=2",
    ],
    ["cart", "byId.a1.kind=gift&byId.a1.message=Hi&byId.b2.kind=plain&byId.b2.message=No"],
    [
      "cart",
      "lines.9.message=Later&lines.4.kind=plain&lines.9.kind=gift&lines.7.qty=x&lines.4.message=No",
    ],
    ["cart", "people.0.name=&people.1.name=Bo&people.3.age=&people.7.name=Al"],
    ["cart", "note=Hi"],
    ["cart", "note=Hi&marketing.channel=email&delivery.slots=a"],
    ["cart", "extra.colour=red&extra.size=5&extra.a.b=1"],
    [
      "questionnaire",
      "single.value=on&single.kind=yesNo&rows.0.kind=scale&rows.0.value=4&rows.1.value=true&rows.1.kind=yesNo",
    ],
    ["questionnaire", "payment.number=0042&payment.method=bank"],
    ["questionnaire", "payment.method=card&payment.number=0042"],
    ["answers", ""],
    ["answers", "smoker=false&pregnant=true&acceptTerms=on"],
    ["club", 'labels["member.joined"]=on&labels["2024"]=on&odd["a.b"]=xy&odd["x]y"]=z'],
    // Choices written as constants read as the kind they all have, whether or not the field can
    // be null, and a list that can be null fills by its name given several times.
    [
      "choices",
      "level=2&agreed=true&size=1&extras=a&extras=b&scores=1&scores=2&seats=12&sharedSize=2&rows.0.level=3",
    ],
    ["choices", "level=x&size=&extras=&seats=ten&sharedSize="],
    ["choices", "agreed=maybe"],
    ["choices", "level=1.5&extras=a&seats=1e1"],
    ["choices", "extras[]=a&extras[]=b&scores.0=2"],
    // Two kinds share no reading, so the text stays as it was posted.
    ["choices", "mixed=1"],
    ["choices", "mixed=one"],
    ["choices", ""],
    // An empty text is `null` for a nullable field, and no choice for a nullable list, which is
    // missing, or the empty list where it is required.
    ["picks", "tags=&note="],
    ["picks", "tags=a"],
    ["picks", ""],
    // The same body reads the same however the handle is reached, whatever a view holds.
    ["turns", "a=1&b=2&c=x"],
    ["turns", "a=1&b=2&c=x", { a: 1, b: 2 }],
    ["turns", "a=1&b=2&c=x", { b: 2 }],
    // A name through `[]` adds a row of its own, an empty text is an item only where its index names
    // one, and an empty row that is named is kept.
    ["sheet", "people[].email=a&people[].email=b"],
    ["sheet", "people.0="],
    ["sheet", "grid.0.0="],
    ["sheet", "grid.0[]="],
    ["sheet", "grid[]=a"],
    ["sheet", "grid.0=a"],
    // Rows inside rows are read by their own values, whatever indexes both were posted under.
    [
      "sheet",
      "boxes.3.lines.7.kind=count&boxes.3.lines.7.amount=5&boxes.1.lines.2.kind=note&boxes.1.lines.2.amount=6&boxes.3.lines.4.kind=note&boxes.3.lines.4.amount=7",
    ],
    // Text stays the words a box would read, a large number is one, and which of two lists a field
    // is, is for validation to say.
    ["sheet", "text=on"],
    ["sheet", "text=true"],
    ["sheet", "number=1e300"],
    ["sheet", "shapes=a&shapes=b"],
    // Nothing is known of a schema the datafile lacks.
    ["gone", "a=1"],
  ].map(([schema, body, input]) => {
    const handle = instance().get(schema);
    const value = plain(
      (input === undefined ? handle : handle.withInput(input)).fromFormData(body),
    );
    return {
      schema,
      body,
      ...(input === undefined ? {} : { input }),
      value,
      issues: plain(handle.validate(value).issues || []),
    };
  });
  const fields = [
    ["answers", ""],
    ["answers", "newsletter"],
    ["answers", "acceptTerms"],
    ["answers", "smoker"],
    ["answers", "pregnant"],
    ["cart", "extra.colour", undefined, {}, { any: [1] }],
    ["hire", "locked.since"],
    ["hire", "locked.deep.iban"],
    ["hire", "bank.iban"],
    ["hire", "bank.iban", {}, { role: "manager" }],
    ["shipping", "", { country: "de", service: "overnight" }],
    ["shipping", "", { country: "nl", service: "overnight" }],
    ["club", ""],
    ["club", "", { labels: {}, odd: { note: "x" } }],
    ["club", "odd"],
    ["club", 'labels["member.joined"]', undefined, {}, true],
    ["survey", ""],
    ["survey", "", { answers: { 2024: "yes" } }, {}, { answers: { 2024: "yes", 2025: "n" } }],
    ["survey", "", { answers: { 2024: "skip", "a.b": "x" } }, {}, { answers: { 2025: "no" } }],
    ["survey", "answers", undefined, {}, { 2024: "yes" }],
    ["labelled", "", { titles: { "nl.be": {}, de: { text: "Heim" }, é: {}, a: {} } }],
    ["labelled", "titles", { titles: { nl: {} }, rows: [{ de: {} }] }],
    ["labelled", "", { rows: [{}, { de: {}, at: { text: "Heim" } }] }],
    ["thread", "", { text: "Hello", replies: [{ replies: [{ text: "Hi", replies: [{}] }] }] }],
    ["thread", "replies.0", { replies: [{ replies: [{}, { text: "Hi" }] }] }],
    ["insideBranch", "", undefined, {}, {}],
    ["insideBranch", "", undefined, {}, { kind: "a", months: 3 }],
    ["addsBranch", "", undefined, {}, {}],
    // A variant whose rules read the fields beside it.
    ["transfer", ""],
    ["transfer", "", { amount: 2000, currency: "sek", method: "bank", giftNote: "Hi" }],
    ["transfer", "reference", { amount: 2000, currency: "sek", method: "bank" }],
    ["transfer", "reference", { amount: 20, currency: "eur", method: "bank", giftNote: "Hi" }],
    ["transfer", "reference", { amount: 20, currency: "sek", method: "bank", giftNote: "Hi" }],
    ["transfer", "fee", { amount: 20, currency: "eur", method: "bank" }, {}, 11],
    ["transfer", "fee", { amount: 20, currency: "sek", method: "bank" }, {}, 11],
    // A schema the datafile lacks, and a field its schema lacks, describe nothing and take no value.
    ["gone", "", undefined, {}, { a: 1 }],
    ["gone", "a.b", { a: { b: 1 } }, {}, 1],
    ["cart", "nothing", undefined, {}, 1],
    ["cart", "note.deeper", { note: "a" }, {}, 1],
    ["cart", "lines.0.nothing", { lines: [{ nothing: 1 }] }, {}, 1],
  ].map(([schema, field, input, context = {}, value]) => {
    const root = instance(context).get(schema);
    const view = input === undefined ? root : root.withInput(input);
    const handle = field === "" ? view : view.field(field);
    return {
      schema,
      field,
      ...(input === undefined ? {} : { input }),
      context,
      path: handle.path,
      renderAs: handle.renderAs === undefined ? null : handle.renderAs,
      constraints: plain(handle.constraints),
      annotations: plain(handle.annotations),
      reads: plain(handle.reads),
      dependents: Object.fromEntries(
        handle.reads.map((read) => [read, plain(handle.dependents(read))]),
      ),
      progress: plain(handle.progress),
      ...(value === undefined ? {} : { value, issues: plain(handle.validate(value).issues || []) }),
    };
  });
  const starts = [
    ["person", { name: "A", co: {}, ref: {}, maybe: {}, rows: [{ extra: {} }] }],
    ["person", { name: "A", co: { name: "" }, ref: { name: " " }, maybe: { name: "" } }],
    ["person", { co: { name: "B" } }],
    // An excluded field starts with its value, for when it applies, so it is a value here.
    ["person", { co: { note: "kept" }, ref: { name: "", note: "x" } }],
    // A saved null is no value, a null row keeps its place, and a key the schema refuses is left out.
    ["person", { name: null, maybe: null, rows: [null, { extra: null }], other: null }],
    ["person", { rows: null }],
    ["gone", { a: 1 }],
  ].map(([schema, saved]) => ({
    schema,
    saved,
    startingValues: plain(instance().get(schema).startingValues(saved)),
  }));
  // What a change at a path makes to validate again, for a group, a nested group, a list, a row, a
  // field inside a row and a path the schema lacks.
  const dependents = [
    ["contacts", "notifications"],
    ["contacts", "notifications.quiet"],
    ["contacts", "notifications.sms"],
    ["contacts", "invites"],
    ["contacts", "invites.0"],
    ["contacts", "invites.1.name"],
    ["contacts", "invites.1.address"],
    ["contacts", "invites[].address.city"],
    ["contacts", "nothing.here"],
    ["around", "lines.0.qty"],
    ["around", "other.city"],
    ["around", "billing.street"],
    ["around", "maybe.street"],
    ["aroundChanged", "billing.street"],
    ["transfer", "amount"],
    ["transfer", "currency"],
    ["transfer", "receiver"],
    ["labelled", "titles.*.text"],
    ["labelled", "titles.nl.text"],
    ["labelled", 'titles["nl.be"].text'],
    ["labelled", "titles.en"],
    ["labelled", "titles.en.text"],
    ["labelled", "titles.de"],
    ["labelled", "rows.1.nl.text"],
  ].map(([schema, path]) => ({
    schema,
    path,
    dependents: plain(instance().get(schema).dependents(path)),
  }));
  return { datafile, forms, fields, starts, dependents };
})();

// Datafiles that keep their revision, set in turn on one instance with one handle kept from the
// start: one that changes the segment a mutation reads changes the version and the answer, and
// one with the same content changes neither.
const keptRevision = (() => {
  const content = (plan) => ({
    schemaVersion: "4",
    revision: "1",
    segments: {
      free: { hash: plan, conditions: [{ attribute: "plan", operator: "equals", value: plan }] },
    },
    features: {},
    schemas: {
      order: {
        hash: "o1",
        type: "object",
        properties: { qty: { type: "integer", maximum: 10 } },
        mutations: [
          {
            key: "free",
            conditions: "free",
            operations: [{ op: "set", path: ["properties", "qty", "maximum"], value: 2 }],
          },
        ],
      },
    },
  });
  const context = { plan: "pro" };
  const f = createFeaturevisor({ datafile: content("free"), context, logLevel: "fatal" });
  const handle = createSchemas(f).get("order");
  let version = handle.version;
  const value = { qty: 5 };
  const steps = [content("free"), content("pro"), content("pro")].map((datafile) => {
    f.setDatafile(datafile, true);
    const changed = handle.version !== version;
    version = handle.version;
    return {
      datafile,
      versionChanged: changed,
      constraints: plain(handle.constraints),
      issues: plain(handle.validate(value).issues || []),
    };
  });
  return { context, schema: "order", value, steps };
})();

// A datafile merged into the first that keeps its revision and changes only schemas another one
// references, a constant that tells variants apart among them: a handle kept from the start of the
// one that references them says and does the new.
const keptRevisionMerged = (() => {
  const content = (schemas) => ({
    schemaVersion: "4",
    revision: "1",
    segments: {},
    features: {},
    schemas,
  });
  const name = (more) => ({ hash: "n1", type: "string", ...more });
  const way = (by, field) => ({
    type: "object",
    properties: { by, [field]: { type: "string" } },
    required: ["by", field],
  });
  const contact = {
    oneOf: [way({ schema: "email" }, "address"), way({ const: "phone" }, "number")],
  };
  // A branch that is a `oneOf` of its own, whose branches a constant tells apart only after the merge.
  const signer = {
    oneOf: [
      { oneOf: [way({ schema: "role" }, "name"), way({ const: "self" }, "since")] },
      { type: "string" },
    ],
  };
  const properties = { name: { schema: "name" }, contact, signer };
  const first = content({
    guest: { hash: "g1", type: "object", properties },
    name: name({}),
    email: { hash: "e1", const: "email" },
    role: { hash: "r1", type: "string" },
  });
  const merge = content({
    name: name({ trim: true, minLength: 2 }),
    email: { hash: "e2", const: "mail" },
    role: { hash: "r2", const: "parent" },
  });
  const f = createFeaturevisor({ datafile: first, logLevel: "fatal" });
  const handle = createSchemas(f).get("guest");
  const values = [
    { name: " Ada " },
    { name: "A" },
    { contact: { by: "email" } },
    { contact: { by: "mail" } },
    { contact: { by: "mail", address: "a@b.co" } },
    { signer: { by: "parent" } },
    { signer: "Ada" },
  ];
  const say = () => ({
    constraints: plain(handle.constraints),
    results: values.map((value) => {
      const { value: read, issues = [] } = handle.validate(value);
      return plain({ value: read === undefined ? null : read, issues });
    }),
  });
  const before = say();
  f.setDatafile(merge);
  return { schema: "guest", first, merge, values, before, after: say() };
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
  // A key in quotes is that key, whatever it holds, and is written quoted where a path would read
  // it otherwise: with a dot, a bracket or nothing in it, as `*`, or as digits of an index.
  'labels["member.joined"]',
  "labels['member.joined']",
  'labels["2024"]',
  'labels["a]b"]',
  'labels["*"]',
  'labels[""]',
  'labels["\\"q\\""]',
  // Written as JSON quotes text and no further, so no SDK escapes what another leaves as it is.
  'labels["a.b&c"]',
  'labels["a.<b>/é"]',
  'labels["a.\\nb"]',
  'labels["a.\u2028b"]',
  'labels["a.\\u0001\x7fb"]',
  'labels["a.😀"]',
  "labels.01",
].map((field) => {
  const handle = createSchemas(createFeaturevisor({ datafile, logLevel: "fatal" }))
    .get("subscription")
    .field(field);
  return { schema: "subscription", field, path: handle.path, name: handle.name };
});

// What a request can make a schema do, on a datafile of its own, where a schema leads to itself.
// Nothing here nests in the file, since some languages' JSON readers stop at a hundred levels: a
// runner puts each value `levels` deep under `under`, and reports how deep the read value is.
const limits = (() => {
  const branch = (properties, required = []) => ({ type: "object", properties, required });
  const datafile = {
    schemaVersion: "4",
    revision: "1",
    segments: {},
    features: {},
    schemas: {
      // Every branch leads back to the schema, so trying each at every level doubles the work.
      rule: {
        hash: "r1",
        oneOf: [
          branch({ not: { schema: "rule" }, a: { type: "string" } }),
          branch({ not: { schema: "rule" }, b: { type: "string", trim: true } }, ["b"]),
        ],
      },
      // Branches that a value beside the field tells apart, in a list of rows holding equal values.
      rows: {
        hash: "r2",
        type: "array",
        items: {
          type: "object",
          properties: {
            size: { type: "string" },
            tags: {
              oneOf: [
                {
                  type: "array",
                  items: { type: "string" },
                  maxItems: {
                    lookup: { table: { small: 1, large: 2 } },
                    key: { input: "size" },
                  },
                },
                { type: "array", items: { type: "string" }, minItems: 9 },
              ],
            },
          },
        },
      },
      // Branches whose list's items are limited by what is beside the list, which is read trimmed in
      // one branch around them and not in the other.
      labels: {
        hash: "l1",
        oneOf: [
          {
            type: "array",
            items: {
              type: "string",
              maxLength: {
                lookup: { table: { small: 1, large: 9 } },
                key: { input: "size" },
              },
            },
          },
          { type: "array", items: { type: "integer" } },
        ],
      },
      sized: {
        hash: "s1",
        oneOf: [
          branch({ size: { type: "string" }, labels: { schema: "labels" } }),
          branch({ size: { type: "string", trim: true }, labels: { schema: "labels" } }),
        ],
      },
      // Text trimmed behind references, a choice with null, a list and open values.
      short: { hash: "s2", type: "string", trim: true, minLength: 2 },
      again: { hash: "s3", schema: "short" },
      trims: {
        hash: "s4",
        type: "object",
        properties: {
          name: { schema: "again" },
          nick: { oneOf: [{ schema: "short" }, { const: null }] },
          tags: { type: "array", items: { schema: "short" } },
          more: { type: "object", additionalProperties: { schema: "short" } },
        },
      },
      // Objects a field tells apart, trimmed as they are read, where anything can be sent.
      way: {
        hash: "w1",
        oneOf: [
          branch({ by: { const: "card" }, holder: { type: "string", trim: true } }, ["by"]),
          branch({ by: { const: "bank" }, iban: { type: "string", trim: true } }, ["by", "iban"]),
        ],
      },
      paid: {
        hash: "p1",
        type: "object",
        properties: { way: { schema: "way" }, ways: { type: "array", items: { schema: "way" } } },
      },
      nest: {
        hash: "n1",
        type: "object",
        properties: { a: { schema: "nest" }, b: { type: "string" }, c: { type: "string" } },
        mutations: [
          {
            key: "both",
            conditions: [{ input: "b", operator: "exists" }],
            operations: [{ op: "append", path: ["required"], value: "c" }],
          },
        ],
      },
    },
  };
  const instance = () => createSchemas(createFeaturevisor({ datafile, logLevel: "fatal" }));
  const nest = (value, under, levels) => {
    for (let level = 0; level < levels; level++) value = { [under]: value };
    return value;
  };
  const depthOf = (value, under) => {
    let depth = 0;
    for (; value && value[under] !== undefined; value = value[under]) depth++;
    return depth;
  };
  const issues = (result) => plain(result.issues || []);
  const values = [
    ["rule", { a: "x" }, "not", 40],
    ["rule", { c: 1 }, "not", 40],
    [
      "rows",
      [
        { size: "large", tags: ["a", "b"] },
        { size: "small", tags: ["a", "b"] },
        { size: "large", tags: ["a", "b"] },
      ],
      "not",
      0,
    ],
    ["sized", { size: " small ", labels: ["a"] }, "not", 0],
    ["sized", { size: "small", labels: ["a"] }, "not", 0],
    ["trims", { name: " x ", nick: " x ", tags: [" x "], more: { a: " x " } }, "not", 0],
    ["trims", { name: " xy ", nick: null, tags: [], more: { a: " xy " } }, "not", 0],
    ...["card", 1, null, true, ["card"], {}, { by: "bank", iban: " x " }, { by: ["bank"] }].map(
      (way) => ["paid", { way, ways: [way] }, "not", 0],
    ),
    ["way", "card", "not", 0],
  ].map(([schema, value, under, levels]) => ({
    schema,
    value,
    under,
    levels,
    issues: issues(instance().validate(schema, nest(value, under, levels))),
  }));
  // A name is read up to 256 steps, whatever comes after it, so what comes back is that deep or nothing.
  const names = [
    [100, "b"],
    [255, "b"],
    [256, "b"],
    [20000, "b"],
  ].map(([times, last]) => {
    const value = instance()
      .get("nest")
      .fromFormData([[`${"a.".repeat(times)}${last}`, "x"]]);
    return { schema: "nest", repeat: "a.", times, last, under: "a", depth: depthOf(value, "a") };
  });
  // A field's path past the limit is judged alone, and nothing depends on it.
  const fields = [3, 300, 20000].map((times) => {
    const path = `${"a.".repeat(times)}b`;
    const handle = instance().get("nest");
    const view = handle.withInput({ b: "x" });
    return {
      schema: "nest",
      input: { b: "x" },
      repeat: "a.",
      times,
      last: "b",
      value: 1,
      issues: issues(view.field(path).validate(1)),
      dependents: times > 256 ? [...view.dependents(path)] : undefined,
    };
  });
  return { datafile, values, names, fields };
})();

// Checks in code and lookups, written as data so every SDK runs the same ones: each answers what it is
// given here, whatever its value, and says that it was asked. They pin which are asked, for which
// values and in which order, what holds one back, and how its issue is placed, titled and worded.
const recordChecks = async () => {
  const text = (title, extra = {}) => ({
    type: "string",
    ...(title ? { annotations: { title } } : {}),
    ...extra,
  });
  const datafile = {
    schemaVersion: "4",
    revision: "1",
    segments: {},
    features: {},
    schemas: {
      place: {
        hash: "p1",
        type: "object",
        properties: { city: text("City"), zip: text() },
        messages: { city: { refine: "No trips to {title}" } },
      },
      trip: {
        hash: "t1",
        type: "object",
        properties: {
          total: { type: "integer" },
          note: text(undefined, { maxLength: 4 }),
          email: text("Email"),
          from: { schema: "place" },
          seats: {
            type: "array",
            annotations: { title: "Seats" },
            items: { type: "array", items: { type: "string" } },
          },
          tags: { type: "array", items: { type: "string" } },
          lines: {
            type: "array",
            maxItems: 3,
            annotations: { title: "Lines" },
            items: {
              type: "object",
              properties: {
                kind: { type: "string" },
                qty: { type: "integer", annotations: { title: "Quantity" } },
              },
              mutations: [
                {
                  key: "gift",
                  conditions: [{ input: "kind", operator: "equals", value: "gift" }],
                  operations: [
                    { op: "set", path: ["properties", "words"], value: text("Gift words") },
                  ],
                },
              ],
            },
          },
          labels: { type: "object", additionalProperties: { type: "string" } },
          pay: {
            oneOf: [
              {
                type: "object",
                properties: { by: { const: "card" }, number: text("Card") },
                required: ["by"],
              },
              {
                type: "object",
                properties: {
                  by: { const: "bank" },
                  number: text("Account"),
                  branch: { type: "object", properties: { city: text() } },
                },
                required: ["by"],
              },
            ],
          },
          secret: text("Secret", { excluded: true }),
          maybe: { oneOf: [{ type: "string" }, { const: null }] },
        },
        required: [],
        messages: { email: { refine: "{title} is taken" } },
        mutations: [
          {
            key: "titled",
            conditions: "*",
            operations: [
              { op: "set", path: ["properties", "tags", "annotations"], value: { title: "Tags" } },
            ],
          },
          {
            key: "home",
            conditions: [{ input: "note", operator: "equals", value: "home" }],
            operations: [{ op: "set", path: ["properties", "from", "excluded"], value: true }],
          },
          {
            key: "asked",
            conditions: [{ input: "email", operator: "equals", value: "ask" }],
            operations: [{ op: "append", path: ["required"], value: "labels" }],
          },
          {
            key: "taken",
            conditions: [{ input: "maybe", operator: "equals", value: "take" }],
            operations: [
              { op: "set", path: ["properties", "from"], value: { schema: "place" } },
              {
                op: "set",
                path: ["properties", "labels"],
                value: { type: "object", additionalProperties: text(undefined, { maxLength: 4 }) },
              },
            ],
          },
        ],
      },
    },
  };
  const no = (path, more = {}) => ({ key: path || "whole", path, answer: false, ...more });
  const yes = (path, more = {}) => ({ ...no(path, more), answer: true });
  const refused = "{title} is refused";
  const given = [
    // An item without a title takes its list's, however deep lists nest and whatever wrote the title.
    ...[
      ["seats[][]", { seats: [["a"], [], ["b", "c"]] }, "seats.2.1", "c"],
      ["seats[]", { seats: [["a"]] }, "seats.0", ["a"]],
      ["tags[]", { tags: ["a", "b"] }, "tags.1", "b"],
      ["lines[].qty", { lines: [{ qty: 1 }, {}, { qty: 2 }] }, "lines.2.qty", 2],
      ["lines[]", { lines: [{ qty: 1 }] }, "lines.0", { qty: 1 }],
      // A field inside an item is no item, so the item's own handle lends it no title.
      ["lines[].kind", { lines: [{ kind: "a" }] }, "lines.0", { kind: "a" }],
      [
        "lines[].words",
        { lines: [{ words: "a" }, { kind: "gift", words: "b" }] },
        "lines.1.words",
        "b",
      ],
      ["from.city", { from: { city: "Delft", zip: "1" } }, "from.city", "Delft"],
      ["labels.*", { labels: { nl: "a", "a.b": "b" } }, "labels.nl", "a"],
      ["labels.*", { labels: { "*": "a" } }, 'labels["*"]', "a"],
      ["pay.number", { pay: { by: "bank", number: "1" } }, "pay.number", "1"],
    ].flatMap(([path, input, field, value]) => [
      { refine: [no(path)], value: input },
      { refine: [no(path, { message: refused })], value: input },
      { refine: [no(path, { message: refused })], input, field, value },
    ]),
    // A value of an open object names its key, unless the check gives a param of that name.
    { refine: [no("labels.*", { message: "{key} is refused" })], value: { labels: { nl: "a" } } },
    {
      refine: [
        no("labels.*", { answer: { params: { key: "mine" } }, message: "{key} is refused" }),
      ],
      value: { labels: { nl: "a" } },
    },
    // Nothing is asked for a field that is not there, one that is excluded or one of another variant.
    { refine: [no("email"), no("from.city"), no("lines[].qty")], value: { lines: [] } },
    { refine: [no("secret"), no("from.zip")], value: { secret: "a", from: { zip: "1" } } },
    { refine: [no("from"), no("from.zip")], value: { note: "home", from: { zip: "1" } } },
    { refine: [no("maybe"), no("")], value: { maybe: null } },
    // A rule's issue at a field holds back its checks, and one a check reads holds that check back,
    // while one beside it, or above what it reads, does not.
    { refine: [no("note"), no("email")], value: { note: "a long one", email: "a" } },
    ...[
      ["from", { from: { city: 1 } }],
      ["from.zip", { from: { zip: 1 } }],
      ["from.zip", { from: { city: 1 } }],
      ["from.zip", { note: "a long one" }],
      ["lines.1.qty", { lines: [{}, { qty: "x" }] }],
      ["lines.1.qty", { lines: [{ qty: "x" }, {}] }],
      ["lines[].qty", { lines: [{}, { qty: "x" }] }],
      ["lines[].qty", { lines: [{ kind: 1 }] }],
      ["lines[].qty", { lines: [{}, {}, {}, {}] }],
      ["labels.*", { labels: { a: 1 } }],
      ["labels.a", { labels: { a: 1 } }],
      ["labels.a", { labels: { b: 1 } }],
    ].map(([read, value]) => ({
      refine: [no("total", { reads: [read] })],
      value: { total: 1, ...value },
    })),
    // Checks of one place stop at the first that fails, and those of other places run all the same.
    {
      refine: [
        yes("email", { key: "first" }),
        no("email", { key: "second" }),
        no("email", { key: "third" }),
        no("total"),
        no(""),
      ],
      value: { email: "a", total: 1 },
    },
    // Its own message wins over the schema's, and its params fill either, never over `refine` or `title`.
    { refine: [no("email", { message: "Not {title}, says {refine}" })], value: { email: "a" } },
    {
      refine: [
        no("email", {
          answer: {
            params: { title: "mine", refine: "mine", range: { from: 1 }, most: 3, open: false },
          },
          message: "{title} {refine} {range} {most} {open} {none}",
        }),
      ],
      value: { email: "a" },
    },
    { refine: [no("total", { answer: { params: {} } })], value: { total: 1 } },
    // One field's checks run for that field alone, those of what is inside it included.
    {
      refine: [no("from"), no("from.zip"), no("email"), no("")],
      input: { email: "a", from: { city: "Delft" } },
      field: "from",
      value: { zip: "1" },
    },
    // Outside a view it holds its own value alone, so a check that reads anything else is not asked.
    ...[
      {},
      { input: { email: "a", from: { city: "Delft" }, lines: [{ kind: "a" }, { kind: "a" }] } },
    ].flatMap((view) => [
      {
        refine: [
          yes("from.zip", { key: "inside", reads: ["from.city"] }),
          yes("from.zip", { key: "outside", reads: ["email"] }),
          yes("from.zip", { key: "both", reads: ["from.city", "email"] }),
        ],
        ...view,
        field: "from",
        value: { zip: "1", city: "Delft" },
      },
      {
        refine: [
          yes("lines[].qty", { key: "itsRow", reads: ["lines[].kind"] }),
          yes("lines[].qty", { key: "oneRow", reads: ["lines.1.kind"] }),
          yes("lines.1.qty", { key: "sameRow", reads: ["lines.1.kind"] }),
        ],
        ...view,
        field: "lines.1",
        value: { kind: "a", qty: 1 },
      },
    ]),
    { refine: [no("lines[].qty")], input: {}, field: "lines", value: [{ qty: 1 }, { qty: 2 }] },
    // A lookup that finds nothing says the value is none of the choices, and one that finds it says nothing.
    {
      optionSources: [
        { key: "cities", path: "from.city", finds: false },
        { key: "tags", path: "tags[]", finds: false, message: "No such tag" },
        { key: "emails", path: "email", finds: true },
      ],
      value: { from: { city: "Delft" }, tags: ["a"], email: "a" },
    },
    // What a check or a source reads has its field among its dependents, in every row.
    {
      refine: [no("total", { reads: ["lines[].qty", "from"] }), no("lines[].words")],
      optionSources: [{ key: "tags", path: "tags[]", finds: true, reads: ["email"] }],
      value: {},
      dependents: ["lines.1.qty", "lines", "from.city", "email", "note", "total"],
    },
    { refine: [yes("tags[]", { reads: ["tags[]"] })], value: {}, dependents: ["tags.0", "tags"] },
    // One that reads one key or one row follows that one, and one that reads all of them each.
    {
      refine: [
        yes("total", { reads: ["labels.nl", "lines.1.qty"] }),
        yes("note", { reads: ["labels.*"] }),
        yes("labels.*", { reads: ["labels.*"] }),
      ],
      value: {},
      dependents: [
        "labels.nl",
        "labels.de",
        'labels["*"]',
        "labels.*",
        "labels",
        "lines.0.qty",
        "lines.1.qty",
        "lines.1",
        "lines[].qty",
        "lines",
      ],
    },
    // One on a single row or key is named as such, and what is in another row is nothing to it.
    {
      refine: [
        yes("lines.1.qty", { reads: ["total"] }),
        yes("lines[2]", { reads: ["lines.2.kind"] }),
        yes("labels.nl", { reads: ["labels.nl", "note"] }),
      ],
      value: {},
      dependents: [
        "total",
        "note",
        "lines.0.kind",
        "lines.1.kind",
        "lines.2.kind",
        "lines.1.qty",
        "labels.nl",
        "labels.de",
        "lines",
        "labels",
      ],
    },
    // A source that only searches checks nothing, and its field follows what it reads all the same.
    {
      optionSources: [{ key: "tags", path: "tags[]", reads: ["email", "from.city"] }],
      value: { tags: ["a"] },
      dependents: ["email", "from.city", "from", "tags.0"],
    },
    // A check waits while its own field or one it reads is malformed, so what changes the rules
    // of either has the check's field among its dependents. A group that is only asked for holds
    // back what reads the group, and not what reads a field inside it.
    {
      refine: [
        yes("total", { reads: ["from.city"] }),
        yes("maybe", { reads: ["lines[].words"] }),
        yes("lines", { reads: ["maybe"] }),
        yes("tags", { reads: ["labels"] }),
        yes("secret", { reads: ["labels.nl"] }),
        yes("seats", { reads: ["pay.branch.city"] }),
      ],
      value: {},
      dependents: ["note", "lines.0.kind", "email", "maybe", "pay.by"],
    },
    // One that reads its own field in every row has the fields of the others among its dependents,
    // and one on a group or a list is a dependent of what is inside, whatever it says it reads.
    {
      refine: [
        yes("lines[].qty", { reads: ["lines[].qty"] }),
        yes("lines[]", { reads: ["total"] }),
        yes("from", { reads: ["total"] }),
      ],
      value: {},
      dependents: [
        "lines.0.qty",
        "lines[].qty",
        "lines.0.kind",
        "lines.0",
        "lines",
        "from.city",
        "from",
        "total",
      ],
    },
  ];
  const cases = [];
  for (const { refine = [], optionSources = [], value, input, field, dependents = [] } of given) {
    const asked = [];
    const told = (key, answer) => (given) => {
      asked.push([key, plain(given)]);
      return answer;
    };
    const handle = createSchemas(createFeaturevisor({ datafile, logLevel: "fatal" })).get("trip", {
      refine: refine.map(({ answer, ...check }) => ({ ...check, check: told(check.key, answer) })),
      optionSources: optionSources.map(({ finds, ...source }) => ({
        ...source,
        ...(finds === undefined
          ? { search: () => [] }
          : { lookup: told(source.key, finds ? "found" : undefined) }),
      })),
    });
    const view = input === undefined ? handle : handle.withInput(input);
    const one = field === undefined ? view : view.field(field);
    // A handle with a lookup answers with a promise.
    const { issues = [] } = await one.validate(value);
    cases.push({
      schema: "trip",
      refine,
      optionSources,
      ...(input === undefined ? {} : { input }),
      ...(field === undefined ? {} : { field }),
      value,
      issues: plain(issues),
      asked,
      reads: plain(handle.reads),
      dependents: Object.fromEntries(
        dependents.map((path) => [path, plain(handle.dependents(path))]),
      ),
    });
  }
  return { datafile, cases };
};

async function main() {
  const checks = await recordChecks();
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
    diagnostics,
    byValue,
    keptRevision,
    keptRevisionMerged,
    translations,
    updates,
    codes,
    limits,
    checks,
  };
  const text = `${JSON.stringify(fixture, null, 2)}\n`;

  if (process.argv.includes("--check")) {
    assert.equal(readFileSync(output, "utf8"), text, "conformance/schemas-datafile.json is stale");
    console.log("conformance/schemas-datafile.json is current");
  } else {
    writeFileSync(output, text);
    console.log(
      `Wrote ${cases.length + checks.cases.length} cases to conformance/schemas-datafile.json`,
    );
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
