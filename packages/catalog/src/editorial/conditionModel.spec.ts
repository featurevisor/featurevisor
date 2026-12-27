import {
  addTo,
  changeNode,
  createLeaf,
  isFinished,
  moveOut,
  negate,
  readConditions,
  replaceNode,
  toTree,
  writeConditions,
  type ConditionNode,
  type GroupNode,
} from "./conditionModel";

const settings = { namespaceCharacter: "." };
const inWords = { ...settings, conditionExpressions: true };
const dutch = { attribute: "country", operator: "equals", value: "nl" };
const mobile = { attribute: "device", operator: "equals", value: "mobile" };

function edit(
  authored: unknown,
  change: (root: ConditionNode | undefined) => ConditionNode | undefined,
  project = settings,
) {
  return writeConditions(change(readConditions(authored, project)), authored, project);
}
const add = (value: string | Record<string, unknown>) => (root: ConditionNode | undefined) =>
  addTo(root, undefined, createLeaf(value));

describe("conditions while they are edited", () => {
  it.each([
    ["a segment", "countries.nl"],
    ["a list", ["countries.nl", mobile]],
    ["a tree", { or: ["countries.nl", { not: [mobile, { and: ["a", "b"] }] }] }],
    ["an expression", "countries.nl and (device == 'mobile' or not beta)"],
    ["a list with an expression", ["countries.nl", "device == 'mobile' or beta"]],
    ["an expression written its own way", "device=='mobile'   and  beta"],
  ])("writes %s back as it was", (_, authored) => {
    expect(edit(authored, (root) => root, inWords)).toEqual(authored);
  });

  it("is nothing for everyone", () => {
    expect(readConditions("*", settings)).toBeUndefined();
    expect(readConditions(undefined, settings)).toBeUndefined();
  });

  it("adds to a list, and leaves the rest as it was", () => {
    expect(edit(["countries.nl", dutch], add(mobile))).toEqual(["countries.nl", dutch, mobile]);
  });

  it("makes a list where a second condition comes to hold too", () => {
    expect(edit(dutch, add("beta"))).toEqual([dutch, "beta"]);
    expect(edit({ or: ["a", "b"] }, add("beta"))).toEqual({ or: ["a", "b", "beta"] });
    expect(edit({ not: ["a"] }, add("beta"))).toEqual([{ not: ["a"] }, "beta"]);
  });

  it("writes an expression where the project has them", () => {
    expect(edit("*", add(mobile), inWords)).toBe("device == 'mobile'");
    expect(edit("countries.nl", add(mobile), inWords)).toBe("countries.nl\nand device == 'mobile'");
    expect(edit(["countries.nl"], add(mobile), inWords)).toEqual([
      "countries.nl",
      "device == 'mobile'",
    ]);
  });

  it("keeps to objects beside objects", () => {
    expect(edit([dutch], add(mobile), inWords)).toEqual([dutch, mobile]);
  });

  it("changes only the expression in a list that something changes in", () => {
    const authored = ["device=='mobile'", "country=='nl' or beta"];
    const root = readConditions(authored, inWords) as GroupNode;
    const group = root.children[1] as GroupNode;
    const next = replaceNode(root, group.children[0].id, (node) =>
      changeNode(node as never, { value: { ...dutch, value: "be" } } as never),
    );
    expect(writeConditions(next, authored, inWords)).toEqual([
      "device=='mobile'",
      "country == 'be'\nor beta",
    ]);
  });

  it("goes back to a list from any to all", () => {
    const authored = [dutch, "beta"];
    const root = readConditions(authored, settings) as GroupNode;
    const any = changeNode(root, { operator: "or" });
    expect(writeConditions(any, authored, settings)).toEqual({ or: authored });
    const all = changeNode(any, { operator: "and" });
    expect(writeConditions(all, authored, settings)).toEqual(authored);
  });

  it("takes a group out with the last condition in it", () => {
    const root = readConditions([{ or: ["a"] }, "b"], settings) as GroupNode;
    const inner = (root.children[0] as GroupNode).children[0];
    const next = replaceNode(root, inner.id, () => undefined);
    expect(toTree(next!, true)).toEqual(["b"]);
    expect(replaceNode(next!, (next as GroupNode).children[0].id, () => undefined)).toBeUndefined();
  });

  it("moves a condition out of its group, to stand beside it", () => {
    const out = (authored: unknown, pick: (root: GroupNode) => ConditionNode) => {
      const root = readConditions(authored, settings) as GroupNode;
      return toTree(moveOut(root, pick(root).id), true);
    };
    const inFirst = (at: number) => (root: GroupNode) =>
      (root.children[0] as GroupNode).children[at];

    expect(out([{ or: ["a", "b", "d"] }, "c"], inFirst(0))).toEqual([{ or: ["b", "d"] }, "a", "c"]);
    // A group goes with the last condition in it, and `not` is no place to stand beside
    expect(out([{ or: ["a"] }, "c"], inFirst(0))).toEqual(["a", "c"]);
    expect(out({ not: ["a", "b"] }, (root) => root.children[1])).toEqual([{ not: ["a"] }, "b"]);
  });

  it("keeps what is not whole yet, as a rule without it would be for more users", () => {
    const started = { attribute: "country", operator: "equals" };
    const pending = createLeaf(started);
    const write = (authored: unknown, inWords = false) =>
      writeConditions(addTo(readConditions(authored, settings), undefined, pending), authored, {
        ...settings,
        conditionExpressions: inWords,
      });
    expect(write(["beta"])).toEqual(["beta", started]);
    expect(write("*")).toEqual(started);
    // There are no words for it until then
    expect(write("beta and platform == 'ios'", true)).toEqual([
      "beta",
      { attribute: "platform", operator: "equals", value: "ios" },
      started,
    ]);
    expect(isFinished(pending)).toBe(false);
  });

  it("negates and takes that back", () => {
    const [node] = (readConditions(["beta"], settings) as GroupNode).children;
    expect(toTree(negate(node))).toEqual({ not: ["beta"] });
    expect(toTree(negate(negate(node)))).toBe("beta");
  });
});
