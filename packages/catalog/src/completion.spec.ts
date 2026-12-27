import { isChosen, takeItem, type Completion } from "./completion";
import { completeSource } from "./editorial/completeSource";
import type { FileFormat } from "./editorial/outline";
import { createProject } from "./editorial/sourceProject.fixture";
import { completeFql } from "./query/complete";
import { examplesFor, FIRST_QUERY } from "./query/examples";

describe("takeItem", () => {
  /** The text once an item is taken, with the caret where it is left */
  const take = (source: string, insert: string) => {
    const caret = source.indexOf("|");
    const text = source.replace("|", "");
    const taken = takeItem(
      text,
      { from: caret, to: caret, items: [] },
      { label: "", insert, kind: "value" },
    );
    const next = text.slice(0, taken.from) + taken.text + text.slice(taken.to);
    return `${next.slice(0, taken.caret)}|${next.slice(taken.caret)}`;
  };

  it("steps over what is there already", () => {
    expect(take("| b", "a ")).toBe("a |b");
    expect(take("(|)", "a)")).toBe("(a)|");
    expect(take("|\nb", "a ")).toBe("a |\nb");
    expect(take("|b", "a ")).toBe("a |b");
  });
});

describe("isChosen", () => {
  const has = (source: string, completion: Partial<Completion> = {}) => {
    const caret = source.indexOf("|");
    const text = source.replace("|", "");
    return isChosen({ from: caret, to: caret, items: [], ...completion }, text, caret);
  };

  it("is where something has to follow, but not where a line may well break", () => {
    expect(has("a = |")).toBe(true);
    expect(has("a = |", { isWhole: true })).toBe(false);
    expect(has("a in [|]")).toBe(true);
    expect(has("a in [|")).toBe(false);
    expect(has("a in ['b',|\n]")).toBe(false);
    expect(has("a in ['b', |")).toBe(true);
    expect(has("a and (|")).toBe(false);
    expect(has("feature(|")).toBe(true);
    // A word that is begun is to be finished
    expect(has("a in [b|", { from: 6 })).toBe(true);
  });
});

/** Where Enter at the end of a line would take something, for who writes it all by hand */
function findTaken(text: string, complete: (source: string) => Completion | null) {
  const lines = text.split("\n");
  return lines.filter((_, index) => {
    const source = lines.slice(0, index + 1).join("\n");
    const completion = complete(source);
    return completion?.items.length && isChosen(completion, source, source.length);
  });
}

describe("writing by hand, with Enter after each line", () => {
  it("is never changed in a query", () => {
    const feature = (key: string) => ({
      key,
      variations: ["control"],
      variables: ["title"],
      segments: ["nl"],
      requires: [],
    });
    const examples = examplesFor({
      features: [feature("checkout"), feature("signup")],
      variables: ["inviteLimit"],
      attributes: ["country", "device"],
      owners: ["team-shire"],
      bucketBy: ["userId"],
    }).flatMap((group) => group.examples.map(({ query }) => query));
    const project = {
      environments: ["staging", "production"],
      features: [{ key: "checkout", variables: ["title"], variations: ["control"] }],
      variables: [{ key: "inviteLimit" }],
      segments: ["nl"],
      attributes: [{ key: "country" }, { key: "device" }],
      tags: ["web"],
      owners: ["team-shire"],
      values: { country: ["nl", "de"] },
    };
    for (const query of [FIRST_QUERY, "FROM features\nLIMIT 1", ...examples]) {
      expect(findTaken(query, (text) => completeFql(text, text.length, project))).toEqual([]);
    }
  });

  it.each<[FileFormat, string]>([
    [
      "yml",
      `description: Where they pay
tags:
  - web
bucketBy: userId
archived: false

variations:
  - value: control
    weight: 5
  - value: treatment
    weight: 95

variablesSchema:
  title:
    type: string
    defaultValue: Hello

rules:
  production:
    - key: nl
      conditions: >- # who lives there
        country in [
          'nl',
          'de'
        ]
        and (
          netherlands
        )
      percentage: 1
      variables:
        layout:
          columns: 2
    - key: everyone
      conditions: "*"
      percentage: 100
`,
    ],
    [
      "json",
      JSON.stringify(
        {
          tags: ["web"],
          bucketBy: "userId",
          rules: { production: [{ key: "a", conditions: "country == 'nl'", percentage: 1 }] },
        },
        null,
        2,
      ),
    ],
  ])("is never changed in a file of %s", (format, text) => {
    const project = createProject("feature");
    const complete = (source: string) => completeSource(source, source.length, format, project);
    expect(findTaken(text, complete)).toEqual([]);
  });
});
