/**
 * @jest-environment node
 */
import * as fs from "fs";
import * as path from "path";
import { createFeaturevisor } from "@featurevisor/sdk";
import type { Context, DatafileContent } from "@featurevisor/types";

import { createSchemas, type SchemaHandle } from "./index";

interface DatafileCase {
  schema: string;
  value: unknown;
  context: Context;
  issues: unknown[];
}

const fixture = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, "../../../conformance/schemas-datafile.json"), "utf8"),
) as {
  kind: string;
  schemaVersion: number;
  datafile: DatafileContent;
  cases: DatafileCase[];
  members: Record<string, unknown>;
  forms: { schema: string; data: [string, string][]; value: unknown }[];
  paths: { schema: string; field: string; path: string; name: string }[];
  starts: { schema: string; saved?: unknown; context: Context; startingValues: unknown }[];
  byValue: {
    datafile: DatafileContent;
    dependents: { schema: string; path: string; dependents: string[] }[];
  };
};

const plain = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;

/** A handle's members as the fixture records them. */
function describeHandle(handle: SchemaHandle<unknown>) {
  return {
    path: handle.path,
    // The fields in the schema's order, which `fields` holds by key.
    fieldKeys: plain((handle as unknown as { fieldKeys(): string[] }).fieldKeys()),
    constraints: plain(handle.constraints),
    options: plain(handle.options),
    renderAs: handle.renderAs === undefined ? null : handle.renderAs,
    reads: plain(handle.reads),
    annotations: plain(handle.annotations),
    hash: handle.hash === undefined ? null : handle.hash,
    excluded: handle.excluded,
    startingValues: plain(handle.startingValues() ?? null),
    payload: handle.payload === undefined ? null : plain(handle.payload),
    dependents: Object.fromEntries(
      handle.reads.map((read) => [read, plain(handle.dependents(read))]),
    ),
    progress: plain(handle.progress),
  };
}

// scripts/generate-schemas-datafile-conformance.mjs writes the fixture from a CLI build.
describe("schemas on a datafile the CLI built", () => {
  test("is the version this runner knows", () => {
    expect(fixture.kind).toBe("featurevisor.schemas-datafile");
    expect(fixture.schemaVersion).toBe(1);
    // Core writes conditions as JSON text by default, which is what this fixture is for.
    expect(JSON.stringify(fixture.datafile.schemas)).toContain('"conditions":"');
  });

  test.each(fixture.cases.map((testCase, index) => [index, testCase] as const))(
    "case %i",
    (_index, testCase) => {
      const f = createFeaturevisor({
        datafile: fixture.datafile,
        context: testCase.context,
        logLevel: "fatal",
      });
      const result = createSchemas(f).validate(testCase.schema, testCase.value);
      expect(plain(result.issues || [])).toEqual(testCase.issues);
    },
  );

  test.each(fixture.starts.map((start, index) => [index, start] as const))(
    "what a form starts with, %i",
    (_index, { schema, saved, context, startingValues }) => {
      const f = createFeaturevisor({ datafile: fixture.datafile, logLevel: "fatal" });
      const given = saved === undefined ? undefined : plain(saved);
      const handle = createSchemas(f).get(schema) as any;
      expect(plain(handle.startingValues(given, { context }))).toEqual(startingValues);
      // What it is given stays as it was.
      expect(given).toEqual(saved);
    },
  );

  test.each(fixture.forms.map((form, index) => [index, form] as const))(
    "form data reads as recorded, %i",
    (_index, { schema, data, value }) => {
      const f = createFeaturevisor({ datafile: fixture.datafile, logLevel: "fatal" });
      const read = createSchemas(f).get(schema).fromFormData(new URLSearchParams(data));
      expect(plain(read)).toEqual(value);
    },
  );

  test("field paths read as recorded", () => {
    const f = createFeaturevisor({ datafile: fixture.datafile, logLevel: "fatal" });
    const s = createSchemas(f);
    for (const { schema, field, path: at, name } of fixture.paths)
      expect([field, s.get(schema).field(field).path, s.get(schema).field(field).name]).toEqual([
        field,
        at,
        name,
      ]);
  });

  test("a change to a group, a list or a row has the dependents recorded", () => {
    const f = createFeaturevisor({ datafile: fixture.byValue.datafile, logLevel: "fatal" });
    const s = createSchemas(f);
    for (const { schema, path: at, dependents } of fixture.byValue.dependents)
      expect([at, s.get(schema).dependents(at)]).toEqual([at, dependents]);
  });

  test("handles describe the fields as recorded", () => {
    const f = createFeaturevisor({ datafile: fixture.datafile, logLevel: "fatal" });
    const s = createSchemas(f);
    const signUp = s.get("signUp");
    const business = signUp.withInput({ accountType: "business" });
    const order = s.get("order");
    const dutchOrder = order.withInput(
      { country: "nl", payment: "giftCard" },
      { context: { country: "nl", depositLimit: 500 } },
    );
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
    const bookingStreet = booking.withInput({
      street: "Markt",
      guests: [{ idType: "passport" }, {}],
    });
    expect({
      signUp: describeHandle(signUp),
      accountType: describeHandle(signUp.field("accountType")),
      displayName: describeHandle(signUp.field("displayName")),
      taxId: describeHandle(signUp.field("taxId")),
      businessTaxId: describeHandle(business.field("taxId")),
      newsletter: describeHandle(signUp.field("newsletter")),
      businessNewsletter: describeHandle(business.field("newsletter")),
      business: describeHandle(business),
      checkout: describeHandle(s.get("checkout")),
      register: describeHandle(s.get("register")),
      profile: describeHandle(s.get("profile")),
      delivery: describeHandle(s.get("delivery")),
      deliveryExpress: describeHandle(
        s.get("delivery").withInput({ country: "nl", express: true }),
      ),
      payment: describeHandle(s.get("payment")),
      paymentIban: describeHandle(s.get("payment").field("iban")),
      paymentBank: describeHandle(bank),
      paymentBankMethod: describeHandle(bank.field("method")),
      household: describeHandle(s.get("household")),
      householdHoliday: describeHandle(s.get("household").field("holiday")),
      householdMoving: describeHandle(moving),
      membership: describeHandle(membership),
      membershipCompany: describeHandle(membership.field("companyName")),
      membershipBusiness: describeHandle(memberBusiness),
      membershipBusinessCompany: describeHandle(memberBusiness.field("companyName")),
      membershipGuest: describeHandle(memberBusiness.field("guests.0")),
      membershipBusinessBilling: describeHandle(
        memberBusiness.field("billing").withInput({ country: "nl", city: 5 }),
      ),
      membershipBilling: describeHandle(
        s.get("membership").field("billing").withInput({ city: 5 }),
      ),
      booking: describeHandle(booking),
      bookingCheckIn: describeHandle(booking.field("checkIn")),
      bookingStreet: describeHandle(bookingStreet),
      bookingStreetCity: describeHandle(bookingStreet.field("city")),
      bookingStreetGuest: describeHandle(bookingStreet.field("guests.0")),
      subscription: describeHandle(s.get("subscription")),
      subscriptionReader: describeHandle(s.get("subscription").field("readers[]")),
      subscriptionNotify: describeHandle(s.get("subscription").field("notify")),
      order: describeHandle(order),
      dutchOrder: describeHandle(dutchOrder),
      dutchOrderKind: describeHandle(dutchOrder.field("documentKind")),
      orderInNl: describeHandle(
        createSchemas(
          createFeaturevisor({
            datafile: fixture.datafile,
            context: { country: "nl" },
            logLevel: "fatal",
          }),
        ).get("order"),
      ),
    }).toEqual(fixture.members);
  });
});
