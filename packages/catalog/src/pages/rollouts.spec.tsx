import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";

jest.mock("react-markdown", () => () => null);

let mockIndex: unknown;
jest.mock("../useCatalogIndex", () => ({
  useCatalogIndex: () => ({ index: mockIndex, error: null }),
}));

import { CatalogProvider } from "../context/CatalogContext";
import { getListEntities, getMetadataChips } from "./ListPage";
import { OverviewPage } from "./HomePage";
import { RolloutsPage } from "./RolloutsPage";
import type { CatalogIndex, CatalogManifest, EntitySummary, Rollout } from "../types";

const environments = ["staging", "production"];
const manifest: CatalogManifest = {
  schemaVersion: "1",
  generatedAt: "",
  sets: false,
  setKeys: [],
  projectConfig: { tags: [], environments, namespaceCharacter: "." },
  paths: { projectHistory: "data/project/history" },
  counts: {},
};

const feature = (
  key: string,
  production: Rollout,
  more: Partial<EntitySummary> = {},
): EntitySummary => ({ key, href: "", rollouts: [[100, 100], production], ...more });

/** Three areas of three features, one of them archived, by two teams */
const features = [
  feature("cart.a", [100, 100], { owners: ["buyers"], tags: ["web"] }),
  feature("cart.b", [10, 10], { owners: ["buyers"], tags: ["ios"] }),
  feature("cart.c", [0, 0], { owners: ["buyers"], tags: ["web"] }),
  feature("chat.a", [0, 100], { owners: ["helpers"], tags: ["web"] }),
  feature("chat.b", [100, 100], { owners: ["helpers"], tags: ["ios"] }),
  feature("chat.c", [0, 0], { owners: ["helpers"], tags: ["web"] }),
  feature("home.a", [50, 100], { owners: ["helpers"], tags: ["web"] }),
  feature("home.b", [100, 100], { owners: ["helpers"], tags: ["web"] }),
  feature("home.c", [100, 100], { owners: ["helpers"], tags: ["web"] }),
  feature("home.old", [0, 0], { archived: true }),
];

function withFeatures(list: EntitySummary[]) {
  mockIndex = { set: "", counts: {}, entities: { feature: list } } as unknown as CatalogIndex;
}

const render = (route: string, dev?: CatalogManifest["dev"]) =>
  renderToStaticMarkup(
    <MemoryRouter initialEntries={[route]}>
      <CatalogProvider manifest={{ ...manifest, dev }}>
        <Routes>
          <Route path="/" element={<OverviewPage />} />
          <Route path="/rollouts" element={<RolloutsPage />} />
        </Routes>
      </CatalogProvider>
    </MemoryRouter>,
  );

const text = (html: string) => html.replace(/<[^>]*>/g, "");
/** The squares of the page, or the parts of the overview's bar, in order, and what each says */
const marks = (html: string) =>
  [...html.matchAll(/data-mark=""[^>]*data-tip="([^:]+): ([^"]+)"/g)].map(([, key, reads]) => ({
    key,
    reads,
  }));
const groups = (html: string) =>
  [...html.matchAll(/data-tip="([^":]+)" data-tip-cut=""/g)].map(([, label]) => label);
const search = (html: string, words: string) => {
  const link = [...html.matchAll(/href="\/features\?q=([^"]+)"[^>]*>(.*?)<\/a>/g)].find(
    ([, , inside]) => text(inside) === words,
  );
  return link && decodeURIComponent(link[1]);
};

describe("the rollout of a project", () => {
  beforeEach(() => withFeatures(features));

  it("is one bar on the overview, which leads to every feature", () => {
    const html = render("/");
    expect(marks(html)).toEqual([
      { key: "44% of features", reads: "every user gets them" },
      { key: "22% of features", reads: "a share of users gets them so far" },
      { key: "11% of features", reads: "only users that a rule matches get them" },
      { key: "22% of features", reads: "nobody gets them" },
    ]);
    expect(html).toContain('href="/rollouts"');
    expect(text(html)).toContain("Rollouts in production");
    expect(search(html, "4 on for everyone")).toBe("rollout:production=everyone");
    expect(search(html, "2 rolling out")).toBe("rollout:production=partial");
    expect(search(html, "1 on for some users")).toBe("rollout:production=some");
  });

  it("counts as many features as the list it leads to, without archived ones", () => {
    const query = search(render("/"), "2 off");
    expect(query).toBe("rollout:production=off archived:false");
    const found = getListEntities(features, query!, "name", { type: "feature", environments });
    expect(found.map(({ key }) => key)).toEqual(["cart.c", "chat.c"]);
    // With nothing archived, there is nothing to leave out
    withFeatures(features.filter(({ archived }) => !archived));
    expect(search(render("/"), "2 off")).toBe("rollout:production=off");
  });

  it("never rounds a few features down to none, or up to all", () => {
    const settled = Array.from({ length: 300 }, (_, index) =>
      feature(`cart.${index}`, index ? [100, 100] : [0, 0]),
    );
    withFeatures(settled);
    expect(marks(render("/")).map(({ key }) => key)).toEqual([
      "Over 99% of features",
      "Under 1% of features",
    ]);
    withFeatures(settled.slice(1));
    expect(marks(render("/")).map(({ key }) => key)).toEqual(["100% of features"]);
  });

  it("stays a table on the overview while it is short", () => {
    withFeatures([...features.slice(0, 8), features[9]]);
    const html = render("/");
    expect(html).not.toContain('href="/rollouts"');
    expect(html).toContain('href="/features/cart.a"');
    const page = render("/rollouts");
    expect(marks(page)).toEqual([]);
    expect(page).toContain('href="/features/cart.a"');
    expect(page).not.toContain("home.old");
  });
});

describe("the Rollouts page", () => {
  beforeEach(() => withFeatures(features));

  it("has a square for each feature, by namespace and the furthest first", () => {
    const html = render("/rollouts");
    expect(marks(html).map(({ key }) => key)).toEqual([
      ...["cart.a", "cart.b", "cart.c"],
      ...["chat.b", "chat.a", "chat.c"],
      ...["home.b", "home.c", "home.a"],
    ]);
    expect(groups(html)).toEqual(["cart", "chat", "home"]);
    expect(marks(html)[1].reads).toContain("10%");
    expect(text(html)).toContain("Archived ones are left out.");
    expect(text(html)).not.toContain("of 9");
  });

  it("shows the environment and the grouping in its address, and no others", () => {
    const staging = render("/rollouts?in=staging&by=none");
    expect(groups(staging)).toEqual([]);
    expect(search(staging, "9 on for everyone")).toBe("rollout:staging=everyone");
    // Every feature keeps its place from one environment to the next
    expect(marks(staging).map(({ key }) => key)).toEqual(
      marks(render("/rollouts?by=none")).map(({ key }) => key),
    );
    expect(render("/rollouts?in=nowhere&by=mood")).toBe(render("/rollouts"));
  });

  it("filters as the list of features does, and passes the filters on to it", () => {
    const html = render(`/rollouts?q=${encodeURIComponent("owner:helpers tag:web")}`);
    expect(marks(html).map(({ key }) => key)).toEqual([
      "home.b",
      "home.c",
      "home.a",
      "chat.a",
      "chat.c",
    ]);
    expect(text(html)).toContain("5 of 9");
    expect(search(html, "1 off")).toBe(
      "rollout:production=off archived:false owner:helpers tag:web",
    );
    const none = render("/rollouts?q=owner:nobody");
    expect(text(none)).toContain("No features match these filters");
    expect(none).toMatch(/href="\/rollouts"[^>]*>Show all 9</);
  });

  it("filters by the Targets features are in, once that is known", () => {
    const list = features.map((each) => ({
      ...each,
      targets: each.key.startsWith("chat.") ? ["web"] : ["ios"],
    }));
    const target = [
      { key: "ios", href: "" },
      { key: "web", href: "" },
    ];
    mockIndex = { set: "", counts: {}, entities: { feature: list, target } };
    const html = render("/rollouts?q=target:web");
    expect(html).toMatch(/>Targets<\/span>.*>web<\/span>/);
    expect(text(html)).toContain("3 of 9");
    const early = render("/rollouts?q=target:web", { editors: [], pending: ["targets"] });
    expect(early).toContain("Loading rollouts");
    expect(text(early)).not.toContain("No features match");
    withFeatures(features);
  });

  it("offers every owner, however many teams there are", () => {
    const teams = Array.from({ length: 30 }, (_, index) => `team-${index}`);
    const owned = teams.map((team) => feature(team, [0, 0], { owners: [team] }));
    expect(getMetadataChips(owned)).toHaveLength(30);
  });
});
