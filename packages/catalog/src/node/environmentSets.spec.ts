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
function fixture(root: string, options: { flows?: boolean; names?: string[] } = {}) {
  const names = options.names || lanes;
  const config = (set = "") => {
    const base = set ? path.join(root, "sets", set) : root;
    return {
      sets: true,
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

  it("goes by the sets' names without flows, and keeps other sets apart with an overview", async () => {
    const named = await exportFixture({ flows: false });
    expect(named.manifest.projectConfig.environments).toEqual(lanes);
    fs.rmSync(path.join(root, "catalog"), { recursive: true, force: true });

    const { manifest } = await exportFixture({ flows: false, names: ["admin", "storefront"] });
    expect(manifest.sets).toBe(true);
    expect(manifest.setKeys).toEqual(["admin", "storefront"]);
    expect(manifest.projectConfig.environmentSets).toBeUndefined();
    expect(manifest.setOverviews).toEqual({
      admin: {
        rollouts: { everyone: 1, partial: 0, some: 1, off: 0 },
        lastModified: { timestamp: "2026-01-02T00:00:00.000Z", author: "Catalog tests" },
      },
      storefront: {
        rollouts: { everyone: 0, partial: 1, some: 0, off: 0 },
        lastModified: { timestamp: "2026-01-01T00:00:00.000Z", author: "Catalog tests" },
      },
    });
  });
});
