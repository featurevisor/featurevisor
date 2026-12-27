import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

import { CatalogProvider } from "../context/CatalogContext";
import type { CatalogManifest } from "../types";
import { colourExpression, expressionParts } from "./expressionTokens";
import { ConditionTree, ExpressionText, toExpression } from "./trees";
import { describeCheck, CheckSentence } from "./checkSentence";
import { describeConditionCheck, describeConditions, parseConditions } from "./conditionExpression";
import { getFeatureReaders } from "./dependencies";
import { formatComparison, formatComparisonOperator } from "./valueFormat";
import { getEntityRoute } from "../entityTypes";

function render(node: React.ReactNode) {
  return renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>);
}

describe("unified conditions", () => {
  it.each([undefined, "release/eu"])("links every leaf kind in Set %s", (setKey) => {
    const conditions = [
      "audience/premium",
      { attribute: "user.country", operator: "equals", value: "nl" },
      {
        or: [
          { feature: "checkout/ready", enabled: false },
          { feature: "allocation", variation: "on" },
        ],
      },
      {
        not: [
          { variable: "policy", path: ["a.b", 0], operator: "equals", value: "3" },
          {
            feature: "checkout/ready",
            variable: "button.label",
            operator: "matches",
            value: "^ready",
            regexFlags: "i",
          },
        ],
      },
    ];
    const html = render(<ConditionTree conditions={conditions as any} setKey={setKey} />);
    for (const [type, key, suffix] of [
      ["segment", "audience/premium", ""],
      ["attribute", "user", ""],
      ["feature", "checkout/ready", ""],
      ["variable", "policy", ""],
      ["feature", "checkout/ready", "/variables#button-label"],
    ] as const)
      expect(html).toContain(`href="${getEntityRoute(type, key, setKey)}${suffix}"`);
    expect(html).toContain("is disabled");
    expect(html).toContain("/^ready/i");
    expect(html).not.toContain("flags i");
    expect(describeConditions(parseConditions(conditions)!)).toBe(
      'audience/premium and user.country equals "nl" and (checkout/ready is disabled or allocation has variation "on") and not (policy["a.b"][0] equals "3" and checkout/ready › button.label matches /^ready/i)',
    );
  });

  it("treats bare strings as segments, never feature shorthand", () => {
    expect(render(<ConditionTree conditions="checkout" />)).toContain('href="/segments/checkout"');
    expect(render(<ConditionTree conditions="checkout" />)).not.toContain("/features/checkout");
    expect(render(<ConditionTree conditions="*" />)).toContain("Everyone");
  });

  it.each([[], { and: [] }, { or: [] }, { not: [] }].map((conditions) => [conditions]))(
    "keeps an empty expression visibly nonmatching: %j",
    (conditions) => {
      expect(render(<ConditionTree conditions={conditions as any} />)).toContain(
        "No match (empty group)",
      );
    },
  );
});

describe("condition outline", () => {
  const count = (html: string, text: string) => html.split(text).length - 1;

  it("gives every operand of a list its own row, joined by the group operator", () => {
    const html = render(
      <ConditionTree
        conditions={["netherlands", { attribute: "plan", operator: "equals", value: "pro" }]}
      />,
    );
    expect(count(html, "<li")).toBe(2);
    expect(count(html, ">and<")).toBe(1);
    expect(html).not.toContain("border-l ");
  });

  it("indents nested groups once, including the children of not", () => {
    const html = render(
      <ConditionTree
        conditions={{
          and: [
            "eligible",
            { or: ["staff", "admins"] },
            { not: ["blocked", { attribute: "plan", operator: "equals", value: "free" }] },
          ],
        }}
      />,
    );
    // One rule for the or group and one for the children of not, never one inside another.
    expect(count(html, "border-l ")).toBe(2);
    expect(html).not.toMatch(/border-l [^>]*><div[^>]*border-l /);
    expect(count(html, "<li")).toBe(7);
    expect(count(html, ">or<")).toBe(1);
    expect(count(html, ">not<")).toBe(1);
  });

  it("keeps a single leaf, a negated leaf and everyone on one line", () => {
    for (const conditions of ["*", "netherlands", { not: ["blocked"] }]) {
      const html = render(<ConditionTree conditions={conditions as any} />);
      expect(html).not.toContain("<li");
      expect(html).not.toContain("border-l ");
    }
  });

  it("shows what valueFrom reads as a second linked chip, and in words", () => {
    const describe = (conditions: unknown) => describeConditions(parseConditions(conditions)!);
    const conditions = [
      {
        attribute: "shippingCountry",
        operator: "notEquals",
        valueFrom: { attribute: "billing.country" },
      },
      {
        attribute: "seatsUsed",
        operator: "lessThan",
        valueFrom: { variable: "plans", path: ["pro", "seats"] },
      },
      {
        attribute: "cartTotal",
        operator: "greaterThanOrEquals",
        valueFrom: { feature: "freeShipping", variable: "threshold" },
      },
      { variable: "maxSeats", operator: "greaterThan", valueFrom: { attribute: "seatsUsed" } },
    ];
    const html = render(<ConditionTree conditions={conditions as any} />);
    for (const [type, key, suffix] of [
      ["attribute", "billing", ""],
      ["variable", "plans", ""],
      ["feature", "freeShipping", "/variables#threshold"],
      ["attribute", "seatsUsed", ""],
    ] as const)
      expect(html).toContain(`href="${getEntityRoute(type, key)}${suffix}"`);
    expect(describe(conditions[0])).toBe("shippingCountry notEquals attribute billing.country");
    expect(describe(conditions[1])).toBe("seatsUsed lessThan variable plans.pro.seats");
    expect(describe(conditions[2])).toBe(
      "cartTotal greaterThanOrEquals variable freeShipping › threshold",
    );
    expect(describe(conditions[3])).toBe("maxSeats greaterThan attribute seatsUsed");
  });

  it("describes a check from the side of the entity it lists", () => {
    const threshold = {
      attribute: "cartTotal",
      operator: "greaterThanOrEquals",
      valueFrom: { variable: "freeShippingThreshold" },
    };
    // Beside freeShippingThreshold, its own side goes first, with the operator swapped.
    expect(describeConditionCheck(threshold, "other")).toBe("lessThanOrEquals attribute cartTotal");
    const seats = {
      variable: "maxSeats",
      operator: "greaterThan",
      valueFrom: { variable: "minSeats" },
    };
    expect(describeConditionCheck(seats)).toBe("greaterThan variable minSeats");
    expect(describeConditionCheck(seats, "other")).toBe("lessThan variable maxSeats");
    // An operator with no swapped form keeps its order.
    expect(
      describeConditionCheck(
        { attribute: "email", operator: "endsWith", valueFrom: { variable: "domain" } },
        "other",
      ),
    ).toBe("attribute email endsWith this");
  });

  it("credits each of a feature's variables to the readers that read them", () => {
    const owner = (key: string, condition: Record<string, unknown>, side?: "other") => ({
      type: "segment" as const,
      key,
      locations: [],
      checks: [{ location: "conditions", condition, ...(side ? { side } : {}) }],
    });
    const { variables } = getFeatureReaders({
      type: "feature",
      key: "freeShipping",
      entity: {},
      usedBy: [
        owner(
          "bigCarts",
          {
            attribute: "cartTotal",
            operator: "greaterThanOrEquals",
            valueFrom: { feature: "freeShipping", variable: "threshold" },
          },
          "other",
        ),
        owner("seats", {
          variable: "maxSeats",
          operator: "greaterThan",
          valueFrom: { feature: "freeShipping", variable: "seats" },
        }),
      ],
    } as never);
    expect([...variables.keys()].sort()).toEqual(["seats", "threshold"]);
  });

  it("says what a feature leaf requires", () => {
    const describe = (conditions: unknown) => describeConditions(parseConditions(conditions)!);
    expect(describe({ feature: "chat" })).toBe("chat is enabled");
    expect(describe({ feature: "chat", enabled: false })).toBe("chat is disabled");
    expect(describe({ feature: "pricing", variation: "control" })).toBe(
      'pricing has variation "control"',
    );
    expect(render(<ConditionTree conditions={{ feature: "chat" } as any} />)).toContain(
      ">is enabled<",
    );
  });

  it("shows a variable path outside the linked key, since keys may contain dots", () => {
    const html = render(
      <ConditionTree
        conditions={
          {
            feature: "source",
            variable: "config.policy",
            path: ["retries"],
            operator: "greaterThanOrEquals",
            value: 3,
          } as any
        }
      />,
    );
    const link = html.slice(html.indexOf("<a"), html.indexOf("</a>"));
    expect(link).toContain("source › config.policy");
    expect(link).not.toContain("retries");
    expect(html).toContain(">.retries</code>");
  });
});

describe("array list condition presentation", () => {
  it.each([
    ["includesAny", "includes any of"],
    ["notIncludesAny", "includes none of"],
  ])("renders %s consistently in conditions, requirements and checks", (operator, label) => {
    const value = ["write", "admin"];
    const condition = { attribute: "account.permissions", operator, value };
    const requirement = { variable: "checkoutSettings", path: "paymentMethods", operator, value };
    const html = render(<ConditionTree conditions={condition as any} setKey="web" />);
    expect(html).toContain(label);
    expect(html).toContain("account.permissions");
    expect(html).toContain("write");
    expect(html).toContain("admin");
    expect(html).not.toContain(`>${operator}<`);
    expect(render(<ConditionTree conditions={requirement as any} />)).toContain(label);
    expect(describeConditions(parseConditions(requirement)!)).toContain(label);
    expect(describeCheck(requirement as any)).toContain(label);
    expect(render(<CheckSentence check={requirement as any} />)).toContain(label);

    const comparison = {
      variable: "checkoutSettings",
      path: "paymentMethods",
      operator,
      compareTo: { variable: "checkoutPolicy", path: "blockedPaymentMethods" },
    };
    expect(describeCheck(comparison as any)).toContain(label);
    expect(render(<CheckSentence check={comparison as any} />)).toContain(label);
  });

  it("keeps empty candidate lists visible", () => {
    expect(
      render(
        <ConditionTree
          conditions={{ attribute: "permissions", operator: "includesAny", value: [] } as any}
        />,
      ),
    ).toContain("[]");
    expect(formatComparison({ operator: "notIncludesAny", value: [], hasValue: true })).toBe(
      "includes none of []",
    );
  });

  it("preserves primitive types in comparison summaries", () => {
    expect(
      formatComparison({
        operator: "includesAny",
        value: ["1", 1, true, null],
        hasValue: true,
      }),
    ).toBe('includes any of ["1", 1, true, null]');
  });

  it.each(["includes", "notIncludes", "equals", "notEmpty", "unknown"])(
    "retains the existing %s label",
    (operator) => {
      expect(formatComparisonOperator(operator)).toBe(operator);
      expect(
        render(
          <ConditionTree
            conditions={{ attribute: "permissions", operator, value: "read" } as any}
          />,
        ),
      ).toContain(operator);
    },
  );
});

describe("conditions as expressions", () => {
  function renderIn(projectConfig: CatalogManifest["projectConfig"], conditions: unknown) {
    const manifest = {
      schemaVersion: "1",
      generatedAt: "",
      sets: false,
      setKeys: [],
      projectConfig,
    } as unknown as CatalogManifest;
    return render(
      <CatalogProvider manifest={manifest}>
        <ConditionTree conditions={conditions as never} />
      </CatalogProvider>,
    );
  }
  const conditions = [
    "netherlands",
    { attribute: "plan", operator: "in", value: ["paid", "enterprise"] },
  ];

  it("offers the expression view only in a project that writes expressions", () => {
    expect(renderIn({ tags: [] }, conditions)).not.toContain('aria-label="Show conditions as"');
    const html = renderIn({ tags: [], conditionExpressions: true }, conditions);
    expect(html).toContain('aria-label="Show conditions as"');
    // the outline shows until the reader chooses
    expect(html).toMatch(/aria-pressed="true" data-tip="Show as a tree"/);
  });

  it("reads a tree with more groups than it needs as an expression without them", () => {
    const pays = { attribute: "plan", operator: "equals", value: "paid" };
    const expected = "netherlands\nand plan == 'paid'";
    expect(toExpression({ and: ["netherlands", pays] }, ".")).toBe(expected);
    expect(toExpression([{ or: ["netherlands"] }, { and: [pays] }], ".")).toBe(expected);
    expect(toExpression([{ and: ["netherlands", pays] }], ".")).toBe(expected);
    // Those that say something stay
    expect(toExpression({ or: [{ and: ["netherlands", pays] }, "beta"] }, ".")).toBe(
      "(\n  netherlands\n  and plan == 'paid'\n)\nor beta",
    );
  });

  it("writes conditions as fmt writes their expression", () => {
    expect(toExpression(conditions, ".")).toBe("netherlands\nand plan in ['paid', 'enterprise']");
    expect(toExpression("*")).toBe("'*'");
    expect(toExpression("countries.netherlands", ".")).toBe("countries.netherlands");
    expect(toExpression(["countries.netherlands"], ".")).toBe("countries.netherlands");
    expect(toExpression({ and: ["netherlands"] })).toBe("netherlands");
    expect(toExpression(["*"])).toBe("'*'");
    expect(toExpression({ not: ["netherlands"] })).toBe("not netherlands");
    // a disabled feature's variation has no expression form, so it stays an outline
    expect(
      toExpression({ feature: "pricing", enabled: false, variation: "control" }),
    ).toBeUndefined();
  });
});

describe("expression colours", () => {
  const typed = (source: string) =>
    colourExpression(source).map((line) =>
      line.filter((token) => token.text.trim()).map((token) => `${token.type}:${token.text}`),
    );

  it("colours each part of an expression by meaning, as the website does", () => {
    expect(
      typed("netherlands\nand (\n  plan in ['paid']\n  or feature('liveChat') == false\n)"),
    ).toEqual([
      ["segment:netherlands"],
      ["logic:and", "logic:("],
      ["name:plan", "operator:in", "punctuation:[", "string:'paid'", "punctuation:]"],
      [
        "logic:or",
        "call:feature",
        "punctuation:(",
        "string:'liveChat'",
        "punctuation:)",
        "operator:==",
        "constant:false",
      ],
      ["logic:)"],
    ]);
    // each line inside a group starts with an indent guide
    expect(colourExpression("a\nand (\n  b\n)")[2][0]).toEqual({ type: "guide", text: "  " });
    expect(typed("email matches /^admin/i and seats >= 50")[0]).toEqual([
      "name:email",
      "operator:matches",
      "regex:/^admin/",
      "constant:i",
      "logic:and",
      "name:seats",
      "operator:>=",
      "constant:50",
    ]);
  });
});

describe("expression links", () => {
  const references = (source: string) =>
    colourExpression(source).flatMap((line) =>
      expressionParts(line)
        .filter((part) => part.reference)
        .map((part) => [part.tokens.map((token) => token.text).join(""), part.reference]),
    );

  it("names what each part refers to, as the tree view links its leaves", () => {
    expect(
      references(
        "countries.netherlands\nand account.seats >= 50\nand feature('buyButton').label == 'Buy now'\nand feature('pricing').variation == 'control'\nand variable('checkoutSettings').currency == 'EUR'\nand feature('buyButton')['label.v2'] == 'Buy'",
      ),
    ).toEqual([
      ["countries.netherlands", { type: "segment", key: "countries.netherlands" }],
      ["account.seats", { type: "attribute", key: "account" }],
      ["feature('buyButton')", { type: "feature", key: "buyButton" }],
      ["label", { type: "feature", key: "buyButton", variable: "label" }],
      ["feature('pricing')", { type: "feature", key: "pricing" }],
      ["variable('checkoutSettings')", { type: "variable", key: "checkoutSettings" }],
      ["feature('buyButton')", { type: "feature", key: "buyButton" }],
      ["'label.v2'", { type: "feature", key: "buyButton", variable: "label.v2" }],
    ]);
  });

  it("links each reference in its Set, keeping the text as written", () => {
    const html = render(
      <ExpressionText
        source={"netherlands\nand feature('buyButton').label == 'Buy'"}
        setKey="web"
      />,
    );
    expect(html).toContain('href="/sets/web/segments/netherlands"');
    expect(html).toContain('href="/sets/web/features/buyButton"');
    expect(html).toContain('href="/sets/web/features/buyButton/variables#label"');
    expect(html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'")).toBe(
      "netherlands\nand feature('buyButton').label == 'Buy'".replace("\n", ""),
    );
  });
});
