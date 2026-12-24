import * as path from "path";
import { setImmediate as nextTurn } from "timers/promises";
import { promisify } from "util";
import { gzip } from "zlib";

import type { DatafileContent, Target } from "@featurevisor/types";

import { BuildCache } from "./builder/buildCache";
import { buildTargetDatafile } from "./builder/buildProject";
import { buildDatafile, resolveVariableOverrideValue } from "./builder/buildDatafile";
import { convertDatafileToSchemaV2, SCHEMA_V2 } from "./builder/schemaV2";
import { CONFIG_MODULE_NAME, getProjectConfig, type ProjectConfig } from "./config";
import { Datasource } from "./datasource";
import { buildDependencyGraph } from "./datasource/dependencies";
import { targetIncludesFeature, targetIncludesVariable } from "./targeting";

const compress = promisify(gzip);

/** What features are built into, for as long as a project keeps its configuration */
const buildCaches = new WeakMap<ProjectConfig, BuildCache>();

function getBuildCache(projectConfig: ProjectConfig) {
  let cache = buildCaches.get(projectConfig);
  if (!cache) buildCaches.set(projectConfig, (cache = new BuildCache()));
  return cache;
}

export async function getCatalogTargetMemberships(
  projectConfig: ProjectConfig,
  datasource: Datasource,
) {
  const environments: Array<string | false> = Array.isArray(projectConfig.environments)
    ? projectConfig.environments
    : [false];
  const memberships: Record<
    string,
    {
      features: string[];
      variables: string[];
      /** Segments the datafile carries, needed by its features and variables. */
      segments: string[];
      /** Schemas the datafile carries for @featurevisor/schemas, with those they reference. */
      schemas: string[];
      /** Members the Target does not select, held only because selected entities need them. */
      dependencyFeatures: string[];
      dependencyVariables: string[];
      /** Estimated size of each environment's datafile, formatted as the project configures. */
      datafiles: Array<{ environment: string | null; bytes: number; gzipBytes: number }>;
    }
  > = {};

  // Built once for every Target and environment, since it depends only on definitions.
  const dependencyGraph = await buildDependencyGraph(datasource);
  const compressing: Array<Promise<void>> = [];

  for (const targetKey of await datasource.listTargets()) {
    const target: Target = await datasource.readTarget(targetKey);
    const features = new Set<string>();
    const variables = new Set<string>();
    const segments = new Set<string>();
    const schemas = new Set<string>();
    const datafiles: Array<{ environment: string | null; bytes: number; gzipBytes: number }> = [];

    for (const environment of environments) {
      // Other work gets a turn between datafiles, such as reading Git history
      await nextTurn();
      // Membership comes from the selection, so a schema "2" target is built as schema
      // "4" here. Its converted segments are an encoding, not members.
      const datafile = await buildTargetDatafile({
        projectConfig,
        datasource,
        target: { ...target, schemaVersion: undefined },
        environment,
        existingState: await datasource.readState(environment),
        revision: "catalog",
        dependencyGraph,
        cache: getBuildCache(projectConfig),
      });
      // Measure what is served: the converted datafile, when the conversion succeeds.
      const converted =
        target.schemaVersion === SCHEMA_V2
          ? convertDatafileToSchemaV2(datafile, { stringify: projectConfig.stringify })
          : undefined;
      const served = converted && !converted.issues.length ? converted.datafile : datafile;

      // An estimate: the revision is synthetic, and hosts may compress differently. It does
      // follow the project's own datafile formatting.
      const serialized = Buffer.from(
        projectConfig.prettyDatafile ? JSON.stringify(served, null, 2) : JSON.stringify(served),
      );
      const size = {
        environment: environment === false ? null : environment,
        bytes: serialized.byteLength,
        gzipBytes: 0,
      };
      datafiles.push(size);
      // On another thread, while the next datafile is built
      compressing.push(
        compress(serialized).then(({ byteLength }) => {
          size.gzipBytes = byteLength;
        }),
      );

      Object.keys(datafile.features).forEach((key) => features.add(key));
      Object.keys(datafile.variables || {}).forEach((key) => variables.add(key));
      Object.keys(datafile.segments || {}).forEach((key) => segments.add(key));
      Object.keys(datafile.schemas || {}).forEach((key) => schemas.add(key));
    }

    const sorted = (values: Iterable<string>) =>
      Array.from(values).sort((left, right) => left.localeCompare(right));
    const dependencyFeatures: string[] = [];
    for (const key of features) {
      if (!targetIncludesFeature(target, key, await datasource.readFeature(key)))
        dependencyFeatures.push(key);
    }
    const dependencyVariables: string[] = [];
    for (const key of variables) {
      if (!targetIncludesVariable(target, key, await datasource.readVariable(key)))
        dependencyVariables.push(key);
    }

    memberships[targetKey] = {
      features: sorted(features),
      variables: sorted(variables),
      segments: sorted(segments),
      schemas: sorted(schemas),
      dependencyFeatures: sorted(dependencyFeatures),
      dependencyVariables: sorted(dependencyVariables),
      datafiles,
    };
  }

  await Promise.all(compressing);
  return memberships;
}

/**
 * The whole project's datafile for each environment, as `featurevisor evaluate` builds it without
 * a Target, for the Catalog to evaluate features and global variables with the real SDK. Built
 * from the saved allocation state, which this never writes.
 */
export async function getCatalogDatafiles(
  projectConfig: ProjectConfig,
  datasource: Datasource,
  /** Only these, by name or null without environments, as a report from the CLI asks */
  only?: Array<string | null>,
): Promise<Array<{ environment: string | null; datafile: DatafileContent }>> {
  const environments: Array<string | false> = Array.isArray(projectConfig.environments)
    ? projectConfig.environments
    : [false];
  const datafiles: Array<{ environment: string | null; datafile: DatafileContent }> = [];
  const dependencyGraph =
    environments.length > 1 ? await buildDependencyGraph(datasource) : undefined;
  for (const environment of environments) {
    if (only && !only.includes(environment || null)) continue;
    datafiles.push({
      environment: environment === false ? null : environment,
      datafile: await buildDatafile(
        projectConfig,
        datasource,
        {
          revision: "catalog",
          environment,
          dependencyGraph,
          cache: getBuildCache(projectConfig),
        },
        await datasource.readState(environment),
      ),
    });
  }
  return datafiles;
}

export async function reloadCatalogProject(rootDirectoryPath: string) {
  const configModulePath = require.resolve(path.join(rootDirectoryPath, CONFIG_MODULE_NAME));
  delete require.cache[configModulePath];

  const projectConfig = getProjectConfig(rootDirectoryPath);
  return {
    projectConfig,
    datasource: new Datasource(projectConfig, rootDirectoryPath),
  };
}

/** Resolve one global override step for Catalog accumulation previews. */
export function resolveCatalogOverrideValue(variable: any, override: any, baseValue: any) {
  return resolveVariableOverrideValue(variable, override, baseValue);
}
