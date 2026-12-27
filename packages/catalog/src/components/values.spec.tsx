import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

import type { EntityDetail } from "../types";
import { ValuesOverview } from "../pages/entityDetail/values";
import { isColor } from "./colorSwatch";
import { CompactValue } from "./compactValue";
import { fitsCell } from "./valuePieces";
import { getKeySuggestions } from "../pages/EntityDetailPage";
import { JsonText } from "./json";
import { getLead, getPlainLine, isPlainText } from "./ui";

jest.mock("react-markdown", () => () => null);

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const render = (element: React.ReactElement) =>
  renderToStaticMarkup(<MemoryRouter>{element}</MemoryRouter>);

describe("a value on one line", () => {
  it("quotes text only where it would read as something else", () => {
    const show = (value: unknown) => text(render(<CompactValue value={value} />));
    expect(show("Pay securely")).toBe("Pay securely");
    expect(show("true")).toBe("&quot;true&quot;");
    expect(show(true)).toBe("true");
    expect(show("a, b")).toBe("a, b");
    expect(show(["a, b", "c"])).toBe("[ &quot;a, b&quot; , c ]");
    expect(show({ amount: 50, currency: "USD" })).toBe("amount 50 , currency USD");
    expect(show(["nl", "de"])).toBe("[ nl , de ]");
    expect(show({})).toBe("empty");
    expect(show(null)).toBe("null");
    expect(fitsCell({ amount: 50 })).toBe(true);
    expect(fitsCell("x".repeat(60))).toBe(false);
    expect(show("x".repeat(60))).toMatch(/…$/);
  });

  it("shows a swatch only for what is certainly a colour", () => {
    for (const value of ["#fff", "#2563eb", "#2563EBCC", "rgb(1, 2, 3)", "hsl(210 40% 50%)"])
      expect(isColor(value)).toBe(true);
    for (const value of ["#12345", "#ghi", "red", "url(x)", "rgb(1;x)", 255, undefined])
      expect(isColor(value)).toBe(false);
  });
});

describe("JSON in shades of the text", () => {
  it("keeps every character, and lets keys and structure recede", () => {
    const value = { 'a "key"': ["x, {y}", 1.5, true, null], empty: {}, none: [] };
    const html = render(<JsonText value={value} />);
    const plain = html.replace(/<[^>]+>/g, "").replace(/&quot;/g, '"');
    expect(plain).toBe(JSON.stringify(value, null, 2));
    expect(html).toContain('<span class="text-muted">&quot;empty&quot;</span>');
    // What looks like structure inside a text is part of the value
    expect(html).toMatch(/<\/span>&quot;x, \{y\}&quot;<span/);
  });

  it("stays plain when it is very long", () => {
    expect(render(<JsonText value={Array(9000).fill(1)} />)).not.toContain("<span");
  });
});

describe("keys a wrong address may have meant", () => {
  const keys = ["accounts.expressPricing", "checkout.bulkGifts", "checkout.express", "banner"];

  it("offers those most alike first, wherever they moved to", () => {
    expect(getKeySuggestions(keys, "checkout.expressPricing")).toEqual([
      "checkout.express",
      "accounts.expressPricing",
    ]);
    expect(getKeySuggestions(keys, "bannr")).toEqual(["banner"]);
    expect(getKeySuggestions(keys, "nothingAlike")).toEqual([]);
  });
});

describe("a description where there is one line for it", () => {
  it("leads the page only when it is short and plain", () => {
    expect(getLead(" The new checkout ")).toBe("The new checkout");
    for (const value of ["one\ntwo", "with `code`", "see https://example.com", "x".repeat(201), ""])
      expect(getLead(value)).toBeUndefined();
  });

  it("needs no Markdown renderer when it is one line of plain writing", () => {
    for (const plain of ["The redesigned checkout", "Prices, 10% off (EU only)!", "#1 in the list"])
      expect(isPlainText(plain)).toBe(true);
    for (const markdown of [
      "Two\nlines",
      "Uses `price`",
      "**Bold**",
      "[A link](https://example.com)",
      "<b>HTML</b>",
      "Terms &amp; conditions",
      "# Heading",
      "- An item",
      "1. A step",
      "> A quote",
      "  indented",
    ])
      expect(isPlainText(markdown)).toBe(false);
  });

  it("loses its Markdown in a row", () => {
    expect(getPlainLine("Read by `forms`, see [the docs](https://example.com)\n\nMore")).toBe(
      "Read by forms, see the docs",
    );
    expect(getPlainLine("## **Bold** plan")).toBe("Bold plan");
    expect(getPlainLine("snake_case_key stays")).toBe("snake_case_key stays");
    expect(getPlainLine("  ")).toBeUndefined();
  });
});

describe("who gets which value of a variable", () => {
  const detail = (entity: Record<string, unknown>) =>
    ({ type: "variable", key: "limit", entity }) as unknown as EntityDetail;

  it("lists each environment's overrides in order, and the default for whoever is left", () => {
    const html = render(
      <ValuesOverview
        detail={detail({
          defaultValue: 10,
          overrides: {
            production: [
              {
                key: "nl",
                conditions: [{ attribute: "country", operator: "equals", value: "nl" }],
                value: 20,
              },
              { key: "beta", conditions: [{ segment: "beta" }], mutate: { "limits.max": 5 } },
            ],
            staging: [{ key: "all", conditions: "*", value: 99 }],
          },
        })}
      />,
    );
    const words = text(html);
    expect(words.indexOf("staging")).toBeLessThan(words.indexOf("production"));
    expect(words).toContain("limits.max 5");
    // Everyone in staging gets the override, so only production has anyone left for the default
    expect(words.match(/Default/g)).toHaveLength(1);
    expect(words).toContain("Default Everyone else 10");
    expect(html).toContain('href="/overrides/production"');
  });

  it("is left out when nothing changes the default", () => {
    expect(render(<ValuesOverview detail={detail({ defaultValue: 1 })} />)).toBe("");
    expect(render(<ValuesOverview detail={detail({ defaultValue: 1, overrides: [] })} />)).toBe("");
  });
});
