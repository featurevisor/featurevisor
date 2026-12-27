import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

import { getSettings } from "./changes";
import { ChangesOf } from "./mutations";
import { Settings } from "./settings";

jest.mock("react-markdown", () => () => null);

const variables = {
  hero: { type: "object", defaultValue: { title: "Buy", style: "solid" } },
  limit: { type: "integer", defaultValue: 1 },
};

/** What is said of each variable a row sets, a line for each */
function tell(row: Record<string, unknown>, variations: unknown[] = []) {
  const feature = { variablesSchema: variables, variations };
  const html = renderToStaticMarkup(
    <MemoryRouter>
      <ChangesOf definition={feature}>
        <Settings
          settings={getSettings(feature, row)}
          at={["rules", "production", 0]}
          idPrefix="rules-production-everyone"
        />
      </ChangesOf>
    </MemoryRouter>,
  );
  const lines = html
    .split(/<div id="rules-production-everyone-variables-/)
    .slice(1)
    .map((each) =>
      each
        .slice(each.indexOf(">") + 1)
        .replace(/<svg[\s\S]*?<\/svg>|<wbr\/>/g, "")
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim(),
    );
  return { html, lines };
}

describe("what a rule sets", () => {
  it("has the value of a variable, its changes and what some get instead in one place", () => {
    const { lines } = tell({
      variables: { limit: 2, "hero.title": "Pay" },
      variableOverrides: {
        hero: [{ conditions: "nl", mutate: { style: "outline" } }],
        limit: [{ conditions: "nl", value: 3 }],
      },
    });
    expect(lines).toEqual([
      "limit 2 segment nl 3",
      "hero title becomes Pay segment nl style becomes outline",
    ]);
  });

  it("says what the others get where it only says so for some", () => {
    const row = { variableOverrides: { limit: [{ conditions: "nl", value: 3 }] } };
    expect(tell(row).lines[0]).toContain(" default ");
    const variations = [{ value: "treatment", weight: 100, variables: { limit: 5 } }];
    expect(tell(row, variations).lines[0]).toContain(" as in its variation ");
  });

  it("steps back where a value is what there is without it", () => {
    const { html } = tell({
      variables: { hero: { title: "Pay", style: "solid" } },
      variableOverrides: { hero: [{ conditions: "nl", value: { title: "Pay", style: "link" } }] },
    });
    expect(html).toMatch(/data-tip="By default: Buy"[^>]*text-text/);
    expect(html).toMatch(/data-tip="The same by default"[^>]*text-muted/);
    // Which is what the rule gives, for those who get another one
    expect(html).toMatch(/data-tip="The same otherwise"[^>]*text-muted[^>]*>Pay/);
    expect(html).toMatch(/data-tip="Otherwise: solid"[^>]*text-text[^>]*>link/);
  });

  it("offers all that changes come to, unless that has no parts", () => {
    const { html } = tell({
      variables: { "hero.title": "Pay", "gone.title": "Pay" },
      variableOverrides: { limit: [{ conditions: "nl", value: 3 }] },
    });
    expect(html.match(/aria-label="Show all of [^"]+"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-pressed="false" aria-label="Show all of [^"]+"/);
  });
});
