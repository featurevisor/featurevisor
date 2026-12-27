import * as path from "path";

import { parsers } from "@featurevisor/parsers";

import { getProjectConfig } from "../config/projectConfig";
import { renderFile } from "./files";

const RULES = `description: Checkout
rules: # from the top
  # everyone in the Netherlands
  - key: nl
    conditions: countries.nl
    percentage: 10 # ramping up

  # the rest
  - key: everyone
    conditions: "*"
    percentage: 0
`;

const LISTS = `description: Lists
# checked in order
tags:
  # the web
  - web
  - ios # the phone
variables:
  # each has a default

  # the main one
  color: red
  # rarely used
  size: 4.0
`;

const NESTED = `overrides:
  production:
    # The Low Countries
    - key: benelux
      conditions: markets.benelux
      value: 1
      overrides:
        # Only until spring
        - key: phones
          conditions: platforms.ios # and iPad
          value: 2

    # North of Mexico

    # Agreed with finance
    - key: america
      conditions: markets.america
      value: 4.0 # dollars

    # Everybody else
    - key: rest
      conditions: "*"
      value: 5
`;

describe("writing a changed value into its file", () => {
  const config = getProjectConfig(path.resolve(__dirname, "../../../../examples/example-1"));
  const change = (original: string, edit: (value: any) => void) => {
    const value = parsers.yml.parse<any>(original);
    edit(value);
    const file = { text: original, formatted: false };
    const { text, merged } = renderFile("feature", value, "a.yml", config, file);
    expect(merged).toBe(true);
    expect(parsers.yml.parse(text)).toEqual(value);
    return text;
  };

  it("removes an item's comment with it, the first item's too", () => {
    expect(change(RULES, ({ rules }) => rules.shift())).toBe(`description: Checkout
rules: # from the top
  # the rest
  - key: everyone
    conditions: "*"
    percentage: 0
`);
  });

  it("keeps the first item's comment on it when another comes first", () => {
    const added = change(RULES, ({ rules }) =>
      rules.unshift({ key: "be", conditions: "countries.be", percentage: 5 }),
    );
    expect(added).toBe(`description: Checkout
rules: # from the top
  - key: be
    conditions: countries.be
    percentage: 5

  # everyone in the Netherlands
  - key: nl
    conditions: countries.nl
    percentage: 10 # ramping up

  # the rest
  - key: everyone
    conditions: "*"
    percentage: 0
`);
    expect(change(RULES, ({ rules }) => rules.reverse())).toBe(`description: Checkout
rules: # from the top
  # the rest
  - key: everyone
    conditions: "*"
    percentage: 0

  # everyone in the Netherlands
  - key: nl
    conditions: countries.nl
    percentage: 10 # ramping up
`);
  });

  it("keeps an item's comments when its key changes", () => {
    expect(change(RULES, ({ rules }) => (rules[0].key = "netherlands"))).toBe(
      RULES.replace("key: nl", "key: netherlands"),
    );
    expect(change(RULES, ({ rules }) => (rules[1].key = "rest"))).toBe(
      RULES.replace("key: everyone", "key: rest"),
    );
    // even when it moves at the same time
    const moved = change(RULES, ({ rules }) => rules.push({ ...rules.shift(), key: "last" }));
    expect(moved).toContain("  # everyone in the Netherlands\n  - key: last\n");
    expect(moved).toContain("percentage: 10 # ramping up");
  });

  it("keeps an item's comments when it is changed as well as moved or renamed", () => {
    const conditions = `conditions:
  # where they are
  - attribute: country
    operator: in
    value: [nl, de]
  # what they pay for
  - attribute: plan # billed
    operator: in
    value: [pro, team] # big ones
`;
    const swapped = change(conditions, (value) => {
      value.conditions.reverse();
      value.conditions[0].value.pop();
    });
    expect(swapped).toBe(`conditions:
  # what they pay for
  - attribute: plan # billed
    operator: in
    value: [pro] # big ones
  # where they are
  - attribute: country
    operator: in
    value: [nl, de]
`);
    // One above it is not taken for it, though it has its place
    const renamed = change(RULES, ({ rules }) => {
      Object.assign(rules[1], { key: "all", percentage: 50 });
      rules.unshift({ key: "de", conditions: "countries.de", percentage: 5 });
    });
    expect(renamed).toContain("\n\n  # the rest\n  - key: all\n");
    expect(renamed).toContain("rules: # from the top\n  - key: de\n");
    // What takes the place of another has nothing of what was said of that
    const replaced = change(RULES, ({ rules }) => {
      rules.shift();
      rules.push({ key: "de", conditions: "countries.de", percentage: 10 });
    });
    expect(replaced).not.toMatch(/Netherlands|ramping/);
  });

  it("keeps what is said of a property when it has another name", () => {
    const structure = `properties:
  # who asks
  name:
    type: string

  # how many of them
  seats:
    type: integer # billed seats
  methods: [ideal, sofort] # bank transfer
`;
    const rename = (names: Record<string, string>, extra?: (value: any) => void) =>
      change(structure, (value) => {
        value.properties = Object.fromEntries(
          Object.entries(value.properties).map(([name, item]) => [names[name] ?? name, item]),
        );
        extra?.(value.properties);
      });
    expect(rename({ seats: "places" })).toBe(structure.replace("seats:", "places:"));
    expect(rename({ name: "title", seats: "places", methods: "ways" })).toBe(
      structure
        .replace("name:", "title:")
        .replace("seats:", "places:")
        .replace("methods:", "ways:"),
    );
    const changed = rename({ seats: "places" }, ({ places }) => (places.minimum = 1));
    expect(changed).toContain(
      "  # how many of them\n  places:\n    type: integer # billed seats\n    minimum: 1\n",
    );
    // Another one that says something else is another one
    const other = change(structure, ({ properties }) => {
      delete properties.methods;
      properties.isTrial = { type: "boolean" };
    });
    expect(other).not.toContain("bank transfer");
  });

  it("keeps how a text is written, in quotes or as a block", () => {
    const texts = "description: \"a\" # in quotes\ntags:\n  - 'web'\n  - ios\n";
    expect(
      change(texts, (value) => {
        value.description = "b";
        value.tags[0] = "it's";
        value.tags[1] = "true";
      }),
    ).toBe("description: \"b\" # in quotes\ntags:\n  - 'it''s'\n  - \"true\"\n");
    const folded = (description: string) =>
      change("description: >-\n  one\n  two\n", (value) => (value.description = description));
    expect(folded("three")).toBe("description: three\n");
    expect(folded("three\nfour")).toBe("description: >-\n  three\n\n  four\n");
  });

  it("writes a text that gets several lines as a block, whichever way it was written", () => {
    const written = 'key: nl\nconditions: |\n  country == "nl"\n  and age > 18\n';
    for (const before of ["country == 'nl'", '"countries.nl"', "'countries.nl'"]) {
      const text = change(`key: nl\nconditions: ${before}\n`, (value) => {
        value.conditions = 'country == "nl"\nand age > 18\n';
      });
      expect(text).toBe(written);
    }
  });

  it("writes new lists of a few words on one line where the others are", () => {
    const add = (value: any) => {
      value.rules[0].regions = ["north", "south"];
      value.rules.push({ key: "all", steps: [{ key: "a", tags: ["x"] }] });
    };
    expect(change("tags: [web, ios]\nrules:\n  - key: nl\n", add)).toBe(
      "tags: [web, ios]\nrules:\n  - key: nl\n    regions: [north, south]\n" +
        "  - key: all\n    steps:\n      - key: a\n        tags: [x]\n",
    );
    expect(change("tags:\n  - web\nrules:\n  - key: nl\n", add)).toContain(
      "    regions:\n      - north\n",
    );
  });

  it("spaces the rules of another environment as those that are there", () => {
    const rules = "  production:\n    - key: a\n\n    - key: b\n";
    const copyRules = (value: any) => (value.rules.staging = value.rules.production);
    expect(change(`rules:\n${rules}`, copyRules)).toBe(
      `rules:\n${rules}${rules.replace("production", "staging")}`,
    );
  });

  it("keeps the heading of a section when the first item under it goes", () => {
    const sections = "a: 1\n\n# ---- limits ----\n\n# about b\nb: 2\n\n# about c\nc: 3\nd: 4\n";
    const without = (...keys: string[]) =>
      change(sections, (value) => keys.forEach((key) => delete value[key]));
    expect(without("b")).toBe("a: 1\n\n# ---- limits ----\n\n# about c\nc: 3\nd: 4\n");
    expect(without("b", "c")).toBe("a: 1\n\n# ---- limits ----\n\nd: 4\n");
    expect(without("b", "c", "d")).toBe("a: 1\n");
    const list = "tags:\n  - web\n\n  # apps\n\n  - ios\n  - android\n";
    expect(change(list, ({ tags }) => tags.splice(1, 1))).toBe(
      "tags:\n  - web\n\n  # apps\n\n  - android\n",
    );
  });

  it("writes an alias out without the comments of what it stands for", () => {
    const shared = "a: &shared\n  x: 1 # one\nb: *shared\nc: &text hello # greeting\nd: *text\n";
    expect(change(shared, (value) => (value.c = "bye"))).toBe(
      "a:\n  x: 1 # one\nb:\n  x: 1\nc: bye # greeting\nd: hello\n",
    );
  });

  it("keeps the comment beside a value that becomes a list, a map or text", () => {
    const to = (conditions: unknown) =>
      change(RULES, ({ rules }) => (rules[0].conditions = conditions))
        .split("\n")
        .slice(3, -6);
    const lines = (...conditions: string[]) => [
      "  - key: nl",
      ...conditions,
      "    percentage: 10 # ramping up",
    ];
    const beside = RULES.replace("countries.nl", "countries.nl # Dutch");
    const list = "description: a\ntags: # both\n  - web # first\n  - ios\n";
    const flow = "description: a\ntags: [web, ios] # both\n";
    expect(to(["countries.nl"])).toEqual(lines("    conditions:", "      - countries.nl"));
    expect(
      change(beside, ({ rules }) => (rules[0].conditions = { not: ["countries.be"] })),
    ).toContain("    conditions:\n      # Dutch\n      not:\n        - countries.be\n");
    expect(change(list, (value) => (value.tags = "all"))).toBe(
      "description: a\ntags: all # both\n",
    );
    expect(change(list, (value) => (value.tags = { or: ["web"] }))).toBe(
      "description: a\ntags: # both\n  or:\n    - web\n",
    );
    expect(change(flow, (value) => (value.tags = "all"))).toBe(
      "description: a\ntags: all # both\n",
    );
    expect(change(flow, (value) => (value.tags = { or: ["web"] }))).toBe(
      "description: a\ntags:\n  # both\n  or: [web]\n",
    );
    const apart = "tags:\n  # one\n  # two\n\n  - web\n";
    expect(change(apart, (value) => (value.tags = "all"))).toContain(
      "tags: all\n  # one\n  # two\n",
    );
  });

  it("writes a copy of an item as that one is, without its comments", () => {
    const [nl, de] = [
      "    # the first\n    - key: nl\n      when: 'a' # quoted\n      also: [x, y]\n      ways:\n        - z\n",
      "    - key: de\n",
    ];
    const plain = nl.replace("    # the first\n", "").replace(" # quoted", "");
    const file = `staging:\n${de}production:\n${nl}\n${de}`.replace(/^ {2}(?= )/gm, "");
    const copied = `staging:\n${plain}\n${de}production:\n${nl}\n${de}`.replace(/^ {2}(?= )/gm, "");
    expect(change(file, (value) => value.staging.unshift({ ...value.production[0] }))).toBe(copied);
    expect(
      change(file, (value) => value.staging.unshift({ ...value.production[0], key: "be" })),
    ).toBe(copied.replace("key: nl", "key: be"));
  });

  it("writes what goes into an empty list or map as the others are", () => {
    const rules = [{ key: "nl", percentage: 5 }, { key: "de" }];
    const file = "rules:\n  staging: [] # none yet\n  production:\n    - key: a\n\n    - key: b\n";
    expect(change(file, (value) => (value.rules.staging = rules))).toBe(
      file.replace(
        "  staging: [] # none yet\n",
        "  staging:\n    # none yet\n    - key: nl\n      percentage: 5\n\n    - key: de\n",
      ),
    );
    expect(change("a: {}\n", (value) => (value.a = { b: { c: 1 } }))).toBe("a:\n  b:\n    c: 1\n");
    expect(change("a: [x]\nb: []\n", (value) => (value.b = ["y"]))).toBe("a: [x]\nb: [y]\n");
    expect(change("a: []\n", (value) => (value.a = ["y"]))).toBe("a:\n  - y\n");
    expect(change("a: [] # none\n", (value) => (value.b = 1))).toBe("a: [] # none\nb: 1\n");
  });

  it("keeps comments with plain values that move", () => {
    expect(change(LISTS, ({ tags }) => tags.unshift("all"))).toBe(
      LISTS.replace("  # the web\n", "  - all\n  # the web\n"),
    );
    expect(change(LISTS, ({ tags }) => tags.reverse())).toBe(
      LISTS.replace(
        "  # the web\n  - web\n  - ios # the phone\n",
        "  - ios # the phone\n  # the web\n  - web\n",
      ),
    );
  });

  it("keeps a comment about a whole list or map, which a blank line sets apart", () => {
    expect(change(LISTS, ({ variables }) => delete variables.color)).toBe(
      LISTS.replace("  # the main one\n  color: red\n", ""),
    );
    expect(change(LISTS, ({ variables }) => (variables.color = "blue"))).toBe(
      LISTS.replace("red", "blue"),
    );
  });

  it("stays quick with a long list", () => {
    const users = Array.from({ length: 20000 }, (_, i) => `user-${i}`);
    const original = `description: Long\nusers:\n${users.map((user) => `  - ${user}\n`).join("")}`;
    const text = change(original, (value) => value.users.unshift("user-new"));
    // compared here, since Jest takes minutes to print a difference this long
    expect(text === original.replace("users:\n", "users:\n  - user-new\n")).toBe(true);
  });

  it("has an item take its comments along into another", () => {
    const moved = change(NESTED, ({ overrides: { production } }) => {
      production[0].overrides.push(production.splice(1, 1)[0]);
    });
    expect(moved).toBe(`overrides:
  production:
    # The Low Countries
    - key: benelux
      conditions: markets.benelux
      value: 1
      overrides:
        # Only until spring
        - key: phones
          conditions: platforms.ios # and iPad
          value: 2
        # Agreed with finance
        - key: america
          conditions: markets.america
          value: 4.0 # dollars

    # North of Mexico

    # Everybody else
    - key: rest
      conditions: "*"
      value: 5
`);
  });

  it("has an item take its comments out of another, renamed and changed on the way", () => {
    const moved = change(NESTED, ({ overrides: { production } }) => {
      const [phones] = production[0].overrides;
      delete production[0].overrides;
      production.splice(1, 0, { ...phones, key: "phones-2" });
    });
    expect(moved).toContain(`      value: 1

    # Only until spring
    - key: phones-2
      conditions: platforms.ios # and iPad
      value: 2

    # North of Mexico
`);
    const changed = change(NESTED, ({ overrides: { production } }) => {
      const [phones] = production[0].overrides;
      delete production[0].overrides;
      production.push({ ...phones, value: 3 });
    });
    expect(changed).toContain(`    # Only until spring
    - key: phones
      conditions: platforms.ios # and iPad
      value: 3
`);
  });

  it("copies no comment with an item that stays where it was", () => {
    const copied = change(NESTED, ({ overrides }) => {
      overrides.staging = JSON.parse(JSON.stringify(overrides.production));
    });
    expect(copied.split("Agreed with finance")).toHaveLength(2);
  });
});
