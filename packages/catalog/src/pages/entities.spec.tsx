import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";

jest.mock("react-markdown", () => () => null);

import { CatalogProvider } from "../context/CatalogContext";
import { AppShell } from "../components/shell";
import { ConditionTree } from "../components/trees";
import { AttributeConditionValues } from "../components/insights";
import { EditLink } from "../components/editLink";
import { EditorialProvider, type Editorial } from "../editable";
import { describeConditions, parseEntityConditions } from "../components/conditionExpression";
import {
  EntityDetailPage,
  FeatureForceTab,
  FeatureRulesTab,
  FeatureVariablesTab,
  FeatureVariationsTab,
  OverviewTab,
  VariableOverridesTab,
  getVariableSetters,
} from "./EntityDetailPage";
import {
  ListPage,
  getFilterChips,
  getListEntities,
  getUnknownQualifiers,
  getUsesSuggestion,
  matchesQuery,
  parseSearchQuery,
} from "./ListPage";
import { EnvironmentComparison } from "./entityDetail/comparison";
import { Usage } from "./entityDetail/UsageTab";
import type { CatalogIndex, CatalogManifest, EntitySummary } from "../types";

const manifest: CatalogManifest = {
  schemaVersion: "1",
  generatedAt: "",
  sets: false,
  setKeys: [],
  projectConfig: { tags: [] },
  paths: { projectHistory: "data/project/history" },
  counts: {},
};

function render(node: React.ReactNode, route = "/") {
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={[route]}>
      <CatalogProvider manifest={manifest}>{node}</CatalogProvider>
    </MemoryRouter>,
  );
}

describe("environments that inherit", () => {
  const inheriting: CatalogManifest = {
    ...manifest,
    projectConfig: {
      tags: [],
      environments: ["dev", "staging", "production"],
      inheritEnvironments: { dev: { from: "staging" } },
    },
  };
  const rule = (key: string, percentage = 50) => ({ key, conditions: "*", percentage });
  const renderTab = (
    tab: React.ReactNode,
    route: string,
    type: "feature" | "variable",
    entity: Record<string, unknown>,
    catalog = inheriting,
  ) =>
    renderToStaticMarkup(
      <MemoryRouter initialEntries={[route]}>
        <CatalogProvider manifest={catalog}>
          <Routes>
            <Route element={<Outlet context={{ detail: { type, key: "checkout", entity } }} />}>
              <Route path="/:base/:environmentKey" element={tab} />
              <Route path="*" element={tab} />
            </Route>
          </Routes>
        </CatalogProvider>
      </MemoryRouter>,
    );
  const rules = (
    entity: Record<string, unknown>,
    route = "/rules/dev",
    catalog?: CatalogManifest,
  ) => renderTab(<FeatureRulesTab />, route, "feature", entity, catalog);

  it("shows staging's rules in dev, saying where they come from", () => {
    const html = rules({ rules: { staging: [rule("everyone")], production: [rule("nl")] } });
    expect(html).toContain("Inherited from");
    expect(html).toContain("everyone");
    expect(html).not.toContain(">nl<");
    expect(html).toContain("this feature’s rules");
    expect(html).toMatch(/href="[^"]*\/rules\/dev"/);
    expect(html).toMatch(/href="[^"]*\/rules\/staging"[^>]*>staging<\/a>\. Add/);
  });

  it("says nothing of inheriting in the environment that wrote the list", () => {
    const html = rules({ rules: { staging: [rule("everyone")] } }, "/rules/staging");
    expect(html).toContain("everyone");
    expect(html).not.toContain("Inherited from");
  });

  it("offers no dev pill when there is nothing to inherit, or nothing configured", () => {
    const entity = { rules: { production: [rule("nl")] } };
    expect(rules(entity, "/rules/production")).not.toMatch(/\/rules\/dev"/);

    const plain = { ...manifest, projectConfig: { tags: [], environments: ["dev", "staging"] } };
    const html = rules({ rules: { staging: [rule("everyone")] } }, "/rules/staging", plain);
    expect(html).not.toMatch(/\/rules\/dev"/);
    expect(html).not.toContain("Inherited from");
  });

  it("says an empty list inherits nothing", () => {
    const html = rules({ rules: { dev: [], staging: [rule("everyone")] } });
    expect(html).toContain("An empty list for");
    expect(html).toContain("The feature is disabled for everyone in dev.");
    expect(html).not.toContain("Inherited from");
    expect(html).not.toContain(">everyone<");
  });

  it("reads inherited force entries and exposure for the rules below them", () => {
    const html = rules({
      rules: { dev: [rule("own")], staging: [rule("everyone")] },
      force: { staging: [{ conditions: "*", enabled: true }] },
      expose: { staging: false },
    });
    expect(html).toContain("own");
    expect(html).toContain("Not exposed");
    expect(html).not.toContain("Inherited from");
  });

  it("shows inherited force entries on their tab", () => {
    const html = renderTab(<FeatureForceTab />, "/force/dev", "feature", {
      rules: { staging: [] },
      force: { staging: [{ conditions: "*", enabled: true }] },
    });
    expect(html).toContain("this feature’s force entries");
  });

  it("shows inherited overrides with the preview worked out where they are written", () => {
    const html = renderTab(<VariableOverridesTab />, "/overrides/dev", "variable", {
      type: "string",
      defaultValue: "a",
      overrides: { staging: [{ key: "everyone", conditions: "*", value: "b" }] },
    });
    expect(html).toContain("Inherited from");
    expect(html).toContain("everyone");
    expect(html).toContain("this variable’s overrides");
  });

  it("gives an inheriting environment a row on the Overview", () => {
    const html = renderTab(<OverviewTab />, "/", "feature", {
      description: "Checkout",
      rules: { staging: [rule("everyone")], production: [rule("nl", 100)] },
    });
    expect(html).toContain("Rules from staging");
    const order = ["dev", "staging", "production"].map((name) => html.indexOf(`/rules/${name}"`));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order[0]).toBeGreaterThan(-1);
  });

  it("says which compared environment inherits", () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <EnvironmentComparison
          compared={["dev", "staging"]}
          rowsByEnvironment={{ dev: [rule("everyone")], staging: [rule("everyone")] }}
          kind="rules"
          authored={{ staging: [rule("everyone")] }}
          inherit={inheriting.projectConfig.inheritEnvironments}
        />
      </MemoryRouter>,
    );
    expect(html).toContain("Both environments are identical.");
    expect(html).toContain("dev inherits these from staging.");
    expect(html).not.toContain("Not in dev");
  });

  it("finds who has not adopted an environment", () => {
    const feature = { inheritedEnvironments: ["dev"] } as EntitySummary;
    expect(matchesQuery(feature, "inherited:dev")).toBe(true);
    expect(matchesQuery(feature, "inherited:staging")).toBe(false);
    expect(getUnknownQualifiers("inherited:dev")).toEqual([]);

    const index = {
      entities: { feature: [{ key: "checkout", ...feature }], variable: [] },
    } as unknown as CatalogIndex;
    expect(getFilterChips(index, "features")).toContainEqual({
      label: "Inherited in dev",
      token: "inherited:dev",
      group: "Environment",
    });
  });
});

describe("Catalog entity surfaces", () => {
  it("retains the entity route and query in rule permalinks", () => {
    const detail = {
      type: "feature",
      key: "checkout/cart",
      environments: [],
      entity: { rules: [{ key: "everyone", conditions: "*", enabled: true, percentage: 100 }] },
    };
    const html = render(
      <Routes>
        <Route element={<Outlet context={{ detail }} />}>
          <Route path="*" element={<FeatureRulesTab />} />
        </Route>
      </Routes>,
      "/features/checkout%252Fcart/rules?view=detail",
    );
    expect(html).toContain('href="/features/checkout%252Fcart/rules?view=detail#rules-everyone"');
    expect(html).not.toContain('href="#rules-everyone"');
  });

  it.each(["", "/sets/production"])("omits Groups from navigation at %s", (base) => {
    const html = render(<AppShell>Content</AppShell>, `${base}/features`);
    for (const section of [
      "features",
      "variables",
      "attributes",
      "segments",
      "targets",
      "schemas",
      "tests",
    ]) {
      expect(html).toContain(`href="${base}/${section}"`);
    }
    expect(html).not.toContain("/groups");
    expect(html).not.toContain(">Groups<");
  });

  it("fills the sidebar from the manifest while the index is on its way", () => {
    const shell = (deadlineTypes?: Record<string, object>) =>
      renderToStaticMarkup(
        <MemoryRouter initialEntries={["/features"]}>
          <CatalogProvider
            manifest={
              {
                ...manifest,
                projectConfig: { tags: [], deadlineTypes },
                counts: { root: { feature: 53, schema: 0 } },
              } as unknown as CatalogManifest
            }
          >
            <AppShell>Content</AppShell>
          </CatalogProvider>
        </MemoryRouter>,
      );
    expect(shell()).toContain(">53<");
    expect(shell()).not.toContain(">Deadlines<");
    expect(shell({ review: {} })).toContain(">Deadlines<");
  });

  it("switches sets from the top bar, and only in a project that has them", () => {
    const shell = (manifest: CatalogManifest, route: string) =>
      renderToStaticMarkup(
        <MemoryRouter initialEntries={[route]}>
          <CatalogProvider manifest={manifest}>
            <AppShell>Content</AppShell>
          </CatalogProvider>
        </MemoryRouter>,
      );
    const sets = {
      ...manifest,
      sets: true,
      setKeys: ["admin", "storefront"],
      counts: {},
    } as CatalogManifest;
    const header = (html: string) => html.slice(html.indexOf("<header"), html.indexOf("</header>"));
    const html = shell(sets, "/sets/storefront/features");
    expect(header(html)).toContain('aria-label="Switch catalog set: storefront"');
    expect(html.match(/Switch catalog set/g)).toHaveLength(1);
    expect(header(shell(sets, "/"))).toContain('aria-label="Switch catalog set: All sets"');
    const plain = { ...manifest, sets: false, setKeys: [] } as CatalogManifest;
    expect(shell(plain, "/features")).not.toContain("Switch catalog set");
  });

  it("links Query from the sidebar, marked Beta, in every Catalog", () => {
    const shell = renderToStaticMarkup(
      <MemoryRouter initialEntries={["/features"]}>
        <CatalogProvider manifest={manifest}>
          <AppShell>Content</AppShell>
        </CatalogProvider>
      </MemoryRouter>,
    );
    expect(shell).toContain('href="/query"');
    expect(shell).toContain(">Beta<");
  });

  it("names a watch mode refresh to the second and a static export to the minute", () => {
    // The visible text only, since the tooltip always carries the full timestamp.
    const footer = (props: { live?: boolean; dev?: boolean }) =>
      /<time[^>]*>(.*?)<\/time>/.exec(
        renderToStaticMarkup(
          <MemoryRouter>
            <CatalogProvider
              manifest={{
                ...manifest,
                generatedAt: "2026-10-09T21:59:37.069Z",
                dev: props.dev ? { editors: [] } : undefined,
              }}
              live={props.live}
            >
              <AppShell>Content</AppShell>
            </CatalogProvider>
          </MemoryRouter>,
        ),
      )?.[1];
    const seconds = new Intl.DateTimeFormat(undefined, { timeStyle: "medium" }).format(
      new Date("2026-10-09T21:59:37.069Z"),
    );
    expect(footer({})).toContain("Generated ");
    expect(footer({})).not.toContain(seconds);
    // The Vite dev server passes live, and the CLI's watch mode exports a dev manifest.
    for (const props of [{ live: true }, { dev: true }]) {
      expect(footer(props)).toContain("Refreshed ");
      expect(footer(props)).toContain(seconds);
    }
  });

  it("says in the sidebar what watch mode is doing, and only then", () => {
    const footer = (dev: Partial<NonNullable<CatalogManifest["dev"]>>, stopped = false) =>
      /<footer.*?<p [^>]*>(.*?)<\/p>/
        .exec(
          renderToStaticMarkup(
            <MemoryRouter>
              <CatalogProvider
                manifest={{ ...manifest, dev: { editors: [], ...dev } }}
                stopped={stopped}
              >
                <AppShell>Content</AppShell>
              </CatalogProvider>
            </MemoryRouter>,
          ),
        )?.[1]
        .replace(/<[^>]*>/g, "");
    expect(footer({ pending: ["definitions", "history", "targets", "datafiles"] })).toBe(
      "Reading definitions…",
    );
    expect(footer({ pending: ["history", "targets", "datafiles"] })).toBe("Reading Git history…");
    expect(footer({ pending: ["datafiles"] })).toBe("Building datafiles…");
    expect(footer({ updating: true })).toBe("Refreshing…");
    expect(footer({ error: "Not YAML", updating: true })).toBe("Could not read the project");
    expect(footer({}, true)).toBe("Watch mode has stopped");
    expect(footer({})).toContain("Refreshed");
  });

  it("puts a failed read in place of a first Catalog, and beside the last one after that", () => {
    const page = (dev: Partial<NonNullable<CatalogManifest["dev"]>>) =>
      renderToStaticMarkup(
        <MemoryRouter>
          <CatalogProvider manifest={{ ...manifest, dev: { editors: [], ...dev } }}>
            <AppShell>Page content</AppShell>
          </CatalogProvider>
        </MemoryRouter>,
      );
    const error = "features/checkout.yml:3:1: Not YAML";
    const first = page({ error, pending: ["definitions"] });
    expect(first).toContain(error);
    expect(first).not.toContain("Page content");
    const later = page({ error });
    expect(later).toContain(error);
    expect(later).toContain("Page content");
    expect(page({})).not.toContain('role="alert"');
  });

  it.each(["", "/sets/production"])("rejects Groups list and detail routes at %s", (base) => {
    const list = render(
      <Routes>
        <Route path={`${base}/:entityPath`} element={<ListPage />} />
      </Routes>,
      `${base}/groups`,
    );
    const detail = render(
      <Routes>
        <Route path={`${base}/:entityPath/:entityKey`} element={<EntityDetailPage />} />
      </Routes>,
      `${base}/groups/experiment`,
    );
    // Redirects render no page, whereas supported routes render their loading state.
    expect(list).toBe("");
    expect(detail).toBe("");
    expect(
      render(
        <Routes>
          <Route path={`${base}/:entityPath`} element={<ListPage />} />
        </Routes>,
        `${base}/features`,
      ),
    ).toContain("Loading features");
    expect(
      render(
        <Routes>
          <Route path={`${base}/:entityPath/:entityKey`} element={<EntityDetailPage />} />
        </Routes>,
        `${base}/features/experiment`,
      ),
    ).toContain("Loading feature");
  });

  it("preserves logical requirements, ordinary rollout and shared variation allocation", () => {
    const detail = {
      type: "feature",
      key: "checkout",
      entity: {
        conditions: {
          and: [
            { not: [{ feature: "priorityFeature" }] },
            { or: [{ feature: "eligible" }, { feature: "allocation", variation: "treatment" }] },
          ],
        },
        rules: [{ key: "rollout", conditions: "*", percentage: 35, enabled: true }],
        variations: [
          { value: "control", weight: 60 },
          { value: "treatment", weight: 40 },
        ],
      },
    };
    const html = render(
      <Routes>
        <Route element={<Outlet context={{ detail, setKey: "production" }} />}>
          <Route index element={<OverviewTab />} />
        </Route>
      </Routes>,
    );
    expect(html).toContain(">Root conditions</h2>");
    // Root conditions come before the description
    expect(html.indexOf(">Root conditions</h2>")).toBeGreaterThan(-1);
    expect(html.indexOf(">Root conditions</h2>")).toBeLessThan(html.indexOf(">Description</h2>"));
    expect(html).toContain(">treatment</code>");
    expect(html).not.toContain("Unsupported requirement");
    for (const operator of ["and", "or", "not"]) expect(html).toContain(`>${operator}<`);
    for (const feature of ["priorityFeature", "eligible", "allocation"]) {
      expect(html).toContain(`href="/sets/production/features/${feature}"`);
    }
    expect(html).toContain("35%");
    expect(html).toContain("control");
    expect(html).toContain("treatment");
    expect(html).toContain("width:60%");
    expect(html).toContain("width:40%");
    expect(html).not.toContain(">Slots<");
  });

  it("preserves nested logical segment and condition groups", () => {
    const html = render(
      <>
        <ConditionTree
          conditions={{ and: ["eligible", { or: ["staff", { not: ["blocked"] }] }] }}
        />
        <ConditionTree
          conditions={{
            and: [
              { attribute: "country", operator: "equals", value: "nl" },
              { or: [{ not: [{ attribute: "banned", operator: "equals", value: true }] }] },
            ],
          }}
        />
      </>,
    );
    for (const operator of ["and", "or", "not"]) {
      expect(html).toContain(`>${operator}<`);
    }
    expect(html).toContain('href="/segments/blocked"');
    expect(html).toContain('href="/attributes/banned"');
  });

  describe("list qualifiers", () => {
    const summary = (fields: Partial<EntitySummary>): EntitySummary => ({
      key: "checkout",
      href: "entities/feature/checkout.json",
      ...fields,
    });

    it("parses quoted qualifier values and free terms", () => {
      expect(parseSearchQuery('tag:"web app" in:production Cart')).toEqual({
        terms: ["cart"],
        qualifiers: [
          { key: "tag", value: "web app" },
          { key: "in", value: "production" },
        ],
      });
    });

    it("filters by environment, drift, tests and status", () => {
      const feature = summary({
        environments: ["staging", "production"],
        environmentsDiffer: true,
      });
      expect(matchesQuery(feature, "in:production")).toBe(true);
      expect(matchesQuery(feature, "in:development")).toBe(false);
      expect(matchesQuery(feature, "with:drift")).toBe(true);
      expect(matchesQuery(summary({ hasTests: false }), "without:tests")).toBe(true);
      // Unknown test coverage is not the same as no tests.
      expect(matchesQuery(summary({}), "without:tests")).toBe(false);
      expect(matchesQuery(summary({ testPassed: false }), "status:failed")).toBe(true);
      expect(matchesQuery(summary({ testPassed: undefined }), "status:failed")).toBe(false);
      expect(matchesQuery(summary({ testPassed: undefined }), "status:passed")).toBe(false);
    });

    it("ignores qualifiers it does not know instead of hiding every entity", () => {
      expect(matchesQuery(summary({}), "enabled:production")).toBe(true);
      expect(matchesQuery(summary({}), "enabled:production other")).toBe(false);
    });

    it("names unknown qualifiers and suggests the uses filter they likely meant", () => {
      const index = {
        set: "",
        counts: {},
        entities: { segment: [summary({ key: "regions.eu", usedByCount: 2 })], feature: [] },
      } as unknown as CatalogIndex;
      expect(getUnknownQualifiers("segment:Regions.EU tag:web segment:other")).toEqual([
        { key: "segment", value: "regions.eu" },
      ]);
      expect(getUsesSuggestion(index, getUnknownQualifiers("segment:regions.eu"))).toEqual({
        key: "regions.eu",
        named: true,
      });
      expect(getUsesSuggestion(index, getUnknownQualifiers("owner:nobody"))).toEqual({
        key: "regions.eu",
        named: false,
      });
    });

    it("filters by what depends on an entity and what it depends on, directly or not", () => {
      // banner -> premium -> eu, and checkout -> eu directly.
      const index = {
        set: "",
        counts: {},
        entities: {
          feature: [
            summary({ key: "banner", references: ["segment:premium"] }),
            summary({ key: "checkout", references: ["segment:eu"] }),
            summary({ key: "standalone" }),
          ],
          segment: [
            summary({ key: "premium", references: ["segment:eu", "attribute:plan"] }),
            summary({ key: "eu", references: ["attribute:country"] }),
          ],
          attribute: [summary({ key: "plan" }), summary({ key: "country" })],
        },
      } as unknown as CatalogIndex;
      const keys = (type: "feature" | "segment" | "attribute", query: string) =>
        getListEntities(index.entities[type], query, "name", { index, type }).map(
          (entity) => entity.key,
        );

      expect(keys("feature", "uses:eu")).toEqual(["banner", "checkout"]);
      expect(keys("feature", "uses:segment:premium")).toEqual(["banner"]);
      expect(keys("feature", "uses:country")).toEqual(["banner", "checkout"]);
      expect(keys("segment", "usedby:banner")).toEqual(["eu", "premium"]);
      expect(keys("attribute", "usedby:Banner")).toEqual(["country", "plan"]);
      expect(keys("feature", "with:dependencies")).toEqual(["banner", "checkout"]);
      expect(keys("feature", "without:dependencies")).toEqual(["standalone"]);
      // Without an index there is no graph, so nothing can match.
      expect(matchesQuery(index.entities.feature[0], "uses:eu")).toBe(false);
    });

    it("filters by dependents and deprecated dependencies", () => {
      expect(matchesQuery(summary({ usedInVariableCount: 1 }), "with:dependents")).toBe(true);
      expect(matchesQuery(summary({}), "with:dependents")).toBe(false);
      expect(matchesQuery(summary({}), "without:dependents")).toBe(true);
      expect(
        matchesQuery(summary({ dependsOnDeprecated: true }), "with:deprecated-dependency"),
      ).toBe(true);
    });

    it("offers status chips only for outcomes the index contains", () => {
      const index = (tests: Array<Partial<EntitySummary>>) =>
        ({
          set: "",
          counts: {},
          entities: {
            test: tests.map((test, position) => summary({ key: `t${position}`, ...test })),
          },
        }) as unknown as CatalogIndex;
      const tokens = (tests: Array<Partial<EntitySummary>>) =>
        getFilterChips(index(tests), "tests").map((chip) => chip.token);

      expect(tokens([{ testKind: "scenario", testPassed: true }])).toEqual([
        "kind:scenario",
        "status:passed",
      ]);
      expect(tokens([{ testPassed: false }, { testPassed: true }])).toEqual([
        "status:failed",
        "status:passed",
      ]);
      // Partial or absent report results earn neither chip.
      expect(tokens([{ testPassed: undefined }])).toEqual([]);
    });
  });

  describe("Requires and Rules", () => {
    const renderRules = (entity: Record<string, unknown>, route = "/features/checkout/rules") =>
      render(
        <Routes>
          <Route
            element={<Outlet context={{ detail: { type: "feature", key: "checkout", entity } }} />}
          >
            <Route path="*" element={<FeatureRulesTab />} />
          </Route>
        </Routes>,
        route,
      );

    it("describes requirements with their logic and both requirement kinds", () => {
      const node = parseEntityConditions({
        conditions: [
          { or: [{ feature: "foo" }, { feature: "bar", variation: "treatment" }] },
          { variable: "limit", operator: "greaterThan", value: 3 },
        ],
      });
      expect(describeConditions(node!)).toBe(
        '(foo is enabled or bar has variation "treatment") and limit greaterThan 3',
      );
      expect(
        describeConditions(
          parseEntityConditions({
            conditions: [{ not: [{ feature: "foo" }, { feature: "bar" }] }],
          })!,
        ),
      ).toBe("not (foo is enabled and bar is enabled)");
      expect(parseEntityConditions({})).toBeUndefined();
    });

    it("keeps every authored detail in requirement summaries", () => {
      const describe = (entity: Record<string, unknown>) =>
        describeConditions(parseEntityConditions(entity)!);
      expect(
        describe({ conditions: [{ variable: "message", operator: "equals", value: "" }] }),
      ).toBe('message equals ""');
      expect(
        describe({
          conditions: [{ variable: "config", path: ["a.b", 0], operator: "equals", value: "3" }],
        }),
      ).toBe('config["a.b"][0] equals "3"');
      expect(
        describe({
          conditions: [{ variable: "config", path: "a.b.0", operator: "equals", value: 3 }],
        }),
      ).toBe("config.a.b[0] equals 3");
      expect(
        describe({
          conditions: [{ variable: "title", operator: "matches", value: "^new", regexFlags: "i" }],
        }),
      ).toBe("title matches /^new/i");
      expect(describe({ conditions: [{ feature: "foo", variation: "bar", enabled: false }] })).toBe(
        'foo is disabled with variation "bar"',
      );
    });

    it("gates rules on requirements and says what happens to everyone else", () => {
      const html = renderRules({
        conditions: { or: [{ feature: "foo" }, { feature: "bar" }] },
        rules: [{ key: "everyone", conditions: "*", percentage: 50 }],
      });
      expect(html).toContain(">Root conditions</h3>");
      expect(html).toContain(
        "Checked before these rules. When they are not met, the feature is disabled.",
      );
      expect(html).toContain('href="/features/foo"');
      expect(html).toContain(">or<");
      // The only rule targets everyone, so nobody falls through.
      expect(html).not.toContain("Users who match no rule above");
      expect(
        renderRules({ rules: [{ key: "nl", conditions: "netherlands", percentage: 100 }] }),
      ).toContain("Users who match no rule above get the feature disabled.");
    });

    it("says that the first match decides where more than one rule could", () => {
      const rule = { key: "nl", conditions: "netherlands", percentage: 50 };
      expect(renderRules({ rules: [rule] })).not.toContain("the first match decides");
      expect(renderRules({ rules: [rule, { ...rule, key: "de" }] })).toMatch(
        /Rules are checked in order and the\s+first match decides\./,
      );
    });

    it("leaves room for force entries, which decide before requirements and rules", () => {
      const forceOnly = renderRules({
        conditions: [{ feature: "foo" }],
        rules: { staging: [], production: [] },
        force: {
          production: [
            {
              conditions: [{ attribute: "userId", operator: "equals", value: "qa" }],
              enabled: true,
            },
          ],
        },
      });
      expect(forceOnly).not.toContain("disabled for everyone");
      expect(forceOnly).toContain("Only force entries can enable it here.");
      expect(forceOnly).toContain(
        "Force entries are checked first and apply even when these conditions are not met.",
      );

      const withRules = renderRules({
        rules: [{ key: "nl", conditions: "netherlands", percentage: 100 }],
        force: [{ conditions: "qa", enabled: false }],
      });
      expect(withRules).toContain(
        "Users matched by no force entry and no rule above get the feature disabled.",
      );

      // A force entry that only sets a variation does not decide whether the feature is enabled.
      const variationOnly = renderRules({
        rules: [],
        force: [{ conditions: "qa", variation: "treatment" }],
      });
      expect(variationOnly).toContain("The feature is disabled for everyone.");
    });

    it("says which variation every rule gives, including what comes from the feature", () => {
      const html = renderRules({
        variations: [
          { value: "treatment", weight: 90 },
          { value: "control", weight: 10 },
        ],
        rules: [
          { key: "qa", conditions: "qa", percentage: 100, variation: "control" },
          {
            key: "nl",
            conditions: "nl",
            percentage: 100,
            variationWeights: { control: 30, treatment: 70 },
          },
          { key: "everyone", conditions: "*", percentage: 50 },
        ],
      });
      // The column's heading, and one in every rule for where there are no columns
      expect(html.match(/>Variation</g)).toHaveLength(4);
      expect(html.match(/Weights of its own/g)).toHaveLength(1);
      expect(html.match(/From the feature’s weights/g)).toHaveLength(1);
      // Each has the colour that it has everywhere else, which goes by the feature's order
      const controls = html.match(/bg-[\w-]+(?="><\/span><span[^>]*>(<span[^>]*>)?control<)/g);
      expect(new Set(controls).size).toBe(1);
      expect(controls).toHaveLength(3);
    });

    it("has no more than the rollout for a rule without variations", () => {
      const html = renderRules({
        rules: [
          { key: "qa", conditions: "qa", percentage: 100 },
          { key: "everyone", conditions: "*", percentage: 50 },
        ],
      });
      expect(html).toContain(">Rollout<");
      for (const other of ["Outcome", "Enabled", "Variation"])
        expect(html).not.toContain(`>${other}<`);
    });

    it("compares environments with positions and weights as percentages", () => {
      const compared = renderRules(
        {
          rules: {
            staging: [
              { key: "qa", conditions: "qa", percentage: 100 },
              {
                key: "everyone",
                conditions: "*",
                percentage: 50,
                variationWeights: { control: 10, treatment: 90 },
              },
            ],
            production: [
              { key: "everyone", conditions: "*", percentage: 50, variation: "control" },
            ],
          },
        },
        "/features/checkout/rules?compare=staging,production",
      );
      expect(compared).toContain("2 of 2 rules differ.");
      expect(compared).toContain("Not in production");
      expect(compared).toContain("control 10%, treatment 90%");
      // The rule only staging has says nothing of a variation, so neither does its row
      expect(compared).not.toContain("From the feature’s weights");
      // One rule before this one is missing in production, which is not a change of its order
      expect(compared).not.toContain(">Order<");
    });

    it("explains an empty rule list as disabled for everyone", () => {
      const html = renderRules({ rules: { staging: [], production: [] } });
      // With nothing in any of them, the tab opens where the header speaks of
      expect(html).toContain("The feature is disabled for everyone in production.");
      expect(html).not.toContain("evaluated only when");
    });

    it("words the environment comparison by what differs", () => {
      const rules = {
        staging: [
          { key: "internal", conditions: "qa", percentage: 100 },
          { key: "everyone", conditions: "*", percentage: 50 },
        ],
        production: [
          { key: "internal", conditions: "qa", percentage: 100 },
          { key: "everyone", conditions: "*", percentage: 10 },
        ],
      };
      expect(renderRules({ rules })).toContain("Compare environments");
      const compared = renderRules(
        { rules },
        "/features/checkout/rules?compare=staging,production",
      );
      expect(compared).toContain("1 of 2 rules differ.");
      // A rule that both have the same takes one line, and only the percentages differ
      expect(compared.match(/>Conditions</g)).toHaveLength(1);
      expect(compared.match(/bg-accent\/10/g)).toHaveLength(2);
      expect(compared).toContain("Done comparing");
      expect(compared).toContain(">against<");
      const same = renderRules(
        { rules: { staging: rules.staging, production: rules.staging } },
        "/features/checkout/rules?compare=staging,production",
      );
      expect(same).toContain("Both environments are identical.");
    });
  });

  it("lets attribute values reveal their users only when the export lists them", () => {
    const html = render(
      <AttributeConditionValues
        attribute="country"
        values={[
          {
            path: "country",
            operator: "equals",
            uses: 2,
            values: ["nl", "de"],
            users: [[{ type: "segment", key: "netherlands" }], []],
          },
        ]}
      />,
    );
    expect(html.match(/aria-pressed="false"/g)).toHaveLength(1);
    expect(html).toContain(">nl</button>");
    expect(html).toContain(">de</code>");
  });

  it("keeps source links to one split button with Propose change behind the caret", () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <CatalogProvider
          manifest={{
            ...manifest,
            links: {
              provider: "github",
              source: "https://github.com/acme/flags/blob/main/{{path}}",
              edit: "https://github.com/acme/flags/edit/main/{{path}}",
              commit: "https://github.com/acme/flags/commit/{{commit}}",
            },
          }}
        >
          <EditLink sourcePath="features/checkout.yml" />
        </CatalogProvider>
      </MemoryRouter>,
    );
    expect(html.match(/<a /g)).toHaveLength(1);
    expect(html).toContain('href="https://github.com/acme/flags/blob/main/features/checkout.yml"');
    expect(html).toContain("View on GitHub");
    expect(html).toContain('aria-label="More ways to open this file"');
    // The menu, and Propose change with it, only renders once the caret is opened.
    expect(html).not.toContain("Propose change");
  });

  it("proposes a change on the Git host only where the page cannot make it", () => {
    const edit = "https://github.com/acme/flags/edit/main/{{path}}";
    const link = (
      <MemoryRouter>
        <CatalogProvider
          manifest={{
            ...manifest,
            links: { provider: "github", edit } as CatalogManifest["links"],
          }}
        >
          <EditLink sourcePath="features/checkout.yml" />
        </CatalogProvider>
      </MemoryRouter>
    );
    const editorial = { Provider: (props: { children?: unknown }) => props.children };
    const inEditor = (
      <EditorialProvider editorial={editorial as unknown as Editorial}>{link}</EditorialProvider>
    );
    expect(renderToStaticMarkup(link)).toContain("Propose change");
    expect(renderToStaticMarkup(inEditor)).toBe("");
  });

  it("encodes source paths and only calls an origin HEAD branch the default", () => {
    const linkFor = (links: Partial<NonNullable<CatalogManifest["links"]>>) =>
      renderToStaticMarkup(
        <MemoryRouter>
          <CatalogProvider
            manifest={{
              ...manifest,
              links: {
                provider: "github",
                source: "https://github.com/acme/flags/blob/main/{{path}}",
                commit: "https://github.com/acme/flags/commit/{{commit}}",
                ...links,
              },
            }}
          >
            <EditLink sourcePath="features/a#b/what?.yml" />
          </CatalogProvider>
        </MemoryRouter>,
      );
    expect(linkFor({})).toContain(
      'href="https://github.com/acme/flags/blob/main/features/a%23b/what%3F.yml"',
    );
    // Without an edit template there is nothing behind the caret.
    expect(linkFor({})).not.toContain("More ways to open this file");
  });

  it("filters and sorts lists by key, last change or creation", () => {
    const at = (key: string, timestamp?: string, created?: string): EntitySummary => ({
      key,
      href: "",
      description: `${key} flag`,
      ...(timestamp ? { lastModified: { commit: "c", author: "a", timestamp } } : {}),
      ...(created ? { created: { commit: "c", author: "a", timestamp: created } } : {}),
    });
    const entities = [
      at("beta", "2026-01-02T00:00:00Z", "2025-06-01T00:00:00Z"),
      at("alpha10", "2026-01-03T00:00:00Z", "2025-01-01T00:00:00Z"),
      at("alpha2"),
      at("Alpha1", "2026-01-01T00:00:00Z", "2025-12-01T00:00:00Z"),
    ];
    const keys = (query: string, order: "name" | "-name" | "modified" | "created") =>
      getListEntities(entities, query, order).map((entity) => entity.key);

    expect(keys("", "name")).toEqual(["Alpha1", "alpha10", "alpha2", "beta"]);
    expect(keys("", "-name")).toEqual(["beta", "alpha2", "alpha10", "Alpha1"]);
    // What has no commit yet is the newest of all
    expect(keys("", "modified")).toEqual(["alpha2", "alpha10", "beta", "Alpha1"]);
    // The newest first, whenever each was last changed
    expect(keys("", "created")).toEqual(["alpha2", "Alpha1", "beta", "alpha10"]);
    expect(keys("alpha flag", "name")).toEqual(["Alpha1", "alpha10", "alpha2"]);
    // The source list is never reordered in place.
    expect(entities.map((entity) => entity.key)).toEqual(["beta", "alpha10", "alpha2", "Alpha1"]);
  });

  describe("variable overrides", () => {
    const renderOverrides = (
      entity: Record<string, unknown>,
      tab: React.ReactNode = <VariableOverridesTab />,
    ) =>
      render(
        <Routes>
          <Route
            element={<Outlet context={{ detail: { type: "variable", key: "limit", entity } }} />}
          >
            <Route path="*" element={tab} />
          </Route>
        </Routes>,
        "/variables/limit/overrides",
      );

    it("says how overrides combine and what everyone else gets", () => {
      const html = renderOverrides({
        defaultValue: 10,
        overrides: [{ key: "nl", conditions: "netherlands", value: 20 }],
      });
      expect(html).toContain("the first match supplies the value.");
      expect(html).not.toContain("continue lets later matches");
      expect(html).toContain("Users matched by no override get the default value");
      expect(html).toContain(">10</code>");

      const continued = renderOverrides({
        defaultValue: { limit: 10 },
        overrides: [
          { key: "nl", conditions: "netherlands", continue: true, mutate: { limit: 20 } },
          { key: "everyone", conditions: "*", value: { limit: 5 } },
        ],
      });
      expect(continued).toContain("continue lets later matches keep changing it.");
      // A catch-all override leaves nobody for the default.
      expect(continued).not.toContain("Users matched by no override");

      expect(renderOverrides({ defaultValue: 10, overrides: [] })).toContain(
        "Everyone gets the default value.",
      );
    });

    it("shows the default value once on the Overview", () => {
      const overview = (defaultValue: unknown, conditions?: string) =>
        renderOverrides(
          { defaultValue, overrides: conditions ? [{ key: "own", conditions, value: 20 }] : [] },
          <OverviewTab />,
        );

      expect(overview(10, "netherlands")).toContain("Everyone else");
      expect(overview(10, "netherlands")).not.toContain("Default value");
      // Nothing else has it, or not the whole of it
      expect(overview(10)).toContain("Default value");
      expect(overview(10, "*")).toContain("Default value");
      expect(overview("long ".repeat(20), "netherlands")).toContain("Default value");
    });
  });

  describe("variations and variables", () => {
    const feature = {
      variablesSchema: {
        color: { type: "string", defaultValue: "blue" },
        methods: { type: "array", defaultValue: [] },
        size: { type: "integer", defaultValue: 1 },
      },
      disabledVariationValue: "control",
      variations: [
        { value: "control", description: "As it is today", weight: 60 },
        {
          value: "treatment",
          weight: 40,
          variables: { color: "red", "methods:appendUnique": "card" },
          variableOverrides: { color: [{ conditions: "nl", value: "orange" }] },
        },
      ],
      rules: {
        production: [{ key: "everyone", conditions: "*", percentage: 100, variables: { size: 2 } }],
      },
      force: { production: [{ conditions: "qa", variables: { color: "green" } }] },
    };
    const renderTab = (element: React.ReactNode, route: string) =>
      render(
        <Routes>
          <Route
            element={
              <Outlet context={{ detail: { type: "feature", key: "checkout", entity: feature } }} />
            }
          >
            <Route path="*" element={element} />
          </Route>
        </Routes>,
        route,
      );

    it("has a line for each variation, with its share and what it is", () => {
      const html = renderTab(<FeatureVariationsTab />, "/features/checkout/variations");
      const [lines] = html.split("What each sets");
      const said = lines
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      expect(said).toBe("control 60% when disabled As it is today treatment 40%");
      // It is said there and not once more in the table or in full
      expect(html.match(/As it is today/g)).toHaveLength(1);
    });

    it("tabulates every variable against every variation", () => {
      const html = renderTab(<FeatureVariationsTab />, "/features/checkout/variations");
      expect(html).toContain("What each sets");
      // Text is bare, as in the variation below it
      expect(html).toMatch(/<code[^>]*data-tip="&quot;blue&quot;"[^>]*>blue<\/code>/);
      expect(html).toContain('href="/features/checkout/variations#treatment-variables-color"');
      // Changes of a part are said as such, and lead to all that is said of that variable
      expect(html).toContain('href="/features/checkout/variations#treatment-variables-methods"');
      expect(html).toContain("1 override<");
      // Control sets nothing the table does not already say, so it has no card of its own.
      expect(html.match(/<section class="card/g)).toHaveLength(1);
      // Short sections start open.
      expect(html).toContain('aria-expanded="true"');
      expect(html).not.toContain('aria-expanded="false"');
    });

    it("keeps a short section closed once the reader closes it", () => {
      const html = renderTab(
        <FeatureVariationsTab />,
        "/features/checkout/variations?variables-closed=treatment",
      );
      expect(html).toContain('aria-expanded="false"');
    });

    it("lists what sets each variable, counting mutations for their variable", () => {
      const setters = getVariableSetters(feature, "", "checkout");
      expect(
        setters.color.map((setter) =>
          [setter.kind, setter.name, setter.detail].filter(Boolean).join(" "),
        ),
      ).toEqual(["variation treatment", "force #1 in production"]);
      expect(setters.methods).toEqual([
        {
          kind: "variation",
          name: "treatment",
          to: "/features/checkout/variations#treatment-variables-methods",
        },
      ]);
      expect(setters.size).toEqual([
        {
          kind: "rule",
          name: "everyone",
          detail: "in production",
          to: "/features/checkout/rules/production#rules-production-everyone-variables-size",
        },
      ]);

      const html = renderTab(<FeatureVariablesTab />, "/features/checkout/variables");
      expect(html).toContain("Set by");
      expect(html).toContain(
        'href="/features/checkout/rules/production#rules-production-everyone-variables-size"',
      );
    });
  });

  it("lists a Target's segments in its contents and overview", () => {
    const detail = {
      type: "target",
      key: "web",
      entity: { includeFeatures: ["checkout"] },
      relationships: {
        features: ["checkout"],
        variables: [],
        segments: ["countries.germany", "countries.netherlands"],
      },
    };
    const renderTab = (element: React.ReactNode, route: string) =>
      render(
        <Routes>
          <Route element={<Outlet context={{ detail }} />}>
            <Route path="*" element={element} />
          </Route>
        </Routes>,
        route,
      );
    const contents = renderTab(<Usage />, "/targets/web/contents");
    expect(contents).toContain("Segments in this target");
    expect(contents).toContain('href="/segments/countries.netherlands"');
    expect(renderTab(<OverviewTab />, "/targets/web")).toContain(">1</span>");
  });

  it("shows a Target's schema version only when it sets one", () => {
    const overview = (entity: Record<string, unknown>) =>
      render(
        <Routes>
          <Route
            element={
              <Outlet
                context={{
                  detail: { type: "target", key: "ios", entity, relationships: { features: [] } },
                }}
              />
            }
          >
            <Route path="*" element={<OverviewTab />} />
          </Route>
        </Routes>,
        "/targets/ios",
      );
    const legacy = overview({ tag: "ios", schemaVersion: "2" });
    expect(legacy).toContain("Schema version");
    expect(legacy).toContain(">2</span>");
    expect(legacy).toContain("@featurevisor/sdk</code> v3");
    const explicit = overview({ tag: "ios", schemaVersion: "4" });
    expect(explicit).toContain("Schema version");
    expect(explicit).not.toContain("@featurevisor/sdk");
    expect(overview({ tag: "ios" })).not.toContain("Schema version");
  });

  it("compares a target's datafiles by environment, and gives a single one's size", () => {
    const overview = (datafiles: unknown[]) =>
      render(
        <Routes>
          <Route
            element={
              <Outlet context={{ detail: { type: "target", key: "ios", entity: {}, datafiles } }} />
            }
          >
            <Route path="*" element={<OverviewTab />} />
          </Route>
        </Routes>,
        "/targets/ios",
      ).replace(/<[^>]*>/g, "");
    expect(
      overview([
        { environment: "staging", bytes: 4096, gzipBytes: 1024 },
        { environment: "production", bytes: 2048, gzipBytes: 512 },
      ]),
    ).toMatch(/Datafiles.*staging.*4\.0 kB.*production.*2\.0 kB/);
    const single = overview([{ bytes: 2048, gzipBytes: 512 }]);
    expect(single).toContain("Datafile2.0 kB, 0.5 kB gzipped");
    // A project without environments never hears of them
    expect(single).not.toMatch(/environment/i);
  });

  it("says what a target without selectors holds", () => {
    const overview = (entity: Record<string, unknown>) =>
      render(
        <Routes>
          <Route element={<Outlet context={{ detail: { type: "target", key: "all", entity } }} />}>
            <Route path="*" element={<OverviewTab />} />
          </Route>
        </Routes>,
        "/targets/all",
      );
    expect(overview({})).toContain("Every feature and variable");
    for (const entity of [
      { tag: "web" },
      { tags: { or: ["web", "ios"] } },
      { includeFeatures: ["checkout"] },
      { excludeVariables: ["*"] },
    ])
      expect(overview(entity)).not.toContain("Every feature and variable");
  });

  it("starts long usage lists collapsed with a filter", () => {
    const usedBy = Array.from({ length: 20 }, (_, index) => ({
      type: "segment" as const,
      key: `segment${String(index).padStart(2, "0")}`,
      locations: ["conditions"],
    }));
    const html = render(
      <Routes>
        <Route
          element={
            <Outlet
              context={{ detail: { type: "attribute", key: "country", entity: {}, usedBy } }}
            />
          }
        >
          <Route path="*" element={<Usage />} />
        </Route>
      </Routes>,
      "/attributes/country/usage",
    );
    // Each entry links its key and its location, so count distinct entities. The map above
    // the list draws them all, so only the list counts.
    const list = html.slice(html.indexOf(">Used by</h2>"));
    expect(new Set(list.match(/href="\/segments\/segment\d+"/g))).toHaveProperty("size", 12);
    expect(html).toContain("Show all 20 segments");
    expect(html).toContain('aria-label="Filter segments"');
  });

  it("names the type of every entity using a feature, so segments never read as features", () => {
    const detail = {
      type: "feature",
      key: "checkout",
      entity: {},
      usedBy: [
        { type: "feature", key: "banner", locations: ["conditions"] },
        { type: "segment", key: "ready", locations: ["conditions"] },
        { type: "variable", key: "limits", locations: ["overrides › production › eu"] },
      ],
    };
    const html = render(
      <Routes>
        <Route element={<Outlet context={{ detail }} />}>
          <Route path="*" element={<OverviewTab />} />
        </Route>
      </Routes>,
      "/features/checkout",
    );
    for (const [type, key] of [
      ["feature", "banner"],
      ["segment", "ready"],
      ["variable", "limits"],
    ]) {
      expect(html).toMatch(
        new RegExp(`data-tip="${type}[^"]*"[^>]*>.*?>${key}</span></span></a>`, "i"),
      );
    }
  });

  it("counts segment use through features and variables, and calls a dead chain unused", () => {
    const renderOverview = (detail: Record<string, unknown>) =>
      render(
        <Routes>
          <Route element={<Outlet context={{ detail }} />}>
            <Route path="*" element={<OverviewTab />} />
          </Route>
        </Routes>,
        "/segments/eu",
      );
    const used = renderOverview({
      type: "segment",
      key: "eu",
      entity: { conditions: [] },
      relationships: { features: ["a", "b", "c"], variables: ["v"] },
      usedBy: [
        { type: "feature", key: "a", locations: ["rules › production › eu"] },
        { type: "segment", key: "dach", locations: ["conditions"] },
      ],
    });
    expect(used).toContain("3 features · 1 variable");
    expect(used).toContain("directly by 1 feature and 1 segment");

    const unused = renderOverview({
      type: "segment",
      key: "eu",
      entity: { conditions: [] },
      relationships: { features: [], variables: [] },
      usedBy: [{ type: "segment", key: "orphan", locations: ["conditions"] }],
    });
    expect(unused).toContain("unused");
    expect(unused).toContain("only referred to by 1 segment that no feature or variable uses");
  });

  it("counts a segment read by a used schema as used, and one read by an unused schema as unused", () => {
    const renderOverview = (detail: Record<string, unknown>) =>
      render(
        <Routes>
          <Route element={<Outlet context={{ detail }} />}>
            <Route path="*" element={<OverviewTab />} />
          </Route>
        </Routes>,
        "/segments/eu",
      );
    const used = renderOverview({
      type: "segment",
      key: "eu",
      entity: { conditions: [] },
      relationships: { features: [], variables: [], schemas: ["signUp"] },
      usedBy: [{ type: "schema", key: "signUp", locations: ["mutations › strict"] }],
    });
    expect(used).toContain("1 schema");
    expect(used).toContain("directly by 1 schema");
    expect(used).not.toContain(">unused<");

    const unused = renderOverview({
      type: "segment",
      key: "eu",
      entity: { conditions: [] },
      relationships: { features: [], variables: [], schemas: [] },
      usedBy: [{ type: "schema", key: "orphan", locations: ["issues › check"] }],
    });
    expect(unused).toContain("unused");
    expect(unused).toContain("only referred to by 1 schema that no feature or variable uses");
  });
});
