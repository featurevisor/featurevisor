import { applyChanges } from "../components/changes";
import { asChanges, listChanges, writeChanges } from "./asChanges";

const HERO = {
  title: "Made for the long road",
  image: { url: "/road.jpg", alt: "A road" },
  cta: { label: "Shop now", style: "solid" },
  autoplay: false,
};
const SECTIONS = [
  { id: "new", title: "New", limit: 8 },
  { id: "recommended", title: "For you", filters: ["boots"] },
  { id: "sale", title: "Sale" },
];

const checks: Array<[string, unknown, unknown, Array<[string, unknown]> | undefined]> = [
  ["nothing that differs", HERO, HERO, undefined],
  [
    "properties, however deep, and one that is gone",
    HERO,
    { title: "Hello", image: HERO.image, cta: { label: "Buy", style: "solid" } },
    [
      ["title", "Hello"],
      ["cta.label", "Buy"],
      ["autoplay:remove", true],
    ],
  ],
  ["a property that was not there", { a: { b: 1 } }, { a: { b: 1, c: [1] } }, [["a.c", [1]]]],
  ["a value that has nothing of the other", { a: 1 }, { b: 1 }, undefined],
  ["text", "Hello", "Hi", undefined],
  [
    "words more and less",
    { t: ["a", "b"] },
    { t: ["b", "c"] },
    [
      ["t:removeValue", "a"],
      ["t:append", "c"],
    ],
  ],
  ["words in another order", { t: ["a", "b"] }, { t: ["b", "a"] }, [["t", ["b", "a"]]]],
  ["a list that is emptied", { t: ["a"] }, { t: [] }, [["t", []]]],
  [
    "items by what they go by",
    SECTIONS,
    [
      { id: "new", title: "New", limit: 4 },
      { id: "middle", title: "Between" },
      { id: "recommended", title: "For you", filters: ["boots", "cloaks"] },
      { id: "last", title: "Last" },
    ],
    [
      ["[id=new].limit", 4],
      ["[id=recommended].filters:append", "cloaks"],
      ["[id=sale]:remove", true],
      ["[id=new]:after", { id: "middle", title: "Between" }],
      [":append", { id: "last", title: "Last" }],
    ],
  ],
  ["a first item", [{ id: 1 }], [{ id: 2 }, { id: 1 }], [[":prepend", { id: 2 }]]],
  [
    "items in another order",
    { s: SECTIONS },
    { s: [...SECTIONS].reverse() },
    [["s", [...SECTIONS].reverse()]],
  ],
  [
    "a name that no path can have",
    { a: { "b.c": 1, d: 1 } },
    { a: { "b.c": 2, d: 1 } },
    [["a", { "b.c": 2, d: 1 }]],
  ],
];

describe("a value as what it changes of another", () => {
  it.each(checks)("tells %s", (_, base, value, expected) => {
    expect(asChanges(value, base)).toEqual(expected);
    if (expected) expect(applyChanges(base, expected)).toEqual(value);
  });

  it("comes to the same value, whatever the two are", () => {
    let seed = 7;
    const random = (most: number) => (seed = (seed * 48271) % 2147483647) % most;
    const make = (depth: number): unknown => {
      const kind = random(depth > 2 ? 4 : 8);
      if (kind < 3) return ["a", "b", 1, 2, true, null, ""][random(7)];
      if (kind === 3) return Array.from({ length: random(4) }, () => ["a", "b", "c", 1][random(4)]);
      if (kind < 6) {
        const names = ["a", "b", "c", "d.e"].filter(() => random(2));
        return Object.fromEntries(names.map((name) => [name, make(depth + 1)]));
      }
      const ids = ["x", "y", "z", "true", "3"].filter(() => random(2));
      return ids.map((id) => ({ id, v: make(depth + 1) }));
    };
    for (let round = 0; round < 3000; round++) {
      const [base, value] = [make(0), make(0)];
      const changes = listChanges(value, base);
      expect([base, value, applyChanges(base, changes)]).toEqual([base, value, value]);
    }
  });

  it("goes to no place twice where that has no way to be written", () => {
    const [base, value] = [{ t: ["a", "b"] }, { t: ["a", "b", "c", "d"] }];
    expect(asChanges(value, base)).toEqual([
      ["t:append", "c"],
      ["t:append", "d"],
    ]);
    expect(asChanges(value, base, true)).toEqual([["t", value.t]]);
    expect(asChanges(value.t, base.t, true)).toBeUndefined();
  });

  it("is written by where changes go, and as a list where two go to one place", () => {
    expect(
      writeChanges([
        ["a", 1],
        ["b:append", 2],
      ]),
    ).toEqual({ a: 1, "b:append": 2 });
    expect(
      writeChanges([
        ["t:append", 1],
        ["t:append", 2],
      ]),
    ).toEqual([{ "t:append": 1 }, { "t:append": 2 }]);
  });
});
