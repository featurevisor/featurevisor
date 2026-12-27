import { findRow, getComments, listComments, startComment } from "./comments";
import { readOutline } from "./outline";

const list = (source: string) =>
  listComments(source, readOutline(source, "yml").tokens).map(
    ({ at, beside, text }) => `${at.join(".")}${beside ? ` (${beside.join(".")})` : ""}: ${text}`,
  );

const FEATURE = `# What the shop looks like
description: Homepage

rules:
  production:
    # Those who work here see it first,
    # so that they find what is wrong
    - key: employees
      segments: employees
      percentage: 100

    ##
    # The Low Countries
    #
    - key: benelux
      segments: benelux
      percentage: 50 # 75 once support is ready
      variableOverrides:
        hero:
          # No video on phones
          - segments: ios
            mutate:
              autoplay: false
      # Ends with the campaign

    # Everybody else

    - key: everyone
      segments: "*"
      percentage: 10
`;

describe("findRow", () => {
  it.each([
    [
      ["rules", "production", 1, "percentage"],
      ["rules", "production", 1],
    ],
    [
      ["overrides", 0, "overrides", 2, "mutate", "a"],
      ["overrides", 0, "overrides", 2],
    ],
    [
      ["rules", "production", 1, "variableOverrides", "hero", 0, "segments"],
      ["rules", "production", 1, "variableOverrides", "hero", 0],
    ],
    [
      ["variablesSchema", "hero", "properties", "title"],
      ["variablesSchema", "hero"],
    ],
    [
      ["assertions", 3],
      ["assertions", 3],
    ],
    [
      ["variations", 0, "variables", "rules", 0],
      ["variations", 0],
    ],
    [["rules", "production"], undefined],
    [["defaultValue", "rules", 0], undefined],
    [["description"], undefined],
  ])("finds the innermost row of %j", (path, row) => {
    expect(findRow(path)).toEqual(row);
  });
});

describe("listComments", () => {
  it("says which row each is about", () => {
    expect(list(FEATURE)).toEqual([
      "rules.production.0: Those who work here see it first, so that they find what is wrong",
      "rules.production.1: The Low Countries",
      "rules.production.1 (percentage): 75 once support is ready",
      "rules.production.1.variableOverrides.hero.0: No video on phones",
      "rules.production.1 (variableOverrides): Ends with the campaign",
    ]);
  });

  it("leaves out what was taken out, and what is for a tool", () => {
    expect(list("force:\n  # - key: old\n  #   segments: x\n  - segments: y\n")).toEqual([]);
    expect(list("force:\n  - segments: y\n    # variation: calm\n    enabled: true\n")).toEqual([]);
    expect(list("force:\n  # prettier-ignore\n  - segments: y\n")).toEqual([]);
    expect(list("force:\n  # TODO: ask Sam\n  - segments: y\n")).toEqual([
      "force.0: TODO: ask Sam",
    ]);
  });

  it("takes none for one that is not", () => {
    expect(list("force:\n  - segments: '# y'\n    description: a#b\n")).toEqual([]);
  });
});

describe("getComments", () => {
  it("knows them by what they are about, wherever that is", () => {
    const employees = { key: "employees" };
    const value = { rules: { production: [employees, { key: "benelux" }, { key: "everyone" }] } };
    const file = { source: FEATURE, value };
    expect(getComments(file, "features/homepage.yml").get(employees)).toEqual([
      {
        text: "Those who work here see it first, so that they find what is wrong",
        start: FEATURE.indexOf("# Those"),
        line: "# Those who work here see it first,",
      },
    ]);
    expect(getComments(file, "features/homepage.yml")).toBe(getComments(file, "features/x.yml"));
    const matrix = { country: ["dk", "se"], at: [{ from: 1 }] };
    const test = {
      source:
        "assertions:\n  - matrix:\n      country:\n        - dk\n        - se # Sweden\n" +
        "      at: # Of all\n        - from: 1 # The first\n",
      value: { assertions: [{ matrix }] },
    };
    const said = getComments(test, "tests/x.spec.yml").get(test.value.assertions[0]);
    // By its value in a list and by its name elsewhere, as the line of the file has it
    expect(said?.map(({ part, text }) => `${part} # ${text}`)).toEqual([
      "se # Sweden",
      "at # Of all",
      "from # The first",
    ]);
    expect(getComments({ source: "{}", value: {} }, "features/homepage.json").size).toBe(0);
  });

  it("begins one right above what it is about, as far in as that", () => {
    const source =
      "force:\n  staging:\n    - conditions: a\n      enabled: true\n    - conditions: b\n";
    const outline = readOutline(source, "yml");
    const typed = startComment(source, outline, ["force", "staging", 1])!;
    const next = source.slice(0, typed.from) + typed.text + source.slice(typed.to);
    expect(next).toBe(
      "force:\n  staging:\n    - conditions: a\n      enabled: true\n    # \n    - conditions: b\n",
    );
    expect(next.slice(0, typed.select![0]).endsWith("    # ")).toBe(true);
    const said = next.replace("# ", "# Until March");
    expect(listComments(said, readOutline(said, "yml").tokens)).toMatchObject([
      { at: ["force", "staging", 1], text: "Until March" },
    ]);
    expect(startComment(source, outline, ["force", "staging", 5])).toBeUndefined();
    const inline = "force: [{ conditions: a, enabled: true }]\n";
    expect(startComment(inline, readOutline(inline, "yml"), ["force", 0])).toBeUndefined();
  });
});
