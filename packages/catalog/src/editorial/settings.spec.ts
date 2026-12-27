import type { Action } from "./parts";
import {
  getDisabledActions,
  getExposeActions,
  getPromotableActions,
  getSwitchAction,
} from "./settings";
import type { Value } from "./values";

const labels = (actions: Action[]) => actions.map(({ label }) => label);

describe("switching a feature off", () => {
  const off = { conditions: "*", enabled: false };
  const tester = { conditions: "userId == 'user-1'", enabled: true };
  /** What comes of pressing it, for as long as there is something to press */
  const press = (force: unknown, more: { inherits?: boolean; isOn?: boolean } = {}) => {
    let written = force;
    const action = getSwitchAction(force, {
      isOn: true,
      where: "production",
      ...more,
      write: (change) => (written = change(force)),
    });
    action?.run!();
    return { label: action?.label, written };
  };

  test("goes above what is forced already, and is taken back from there", () => {
    expect(press(undefined)).toEqual({ label: "Turn off in production", written: [off] });
    expect(press([tester]).written).toEqual([off, tester]);
    expect(press([off, tester])).toEqual({
      label: "Turn back on in production",
      written: [tester],
    });
    expect(press([off]).written).toBeUndefined();
  });

  test("leaves an empty list where nothing would have it inherit another", () => {
    expect(press([off], { inherits: true }).written).toEqual([]);
  });

  test("is there for whoever gets it, and not for one that nobody does", () => {
    expect(press([tester], { isOn: false }).label).toBeUndefined();
    expect(press([off], { isOn: false }).label).toBe("Turn back on in production");
  });

  test("says which environments go along with it", () => {
    const action = getSwitchAction([], {
      isOn: true,
      where: "staging",
      along: ["production", "canary"],
      write: jest.fn(),
    });
    expect(action!.detail).toContain("in production and canary as well");
  });
});

describe("which datafiles something is in", () => {
  const offer = (expose: unknown, tags = ["web", "ios"]) => {
    const write = jest.fn();
    const edit = jest.fn();
    return { write, edit, actions: getExposeActions(expose, { tags, write, edit }) };
  };

  test("offers what it is not yet", () => {
    expect(labels(offer(undefined).actions)).toEqual([
      "Put in some datafiles only",
      "Leave out of datafiles",
    ]);
    expect(labels(offer(false).actions)).toEqual([
      "Put in datafiles again",
      "Put in some datafiles only",
    ]);
    expect(labels(offer(["web"]).actions)).toEqual([
      "Put in every datafile again",
      "Leave out of datafiles",
    ]);
    expect(labels(offer(undefined, []).actions)).toEqual(["Leave out of datafiles"]);
  });

  test("starts with a tag, which is then open to change", () => {
    const { actions, write, edit } = offer(undefined);
    actions[0].run!();
    expect(write).toHaveBeenCalledWith(["web"]);
    expect(edit).toHaveBeenCalled();
  });

  test("says nothing once it is in all of them", () => {
    const { actions, write } = offer(false);
    actions[0].run!();
    expect(write).toHaveBeenCalledWith(undefined);
  });
});

test("promotion is only for a project with sets, and is taken back by saying nothing of it", () => {
  let value: Value = { key: "everyone" };
  const update = (change: (value: Value) => Value) => (value = change(value));
  expect(getPromotableActions(value, undefined, update)).toEqual([]);

  getPromotableActions(value, "staging", update)[0].run!();
  expect(value).toEqual({ key: "everyone", promotable: false });
  getPromotableActions(value, "staging", update)[0].run!();
  expect(value).toEqual({ key: "everyone" });
});

describe("what a variable comes to while it is disabled", () => {
  const offer = (schema: Value) => {
    const result = { value: schema, edit: jest.fn() };
    const [{ actions }] = getDisabledActions(schema, {
      label: "While disabled",
      update: (change) => (result.value = change(result.value)),
      edit: result.edit,
    });
    const run = (label: string) => actions!.find((action) => action.label === label)!.run!();
    return { result, run, actions: actions! };
  };

  test("is one of three things, and those it is not are offered", () => {
    expect(labels(offer({ defaultValue: 1 }).actions)).toEqual([
      "Its default",
      "A value of its own",
    ]);
    expect(labels(offer({ useDefaultWhenDisabled: true }).actions)).toEqual([
      "No value",
      "A value of its own",
    ]);
    expect(labels(offer({ disabledValue: 2 }).actions)).toEqual(["No value", "Its default"]);
    // What is made of others has no default
    expect(labels(offer({ compose: { a: "b" } }).actions)).toEqual(["A value of its own"]);
  });

  test("never says two of them at once", () => {
    const own = offer({ defaultValue: 1, useDefaultWhenDisabled: true });
    own.run("A value of its own");
    expect(own.result.value).toEqual({ defaultValue: 1, disabledValue: 1 });
    expect(own.result.edit).toHaveBeenCalled();

    const byDefault = offer({ defaultValue: 1, disabledValue: 2 });
    byDefault.run("Its default");
    expect(byDefault.result.value).toEqual({ defaultValue: 1, useDefaultWhenDisabled: true });

    const none = offer({ defaultValue: 1, disabledValue: 2 });
    none.run("No value");
    expect(none.result.value).toEqual({ defaultValue: 1 });
  });
});
