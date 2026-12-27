import type { DescribedConfig } from "@featurevisor/types";

import { getMetadataFields, getOwnerSchema, getRequiredMetadata } from "./metadataFields";

const config = (rest: object) => rest as DescribedConfig;
const owner = { type: "string", enum: ["growth", "payments"] };
const jira = { type: "string", pattern: "^SHOP-" };

describe("what a project says of metadata", () => {
  test("takes anything where it names nothing", () => {
    expect(getMetadataFields(undefined)).toEqual({ fields: {}, required: [], isOpen: true });
    expect(getMetadataFields(config({ metadataSchema: { required: ["owner"] } }))).toEqual({
      fields: {},
      required: ["owner"],
      isOpen: true,
    });
  });

  test("takes only what it names, unless it says what others can be", () => {
    const properties = { jira };
    expect(getMetadataFields(config({ metadataSchema: { properties } })).isOpen).toBe(false);
    const additionalProperties = { type: "string" };
    expect(
      getMetadataFields(config({ metadataSchema: { properties, additionalProperties } })).isOpen,
    ).toBe(true);
  });
});

describe("the owners to choose from", () => {
  test("are those the project names", () => {
    const metadata = getMetadataFields(config({ metadataSchema: { properties: { owner } } }));
    expect(getOwnerSchema(metadata, ["someone"])).toBe(owner);
  });

  test("are otherwise those in use and any other", () => {
    const metadata = getMetadataFields(undefined);
    expect(getOwnerSchema(metadata, ["frodo"])).toEqual({
      type: "string",
      enum: ["frodo"],
      isOpen: true,
    });
    expect(getOwnerSchema(metadata, [])).toEqual({ type: "string" });
  });
});

describe("the metadata something new cannot be without", () => {
  const required = (rest: object, kind = "features") =>
    getRequiredMetadata(config(rest), kind, ["frodo"]).map(([name]) => name);

  test("is none for kinds that need none", () => {
    expect(required({})).toEqual([]);
    expect(required({ requireMetadataIn: ["variables"] })).toEqual([]);
    expect(required({ metadataSchema: { required: ["jira"] } })).toEqual([]);
  });

  test("is what the project requires, by what it says of each", () => {
    const metadataSchema = { required: ["owner", "jira"], properties: { owner, jira } };
    const settings = config({ requireMetadataIn: ["features"], metadataSchema });
    expect(getRequiredMetadata(settings, "features", [])).toEqual([
      ["owner", owner],
      ["jira", jira],
    ]);
  });

  test("is whose it is where it could be anything", () => {
    expect(required({ requireMetadataIn: ["features"] })).toEqual(["owner"]);
  });
});
