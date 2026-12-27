import type { Plugin } from "./cli";

/**
 * The commands, by name. A run loads only the plugin it was asked for: together they load lint, the
 * builder, the test runner and the Catalog, which takes longer than many commands run for.
 */
export type Commands = Record<string, () => Plugin>;

const catalog = () => require("@featurevisor/catalog") as typeof import("@featurevisor/catalog");
const catalogRuntime = () =>
  (require("../catalogRuntime") as typeof import("../catalogRuntime")).catalogRuntime;

// that do not require an existing project
export const nonProjectCommands: Commands = {
  init: () => (require("../init") as typeof import("../init")).initPlugin,
};

// that require an existing Featurevisor project
export const projectCommands: Commands = {
  lint: () => (require("../linter") as typeof import("../linter")).lintPlugin,
  fmt: () => (require("../formatter") as typeof import("../formatter")).fmtPlugin,
  build: () => (require("../builder") as typeof import("../builder")).buildPlugin,
  test: () => (require("../tester") as typeof import("../tester")).testPlugin,
  "generate-code": () =>
    (require("../generate-code") as typeof import("../generate-code")).generateCodePlugin,
  "find-duplicate-segments": () =>
    (require("../find-duplicate-segments") as typeof import("../find-duplicate-segments"))
      .findDuplicateSegmentsPlugin,
  "find-usage": () => (require("../find-usage") as typeof import("../find-usage")).findUsagePlugin,
  benchmark: () => (require("../benchmark") as typeof import("../benchmark")).benchmarkPlugin,
  config: () => (require("../config") as typeof import("../config")).configPlugin,
  evaluate: () => (require("../evaluate") as typeof import("../evaluate")).evaluatePlugin,
  "assess-distribution": () =>
    (require("../assess-distribution") as typeof import("../assess-distribution"))
      .assessDistributionPlugin,
  info: () => (require("../info") as typeof import("../info")).infoPlugin,
  list: () => (require("../list") as typeof import("../list")).listPlugin,
  promote: () => (require("../promoter") as typeof import("../promoter")).promotePlugin,
  diff: () => (require("../diff") as typeof import("../diff")).diffPlugin,
  convert: () => (require("../convert") as typeof import("../convert")).convertPlugin,
  execute: () => (require("../instructions") as typeof import("../instructions")).executePlugin,
  catalog: () => catalog().createCatalogPlugin(catalogRuntime()),
  editor: () => catalog().createEditorPlugin(catalogRuntime()),
  query: () => catalog().createQueryPlugin(catalogRuntime()),
};

// that load the project themselves, since its configuration may not load yet
export const commonCommands: Commands = {
  migrate: () => (require("../migrate") as typeof import("../migrate")).migratePlugin,
};
