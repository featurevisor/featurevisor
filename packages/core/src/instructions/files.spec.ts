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
});
