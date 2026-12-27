import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { RuleChangesView, tellRuleChange } from "./ruleChanges";

const schema = {
  type: "object",
  properties: {
    taxId: { type: "string", pattern: "^[A-Z]" },
    seats: { type: "integer", excluded: true },
  },
};
/** Each line, by the text it has */
const getLines = (value: unknown) =>
  renderToStaticMarkup(<RuleChangesView value={value} schema={schema} />)
    .replace(/<wbr\/>/g, "")
    .split("</li>")
    .map((line) => line.replace(/<[^>]*>/g, " ").replace(/\s+/g, " "))
    .map((line) => line.trim())
    .filter(Boolean);

describe("RuleChangesView", () => {
  test("says each change in the words of the rule", () => {
    expect(
      getLines({
        "properties.taxId.pattern": "^NL",
        "properties.taxId.messages": { pattern: "Two letters first" },
        "properties.seats.excluded": false,
        "properties.seats.maximum": 5,
        "required:appendUnique": "seats",
        "properties.taxId:remove": true,
      }),
    ).toEqual([
      "taxId matches ^NL",
      "taxId when it fails pattern Two letters first",
      "seats included",
      "seats at most 5",
      "seats required",
      "taxId removed",
    ]);
  });

  test("names a field once while the changes are of the same one", () => {
    const html = renderToStaticMarkup(
      <RuleChangesView
        value={{ "properties.seats.minimum": 1, "properties.seats.maximum": 5 }}
        schema={schema}
      />,
    );
    expect(html.match(/opacity-0/g)).toHaveLength(1);
  });

  test("says so when there are none", () => {
    expect(getLines({})).toEqual(["changes nothing"]);
  });

  test("has the way it is written, and what there is without it, for who points at it", () => {
    expect(tellRuleChange("properties.taxId.pattern", schema)).toBe(
      "properties.taxId.pattern, otherwise ^[A-Z]",
    );
    expect(tellRuleChange("required:appendUnique", schema)).toBe("required:appendUnique");
  });
});
