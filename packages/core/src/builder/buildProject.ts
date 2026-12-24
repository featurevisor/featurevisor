import * as path from "path";

import { getFeaturevisorVersion } from "../utils/featurevisorVersion";
import { ProjectConfig } from "../config";
import { Datasource } from "../datasource";

import { getNextRevision } from "./revision";
import { buildDatafile, getCustomDatafile } from "./buildDatafile";
import { applyContextToDatafile } from "./applyContextToDatafile";
import type { BuildCache } from "./buildCache";
import { SCHEMA_V2, toSchemaV2 } from "./schemaV2";
import { generateHashForDatafile } from "./hashes";
import { Dependencies } from "../dependencies";
import { Plugin } from "../cli";

import type { DatafileContent, Target } from "@featurevisor/types";
import { assertProjectSetJsonSelection, getProjectSetExecutions, printSetHeader } from "../sets";
import { CLI_COLOR_CYAN, CLI_FORMAT_BOLD, CLI_FORMAT_GREEN, colorize } from "../tester/cliFormat";
import { resolveTargets } from "../targeting";
import { resolveBuildEnvironments } from "./environments";
import { parsePositiveIntegerOption } from "../cli/validation";

export interface BuildCLIOptions {
  revision?: string;
  revisionFromHash?: boolean;

  // all three together
  environment?: string;
  feature?: string;
  variable?: string;
  json?: boolean;
  pretty?: boolean;
  stateFiles?: boolean; // --no-state-files in CLI
  inflate?: number;
  datafilesDir?: string;

  target?: string | string[];
  set?: string;
}

async function buildForEnvironment({
  projectConfig,
  datasource,
  nextRevision,
  environment,
  targets,
  cliOptions,
}: {
  projectConfig: ProjectConfig;
  datasource: Datasource;
  nextRevision: string;
  environment: string | false;
  targets: Array<Target & { key: string }>;
  cliOptions: BuildCLIOptions;
}) {
  console.log("");
  if (environment !== false) {
    console.log(CLI_FORMAT_BOLD, `Environment "${environment}"`);
  }

  const existingState = await datasource.readState(environment);
  const featurevisorVersion = getFeaturevisorVersion();

  for (const target of targets) {
    console.log(`  ${colorize("Target", CLI_COLOR_CYAN)}: ${target.key}`);

    const datafileContent = await buildTargetDatafile({
      projectConfig,
      datasource,
      target,
      environment,
      existingState,
      revision: nextRevision,
      revisionFromHash: cliOptions.revisionFromHash,
      inflate: cliOptions.inflate,
      featurevisorVersion,
    });

    await datasource.writeDatafile(datafileContent, {
      environment,
      target: target.key,
      datafilesDir: cliOptions.datafilesDir,
    });
  }

  if (typeof cliOptions.stateFiles === "undefined" || cliOptions.stateFiles) {
    // write state for environment
    await datasource.writeState(environment, existingState);

    // write revision
    await datasource.writeRevision(nextRevision, cliOptions.datafilesDir);
  }
}

export async function buildTargetDatafile({
  projectConfig,
  datasource,
  target,
  environment,
  existingState,
  revision,
  revisionFromHash,
  inflate,
  featurevisorVersion,
  dependencyGraph,
  cache,
}: {
  projectConfig: ProjectConfig;
  datasource: Datasource;
  target: Target;
  environment: string | false;
  existingState: Awaited<ReturnType<Datasource["readState"]>>;
  revision: string;
  revisionFromHash?: boolean;
  inflate?: number;
  featurevisorVersion?: string;
  dependencyGraph?: Map<string, Set<string>>;
  cache?: BuildCache;
}): Promise<DatafileContent> {
  const datafileContent = await buildDatafile(
    projectConfig,
    datasource,
    {
      revision,
      revisionFromHash: target.context ? false : revisionFromHash,
      environment,
      tag: target.tag,
      compositionTargetKey: target.key,
      tags: target.tags,
      includeFeatures: target.includeFeatures,
      excludeFeatures: target.excludeFeatures,
      includeVariables: target.includeVariables,
      excludeVariables: target.excludeVariables,
      includeSchemas: target.includeSchemas,
      excludeSchemas: target.excludeSchemas,
      // Schema "2" datafiles are for the v3 SDK, which no schemas package runs beside.
      withSchemas: target.schemaVersion !== SCHEMA_V2,
      includeAnnotations: target.includeAnnotations,
      inflate,
      featurevisorVersion,
      dependencyGraph,
      cache,
    },
    existingState,
  );

  let result = datafileContent as DatafileContent;
  if (target.context) {
    result = applyContextToDatafile(result, target.context);
    if (revisionFromHash && target.schemaVersion !== SCHEMA_V2) {
      result.revision = generateHashForDatafile(result);
    }
  }

  return finishTargetDatafile(result, target, projectConfig, environment, revisionFromHash);
}

/**
 * Write the schema the target asks for. Only targets with schemaVersion "2"
 * pay for the conversion, and only they can fail it.
 */
function finishTargetDatafile(
  datafile: DatafileContent,
  target: Target | undefined,
  projectConfig: ProjectConfig,
  environment: string | false,
  revisionFromHash?: boolean,
): DatafileContent {
  if (target?.schemaVersion !== SCHEMA_V2) return datafile;
  const converted = toSchemaV2(datafile, {
    stringify: projectConfig.stringify,
    targetKey: target.key,
    environment,
  });
  if (revisionFromHash) converted.revision = generateHashForDatafile(converted);
  return converted;
}

export async function buildProject(deps: Dependencies, cliOptions: BuildCLIOptions = {}) {
  if (cliOptions.inflate !== undefined) {
    cliOptions = {
      ...cliOptions,
      inflate: parsePositiveIntegerOption("--inflate", cliOptions.inflate, 1),
    };
  }
  const { projectConfig, datasource } = deps;
  const environments = resolveBuildEnvironments(
    projectConfig,
    cliOptions.environment,
    cliOptions.json,
  );

  /**
   * JSON builds do not write to disk. Datafiles go to stdout.
   *
   * This is ideally for test runners in other languages,
   * when they wish to get datafile for a single feature and/or environment,
   * so they can run tests against their own SDKs in other languages.
   *
   * This way we centralize the datafile generation in one place,
   * while tests can be run anywhere else.
   */
  if (cliOptions.json) {
    const environment = environments[0];

    const targets = await resolveTargets(datasource, cliOptions.target, {
      defaultToAll: false,
      requireTargets: false,
    });
    if (targets.length > 1) {
      throw new Error("Only one --target can be used with --json or --print.");
    }
    const target = targets[0];

    let datafileContent = await getCustomDatafile({
      featureKey: cliOptions.feature,
      variableKey: cliOptions.variable,
      environment,
      projectConfig,
      datasource,
      revision: cliOptions.revision,
      inflate: cliOptions.inflate,
      tag: target?.tag,
      tags: target?.tags,
      includeFeatures: target?.includeFeatures,
      excludeFeatures: target?.excludeFeatures,
      includeVariables: target?.includeVariables,
      excludeVariables: target?.excludeVariables,
      // Without a target it holds every schema, as it does every feature and variable, so a test
      // runner in another language finds the schema a spec without a target names.
      includeSchemas: target ? target.includeSchemas : ["*"],
      excludeSchemas: target?.excludeSchemas,
      withSchemas: target?.schemaVersion !== SCHEMA_V2,
      includeAnnotations: target?.includeAnnotations,
      featurevisorVersion: getFeaturevisorVersion(),
      revisionFromHash: target?.context ? false : cliOptions.revisionFromHash,
    });

    if (target?.context) {
      datafileContent = applyContextToDatafile(datafileContent as DatafileContent, target.context);
      if (cliOptions.revisionFromHash && target.schemaVersion !== SCHEMA_V2) {
        datafileContent.revision = generateHashForDatafile(datafileContent);
      }
    }
    datafileContent = finishTargetDatafile(
      datafileContent as DatafileContent,
      target,
      projectConfig,
      environment,
      cliOptions.revisionFromHash,
    );

    if (cliOptions.pretty) {
      console.log(JSON.stringify(datafileContent, null, 2));
    } else {
      console.log(JSON.stringify(datafileContent));
    }

    return;
  }

  /**
   * Regular build process that writes to disk.
   */
  const targets = await resolveTargets(datasource, cliOptions.target);

  const currentRevision = await datasource.readRevision();
  console.log("");
  console.log(CLI_FORMAT_BOLD, "Building Featurevisor datafiles");
  console.log(`  Current revision: ${currentRevision}`);

  const nextRevision =
    (cliOptions.revision && cliOptions.revision.toString()) || getNextRevision(currentRevision);

  for (const environment of environments) {
    await buildForEnvironment({
      projectConfig,
      datasource,
      nextRevision,
      environment,
      targets,
      cliOptions,
    });
  }

  console.log("");
  console.log(CLI_FORMAT_GREEN, "Datafiles built");
  console.log(CLI_FORMAT_BOLD, `Latest revision: ${nextRevision}`);
}

export async function buildProjectSets(deps: Dependencies, cliOptions: BuildCLIOptions = {}) {
  if (cliOptions.inflate !== undefined) {
    cliOptions = {
      ...cliOptions,
      inflate: parsePositiveIntegerOption("--inflate", cliOptions.inflate, 1),
    };
  }
  const { projectConfig, datasource } = deps;
  resolveBuildEnvironments(projectConfig, cliOptions.environment, cliOptions.json);

  assertProjectSetJsonSelection(projectConfig, cliOptions.set, cliOptions.json);

  const executions = await getProjectSetExecutions(projectConfig, datasource, cliOptions.set);
  const currentRevision = await datasource.readRevision();
  const nextRevision =
    (cliOptions.revision && cliOptions.revision.toString()) || getNextRevision(currentRevision);

  if (projectConfig.sets && !cliOptions.json) {
    console.log("");
    console.log(CLI_FORMAT_BOLD, "Building Featurevisor sets");
    console.log(`  Sets: ${executions.map((execution) => execution.set).join(", ")}`);
    console.log(`  Current project revision: ${currentRevision}`);
  }

  for (const execution of executions) {
    printSetHeader(projectConfig, execution.set, cliOptions.json);

    const executionCliOptions =
      projectConfig.sets && cliOptions.datafilesDir
        ? {
            ...cliOptions,
            datafilesDir: path.join(cliOptions.datafilesDir, execution.set),
          }
        : cliOptions;

    await buildProject(
      {
        ...deps,
        projectConfig: execution.projectConfig,
        datasource: execution.datasource,
      },
      {
        ...executionCliOptions,
        revision: projectConfig.sets ? nextRevision : cliOptions.revision,
      },
    );
  }

  if (
    projectConfig.sets &&
    !cliOptions.json &&
    (typeof cliOptions.stateFiles === "undefined" || cliOptions.stateFiles) &&
    !cliOptions.revision
  ) {
    await datasource.writeRevision(nextRevision, cliOptions.datafilesDir);
    console.log("");
    console.log(CLI_FORMAT_GREEN, "Featurevisor sets built");
    console.log(CLI_FORMAT_BOLD, `Latest project revision: ${nextRevision}`);
  }
}

export const buildPlugin: Plugin = {
  command: "build",
  handler: async function ({ rootDirectoryPath, projectConfig, datasource, parsed }) {
    if (parsed.print) {
      parsed.json = true;
    }

    await buildProjectSets(
      {
        rootDirectoryPath,
        projectConfig,
        datasource,
        options: parsed,
      },
      parsed as BuildCLIOptions,
    );
  },
  examples: [
    {
      command: "build",
      description: "Build datafiles for every target, per environment when configured",
    },
    {
      command: "build --revision=123",
      description: "Build datafiles starting with revision value as 123",
    },
    {
      command: "build --environment=production",
      description: "With environments configured: build datafiles for production",
    },
    {
      command: "build --print --feature=showCookieBanner --target=all",
      description: "Print a datafile for a feature",
    },
    {
      command: "build --print --pretty",
      description: "Print a formatted datafile",
    },
    {
      command: "build --no-state-files",
      description: "Build datafiles without writing state files",
    },
  ],
};
