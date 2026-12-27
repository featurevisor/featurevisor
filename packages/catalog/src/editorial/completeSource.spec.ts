import type { DescribedConfig } from "@featurevisor/types";

import type { Definition } from "./client";
import { completeSource, isDashDoubled } from "./completeSource";
import type { FileFormat } from "./outline";
import { createProject } from "./sourceProject.fixture";

/** An editor of a file of one kind, whose caret is where `‸` is */
function open(
  kind: Definition["kind"],
  format: FileFormat = "yml",
  config?: Partial<DescribedConfig>,
) {
  const project = createProject(kind, config);
  const complete = (text: string) => {
    const caret = text.indexOf("‸");
    return completeSource(text.replace("‸", ""), caret, format, project);
  };
  return {
    offer: (text: string) => (complete(text)?.items || []).map(({ label }) => label),
    /** Whether something has to follow, and not only can */
    waits(text: string) {
      const completion = complete(text);
      return Boolean(completion?.items.length) && !completion!.isWhole;
    },
    isWhole: (text: string) => complete(text)?.isWhole,
    /** The file once something is chosen, with the caret where it is left */
    choose(text: string, label: string) {
      const completion = complete(text)!;
      const item = completion.items.find((each) => each.label === label);
      if (!item) throw new Error(`Only offers ${completion.items.map((each) => each.label)}`);
      const { insert, cursor = insert.length } = item;
      const source = text.replace("‸", "");
      const said = `${insert.slice(0, cursor)}‸${insert.slice(cursor)}`;
      return source.slice(0, completion.from) + said + source.slice(completion.to);
    },
  };
}

describe("completing a YAML file", () => {
  const { offer, choose, waits, isWhole } = open("feature");
  const rule = "rules:\n  production:\n    - key: a\n      ";

  it("offers what a word is before what only has its letters", () => {
    // The parts of a condition, also while the first of them could be an expression
    expect(offer(`${rule}conditions: and‸`)[0]).toBe("and:");
    expect(choose(`${rule}conditions: and‸`, "and:")).toBe(
      `${rule}conditions:\n        and:\n          - ‸`,
    );
    expect(offer(`${rule}conditions:\n        or‸`)[0]).toBe("or:");
    const all = `${rule}conditions:\n        and:\n          - `;
    expect(offer(`${all}or‸`)[0]).toBe("or:");
    expect(choose(`${all}or‸`, "or:")).toBe(`${all}or:\n              - ‸`);
    expect(offer(`${rule}conditions: countr‸`)[0]).toBe("country");
  });

  it("offers what conditions compare already, where a schema leaves it open", () => {
    const compared = `${rule}conditions:\n        attribute: userId\n        operator: `;
    expect(offer(`${compared}equals\n        value: ‸`)).toEqual(["user-1"]);
    expect(offer(`${compared}in\n        value:\n          - ‸`)).toEqual(["user-1"]);
  });

  it("goes on within brackets, with a comma where one is missing", () => {
    expect(offer("tags: [all\n  ‸]")).toEqual(["web", "yes"]);
    expect(isWhole("tags: [all\n  ‸]")).toBe(true);
    expect(choose("tags: [all\n  ‸]", "web")).toBe("tags: [all,\n  web‸]");
    expect(choose("tags: [all, ‸]", "web")).toBe("tags: [all, web‸]");
    expect(choose("tags: [all, ‸\ndescription: x", "web")).toBe("tags: [all, web‸\ndescription: x");
  });

  it("knows a dash that is one too many", () => {
    const project = createProject("feature");
    const isDoubled = (text: string) => isDashDoubled(text, text.length, project);
    expect(isDoubled("tags:\n  - -")).toBe(true);
    expect(isDoubled("rules:\n  production:\n    - -")).toBe(true);
    expect(isDoubled("tags:\n  -")).toBe(false);
    expect(isDoubled("tags:\n  - a -")).toBe(false);
    // Nobody knows what this is, so it may well be a list of lists
    expect(isDoubled("other:\n  - -")).toBe(false);
  });

  it("offers the keys that are not there yet, with those it needs first", () => {
    expect(offer("‸")[0]).toBe("description, bucketBy, rules");
    expect(offer("description: x\n‸").slice(0, 2)).toEqual(["bucketBy", "rules"]);
    expect(offer("description: x\n‸")).not.toContain("description");
    expect(offer("description: x\nbu‸")).toEqual(["bucketBy"]);
  });

  it("writes a key with what it leads to", () => {
    expect(choose("bu‸", "bucketBy")).toBe("bucketBy: ‸");
    expect(choose("ta‸", "tags")).toBe("tags:\n  - ‸");
    expect(choose("ru‸", "rules")).toBe("rules:\n  ‸");
    expect(choose("rules:\n  pro‸", "production")).toBe("rules:\n  production:\n    - ‸");
    // One that has its colon is only named
    expect(choose("ta‸: x", "tags")).toBe("tags‸: x");
    // One that is written in full still has its colon to come
    expect(choose("tags‸", "tags")).toBe("tags:\n  - ‸");
  });

  it("writes all that something new needs at once", () => {
    const rules = "rules:\n  production:\n    - ";
    expect(choose(`${rules}‸`, "key, conditions, percentage")).toBe(
      `${rules}key: ‸\n      conditions: "*"\n      percentage: 100`,
    );
    expect(offer(`${rules}ke‸`)).toEqual(["key"]);
    expect(offer(`${rules}key: a\n      ‸`).slice(0, 2)).toEqual(["conditions", "percentage"]);
  });

  it("offers what a list can have, but for what it has", () => {
    expect(offer("tags:\n  - all\n  - ‸")).toEqual(["web", "yes"]);
    expect(choose("tags:\n  - all\n  ‸", "web")).toBe("tags:\n  - all\n  - web‸");
    expect(choose("tags:\n  ‸", "web")).toBe("tags:\n  - web‸");
    expect(choose("tags: ‸", "web")).toBe("tags:\n  - web‸");
    expect(choose("tags: [all, w‸]", "web")).toBe("tags: [all, web‸]");
    // What YAML would read as something else is in quotes
    expect(choose("tags:\n  - ‸", "yes")).toBe('tags:\n  - "yes"‸');
  });

  it("offers values, in the quotes that are there", () => {
    expect(offer("bucketBy: ‸")).toEqual(expect.arrayContaining(["country", "userId", "or:"]));
    expect(choose("bucketBy: us‸", "userId")).toBe("bucketBy: userId‸");
    expect(choose("bucketBy: 'us‸'", "userId")).toBe("bucketBy: 'userId'‸");
    expect(choose("bucketBy: ‸", "or:")).toBe("bucketBy:\n  or:\n    - ‸");
    expect(offer("archived: ‸")).toEqual(["true", "false"]);
  });

  it("completes conditions wherever they are and however they are written", () => {
    const rule = "rules:\n  production:\n    - key: a\n      conditions: ";
    expect(offer(`${rule}‸`)).toEqual(expect.arrayContaining(["*", "country", "netherlands"]));
    expect(choose(`${rule}‸`, "*")).toBe(`${rule}"*"‸`);
    expect(choose(`${rule}coun‸`, "country")).toBe(`${rule}country ‸`);
    expect(offer(`${rule}country == '‸`)).toEqual(["nl", "de"]);
    expect(choose(`${rule}"country == '‸"`, "nl")).toBe(`${rule}"country == 'nl'‸"`);
    expect(choose(`${rule}|\n        netherlands\n        and coun‸`, "country")).toBe(
      `${rule}|\n        netherlands\n        and country ‸`,
    );
    expect(choose(`${rule}\n        - coun‸`, "country")).toBe(`${rule}\n        - country ‸`);
    expect(offer(`${rule}\n        - attribute: ‸`)).toEqual(["country", "age", "userId"]);
    expect(offer(`${rule}\n        - attribute: age\n          operator: gr‸`)).toEqual([
      "greaterThan",
      "greaterThanOrEquals",
    ]);
  });

  it("knows the variations and variables of the file itself", () => {
    const own = `variablesSchema:
  size:
    type: string
    enum: [small, large]
    defaultValue: small
variations:
  - value: control
rules:
  production:
    - key: a
      `;
    expect(offer(`${own}variation: ‸`)).toEqual(["control"]);
    expect(offer(`${own}variables:\n        ‸`)).toEqual(["size"]);
    expect(offer(`${own}variables:\n        size: ‸`)).toEqual(["small", "large"]);
    expect(choose(`${own}variableOverrides:\n        ‸`, "size")).toBe(
      `${own}variableOverrides:\n        size:\n          - ‸`,
    );
  });

  it("lets a line end once it says something whole", () => {
    expect(isWhole("rules:\n  production:\n    - percentage: 10‸")).toBe(true);
    expect(isWhole("bucketBy: userId‸")).toBe(true);
    expect(isWhole("bucketBy: user‸")).toBeFalsy();
    expect(isWhole("rules:\n  production:\n    - conditions: netherlands‸")).toBe(true);
  });

  it("offers nothing in words of one's own", () => {
    expect(offer("description: the‸")).toEqual([]);
    expect(offer("# the‸")).toEqual([]);
  });

  it("offers unasked only where something is to be said", () => {
    expect(waits("bucketBy: ‸")).toBe(true);
    expect(waits("rules:\n  ‸")).toBe(true);
    expect(waits("rules:\n  production:\n    - ‸")).toBe(true);
    expect(waits("rules:\n  production:\n    - conditions: country ‸")).toBe(true);
    // An empty line may stay one
    expect(waits("archived: true\n‸")).toBe(false);
    expect(waits("rules:\n  production:\n    - key: a\n      ‸")).toBe(false);
    expect(waits("# a ‸")).toBe(false);
  });
});

describe("completing other files", () => {
  it("offers a tree of conditions where a project writes them so", () => {
    const { offer, choose } = open("segment", "yml", { conditionExpressions: false });
    // A single one or a list of them, told apart by the dash
    const either = offer("conditions:\n  ‸");
    expect(either).toEqual(expect.arrayContaining(["attribute:", "- attribute:"]));
    expect(new Set(either).size).toBe(either.length);
    expect(choose("conditions:\n  ‸", "- attribute:")).toBe("conditions:\n  - attribute: ‸");
    expect(offer("conditions:\n  - ‸")).toEqual(
      expect.arrayContaining(["netherlands", "attribute:", "and:"]),
    );
    expect(choose("conditions:\n  - ‸", "attribute:")).toBe("conditions:\n  - attribute: ‸");
    expect(offer("conditions:\n  - attribute: country\n    ‸")[0]).toBe("operator");
    expect(
      offer("conditions:\n  - attribute: country\n    operator: equals\n    value: ‸"),
    ).toEqual(["nl", "de"]);
  });

  it("completes a saved query", () => {
    const { offer, choose } = open("query");
    expect(offer("query: SELECT key FROM ‸")).toContain("features");
    expect(choose("query: |\n  FROM features\n  WH‸", "WHERE")).toBe(
      "query: |\n  FROM features\n  WHERE ‸",
    );
  });

  it("offers what a test can expect", () => {
    const { offer } = open("test");
    expect(offer("feature: ‸")).toEqual(["checkout"]);
    expect(offer("feature: checkout\nassertions:\n  - ‸")).toEqual(
      expect.arrayContaining(["context", "expectedVariation"]),
    );
    expect(offer("feature: checkout\nassertions:\n  - expectedVariation: ‸")).toEqual([
      "control",
      "treatment",
    ]);
  });

  it("completes metadata by what the project keeps", () => {
    const { offer } = open("feature", "yml", { deadlineTypes: undefined } as never);
    expect(offer("metadata:\n  ‸")).toEqual(expect.arrayContaining(["owner", "deadlines"]));
    expect(offer("metadata:\n  owner: ‸")).toContain("team-shire");
  });
});

describe("completing a JSON file", () => {
  const { offer, choose, waits } = open("feature", "json");

  it("writes keys and values in quotes, with what they lead to", () => {
    expect(choose('{\n  "bu‸"\n}', "bucketBy")).toBe('{\n  "bucketBy": ‸\n}');
    expect(choose('{\n  "tags": ["‸"]\n}', "web")).toBe('{\n  "tags": ["web"‸]\n}');
    expect(choose("{\n  ta‸\n}", "tags")).toBe('{\n  "tags": [\n    ‸\n  ]\n}');
    expect(choose('{\n  "rules": {\n    ‸\n  }\n}', "production")).toBe(
      '{\n  "rules": {\n    "production": [\n      ‸\n    ]\n  }\n}',
    );
  });

  it("puts commas between things", () => {
    expect(choose('{\n  "archived": true\n  ‸\n}', "bucketBy")).toBe(
      '{\n  "archived": true,\n  "bucketBy": ‸\n}',
    );
    expect(choose('{\n  "bucketBy": ‸\n  "archived": true\n}', "userId")).toBe(
      '{\n  "bucketBy": "userId"‸,\n  "archived": true\n}',
    );
  });

  it("writes all that something new needs, and completes its conditions", () => {
    const start = '{\n  "rules": {\n    "production": [\n      ';
    expect(choose(`${start}‸\n    ]\n  }\n}`, "key, conditions, percentage")).toBe(
      `${start}{\n        "key": "‸",\n        "conditions": "*",\n        "percentage": 100\n      }\n    ]\n  }\n}`,
    );
    expect(choose(`${start}{ "conditions": "coun‸" }`, "country")).toBe(
      `${start}{ "conditions": "country ‸" }`,
    );
    expect(offer(`${start}{ "conditions": "country == '‸" }`)).toEqual(["nl", "de"]);
    expect(waits('{\n  "bucketBy": ‸\n}')).toBe(true);
  });
});
