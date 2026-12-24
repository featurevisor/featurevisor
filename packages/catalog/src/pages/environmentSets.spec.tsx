import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";

jest.mock("react-markdown", () => () => null);

let mockIndex: unknown;
jest.mock("../useCatalogIndex", () => ({
  useCatalogIndex: () => ({ index: mockIndex, error: null }),
}));

import { RolloutTable } from "../components/rolloutTable";
import { CatalogProvider } from "../context/CatalogContext";
import type { CatalogManifest, EntityDetail, EntitySummary, HistoryEntity } from "../types";
import { DifferencesSection, EnvironmentSwitch, UndoneSection } from "./entityDetail/differences";
import { getHistorySets, getSharedPlaces } from "./HistoryPage";
import { HomePage } from "./HomePage";
import { ListPage } from "./ListPage";

const environments = ["dev", "staging", "production"];

const lanes = {
  schemaVersion: "1",
  generatedAt: "2026-12-20T00:00:00.000Z",
  sets: false,
  setKeys: [],
  projectConfig: { tags: [], environments, environmentSets: true },
  paths: { projectHistory: "data/project/history" },
  counts: {},
} as CatalogManifest;

const surfaces = {
  ...lanes,
  sets: true,
  setKeys: ["admin", "storefront"],
  projectConfig: { tags: [] },
  counts: { admin: { feature: 1 }, storefront: { feature: 3, segment: 2 } },
  setOverviews: {
    admin: { rollouts: { everyone: 1, partial: 0, some: 0, off: 0 } },
    storefront: { rollouts: { everyone: 1, partial: 2, some: 0, off: 0 } },
  },
} as unknown as CatalogManifest;

const features = [
  {
    key: "cart",
    description: "The cart",
    versions: [1, 2, 2],
    underway: ["dev"],
    elsewhere: [{ description: "Quick checkout", tags: ["new"], environments: ["dev"] }],
    rollouts: [
      [100, 100],
      [100, 100],
      [50, 50],
    ],
  },
  {
    key: "gifts",
    versions: [1, 0, 0],
    underway: ["dev"],
    rollouts: [
      [100, 100],
      [0, 0],
      [0, 0],
    ],
  },
  {
    key: "legacy",
    versions: [0, 1, 1],
    rollouts: [
      [0, 0],
      [100, 100],
      [100, 100],
    ],
  },
  {
    key: "hotfix",
    versions: [1, 1, 2],
    undone: ["production"],
    rollouts: [
      [100, 100],
      [100, 100],
      [100, 100],
    ],
  },
  {
    key: "same",
    rollouts: [
      [100, 100],
      [100, 100],
      [100, 100],
    ],
  },
].map((feature) => ({ href: "", ...feature })) as unknown as EntitySummary[];

const segments = [
  { key: "vip", href: "", versions: [1, 0, 0] },
  { key: "dach", href: "", versions: [1, 1, 2], undone: ["production"], owners: ["platform"] },
  { key: "everywhere", href: "" },
] as unknown as EntitySummary[];

beforeEach(() => {
  mockIndex = {
    set: "",
    counts: { feature: features.length, segment: segments.length },
    entities: { feature: features, segment: segments, variable: [], attribute: [], test: [] },
  };
});

function render(route: string, manifest = lanes) {
  const markup = renderToStaticMarkup(
    <MemoryRouter initialEntries={[route]}>
      <CatalogProvider initialManifest={manifest}>
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/:entityPath" element={<ListPage />} />
        </Routes>
      </CatalogProvider>
    </MemoryRouter>,
  );
  return { markup, text: markup.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ") };
}

describe("a project whose sets are its environments", () => {
  it("opens with what is on its way to the last one", () => {
    const { text } = render("/");
    expect(text).toContain("On the way to production");
    expect(text).toContain("New in dev");
    expect(text).toContain("Changed in dev");
    // What production has and dev has not is not on its way anywhere
    expect(text).toContain("Not in dev");
  });

  it("lights only what moves forward, and asks to look at what a promotion would undo", () => {
    const { markup, text } = render("/");
    const [, section] = markup.split("On the way to production");
    const track = section.slice(0, section.indexOf("</table>"));
    expect(track).toContain("cart");
    expect(track).not.toContain("hotfix");
    expect(text).toContain("Promoting to production would undo hotfix , dach 2");
    expect(markup).toContain('href="/features?q=undone%3Aproduction"');
    expect(text).not.toContain("Differs between environments");
  });

  it("only says what differs where nothing tells which way it goes", () => {
    const [cart] = features;
    mockIndex = {
      ...(mockIndex as object),
      entities: {
        feature: [{ ...cart, underway: undefined, unsure: true }],
        segment: [],
        variable: [],
        attribute: [],
      },
    };
    const { text } = render("/");
    expect(text).toContain("Differs between environments");
    expect(text).toContain("Differs in dev");
    expect(text).not.toContain("On the way to");
  });

  it("marks what was changed in one environment, and finds what a promotion would undo", () => {
    const list = render("/features").text;
    expect(list).toContain("changed in dev");
    expect(list).toContain("changed in production");
    const { text } = render("/features?q=undone%3Aproduction");
    expect(text).toContain("hotfix");
    expect(text).not.toContain("gifts");
    expect(text).not.toContain("is not a filter");
  });

  it("says which other kinds a filter finds, as one list shows only its own", () => {
    const { markup, text } = render("/features?q=undone%3Aproduction");
    expect(text).toContain("1 of 5 , also 1 segment");
    expect(markup).toContain('href="/segments?q=undone%3Aproduction"');
    expect(render("/segments?q=undone%3Aproduction").text).toContain("1 of 3 , also 1 feature");
    expect(render("/features?q=owner%3Aplatform").text).toContain("0 of 5 , also 1 segment");
    // Words, and filters only one kind has, are about the list they are in
    expect(render("/features?q=undone%3Aproduction+hot").text).not.toContain("also");
    expect(render("/features?q=without%3Atests").text).not.toContain("also");
    expect(render("/features").text).not.toContain("also");
  });

  it("finds a definition by what another environment says of it", () => {
    for (const query of ["quick", "tag:new", "the cart"]) {
      expect(render(`/features?q=${encodeURIComponent(query)}`).text).toContain("changed in dev");
    }
    expect(render("/features?q=nowhere").text).not.toContain("changed in dev");
  });

  it("says in a list where a definition is not", () => {
    const list = render("/features").text;
    expect(list).toContain("Not yet");
    expect(list).toContain("Not there");
    expect(render("/segments").text).toContain("only in dev");
  });

  it("finds what an environment is without", () => {
    const { text } = render("/segments?q=missing%3Aproduction");
    expect(text).toContain("vip");
    expect(text).not.toContain("everywhere");
    expect(text).toContain("Not in production");
  });

  it("gives no column to an environment none of a table's features has reached", () => {
    const table = (shown: EntitySummary[], names = environments) =>
      [
        ...renderToStaticMarkup(
          <MemoryRouter>
            <RolloutTable features={shown} environments={names} />
          </MemoryRouter>,
        ).matchAll(/<th[^>]*translate="no"[^>]*>([^<]+)</g),
      ].map((match) => match[1]);
    expect(table([features[1]])).toEqual(["dev", "production"]);
    expect(table(features)).toEqual(environments);
    expect(table([features[3]])).toEqual(environments);
  });
});

describe("a definition that differs between environments", () => {
  const detail = {
    type: "feature",
    environments,
    entity: { key: "cart", description: "The cart", bucketBy: "userId", rules: {} },
    perEnvironment: {
      shown: "production",
      versions: [1, 2, 2],
      others: {
        dev: { entity: { key: "cart", description: "The cart", bucketBy: "deviceId" } },
        staging: {},
      },
    },
  } as unknown as EntityDetail;
  const show = (element: React.ReactElement) =>
    renderToStaticMarkup(
      <MemoryRouter>
        <CatalogProvider initialManifest={lanes}>{element}</CatalogProvider>
      </MemoryRouter>,
    ).replace(/<[^>]*>/g, " ");

  it("shows what differs with the environments that have it, and offers each of them", () => {
    const text = show(<DifferencesSection detail={detail} />);
    expect(text).toContain("deviceId");
    expect(text).toContain("userId");
    expect(text).not.toContain("The cart");
    expect(show(<EnvironmentSwitch detail={detail} />)).toContain("production");
  });

  it("shows what a promotion would undo, and how to keep it", () => {
    const undone = [
      {
        from: "dev",
        to: "staging",
        changes: [
          { path: ["rules", "everyone", "percentage"], current: 100, next: 0, undoes: true },
        ],
      },
      { from: "staging", to: "production", changes: [{ path: [] }] },
    ];
    const changed = {
      ...detail,
      perEnvironment: { ...detail.perEnvironment!, undone },
    } as EntityDetail;
    const text = show(<UndoneSection detail={changed} />).replace(/\s+/g, " ");
    expect(text).toContain("Promoting dev to staging would undo");
    expect(text).toContain("everyone › percentage In staging 100 After promoting 0");
    expect(text).toContain("promotable: false");
    expect(text).toContain("This feature was removed from production");
    expect(show(<UndoneSection detail={detail} />).trim()).toBe("");
  });

  it("shows neither where every environment has the same", () => {
    const same = {
      ...detail,
      perEnvironment: { shown: "production", versions: [1, 1, 1], others: { dev: {} } },
    } as unknown as EntityDetail;
    expect(show(<DifferencesSection detail={same} />).trim()).toBe("");
    expect(show(<EnvironmentSwitch detail={same} />).trim()).toBe("");
  });
});

describe("a project that keeps its sets apart", () => {
  it("opens with each of them, how many features it has and how far they are", () => {
    const { markup, text } = render("/", surfaces);
    expect(text).toContain("2 sets with 4 features, alongside 2 segments.");
    expect(markup).toContain('href="/sets/admin"');
    expect(markup).toContain('href="/sets/storefront"');
    expect(markup).toContain('aria-label="1 on for everyone, 2 rolling out"');
  });

  it("names the sets a commit changed", () => {
    const changed = [
      { type: "feature", key: "a", set: "admin" },
      { type: "feature", key: "b", set: "storefront" },
      { type: "segment", key: "c", set: "admin" },
    ] as HistoryEntity[];
    expect(getHistorySets(changed)).toEqual(["admin", "storefront"]);
    expect(getHistorySets([{ type: "feature", key: "a" }] as HistoryEntity[])).toEqual([]);
  });

  it("says once where a commit changed everything, unless its definitions differ in that", () => {
    const inAdmin = { type: "feature", key: "a", set: "admin" } as HistoryEntity;
    const inStorefront = { type: "feature", key: "a", set: "storefront" } as HistoryEntity;
    expect(getSharedPlaces([inAdmin, { ...inAdmin, key: "b" }])).toBe("admin");
    expect(getSharedPlaces([inAdmin, inStorefront])).toBeUndefined();
    // A set's own history needs no name for it
    expect(getSharedPlaces([inAdmin], "admin")).toBeUndefined();
    const underway = { type: "feature", key: "a", environments: ["dev", "staging"] };
    expect(getSharedPlaces([underway] as HistoryEntity[])).toBe("dev, staging");
    expect(getSharedPlaces([underway, { type: "feature", key: "b" }] as HistoryEntity[])).toBe(
      undefined,
    );
    expect(getSharedPlaces([])).toBeUndefined();
  });
});
