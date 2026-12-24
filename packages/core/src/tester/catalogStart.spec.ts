import * as childProcess from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { getProjectConfig } from "../config";
import { Datasource } from "../datasource";
import { catalogRuntime } from "../catalogRuntime";

// Exercise sibling source without including it in Core's declaration root.
const { createCatalogApi, startCatalogDevMode } = require("../../../catalog/src/node");
const { readCatalogStorageEntry, resolveCatalogStorage } = require("../../../catalog/src/storage");
const { decodeCatalogIndex } = require("../../../catalog/src/indexCodec");

/** What a page would be given at one moment of watch mode */
interface Shown {
  manifest: any;
  read: (document: string) => any;
}

describe("Starting the Catalog in watch mode", () => {
  let root: string;
  let output: string;
  let controller: { stop: () => Promise<void> } | undefined;
  let shown: Shown[];

  const write = (file: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  };
  const git = (...args: string[]) =>
    childProcess.execFileSync(
      "git",
      ["-c", "user.name=user-1", "-c", "user.email=user-1@example.com", ...args],
      {
        cwd: root,
        env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
      },
    );
  const commit = (subject: string) => {
    git("add", "-A");
    git("commit", "-qm", subject);
  };
  const feature = (description: string) =>
    `description: ${description}\ntags: [all]\nbucketBy: userId\nrules:\n  production:\n    - key: all\n      segments: "*"\n      percentage: 100\n`;

  function reader(manifest: any, blocks?: Map<string, string>): Shown["read"] {
    return (document) => {
      const resolution = resolveCatalogStorage(manifest.storage, document);
      if (!resolution) return undefined;
      const block =
        blocks?.get(resolution.blockURL) ??
        fs.readFileSync(path.join(output, resolution.blockURL), "utf8");
      return readCatalogStorageEntry(JSON.parse(block), resolution);
    };
  }

  async function start(options: Record<string, unknown> = {}) {
    shown = [];
    let blocks: Map<string, string> | undefined;
    const onDisk = () =>
      JSON.parse(fs.readFileSync(path.join(output, "data/manifest.json"), "utf8"));
    const server = {
      close: async () => {},
      setOutputDirectoryPath: () => {},
      setBasePath: () => {},
      show: (next?: { manifest: string; blocks?: Map<string, string> }) => {
        blocks = next?.blocks ?? blocks;
        const manifest = next ? JSON.parse(next.manifest) : onDisk();
        shown.push({ manifest, read: reader(manifest, blocks) });
      },
      triggerReload: () => {},
    };
    const config = getProjectConfig(root);
    const datasource = new Datasource(config, root);
    const readAll = jest.spyOn(datasource, "listHistoryEntries");
    const api = { ...createCatalogApi(catalogRuntime), serveCatalog: async () => server };
    const preview = jest.spyOn(api, "previewCatalog");
    controller = await startCatalogDevMode(catalogRuntime, api, root, config, datasource, {
      _: [],
      assets: false,
      ...options,
    });
    return { readAll, preview, api, config, datasource };
  }
  const stop = async () => {
    await controller?.stop();
    controller = undefined;
  };
  async function until(predicate: () => boolean) {
    for (let attempt = 0; attempt < 500 && !predicate(); attempt++) await delay(10);
    expect(predicate()).toBe(true);
  }
  const last = () => shown[shown.length - 1];
  const subjects = () =>
    last()
      .read("data/project/history/page-1.json")
      .entries.map((entry: any) => entry.subject);

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "catalog-start-")));
    output = path.join(root, "catalog");
    jest.spyOn(console, "log").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
    write(
      "featurevisor.config.js",
      'module.exports = { tags: ["all"], environments: ["staging", "production"] };',
    );
    write(".gitignore", "catalog\n");
    write("attributes/userId.yml", "type: string\ndescription: User ID\n");
    write("targets/web.yml", "description: Web\ntags: [all]\n");
    write("features/checkout.yml", feature("Checkout"));
    git("init", "-q");
    commit("Add checkout");
  });
  afterEach(async () => {
    await stop();
    jest.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("shows an outline, then what definitions tell, then all of it", async () => {
    let released!: () => void;
    const held = new Promise<void>((resolve) => (released = resolve));
    const original = Datasource.prototype.listHistoryEntries;
    jest.spyOn(Datasource.prototype, "listHistoryEntries").mockImplementation(async function (
      this: Datasource,
      ...args
    ) {
      await held;
      return original.apply(this, args);
    });
    const starting = start();
    await until(() => shown?.length === 2);
    // Neither is ever on disk, where a stopped process would leave it behind
    expect(fs.existsSync(path.join(output, "data/manifest.json"))).toBe(false);
    released();
    await starting;

    const [outline, early, full] = shown;
    expect(shown).toHaveLength(3);
    expect(outline.manifest.dev.pending).toEqual([
      "definitions",
      "history",
      "targets",
      "datafiles",
    ]);
    expect(outline.manifest.projectConfig.environments).toEqual(["staging", "production"]);

    const document = "data/root/entities/feature/checkout.json";
    expect(early.manifest.dev.pending).toEqual(["history", "targets", "datafiles"]);
    expect(decodeCatalogIndex(early.read("data/root/index.json")).counts.feature).toBe(1);
    expect(early.read(document).entity.description).toBe("Checkout");
    expect(early.read("data/project/history/page-1.json")).toBeUndefined();
    expect(early.read("data/root/entities/target/web.json")).toBeUndefined();

    expect(full.manifest.dev.pending).toBeUndefined();
    expect(full.manifest).toEqual(
      JSON.parse(fs.readFileSync(path.join(output, "data/manifest.json"), "utf8")),
    );
    expect(subjects()).toEqual(["Add checkout"]);
    expect(full.read("data/root/entities/target/web.json").key).toBe("web");
    const changed = ({ read }: Shown) =>
      decodeCatalogIndex(read("data/root/index.json")).entities.feature[0].lastModified;
    expect(changed(early)).toBeUndefined();
    expect(changed(full)).toMatchObject({ author: "user-1" });
  });

  it("starts from the last Catalog and only the commits since", async () => {
    await start();
    await stop();
    write("features/checkout.yml", feature("Checkout again"));
    commit("Change checkout");

    const second = await start();
    expect(second.preview).not.toHaveBeenCalled();
    expect(second.readAll).not.toHaveBeenCalled();
    expect(shown.map(({ manifest }) => manifest.dev.updating)).toEqual([true, undefined]);
    const document = "data/root/entities/feature/checkout.json";
    expect(shown[0].read(document).entity.description).toBe("Checkout");
    expect(last().read(document).entity.description).toBe("Checkout again");
    expect(subjects()).toEqual(["Change checkout", "Add checkout"]);
    // Exactly what a Catalog that starts from nothing has
    const { storage } = last().manifest;
    await stop();
    fs.rmSync(output, { recursive: true });
    await start();
    expect(last().manifest.storage).toEqual(storage);
  });

  it("does not start from a Catalog made differently, nor from one exported to publish", async () => {
    const { api, config, datasource } = await start();
    const history = path.join(output, ".cache/history.json");
    await until(() => fs.existsSync(history));
    await stop();
    expect((await start({ hashRouter: true })).preview).toHaveBeenCalledTimes(1);
    await stop();

    await api.exportCatalog(root, config, datasource, { copyAssets: false });
    expect(fs.existsSync(history)).toBe(false);
    const next = await start();
    expect(next.preview).toHaveBeenCalledTimes(1);
    expect(next.readAll).toHaveBeenCalledTimes(1);
  });

  it("says why the project cannot be read, and shows it once it can", async () => {
    write("features/checkout.yml", "description: [\n");
    await start();
    expect(last().manifest.dev.error).toContain("features/checkout.yml:");
    expect(last().manifest.dev.pending).toContain("definitions");

    write("features/checkout.yml", feature("Checkout"));
    await until(() => !last().manifest.dev.error);
    expect(last().manifest.dev.pending).toBeUndefined();

    // From then on the last good one stays
    write("features/checkout.yml", "description: [\n");
    await until(() => Boolean(last().manifest.dev.error));
    expect(last().read("data/root/entities/feature/checkout.json").entity.description).toBe(
      "Checkout",
    );
  });

  it("does not miss an edit made while the first Catalog is on its way", async () => {
    let edited = false;
    const original = Datasource.prototype.listHistoryEntries;
    jest.spyOn(Datasource.prototype, "listHistoryEntries").mockImplementation(async function (
      this: Datasource,
      ...args
    ) {
      if (!edited) {
        edited = true;
        // After the first look at it, which the page already shows
        await until(() => shown.length === 2);
        write("features/checkout.yml", feature("Edited meanwhile"));
      }
      return original.apply(this, args);
    });
    await start();
    await until(
      () =>
        last().read("data/root/entities/feature/checkout.json").entity.description ===
        "Edited meanwhile",
    );
  });

  it("starts outside a Git repository, where there is no history", async () => {
    fs.rmSync(path.join(root, ".git"), { recursive: true });
    await start();
    expect(last().manifest.dev).toEqual({
      editors: expect.any(Array),
      signature: expect.any(String),
    });
    expect(subjects()).toEqual([]);
    expect(fs.existsSync(path.join(output, ".cache"))).toBe(false);
  });
});
