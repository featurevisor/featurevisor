import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

import { EnvironmentComparison, pairKeys } from "./comparison";
import { getDefaultEnvironment } from "./environments";

jest.mock("react-markdown", () => () => null);

type Rows = Array<Record<string, unknown>>;

const compare = (
  staging: Rows,
  production: Rows,
  kind: "rules" | "force" | "overrides" = "rules",
) =>
  renderToStaticMarkup(
    <MemoryRouter>
      <EnvironmentComparison
        compared={["staging", "production"]}
        kind={kind}
        rowsByEnvironment={{ staging, production }}
      />
    </MemoryRouter>,
  );
/** What the table says, a line for each of its rows */
const lines = (html: string) =>
  html
    .split("</tr>")
    .slice(1, -1)
    .map((row) =>
      row
        .replace(/<\/t[dh]>/g, " | ")
        .replace(/<[^>]+>/g, "")
        .replace(/ \| $/, "")
        .trim(),
    );
const MARK = "bg-accent/10";

describe("two environments side by side", () => {
  it("gives each thing a rule says a line, and marks only what differs", () => {
    const html = compare(
      [{ key: "everyone", conditions: "*", percentage: 100 }],
      [{ key: "everyone", conditions: "*", percentage: 10, variables: { colour: "blue" } }],
    );
    expect(lines(html)).toEqual([
      "everyone | 100% | 10%",
      "Conditions | Everyone | Everyone",
      "colour, which differs | Not set | blue",
    ]);
    expect(html.split(MARK)).toHaveLength(5);
  });

  it("takes one line for a rule that is the same in both, whatever its description", () => {
    const rule = { key: "everyone", conditions: "*", percentage: 50 };
    const html = compare([rule], [{ ...rule, description: "Everyone" }]);
    expect(html).toContain("Both environments are identical.");
    expect(lines(html)).toEqual(["everyone is the same in both | 50% | 50%"]);
    expect(html).not.toContain(MARK);
  });

  it("says that a rule is missing once, beside all that the other side has", () => {
    const html = compare([], [{ key: "nl", conditions: "netherlands", percentage: 50 }]);
    expect(html.match(/Not in staging/g)).toHaveLength(1);
    expect(html).toContain('rowSpan="2"');
    expect(html).not.toContain(MARK);
  });

  it("shows a changed order, since the first match wins", () => {
    const [first, second] = [
      { key: "nl", conditions: "netherlands", percentage: 50 },
      { key: "everyone", conditions: "*", percentage: 10 },
    ];
    const html = compare([first, second], [second, first]);
    expect(html).toContain("2 of 2 rules differ.");
    expect(lines(html)).toContain("Order, which differs | 1 of 2 | 2 of 2");
    // A rule that is new before the others moves none of them
    expect(compare([second], [first, second])).not.toContain("Order");
  });

  it("says where a variation comes from only when either side names one", () => {
    const [plain, named] = [
      { key: "everyone", conditions: "*", percentage: 50 },
      { key: "everyone", conditions: "*", percentage: 50, variation: "treatment" },
    ];
    expect(compare([plain], [{ ...plain, percentage: 10 }])).not.toContain("weights");
    expect(lines(compare([plain], [named]))).toContain(
      "Variation, which differs | From the feature’s weights | treatment",
    );
  });

  it("names variables with the same value without repeating it", () => {
    const html = compare(
      [{ key: "a", percentage: 50, variables: { colour: "blue", size: 2 } }],
      [{ key: "a", percentage: 50, variables: { colour: "blue", size: 3 } }],
    );
    expect(lines(html)).toEqual([
      "a | 50% | 50%",
      "size, which differs | 2 | 3",
      "Same variables | colour | colour",
    ]);
  });

  it("pairs what is within an override by its name as well", () => {
    const guests = { key: "guests", conditions: "guests", value: 1 };
    const phones = { key: "phones", conditions: "ios", value: 3 };
    const benelux = { key: "benelux", conditions: "benelux", value: 0 };
    const html = compare(
      [{ ...benelux, overrides: [{ ...guests, description: "Nobody we know" }] }],
      [
        {
          ...benelux,
          overrides: [
            { key: "returning", conditions: "returning", value: 2, overrides: [phones] },
            guests,
          ],
        },
      ],
      "overrides",
    );
    expect(lines(html)).toEqual([
      "benelux | benelux | benelux",
      "Value | 0 | 0",
      "returning | Not in staging | returning",
      "Value | 2",
      "phones | ios",
      "Value | 3",
      "guests is the same in both | guests | guests",
    ]);
    expect(html).toContain('rowSpan="4"');
    expect(html).not.toContain(MARK);
  });

  it("says that force entries pair by position, having no keys", () => {
    const html = compare(
      [{ conditions: "qa", enabled: true }],
      [{ conditions: "qa", enabled: false }],
      "force",
    );
    expect(html).toContain("1 of 1 force entries differ. Entries have no keys");
    expect(lines(html)).toEqual(["#1 | qa | qa", "Enabled, which differs | true | false"]);
  });

  it("keeps what only one side has where that side has it", () => {
    expect(pairKeys(["a", "b"], ["x", "a", "y", "b", "z"])).toEqual(["x", "a", "y", "b", "z"]);
    expect(pairKeys(["a", "b", "c"], ["c", "n", "a"])).toEqual(["n", "a", "b", "c"]);
    expect(pairKeys([], ["a"])).toEqual(["a"]);
  });
});

describe("the environment a tab opens with", () => {
  const environments = ["dev", "staging", "production"];

  it("is production, as the page's header says", () => {
    expect(getDefaultEnvironment(environments)).toBe("production");
    expect(getDefaultEnvironment([])).toBeUndefined();
  });

  it("is the nearest one before it when production has nothing to show", () => {
    const lists = { dev: [{}], staging: [{}], production: [] };
    expect(getDefaultEnvironment(environments, lists)).toBe("staging");
    expect(getDefaultEnvironment(environments, { dev: [], staging: [] })).toBe("production");
  });
});
