import {
  getCatalogDatafiles,
  getCatalogTargetMemberships,
  reloadCatalogProject,
  resolveCatalogOverrideValue,
} from "./catalog";
import { previewPromotions } from "./promoter/preview";
import { getProjectSetExecutions } from "./sets";
import { getTestInputFingerprint, getTestInputStatePaths } from "./tester/provenance";

/** What Core gives the Catalog to build its index and datafiles, for its commands and tests */
export const catalogRuntime = {
  getTestInputFingerprint,
  getTestInputStatePaths,
  getProjectSetExecutions,
  getCatalogTargetMemberships,
  getCatalogDatafiles,
  reloadCatalogProject,
  resolveOverrideValue: resolveCatalogOverrideValue,
  previewPromotions,
  instructionsHandlerPath: require.resolve("./instructions/handler"),
  repositoryHandlerPath: require.resolve("./repository/handler"),
};
