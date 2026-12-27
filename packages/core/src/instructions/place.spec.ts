import { placeOf } from "./place";

const YAML = `description: Checkout
tags:
  - web
bucketBy: userId

variations:
  - value: control
    weight: 50
  - value: treatment
    weight: 50
    variables:
      title: Pay

rules:
  production:
    # the first of them
    - key: nl
      conditions:
        - countries.nl
        - attribute: device
          operator: equals
          value: ios
      percentage: 50

    - conditions: "*"
      key: "everyone"
      percentage: 10
force:
  production:
    - conditions: qa
      enabled: true
    - conditions: staff
      enabled: true
`;

const at = (text: string, line: string, from = 0) => {
  const lines = text.split("\n");
  return placeOf(
    lines,
    lines.findIndex((each, index) => index >= from && each.trim() === line),
  );
};

describe("placeOf", () => {
  it.each([
    ["description: Checkout", ""],
    ["- web", "/tags"],
    ["weight: 50", "/variations/@control"],
    ["title: Pay", "/variations/@treatment/variables"],
    ["- key: nl", "/rules/production"],
    ["percentage: 50", "/rules/production/@nl"],
    ["- countries.nl", "/rules/production/@nl/conditions"],
    ["value: ios", "/rules/production/@nl/conditions/1"],
    ["percentage: 10", "/rules/production/@everyone"],
    ["- conditions: staff", "/force/production"],
  ])("says what %s is in", (line, place) => {
    expect(at(YAML, line)).toBe(place);
  });

  it("counts items without a key", () => {
    const lines = YAML.split("\n");
    expect(placeOf(lines, lines.lastIndexOf("      enabled: true"))).toBe("/force/production/1");
  });

  it("reads lists that are as far in as their key", () => {
    const text =
      "rules:\n- key: nl\n  percentage: 50\n- key: everyone\n  percentage: 10\ntags:\n- web";
    expect(at(text, "percentage: 10")).toBe("/rules/@everyone");
    expect(at(text, "- key: everyone")).toBe("/rules");
    expect(at(text, "tags:")).toBe("");
    expect(at(text, "- web")).toBe("/tags");
  });

  it("reads JSON", () => {
    const text = JSON.stringify(
      {
        tags: ["web"],
        rules: { "pro/duction": [{ key: "nl", percentage: 50 }, { percentage: 10 }] },
      },
      null,
      2,
    );
    expect(at(text, '"tags": [')).toBe("");
    expect(at(text, '"web"')).toBe("/tags");
    expect(at(text, '"percentage": 50')).toBe("/rules/pro~1duction/@nl");
    expect(at(text, '"percentage": 10')).toBe("/rules/pro~1duction/1");
  });

  it("goes on with a text of several lines as what it is", () => {
    const text = "queries:\n  query: |\n    FROM features\n    WHERE owner = 'x'\n";
    expect(at(text, "WHERE owner = 'x'")).toBe("/queries/query");
  });
});
