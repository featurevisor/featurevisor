import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { createCatalogDevSession, exportCatalog, type CatalogRuntime } from ".";
import { decodeCatalogIndex } from "../indexCodec";
import { readCatalogStorageEntry, resolveCatalogStorage } from "../storage";
import type { CatalogIndex, EntityDetail, HistoryPage } from "../types";

const lanes = ["dev", "staging", "production"];

const everyone = (percentage: number) => [{ key: "everyone", conditions: "*", percentage }];

/** A project that keeps each environment in a set, a change of which is on its way */
function fixture(
  root: string,
  options: {
    flows?: boolean;
    names?: string[];
    apart?: boolean;
    previewPromotions?: CatalogRuntime["previewPromotions"];
  } = {},
) {
  const names = options.names || lanes;
  const config = (set = "") => {
    const base = set ? path.join(root, "sets", set) : root;
    return {
      sets: true,
      catalogSetsAsEnvironments: !options.apart,
      tags: ["web"],
      promotionFlows:
        options.flows === false
          ? undefined
          : names.slice(1).map((to, index) => ({ from: names[index], to })),
      catalogDirectoryPath: path.join(root, "catalog"),
      setsDirectoryPath: path.join(root, "sets"),
      ...Object.fromEntries(
        ["features", "segments", "attributes", "targets", "schemas", "variables", "tests"].map(
          (type) => [`${type}DirectoryPath`, path.join(base, type)],
        ),
      ),
    };
  };
  const createDatasource = (set: string) => {
    const position = names.indexOf(set);
    const features: Record<string, any> = {
      cart: {
        key: "cart",
        description: position === 0 ? "A new cart" : "The cart",
        tags: ["web"],
        bucketBy: "userId",
        rules: everyone([100, 50, 10][position]),
      },
    };
    if (position === 0) {
      features.gifts = {
        key: "gifts",
        description: "Gift wrapping",
        tags: ["web"],
        bucketBy: "userId",
        rules: [{ key: "vip", conditions: "vip", percentage: 100 }],
      };
    }
    const none = async () => [] as string[];
    return {
      features,
      getSet: () => set,
      getExtension: () => "yml",
      listSets: async () => [...names].sort(),
      forSet: (key: string) => sources.get(key)!,
      listHistoryEntries: async () => [
        {
          commit: "shared",
          author: "Catalog tests",
          subject: "Add the cart",
          timestamp: "2026-01-01T00:00:00.000Z",
          entities: [{ type: "feature", key: "cart" }],
        },
        ...(position === 0
          ? [
              {
                commit: "gifts",
                author: "Catalog tests",
                subject: "Add gift wrapping",
                timestamp: "2026-01-02T00:00:00.000Z",
                entities: [{ type: "feature", key: "gifts" }],
              },
            ]
          : []),
      ],
      listFeatures: async () => Object.keys(features),
      readFeature: async (key: string) => features[key],
      listVariables: none,
      listSegments: async () => (position === 0 ? ["vip"] : []),
      readSegment: async (key: string) => ({
        key,
        conditions: [{ attribute: "plan", operator: "equals", value: "vip" }],
      }),
      listAttributes: async () => ["plan"],
      readAttribute: async () => ({ key: "plan", type: "string" }),
      listTargets: async () => ["web"],
      readTarget: async (key: string) => ({ key, tag: "web" }),
      listSchemas: none,
      listTests: none,
      listScenarios: none,
    } as any;
  };
  const sources = new Map<string, any>(names.map((set) => [set, createDatasource(set)]));
  const runtime: CatalogRuntime = {
    previewPromotions: options.previewPromotions,
    getProjectSetExecutions: async () =>
      [...sources].map(([set, datasource]) => ({ set, projectConfig: config(set), datasource })),
    getCatalogTargetMemberships: async (_configuration, source) => ({
      web: { features: await source.listFeatures(), variables: [] },
    }),
  };
  return { runtime, sources, projectConfig: config(), datasource: createDatasource("") };
}

describe("a project whose sets are its environments", () => {
  let root: string;
  let output: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-environment-sets-"));
    jest.spyOn(console, "log").mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const read = (file: string) => JSON.parse(fs.readFileSync(path.join(output, file), "utf8"));
  const readIndex = (file: string): CatalogIndex => decodeCatalogIndex(read(file));

  async function exportFixture(options: Parameters<typeof fixture>[1] = {}, more: object = {}) {
    const project = fixture(root, options);
    const exported = await exportCatalog(
      project.runtime,
      root,
      project.projectConfig as any,
      project.datasource,
      { copyAssets: false, compactStorage: false, ...more } as any,
    );
    output = exported.outputDirectoryPath;
    return { ...project, manifest: exported.manifest };
  }

  it("becomes one project with those environments, in the order of its flows", async () => {
    const { manifest } = await exportFixture();
    expect(manifest.sets).toBe(false);
    expect(manifest.setKeys).toEqual([]);
    expect(manifest.setOverviews).toBeUndefined();
    expect(manifest.projectConfig).toMatchObject({ environments: lanes, environmentSets: true });
    expect(manifest.paths.sets).toBeUndefined();
    expect(readIndex(manifest.paths.root!).counts.feature).toBe(2);
  });

  it("shows a definition as the last environment has it, and where it differs", async () => {
    const { manifest } = await exportFixture();
    const index = readIndex(manifest.paths.root!);
    const [cart, gifts] = ["cart", "gifts"].map(
      (key) => index.entities.feature.find((feature) => feature.key === key)!,
    );
    expect(cart).toMatchObject({ description: "The cart", versions: [1, 2, 2] });
    expect(gifts).toMatchObject({ versions: [1, 0, 0] });

    const detail: EntityDetail = read(`data/root/${cart.href}`);
    expect((detail.entity as any).rules).toEqual({
      dev: everyone(100),
      staging: everyone(50),
      production: everyone(10),
    });
    expect(detail.perEnvironment).toMatchObject({ shown: "production", versions: [1, 2, 2] });
    expect(detail.perEnvironment!.others.dev.entity).toMatchObject({ description: "A new cart" });
    // The same definition in another file is only that file
    expect(detail.perEnvironment!.others.staging.entity).toBeUndefined();
  });

  it("counts a definition only the first environment has as used there", async () => {
    const { manifest } = await exportFixture();
    const index = readIndex(manifest.paths.root!);
    const vip = index.entities.segment.find((segment) => segment.key === "vip")!;
    expect(vip.versions).toEqual([1, 0, 0]);
    const detail: EntityDetail = read(`data/root/${vip.href}`);
    expect(JSON.stringify(detail)).toContain("gifts");
  });

  it("tells a commit once, with the environments it changed unless they are all of them", async () => {
    await exportFixture();
    const history: HistoryPage = read("data/project/history/page-1.json");
    expect(history.entries.map((entry) => [entry.commit, entry.entities])).toEqual([
      ["gifts", [{ type: "feature", key: "gifts", environments: ["dev"] }]],
      ["shared", [{ type: "feature", key: "cart" }]],
    ]);
  });

  it("reads a set again after a change in it alone", async () => {
    const project = fixture(root);
    const devSession = await createCatalogDevSession(
      root,
      project.projectConfig as any,
      project.datasource,
      { devEditors: [] } as any,
    );
    const run = async (more: object = {}) => {
      const exported = await exportCatalog(
        project.runtime,
        root,
        project.projectConfig as any,
        project.datasource,
        {
          copyAssets: false,
          devSession,
          ...more,
        } as any,
      );
      output = exported.outputDirectoryPath;
      return exported;
    };
    await run();
    project.sources.get("staging").features.cart.description = "A new cart";
    const { manifest } = await run({
      changedPaths: [path.join(root, "sets/staging/features/cart.yml")],
    });
    const { blockURL, ...entry } = resolveCatalogStorage(manifest.storage, manifest.paths.root!)!;
    const index = decodeCatalogIndex(
      readCatalogStorageEntry(read(blockURL.replace(/^\//, "")), { blockURL, ...entry }),
    );
    expect(index.entities.feature.find((feature) => feature.key === "cart")!.versions).toEqual([
      1, 1, 2,
    ]);
  });

  it("goes by the sets' names without flows", async () => {
    const { manifest } = await exportFixture({ flows: false });
    expect(manifest.projectConfig).toMatchObject({ environments: lanes, environmentSets: true });
  });

  it("writes what promotions would do into the index and the details", async () => {
    const seen: string[][] = [];
    const { manifest } = await exportFixture({
      previewPromotions: async ({ sets, getRevisions }) => {
        seen.push(sets.map(({ set }) => set));
        seen.push(getRevisions("dev", "feature", "gifts").map(({ commit }) => commit));
        seen.push(getRevisions("staging", "feature", "gifts").map(({ commit }) => commit));
        return {
          "feature:cart": [
            {
              from: "dev",
              to: "staging",
              changes: [
                { path: ["description"], current: "The cart", next: "A new cart", undoes: false },
                { path: ["rules", "everyone", "percentage"], current: 50, next: 100, undoes: true },
              ],
            },
          ],
          "feature:gifts": [
            { from: "dev", to: "staging", changes: [{ path: [], next: {}, undoes: true }] },
          ],
        };
      },
    });
    expect(seen).toEqual([lanes, ["gifts"], []]);
    const index = readIndex(manifest.paths.root!);
    const [cart, gifts] = ["cart", "gifts"].map(
      (key) => index.entities.feature.find((feature) => feature.key === key)!,
    );
    expect(cart).toMatchObject({ underway: ["dev"], undone: ["staging"] });
    expect(cart.unsure).toBeUndefined();
    expect(cart.elsewhere).toEqual([{ description: "A new cart", environments: ["dev"] }]);
    // Taken out of staging alone, which is not the same as not there yet
    expect(gifts).toMatchObject({ versions: [1, -1, 0], undone: ["staging"] });
    expect(gifts.elsewhere).toBeUndefined();

    expect((read(`data/root/${cart.href}`) as EntityDetail).perEnvironment!.undone).toEqual([
      {
        from: "dev",
        to: "staging",
        changes: [
          { path: ["rules", "everyone", "percentage"], current: 50, next: 100, undoes: true },
        ],
      },
    ]);
    expect((read(`data/root/${gifts.href}`) as EntityDetail).perEnvironment!.undone).toEqual([
      { from: "dev", to: "staging", changes: [{ path: [] }] },
    ]);
  });
});

describe("a project that keeps its sets apart", () => {
  it.each([
    ["even when they are called as environments", lanes],
    ["whatever they are called", ["admin", "storefront"]],
  ])("has an overview of each, %s", async (_name, names) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-sets-apart-"));
    jest.spyOn(console, "log").mockImplementation(() => undefined);
    const previewPromotions = jest.fn();
    try {
      const project = fixture(root, { apart: true, names, previewPromotions });
      const { manifest } = await exportCatalog(
        project.runtime,
        root,
        project.projectConfig as any,
        project.datasource,
        { copyAssets: false, compactStorage: false } as any,
      );
      expect(manifest.sets).toBe(true);
      expect(manifest.setKeys).toEqual(names);
      expect(manifest.projectConfig.environmentSets).toBeUndefined();
      expect(manifest.projectConfig.environments).toBeUndefined();
      expect(previewPromotions).not.toHaveBeenCalled();
      expect(Object.keys(manifest.setOverviews!)).toEqual(names);
      expect(manifest.setOverviews![names[0]]).toEqual({
        rollouts: { everyone: 1, partial: 0, some: 1, off: 0 },
        lastModified: { timestamp: "2026-01-02T00:00:00.000Z", author: "Catalog tests" },
      });
      // A commit that changed several of them is still one commit
      const history: HistoryPage = JSON.parse(
        fs.readFileSync(path.join(root, "catalog/data/project/history/page-1.json"), "utf8"),
      );
      expect(history.entries.map(({ commit }) => commit)).toEqual(["gifts", "shared"]);
      const changedIn = history.entries[1].entities.flatMap(({ set }) => set || []);
      expect(changedIn.sort()).toEqual([...names].sort());
    } finally {
      jest.restoreAllMocks();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
