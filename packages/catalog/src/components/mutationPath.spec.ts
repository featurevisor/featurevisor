import { applyVariableOperations } from "../../../sdk/src/mutations";
import { compileVariableMutation } from "../../../core/src/builder/variableOverrideProgram";
import { findMissing, joinPath, splitPath, tellMissing } from "./mutationPath";

const value = {
  title: "Hello",
  cta: { label: "Go", note: null },
  methods: [
    { key: "card", fee: 0, tags: ["fast"] },
    { key: "a.b", fee: 2 },
  ],
  labels: ["one"],
  sizes: [{ from: 2 }, { from: 5 }],
};

describe("the path of a mutation", () => {
  test("comes apart and together again", () => {
    for (const path of ["cta.label", "methods[key=a.b].fee:remove", ":append", "[0].fee", "a.b.c"])
      expect(joinPath(splitPath(path))).toBe(path);
    expect(splitPath("methods[key=a.b].fee:remove")).toEqual([
      "methods",
      "[key=a.b]",
      "fee",
      ":remove",
    ]);
  });
});

describe("findMissing", () => {
  const cases: Array<[path: string, set: unknown, missing: string | undefined]> = [
    ["title", "Bye", undefined],
    ["subtitle", "New", undefined],
    ["subtitle:remove", null, "subtitle"],
    ["cta.label", "Buy", undefined],
    ["cta.icon", "arrow", undefined],
    ["hero.label", "Buy", "hero"],
    ["cta.note.text", "Buy", "note"],
    ["methods[key=card].fee", 5, undefined],
    ["methods[key=a.b].fee", 5, undefined],
    ["methods[key='a.b'].fee", 5, undefined],
    ['methods[key="card"].fee', 5, undefined],
    ["methods[key=invoice].fee", 5, "[key=invoice]"],
    ["methods[key=invoice]", { key: "invoice" }, "[key=invoice]"],
    ["methods[key=invoice]:remove", null, "[key=invoice]"],
    ["methods[key=invoice]:after", { key: "x" }, "[key=invoice]"],
    ["methods[0].fee", 5, undefined],
    ["methods[2]", { key: "new" }, undefined],
    ["methods[2].fee", 5, "[2]"],
    ["methods[3]", { key: "new" }, "[3]"],
    ["methods[key=a.b].tags:append", "slow", undefined],
    ["labels:append", "two", undefined],
    ["words:append", "two", undefined],
    ["words:removeValue", "two", "words"],
    ["sizes[from=5].from", 6, undefined],
    ["sizes[from=6].from", 7, "[from=6]"],
  ];

  test.each(cases)("%s", (path, set, missing) => {
    expect(findMissing(value, path)).toBe(missing);
    // The SDK has the same to say of it: what is not found leaves the value as it was
    const next = applyVariableOperations(value, [
      compileVariableMutation(path, set as never) as never,
    ]);
    expect(next === (value as unknown)).toBe(missing !== undefined);
  });
});

describe("tellMissing", () => {
  const reached = (changes: Array<[string, unknown]> = [], values: unknown[] = [value]) => ({
    values,
    changes,
  });

  test("says what is not there", () => {
    expect(tellMissing(reached(), "methods[key=invoice].fee")).toBe("No item has the key invoice");
    expect(tellMissing(reached(), "methods[5].fee")).toBe("There is no item 5");
    expect(tellMissing(reached(), "hero.label")).toBe("There is no hero");
    expect(tellMissing(reached(), "cta.label")).toBeUndefined();
  });

  test("says nothing where something may bring it in, or where the value is not known", () => {
    const path = "methods[key=invoice].fee";
    expect(tellMissing(reached([["methods:append", { key: "invoice" }]]), path)).toBeUndefined();
    expect(tellMissing(reached([["methods", []]]), path)).toBeUndefined();
    expect(tellMissing(reached([["methods[key=card].fee", 2]]), path)).toBeDefined();
    expect(tellMissing(reached([["labels:append", "x"]]), path)).toBeDefined();
    expect(tellMissing(reached([], [value, { methods: [{ key: "invoice" }] }]), path)).toBe(
      undefined,
    );
    expect(tellMissing(reached([], [undefined]), path)).toBeUndefined();
  });
});
