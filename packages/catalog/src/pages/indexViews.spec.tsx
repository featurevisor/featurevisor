import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";

jest.mock("react-markdown", () => () => null);

let mockIndex: unknown;
jest.mock("../useCatalogIndex", () => ({
  useCatalogIndex: () => ({ index: mockIndex, error: null }),
}));

import { CatalogProvider } from "../context/CatalogContext";
import { getShown, writePieces } from "../components/valuePieces";
import { ListPage, getListEntities, getFilterChips } from "./ListPage";
import { OverviewPage } from "./HomePage";
import { getHistoryMatcher } from "./HistoryPage";
import { findNamespacedKey, getExtraKeySegments } from "./EntityDetailPage";
import type {
  CatalogIndex,
  CatalogManifest,
  CatalogPart,
  EntityPath,
  EntitySummary,
  HistoryEntry,
} from "../types";

const manifest: CatalogManifest = {
  schemaVersion: "1",
  generatedAt: "",
  sets: false,
  setKeys: [],
  projectConfig: { tags: [] },
  paths: { projectHistory: "data/project/history" },
  counts: {},
};

function withIndex(entities: Partial<Record<string, Array<Partial<EntitySummary>>>>) {
  mockIndex = {
    set: "",
    counts: {},
    entities: Object.fromEntries(
      Object.entries(entities).map(([type, list]) => [
        type,
        (list || []).map((entity) => ({ href: "", ...entity })),
      ]),
    ),
  } as unknown as CatalogIndex;
}

function render(route: string, dev?: CatalogManifest["dev"]) {
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={[route]}>
      <CatalogProvider manifest={{ ...manifest, dev }}>
        <Routes>
          <Route path="/" element={<OverviewPage />} />
          <Route path="/:entityPath" element={<ListPage />} />
        </Routes>
      </CatalogProvider>
    </MemoryRouter>,
  );
}

const textContent = (markup: string) => markup.replace(/<[^>]*>/g, "");

/** The filter menus a list offers, by the names on their buttons */
const filterMenus = (markup: string) =>
  [...markup.matchAll(/aria-haspopup="dialog".*?<span class="shrink-0">([^<]+)<\/span>/g)].map(
    (match) => match[1],
  );

describe("Catalog index views", () => {
  it("badges and filters compositions without hiding their object type", () => {
    const entities = [
      { key: "screen", href: "", variableType: "object", isComposed: true },
      { key: "settings", href: "", variableType: "object" },
      { key: "legacy", href: "", variableType: "json" },
    ];
    withIndex({ variable: entities });
    const html = render("/variables");
    expect(html).toContain(">composed</span>");
    const chips = getFilterChips(mockIndex as CatalogIndex, "variables");
    expect(chips).toEqual([
      { label: "json", token: "type:json", group: "Type" },
      { label: "object", token: "type:object", group: "Type" },
      { label: "Composed", token: "with:composition", group: "Type" },
    ]);
    const keys = (query: string) => getListEntities(entities, query, "name").map((e) => e.key);
    expect(keys("with:composition")).toEqual(["screen"]);
    expect(keys("type:object")).toEqual(["screen", "settings"]);
    expect(keys("type:object with:composition")).toEqual(["screen"]);
    expect(keys("without:composition")).toEqual(["legacy", "settings"]);
    expect(render("/variables?q=with%3Acomposition")).not.toContain(">settings<");
    expect(textContent(render("/variables?q=with%3Acomposition"))).toContain("Variables1 of 3");
    expect(textContent(render("/variables?q=missing"))).toContain("Variables0 of 3");
    withIndex({ variable: [entities[1]] });
    expect(
      getFilterChips(mockIndex as CatalogIndex, "variables").map((chip) => chip.token),
    ).not.toContain("with:composition");
  });

  it("tells the default of each variable in short, where any has one", () => {
    const tell = (value: unknown) => writePieces(getShown(value));
    withIndex({
      variable: [
        { key: "maintenance", variableType: "boolean", defaultValue: tell(false) },
        { key: "hero", variableType: "object", defaultValue: tell({ title: "Hello", columns: 2 }) },
        { key: "screen", variableType: "object", isComposed: true },
      ],
    });
    const text = textContent(render("/variables"));
    expect(text).toContain("Default: false");
    expect(text).toContain("Default: title Hello, columns 2");
    withIndex({ variable: [{ key: "screen", variableType: "object", isComposed: true }] });
    expect(textContent(render("/variables"))).not.toContain("Default");
  });

  it("shows attribute formats beside their type and filters by either", () => {
    const entities = [
      { key: "signupDate", href: "", attributeType: "string", attributeFormat: "date-time" },
      { key: "appVersion", href: "", attributeType: "string", attributeFormat: "semver" },
      { key: "country", href: "", attributeType: "string" },
      { key: "externalId", href: "", attributeType: "oneOf" },
    ];
    withIndex({ attribute: entities });
    const html = render("/attributes");
    expect(html).toContain(">string · date-time</code>");
    expect(html).toContain(">string · semver</code>");
    expect(html).toContain(">one of</code>");
    expect(getFilterChips(mockIndex as CatalogIndex, "attributes")).toEqual([
      { label: "one of", token: "type:oneOf", group: "Type" },
      { label: "string", token: "type:string", group: "Type" },
      { label: "date-time", token: "format:date-time", group: "Format" },
      { label: "semver", token: "format:semver", group: "Format" },
    ]);
    const keys = (query: string) => getListEntities(entities, query, "name").map((e) => e.key);
    expect(keys("type:string")).toEqual(["appVersion", "country", "signupDate"]);
    expect(keys("format:date-time")).toEqual(["signupDate"]);
    expect(keys("type:oneOf")).toEqual(["externalId"]);
  });

  it("labels JSON aliases as decoded while retaining the existing json filter", () => {
    const entities = [
      { key: "raw", href: "", variableType: "json" },
      { key: "rawAlias", href: "", variableType: "json", isComposed: true },
      { key: "rawChain", href: "", variableType: "json", isComposed: true },
      { key: "policyAlias", href: "", variableType: "object", isComposed: true },
    ];
    withIndex({ variable: entities });
    const html = render("/variables?q=type%3Ajson");
    expect(html.match(/>json, decoded<\/code>/g)).toHaveLength(2);
    expect(html.match(/>json<\/code>/g)).toHaveLength(1);
    expect(html).toContain(
      'data-tip="The alias receives the evaluated, decoded JSON value, which may be an object, array, scalar or null."',
    );
    expect(getFilterChips(mockIndex as CatalogIndex, "variables")).toContainEqual({
      label: "json",
      token: "type:json",
      group: "Type",
    });
    expect(
      getListEntities(entities, "type:json with:composition", "name").map((e) => e.key),
    ).toEqual(["rawAlias", "rawChain"]);
    expect(
      getFilterChips(mockIndex as CatalogIndex, "variables").some((chip) =>
        chip.token.includes("decoded"),
      ),
    ).toBe(false);
  });

  it("distinguishes visible rows, matching rows and total rows when pagination is capped", () => {
    withIndex({
      variable: [
        ...Array.from({ length: 1001 }, (_, index) => ({
          key: `object${index}`,
          variableType: "object",
        })),
        { key: "text", variableType: "string" },
      ],
    });
    const filtered = render("/variables?q=type%3Aobject");
    expect(textContent(filtered)).toContain("Variables1001 of 1002");
    expect(textContent(filtered)).toContain("Showing the first 1000 of 1001");
    expect(textContent(filtered)).toContain("Load all 1001 variables");
    expect(textContent(render("/variables"))).toContain("Variables1002");
    expect(textContent(render("/variables"))).toContain("Showing the first 1000 of 1002");
  });

  it("shows the date a list is sorted by: the last change, or when it was created", () => {
    const commit = (author: string, timestamp: string) => ({ commit: "c", author, timestamp });
    withIndex({
      feature: [
        {
          key: "checkout",
          lastModified: commit("Carol", "2026-03-01T00:00:00Z"),
          created: commit("Alice", "2026-01-01T00:00:00Z"),
        },
        { key: "zebra" },
      ],
    });

    const modified = render("/features?sort=modified");
    expect(textContent(modified)).toContain("Changed");
    expect(modified).toContain('dateTime="2026-03-01T00:00:00Z"');
    expect(modified).toContain("Recently changed");

    const created = render("/features?sort=created");
    expect(textContent(created)).toContain("Created");
    expect(textContent(created)).not.toContain("Changed");
    expect(created).toContain('dateTime="2026-01-01T00:00:00Z"');
    expect(created).toMatch(/data-tip="Created [^"]* by Alice"/);
    // One that is not committed yet is the newest there is
    expect(textContent(created)).toMatch(/zebra.*uncommitted.*checkout/);
  });

  it("waits only where what is still being read decides the answer", () => {
    withIndex({ feature: [{ key: "checkout", href: "" }] });
    const list = (query: string, pending: CatalogPart[]) =>
      textContent(render(`/features${query}`, { editors: [], pending }));
    const early: CatalogPart[] = ["history", "targets", "datafiles"];
    expect(list("", early)).toContain("Features1");
    // Its column keeps its place for the dates on their way
    expect(list("", early)).toContain("Changed");
    expect(list("", [])).not.toContain("Changed");
    for (const query of ["?sort=-modified", "?q=target:web", "?q=without:targets"]) {
      expect(list(query, early)).toContain("Loading features");
      // Only the rows wait: what is typed and the menu pressed are still there
      expect(list(query, early)).toContain("Features1");
      expect(render(`/features${query}`, { editors: [], pending: early })).toContain(
        'placeholder="Search features…"',
      );
      expect(list(query, ["datafiles"])).not.toContain("Loading features");
    }
    expect(list("?sort=-name", early)).toContain("checkout");
  });

  it("shows one filter menu per kind of filter, with small kinds sharing Properties", () => {
    withIndex({
      feature: [
        {
          key: "checkout",
          environments: ["production"],
          tags: ["web"],
          hasTests: false,
          hasVariations: true,
        },
      ],
    });
    const features = render("/features");
    expect(features).toContain('role="group" aria-label="Filters"');
    expect(filterMenus(features)).toEqual(["Environment", "Properties", "Tags"]);
    // Options are listed only in an open menu
    expect(features).not.toContain('role="checkbox"');
    expect(features).not.toContain(">Reset");

    withIndex({
      variable: [{ key: "limit", variableType: "integer", hasTests: false }],
    });
    // A shared menu holding one kind is named after it
    expect(filterMenus(render("/variables"))).toEqual(["Type", "Status"]);

    withIndex({ segment: [{ key: "netherlands", usedByCount: 0 }] });
    expect(filterMenus(render("/segments"))).toEqual(["Usage"]);
    // Both apply whenever the type has usage counts, even when nothing is used.
    expect(getFilterChips(mockIndex as CatalogIndex, "segments").map((chip) => chip.token)).toEqual(
      ["with:usage", "without:usage"],
    );
  });

  it("filters every kind of definition by the Targets it is in", () => {
    const targets = [{ key: "web" }, { key: "web-admin" }, { key: "Kiosk" }];
    const lists: Array<[EntityPath, string]> = [
      ["features", "feature"],
      ["variables", "variable"],
      ["segments", "segment"],
      ["attributes", "attribute"],
      ["schemas", "schema"],
    ];
    for (const [entityPath, type] of lists) {
      const entities = [
        { key: "a", targets: ["web", "web-admin"] },
        { key: "b", targets: ["web-admin"] },
        { key: "c", targets: [] },
        { key: "d", archived: true },
      ] as EntitySummary[];
      withIndex({ [type]: entities, target: targets });
      const chips = () =>
        getFilterChips(mockIndex as CatalogIndex, entityPath)
          .filter((chip) => chip.group === "Targets")
          .map((chip) => [chip.label, chip.token]);
      // One that delivers none of these is named too, as that is an answer
      expect(chips()).toEqual([
        ["Kiosk", "target:Kiosk"],
        ["web", "target:web"],
        ["web-admin", "target:web-admin"],
        ["None", "without:targets"],
      ]);
      const keys = (query: string) => getListEntities(entities, query, "name").map((e) => e.key);
      expect(keys("target:web")).toEqual(["a"]);
      expect(keys("target:WEB-admin")).toEqual(["a", "b"]);
      expect(keys("target:web target:web-admin")).toEqual(["a"]);
      expect(keys("target:Kiosk")).toEqual([]);
      expect(keys("without:targets")).toEqual(["c", "d"]);
      expect(keys("with:targets")).toEqual(["a", "b"]);
      expect(render(`/${entityPath}?q=target:web`)).toMatch(/>Targets<\/span>.*>web<\/span>/);
      expect(render(`/${entityPath}?q=target:web`)).not.toContain("is not a filter");
      // An archived definition is in none by itself, which is no reason to ask for those in none
      withIndex({ [type]: [entities[0], entities[3]], target: targets });
      expect(chips()).toHaveLength(3);
      withIndex({ [type]: entities });
      expect(chips()).toEqual([]);
    }
    withIndex({ test: [{ key: "a.spec", testKind: "feature" }], target: targets });
    expect(filterMenus(render("/tests"))).toEqual(["Kind"]);
    expect(filterMenus(render("/targets"))).toEqual([]);
  });

  it("keeps the count beside a Target short, as its own page lists what it delivers", () => {
    withIndex({
      feature: [{ key: "checkout", targets: ["web"] }, { key: "search" }],
      variable: [{ key: "limit", targets: ["web"] }],
      target: [{ key: "ios" }, { key: "web" }],
    });
    const text = textContent(render("/features?q=target:web"));
    expect(text).toContain("Features1 of 2");
    expect(text).not.toContain("also");
  });

  it("goes below the search field by how many menus there are, not by what they say", () => {
    withIndex({
      feature: [{ key: "checkout", environments: ["production"], tags: ["web"], targets: ["web"] }],
      target: [{ key: "web" }],
    });
    const widths = ["", "?q=target:web+tag:web+in:production"].map(
      (query) => render(`/features${query}`).match(/flex-basis:([^"]+)/)?.[1],
    );
    expect(widths[0]).toMatch(/rem$/);
    expect(widths[1]).toBe(widths[0]);
  });

  it("names what each menu has on, and offers Reset", () => {
    withIndex({
      feature: [{ key: "checkout", environments: ["production"], tags: ["web"] }],
    });
    const features = render("/features?q=in%3Aproduction+tag%3Aweb+checkout");
    expect(features).toMatch(/>Environment<\/span>.*>production<\/span>/);
    expect(features).toMatch(/>Tags<\/span>.*>web<\/span>/);
    expect(features).toContain(">Reset");
  });

  it.each([
    ["attributes", "attribute"],
    ["segments", "segment"],
    ["schemas", "schema"],
  ])("filters %s by whether anything uses them", (entityPath, type) => {
    const entities = [
      { key: "used", usedByCount: 2, attributeType: type === "attribute" ? "string" : undefined },
      { key: "unused", usedByCount: 0 },
    ];
    withIndex({ [type]: entities });
    const html = render(`/${entityPath}`);
    expect(filterMenus(html)).toEqual(type === "attribute" ? ["Type", "Usage"] : ["Usage"]);
    const tokens = getFilterChips(mockIndex as CatalogIndex, entityPath as EntityPath).map(
      (chip) => chip.token,
    );
    expect(tokens).toEqual(expect.arrayContaining(["with:usage", "without:usage"]));
    if (type === "attribute") expect(tokens).toContain("type:string");

    const keys = (query: string) =>
      getListEntities(entities as EntitySummary[], query, "name").map((entity) => entity.key);
    expect(keys("with:usage")).toEqual(["used"]);
    expect(keys("without:usage")).toEqual(["unused"]);
    withIndex({ [type]: [entities[0]] });
    expect(render(`/${entityPath}?q=without%3Ausage`)).toContain(`No unused ${entityPath}`);
    expect(render(`/${entityPath}?q=without%3Ausage%20x`)).toContain(`No ${entityPath} match`);

    // Types without a usage count never match either.
    expect(getListEntities([{ key: "x", href: "" }], "with:usage", "name")).toEqual([]);
    expect(getListEntities([{ key: "x", href: "" }], "without:usage", "name")).toEqual([]);
  });

  it("reads a spec result as one badge and drops a subject the key already names", () => {
    withIndex({
      test: [
        {
          key: "features.checkout",
          testKind: "feature",
          testSubject: "checkout",
          caseCount: 13,
          testPassed: true,
          testReportStatus: "13 cases passed. 2 skipped by the runner",
        },
        {
          key: "legacy-spec",
          testKind: "segment",
          testSubject: "netherlands",
          caseCount: 1,
        },
      ],
    });
    const html = render("/tests");
    // Its cases have a column, so the outcome does not count them again
    expect(html).toMatch(/<\/svg>Passed</);
    expect(html).toContain('data-tip="13 cases"');
    expect(html).not.toContain("13 cases passed");
    expect(html).toContain("2 skipped by the runner");
    expect(html).not.toContain("Tests feature checkout");
    expect(html).toContain("Tests segment netherlands");
  });

  it("says what a target delivers and what uses a schema", () => {
    withIndex({
      target: [{ key: "web" }, { key: "ios" }],
      feature: [
        { key: "checkout", targets: ["web"] },
        { key: "search", targets: ["web", "ios"] },
      ],
      variable: [{ key: "limit", targets: ["web"] }],
      schema: [
        { key: "address", targets: ["web"], usedByCount: 1 },
        { key: "country", usedByCount: 1 },
        { key: "price", usedInFeatureCount: 2, usedByCount: 2 },
      ],
    });
    const targets = render("/targets");
    expect(targets).toContain("Contents");
    expect(targets).toContain("2 features · 1 variable");
    expect(targets).toContain("1 feature<");
    const schemas = render("/schemas");
    // No definition refers to a schema that applications load to check values with
    expect(schemas).toContain("applications<");
    expect(schemas).toContain("other schemas<");
    expect(schemas).toContain("2 features<");
  });

  it("lists unused segments, attributes and schemas and failing specs on the Overview", () => {
    withIndex({
      segment: [
        { key: "netherlands", usedByCount: 0 },
        { key: "germany", usedByCount: 2 },
      ],
      attribute: [{ key: "legacyId", usedByCount: 0 }],
      schema: [{ key: "price", usedByCount: 1 }],
      test: [{ key: "features.checkout", testPassed: false }],
    });
    const html = render("/");
    expect(html).toContain("Failing test specs");
    expect(html).toContain(`href="/tests?q=${encodeURIComponent("status:failed")}"`);
    expect(html).toContain("Unused segments");
    expect(html).toContain(`href="/segments?q=${encodeURIComponent("without:usage")}"`);
    expect(html).toContain("netherlands");
    expect(html).not.toContain(">germany<");
    expect(html).toContain("Unused attributes");
    expect(html).not.toContain("Unused schemas");
  });

  it("matches history by text and by the type of entity changed", () => {
    const entry = (fields: Partial<HistoryEntry>): HistoryEntry => ({
      commit: "abc1234",
      author: "Ada",
      timestamp: "2026-10-09T00:00:00Z",
      subject: "feat: checkout",
      entities: [{ type: "feature", key: "checkout" }],
      ...fields,
    });
    expect(getHistoryMatcher("")).toBeUndefined();
    const matches = getHistoryMatcher("CHECKOUT ada")!;
    expect(matches(entry({}))).toBe(true);
    expect(matches(entry({ author: "Bo" }))).toBe(false);
    // Changed keys count as text, so a commit is found by what it touched.
    expect(
      getHistoryMatcher("netherlands")!(
        entry({ entities: [{ type: "segment", key: "netherlands" }] }),
      ),
    ).toBe(true);
    const segmentsOnly = getHistoryMatcher("", "segment")!;
    expect(segmentsOnly(entry({}))).toBe(false);
    expect(
      segmentsOnly(
        entry({
          entities: [
            { type: "feature", key: "checkout" },
            { type: "segment", key: "netherlands" },
          ],
        }),
      ),
    ).toBe(true);
  });

  it("resolves a key whose namespace was written as extra path segments", () => {
    expect(getExtraKeySegments("/tests/scenarios/signup/history", "tests", "scenarios")).toEqual([
      "signup",
      "history",
    ]);
    // A tab after the key is not part of the key.
    expect(getExtraKeySegments("/tests/scenarios/history", "tests", "scenarios")).toEqual([]);
    expect(getExtraKeySegments("/sets/web/tests/a%2Fb", "tests", "a/b")).toEqual([]);

    const keys = ["scenarios.signup", "checkout/cart"];
    expect(findNamespacedKey(keys, "scenarios", ["signup"])).toBe("scenarios.signup");
    expect(findNamespacedKey(keys, "checkout", ["cart"])).toBe("checkout/cart");
    expect(findNamespacedKey(keys, "checkout", [])).toBeUndefined();
    expect(findNamespacedKey(keys, "checkout", ["basket"])).toBeUndefined();
  });
});
