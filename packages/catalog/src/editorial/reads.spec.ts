import type { CatalogIndex } from "../types";
import {
  dropUnfit,
  getFieldsAround,
  getPart,
  getReadActions,
  isRead,
  listPartsOf,
  listSources,
  readFrom,
  withMissing,
} from "./reads";
import type { Schema } from "./schemas";

const read = () => undefined;
const index = {
  entities: {
    variable: [
      { key: "fewest", variableType: "integer" },
      { key: "rate", variableType: "double" },
      { key: "sizes", variableType: "array" },
      { key: "services", variableType: "object" },
      { key: "plan", variableType: "string" },
      { key: "old", variableType: "integer", archived: true },
    ],
    attribute: [
      { key: "seatLimit", attributeType: "integer" },
      { key: "country", attributeType: "string" },
    ],
    feature: [{ key: "checkout", variableKeys: ["limit"] }],
  },
} as unknown as CatalogIndex;
const labels = (options: Array<{ value: string; label?: string }>) =>
  options.map(({ value, label }) => label ?? value);

describe("limits that are read from elsewhere", () => {
  test("what fits a rule is offered, and what may have it within", () => {
    expect(labels(listSources(index, "minLength"))).toEqual([
      "fewest",
      "services",
      "seatLimit",
      "checkout › limit",
    ]);
    expect(labels(listSources(index, "minimum"))).toContain("rate");
    expect(labels(listSources(index, "enum"))).toEqual(["sizes", "services", "checkout › limit"]);
  });

  test("an object with nothing in it that fits is not offered", () => {
    const sources = listSources(index, "minimum");
    expect(labels(sources)).toContain("services");
    const hold = (type: string) => () => ({ type: "object", properties: { of: { type } } });
    const offer = (type: string, key = "minimum") =>
      labels(dropUnfit(sources, key, hold(type), {}, index));
    expect(offer("string")).toEqual(labels(sources).filter((label) => label !== "services"));
    expect(offer("integer")).toEqual(labels(sources));
    // Until it is known what is in it, it may be the one
    expect(labels(dropUnfit(sources, "minimum", read, {}, index))).toEqual(labels(sources));
  });

  test("of an object it is one part, or the one that something else says", () => {
    const limits = { type: "object", properties: { max: { type: "integer" }, by: {} } };
    const parts = labels(listPartsOf("maximum", limits, read, {}, null));
    expect(parts).toEqual([".max"]);

    const services = {
      type: "object",
      additionalProperties: { type: "array", items: { type: "string" } },
    };
    const inputs = { "address.country": { type: "string" }, gift: { type: "boolean" } };
    expect(labels(listPartsOf("enum", services, read, inputs, index))).toEqual([
      "by field address.country",
      "by attribute country",
      "by variable plan",
    ]);
  });

  test("another place keeps what goes while there is nothing", () => {
    const skipped = { variable: "fewest", ifMissing: "skip" };
    expect(readFrom(skipped, { attribute: "seatLimit" })).toEqual({
      attribute: "seatLimit",
      ifMissing: "skip",
    });
    const keyed = readFrom(5, { variable: "services" }, { key: { input: "country" } });
    expect(keyed).toEqual({ lookup: { variable: "services" }, key: { input: "country" } });
    expect(getPart(keyed)).toEqual({ key: { input: "country" } });
    // An attribute's path is part of its name
    expect(readFrom(5, { attribute: "user.old" }, { path: "limits.max" })).toEqual({
      attribute: "user.limits.max",
    });
    expect(withMissing(skipped, "fail", 1)).toEqual({ variable: "fewest" });
    expect(withMissing(skipped, "value", 1).ifMissing).toEqual({ value: 1 });
  });

  test("a table that is written in place is no sentence", () => {
    expect(isRead("minimum", { variable: "fewest" })).toBe(true);
    expect(isRead("pattern", { variable: "fewest" })).toBe(false);
    expect(isRead("minimum", 5)).toBe(false);
    expect(isRead("minimum", { lookup: { table: { nl: 1 } }, key: { input: "country" } })).toBe(
      false,
    );
  });

  test("the fields around are those of the same object, in all of its forms", () => {
    const schema: Schema = {
      type: "object",
      properties: { country: { type: "string" }, method: { type: "string" } },
      oneOf: [{ type: "object", properties: { method: {}, iban: { type: "string" } } }],
    };
    const at = ["oneOf", 0, "properties", "iban"];
    expect(Object.keys(getFieldsAround(schema, at, read))).toEqual(["country", "method"]);
    expect(getFieldsAround(schema, [], read)).toEqual({});
  });

  test("a limit is read from elsewhere, and one that is says what goes without", () => {
    const [set, say] = [jest.fn(), jest.fn()];
    const rule = { key: "maximum", label: "At most", initial: 100 };
    const actions = (value: unknown) =>
      getReadActions(
        [{ rule, schema: { maximum: value }, set, isOfItems: false, at: [] }],
        set,
        say,
      );
    expect(actions(5).map(({ label }) => label)).toEqual(["Read “at most” from elsewhere"]);
    const [action] = actions({ attribute: "seatLimit" });
    expect(action.label).toBe("If seatLimit is missing");
    action.actions![1].run!();
    expect(set).toHaveBeenCalledWith({ attribute: "seatLimit", ifMissing: "skip" });
    expect(say).not.toHaveBeenCalled();
    // Another value has the one it starts with to be typed over
    action.actions![2].run!();
    expect(say).toHaveBeenCalledWith([], "maximum");
  });
});
