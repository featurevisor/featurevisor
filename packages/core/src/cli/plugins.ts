import type { Plugin } from "./cli";
import { createCatalogPlugin, createQueryPlugin } from "@featurevisor/catalog";

import { initPlugin } from "../init";
import { lintPlugin } from "../linter";
import { buildPlugin } from "../builder";
import { testPlugin } from "../tester";
import { generateCodePlugin } from "../generate-code";
import { findDuplicateSegmentsPlugin } from "../find-duplicate-segments";
import { findUsagePlugin } from "../find-usage";
import { benchmarkPlugin } from "../benchmark";
import { configPlugin } from "../config";
import { evaluatePlugin } from "../evaluate";
import { assessDistributionPlugin } from "../assess-distribution";
import { infoPlugin } from "../info";
import { listPlugin } from "../list";
import { promotePlugin } from "../promoter";
import { diffPlugin } from "../diff";
import { fmtPlugin } from "../formatter";
import { migratePlugin } from "../migrate";
import { convertPlugin } from "../convert";
import { executePlugin } from "../instructions";
import { catalogRuntime } from "../catalogRuntime";

// that do not require an existing project
export const nonProjectPlugins: Plugin[] = [initPlugin];

// that require an existing Featurevisor project
export const projectBasedPlugins: Plugin[] = [
  lintPlugin,
  fmtPlugin,
  buildPlugin,
  testPlugin,
  generateCodePlugin,
  findDuplicateSegmentsPlugin,
  findUsagePlugin,
  benchmarkPlugin,
  configPlugin,
  evaluatePlugin,
  assessDistributionPlugin,
  infoPlugin,
  listPlugin,
  promotePlugin,
  diffPlugin,
  convertPlugin,
  executePlugin,
  createCatalogPlugin(catalogRuntime),
  createQueryPlugin(catalogRuntime),
];

// that load the project themselves, since its configuration may not load yet
export const commonPlugins: Plugin[] = [migratePlugin];
