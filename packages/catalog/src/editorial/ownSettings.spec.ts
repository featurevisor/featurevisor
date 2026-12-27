import {
  getSetting,
  toDifference,
  toWhole,
  withDifference,
  withOwnChanges,
  withSaid,
  withSetting,
  withWhole,
} from "./ownSettings";

const HERO = { title: "Hi", cta: { label: "Buy", style: "solid" }, tags: ["a"] };
const feature = {
  variablesSchema: { hero: { defaultValue: HERO }, size: { defaultValue: 1 }, last: {} },
};
const row = {
  key: "all",
  variables: { size: 2, "hero.cta.label": "Now", last: 1, "hero.title": "Yo" },
  variableOverrides: { hero: [{ conditions: "nl", value: HERO }], size: [{ conditions: "de" }] },
  percentage: 5,
};

describe("what a row says of one variable", () => {
  const hero = getSetting(feature, row, "hero");

  it("is taken out and put back in its place", () => {
    expect(hero.entries.map(({ key }) => key)).toEqual(["hero.cta.label", "hero.title"]);
    const without = withSetting(feature, row, "hero");
    expect(without).toEqual({
      key: "all",
      variables: { size: 2, last: 1 },
      variableOverrides: { size: [{ conditions: "de" }] },
      percentage: 5,
    });
    const again = withSetting(feature, without, "hero", hero);
    expect(getSetting(feature, again, "hero")).toEqual(hero);
    expect(Object.keys(again.variables as object)).toEqual([
      "size",
      "last",
      "hero.cta.label",
      "hero.title",
    ]);
    const inPlace = withSetting(feature, row, "hero", withOwnChanges(hero, [["title", "Oh"]]));
    expect(Object.keys(inPlace.variables as object)).toEqual(["size", "hero.title", "last"]);
  });

  it("leaves nothing behind that is empty", () => {
    const only = { variables: { size: 1 }, variableOverrides: { size: [{}] }, percentage: 5 };
    expect(withSetting(feature, only, "size")).toEqual({ percentage: 5 });
    expect(withSetting(feature, { percentage: 5 }, "size")).toEqual({ percentage: 5 });
  });

  it("has one way of saying it take the place of the other", () => {
    const whole = withWhole(hero, HERO);
    expect(whole.entries).toEqual([{ key: "hero", path: "", value: HERO }]);
    const changed = withDifference(whole, [["title", "Oh"]]);
    expect(changed.entries).toEqual([{ key: "hero.title", path: "title", value: "Oh" }]);
    expect(changed.overrides).toBe(hero.overrides);

    const override = { key: "nl", value: HERO, conditions: "*" };
    const mutated = withSaid(override, "mutate", { title: "Oh" });
    expect(Object.entries(mutated)).toEqual([
      ["key", "nl"],
      ["mutate", { title: "Oh" }],
      ["conditions", "*"],
    ]);
    expect(withSaid(mutated, "value", HERO)).toEqual(override);
    expect(withSaid({ key: "nl" }, "value", 1)).toEqual({ key: "nl", value: 1 });
  });

  it("is told whole, and as what it changes", () => {
    const whole = toWhole(hero, HERO)!;
    expect(whole.entries).toEqual([
      {
        key: "hero",
        path: "",
        value: { ...HERO, title: "Yo", cta: { label: "Now", style: "solid" } },
      },
    ]);
    expect(whole.overrides).toBe(hero.overrides);
    expect(toDifference(whole, HERO)!.entries.map(({ key, value }) => [key, value])).toEqual([
      ["hero.title", "Yo"],
      ["hero.cta.label", "Now"],
    ]);
    expect(toWhole(whole, HERO)).toBeUndefined();
    expect(toDifference(hero, HERO)).toBeUndefined();
    // Of a list there is no telling two more of them apart by key
    const tags = {
      name: "tags",
      entries: [{ key: "tags", path: "", value: ["a", "b", "c"] }],
      overrides: [],
    };
    expect(toDifference(tags, ["a"])).toBeUndefined();
  });
});
