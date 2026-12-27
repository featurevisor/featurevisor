import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";

jest.mock("react-markdown", () => () => null);

import { CatalogProvider } from "../context/CatalogContext";
import type { CatalogManifest } from "../types";
import {
  FeatureRulesTab,
  FeatureVariationsTab,
  VariableOverridesTab,
} from "../pages/EntityDetailPage";
import { EnvironmentComparison } from "../pages/entityDetail/comparison";
import { getMutationEntries } from "./mutationPath";
import { ChangesOf, MutationView } from "./mutations";

const mutations = [
  { "methods:append": "first payment method with a deliberately long value" },
  { "methods:append": "second payment method with a deliberately long value" },
  { methods: ["final"] },
];

/** Paths may go on to another line after one of their parts */
const join = (html: string) => html.replace(/<wbr\/>/g, "");

function expectOrderedMutations(html: string, count = 1) {
  const lists =
    join(html).match(/<ol aria-label="Mutations in application order"[\s\S]*?<\/ol>/g) || [];
  expect(lists).toHaveLength(count);
  for (const list of lists) {
    expect(list.match(/methods:append/g)).toHaveLength(2);
    expect(list.indexOf("first payment")).toBeLessThan(list.indexOf("second payment"));
    expect(list.indexOf("second payment")).toBeLessThan(list.indexOf("final"));
    expect(list).toContain("1.</span>");
    expect(list).toContain("2.</span>");
    expect(list).toContain("3.</span>");
  }
}

function renderTab(type: string, entity: unknown, tab: React.ReactNode, route: string) {
  const manifest: CatalogManifest = {
    schemaVersion: "1",
    generatedAt: "",
    sets: false,
    setKeys: [],
    projectConfig: { tags: [] },
    paths: { projectHistory: "data/project/history" },
    counts: {},
  };
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={[route]}>
      <CatalogProvider manifest={manifest}>
        <Routes>
          <Route element={<Outlet context={{ detail: { type, key: "checkout", entity } }} />}>
            <Route path="*" element={tab} />
          </Route>
        </Routes>
      </CatalogProvider>
    </MemoryRouter>,
  );
}

describe("ordered Catalog mutations", () => {
  it.each([90, true, "", "short", null])(
    "separates the path from its mutation value (%j)",
    (value) => {
      const html = renderToStaticMarkup(<MutationView value={{ "policy.limit": value }} />);
      expect(join(html)).toMatch(
        />policy\.limit<\/span><\/code>[\s\S]*<div data-mutation-value=""/,
      );
      expect(html).toContain('<span class="sr-only">becomes</span>');
      // A single one has no order to tell
      expect(html).not.toContain("1.</span>");
    },
  );

  it("renders equivalent maps and lists identically without changing map key order", () => {
    const map = { currency: "GBP", "methods:append": "ideal" };
    expect(renderToStaticMarkup(<MutationView value={map} />)).toBe(
      renderToStaticMarkup(
        <MutationView value={[{ currency: "GBP" }, { "methods:append": "ideal" }]} />,
      ),
    );
    expect(getMutationEntries({ z: true, "0": false, a: null })).toEqual([
      ["0", false],
      ["z", true],
      ["a", null],
    ]);
    expect(getMutationEntries([{ z: true }, { "0": false }])).toEqual([
      ["z", true],
      ["0", false],
    ]);
    expect(getMutationEntries([])).toEqual([]);
    expect(getMutationEntries({})).toEqual([]);
  });

  it("tells changes by a sign, and items by what they go by", () => {
    const told = renderToStaticMarkup(
      <MutationView
        value={{
          "methods[key=card].fee": 2,
          "methods:append": "ideal",
          "methods:removeValue": "cheque",
          "methods[key=cash]:remove": true,
        }}
      />,
    )
      .replace(/<svg[\s\S]*?<\/svg>/g, "")
      .split("</li>")
      .map((line) => line.replace(/<\/(span|code|div)>/g, " ").replace(/<[^>]+>/g, ""))
      .map((line) => line.replace(/\s+/g, " ").trim());
    expect(told.slice(0, 4)).toEqual([
      "1. methods.card.fee becomes 2",
      "2. methods with ideal",
      "3. methods without cheque",
      "4. methods.cash removed",
    ]);
  });

  it("steps back where a change comes to what there is without it", () => {
    const html = renderToStaticMarkup(
      <MutationView
        value={{ limit: 2, title: "Pay" }}
        base={{ value: { limit: 2, title: "Buy" }, when: "by default" }}
      />,
    );
    expect(html).toMatch(/data-tip="The same by default"[^>]*text-muted/);
    expect(html).toMatch(/data-tip="By default: Buy"[^>]*text-text/);
  });

  it("says of a change that finds nothing that it does nothing", () => {
    const mutate = { "[key=card].fee": 1, "[key=invoice].fee": 2 };
    const defaultValue = [{ key: "card", fee: 0 }];
    const variable = { defaultValue, overrides: { production: [{ mutate }] } };
    const feature = {
      variablesSchema: { methods: { defaultValue } },
      rules: { production: [{ variableOverrides: { methods: [{ mutate }] } }] },
    };
    for (const html of [
      renderToStaticMarkup(
        <ChangesOf definition={variable}>
          <MutationView value={mutate} />
        </ChangesOf>,
      ),
      renderToStaticMarkup(
        <ChangesOf definition={feature}>
          <MutationView value={mutate} variable="methods" />
        </ChangesOf>,
      ),
    ]) {
      expect(html.match(/this changes nothing/g)).toHaveLength(1);
      expect(html).toContain("No item has the key invoice, so this changes nothing");
    }
  });

  it("keeps repeated paths in global and nested continuing overrides", () => {
    expectOrderedMutations(
      renderTab(
        "variable",
        {
          defaultValue: { methods: [] },
          overrides: [
            {
              conditions: "*",
              key: "global",
              continue: true,
              mutate: mutations,
              overrides: [{ conditions: "*", key: "nested", mutate: mutations }],
            },
          ],
        },
        <VariableOverridesTab />,
        "/variables/checkout/overrides",
      ),
      2,
    );
  });

  it.each(["rule", "variation"])("keeps repeated paths in a feature %s override", (scope) => {
    const owner = {
      key: "everyone",
      value: "treatment",
      conditions: "*",
      percentage: 100,
      variableOverrides: { config: [{ conditions: "*", mutate: mutations }] },
    };
    expectOrderedMutations(
      renderTab(
        "feature",
        {
          variablesSchema: { config: { type: "object", defaultValue: {} } },
          rules: [owner],
          variations: [owner],
        },
        scope === "rule" ? <FeatureRulesTab /> : <FeatureVariationsTab />,
        `/features/checkout/${scope === "rule" ? "rules" : "variations"}`,
      ),
    );
  });

  it("shows every mutation in an environment selected override", () => {
    expectOrderedMutations(
      renderTab(
        "variable",
        { overrides: { staging: [{ conditions: "*", mutate: mutations }], production: [] } },
        <VariableOverridesTab />,
        "/variables/checkout/overrides",
      ),
    );
  });

  it.each(["overrides", "rules"] as const)(
    "preserves map mutation order in environment %s",
    (kind) => {
      const mutate = { "methods:append": "ideal", currency: "GBP" };
      const row =
        kind === "overrides"
          ? { key: "everyone", conditions: "*", mutate }
          : {
              key: "everyone",
              conditions: "*",
              variableOverrides: { config: [{ conditions: "*", mutate }] },
            };
      // A variable that is the same in both is only named
      const other =
        kind === "overrides"
          ? { ...row, enabled: false }
          : { ...row, variableOverrides: { config: [{ conditions: "*", mutate }, { value: 1 }] } };
      const html = renderToStaticMarkup(
        <EnvironmentComparison
          compared={["staging", "production"]}
          kind={kind}
          rowsByEnvironment={{ staging: [row], production: [other] }}
        />,
      );
      expect(html).toContain(`1 of 1 ${kind} differ.`);
      // Both sides have the same mutations, so only what differs is marked
      expect(html.match(/bg-accent\/10/g)).toHaveLength(2);
      const lists =
        join(html).match(/<ol aria-label="Mutations in application order"[\s\S]*?<\/ol>/g) || [];
      expect(lists).toHaveLength(2);
      for (const list of lists) {
        expect(list.indexOf("methods:append")).toBeLessThan(list.indexOf("currency"));
        expect(list).toContain("ideal");
        expect(list).toContain("GBP");
      }
    },
  );

  it.each(["overrides", "rules"] as const)(
    "compares full ordered mutations in environment %s",
    (kind) => {
      const row = (value: unknown) =>
        kind === "overrides"
          ? { conditions: "*", key: "everyone", mutate: value }
          : {
              key: "everyone",
              conditions: "*",
              variableOverrides: { config: [{ conditions: "*", mutate: value }] },
            };
      const html = renderToStaticMarkup(
        <EnvironmentComparison
          compared={["staging", "production"]}
          kind={kind}
          rowsByEnvironment={{
            staging: [row(mutations)],
            production: [row([...mutations].reverse())],
          }}
        />,
      );
      expect(html).toContain(`1 of 1 ${kind} differ`);
      expect(html.match(/bg-accent\/10/g)).toHaveLength(2);
      const [staging, production] = join(html)
        .split("<td ")
        .filter((cell) => cell.includes("Mutations in application order"));
      expectOrderedMutations(staging);
      expect(production.indexOf("final")).toBeLessThan(production.indexOf("second payment"));
      expect(production.indexOf("second payment")).toBeLessThan(
        production.indexOf("first payment"),
      );
      expect(production.match(/methods:append/g)).toHaveLength(2);
    },
  );
});
