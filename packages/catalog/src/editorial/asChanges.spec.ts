import { applyChanges } from "../components/changes";
import { amendChanges, asChanges, listChanges, writeChanges } from "./asChanges";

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

  it("comes to the same value however often it is changed", () => {
    let seed = 11;
    const random = (most: number) => (seed = (seed * 48271) % 2147483647) % most;
    const edit = (value: unknown, depth = 0): unknown => {
      if (Array.isArray(value) && value.length > 0) {
        const index = random(value.length);
        const kind = random(4);
        if (kind === 0) return value.filter((_, position) => position !== index);
        if (kind === 1) return [...value, { id: `n${random(5)}`, v: random(9) }];
        return value.map((item, position) => (position === index ? edit(item, depth + 1) : item));
      }
      if (value !== null && typeof value === "object" && !Array.isArray(value)) {
        const names = Object.keys(value);
        const name = [...names, "more"][random(names.length + 1)];
        const { [name]: part, ...rest } = value as Record<string, unknown>;
        return random(6) === 0 ? rest : { ...value, [name]: edit(part, depth + 1) };
      }
      return ["a", "b", 1, false, { x: 1 }, ["a"]][random(6)];
    };
    for (let round = 0; round < 300; round++) {
      const base = { ...HERO, sections: SECTIONS, tags: ["a", "b"] };
      let [value, changes]: [unknown, Array<[string, unknown]>] = [base, []];
      for (let step = 0; step < 8; step++) {
        const next = edit(value);
        const amended = amendChanges(changes, base, next, round % 2 === 0);
        // Whatever cannot be told is said whole, from where it is not gone on here
        if (!amended) break;
        expect(applyChanges(base, amended)).toEqual(next);
        [value, changes] = [next, amended];
      }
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

  const amendments: Array<
    [string, unknown, Array<[string, unknown]>, unknown, Array<[string, unknown]> | undefined]
  > = [
    [
      "one more, after those there are",
      HERO,
      [["title", "Hello"]],
      { ...HERO, title: "Hello", autoplay: true },
      [
        ["title", "Hello"],
        ["autoplay", true],
      ],
    ],
    [
      "another value for one, in its place",
      HERO,
      [
        ["title", "Hello"],
        ["cta.label", "Buy"],
      ],
      { ...HERO, title: "Hi", cta: { ...HERO.cta, label: "Buy" } },
      [
        ["title", "Hi"],
        ["cta.label", "Buy"],
      ],
    ],
    [
      "one that is as it was before",
      HERO,
      [
        ["title", "Hello"],
        ["cta.label", "Buy"],
      ],
      { ...HERO, cta: { ...HERO.cta, label: "Buy" } },
      [["cta.label", "Buy"]],
    ],
    ["the last one that is", HERO, [["title", "Hello"]], HERO, undefined],
    [
      "a part of what is put there whole, as what is put there",
      HERO,
      [["cta", { label: "Buy", href: "/buy" }]],
      { ...HERO, cta: { label: "Buy now", href: "/buy" } },
      [
        ["cta.label", "Buy now"],
        ["cta.href", "/buy"],
        ["cta.style:remove", true],
      ],
    ],
    [
      "one item, while others stay as they were written",
      { a: ["x", "y"], sections: SECTIONS },
      [
        ["a[0]", "z"],
        ["sections[id=sale].title", "Now"],
      ],
      { a: ["z", "y"], sections: [SECTIONS[0], SECTIONS[1], { id: "sale", title: "Sold" }] },
      [
        ["a[0]", "z"],
        ["sections[id=sale].title", "Sold"],
      ],
    ],
    [
      "one that is without a name so far, and leaves a removal as it was written",
      SECTIONS,
      [["[id=sale]:remove", null]],
      [SECTIONS[0], SECTIONS[1], { id: "", title: "" }],
      [
        ["[id=sale]:remove", null],
        [":append", { id: "", title: "" }],
      ],
    ],
    [
      "a property that was only there by a change",
      { a: { b: 1 } },
      [["a.c", 1]],
      { a: { b: 1, c: 2 } },
      [["a.c", 2]],
    ],
  ];

  it.each(amendments)("says %s", (_, base, changes, value, expected) => {
    expect(amendChanges(changes, base, value)).toEqual(expected);
    if (expected) expect(applyChanges(base, expected)).toEqual(value);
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
