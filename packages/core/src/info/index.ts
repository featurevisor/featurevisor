import { Dependencies } from "../dependencies";
import { getMatrixCombinations } from "../list/matrix";
import { Plugin } from "../cli";
import { getProjectSetExecutions, printSetHeader } from "../sets";
import { CLI_COLOR_CYAN, CLI_FORMAT_BOLD, colorize } from "../tester/cliFormat";
import { buildRuntimeDatafiles } from "../builder/buildRuntimeDatafiles";
import { getInheritedEnvironment } from "../builder/environments";
import { measureSchemas } from "../datasource/schemaSizes";
import { getLargestSchemas } from "../list/datafileSchemas";

const INFO_LABEL_WIDTH = "Total Variables (in features):".length;

function printInfoLine(label: string, value: string | number | boolean) {
  console.log(`  ${colorize(`${label}:`.padEnd(INFO_LABEL_WIDTH), CLI_COLOR_CYAN)} ${value}`);
}

const kilobytes = (bytes: number) => `${(bytes / 1024).toFixed(2)} kB`;

function countFeatureVariables(features: Record<string, { variablesSchema?: unknown }>): number {
  return Object.values(features).reduce((count, feature) => {
    const schemas = feature.variablesSchema;
    if (!schemas || typeof schemas !== "object") return count;
    return count + Object.keys(schemas).length;
  }, 0);
}

async function showTargetInfo(deps: Dependencies, target: string | string[]) {
  const { projectConfig } = deps;
  const environments = Array.isArray(projectConfig.environments)
    ? projectConfig.environments
    : [false as const];

  for (const environment of environments) {
    const datafiles = await buildRuntimeDatafiles(deps, {
      environment,
      target,
      revision: "info",
    });

    for (const entry of datafiles) {
      const featureVariables = countFeatureVariables(entry.datafile.features);

      console.log("");
      console.log(CLI_FORMAT_BOLD, `Target "${entry.target}"`);
      printInfoLine("Environment", environment);
      const inheritsFrom = getInheritedEnvironment(projectConfig, environment);
      if (inheritsFrom) printInfoLine("Inherits from", inheritsFrom);
      printInfoLine("Features", Object.keys(entry.datafile.features).length);
      printInfoLine("Segments", Object.keys(entry.datafile.segments).length);
      printInfoLine("Total Variables", Object.keys(entry.datafile.variables || {}).length);
      printInfoLine("Total Variables (in features)", featureVariables);
      const content = JSON.stringify(entry.datafile);
      const schemas = measureSchemas(content);
      printInfoLine("Schemas", schemas ? schemas.count : 0);
      printInfoLine("Datafile size", kilobytes(content.length));
      if (schemas) {
        printInfoLine(
          "Schemas size",
          `${kilobytes(schemas.size)} (${kilobytes(schemas.gzipSize)} gzipped)`,
        );
        printInfoLine(
          "Largest schemas",
          getLargestSchemas([schemas])
            .map(({ key, gzipSize }) => `${key} ${kilobytes(gzipSize)}`)
            .join(", ") + ", gzipped",
        );
      }
    }
  }
}

export async function showProjectInfo(deps: Dependencies) {
  const { datasource, options } = deps;

  if (options.target) {
    await showTargetInfo(deps, options.target);
    return;
  }

  console.log("");
  console.log(CLI_FORMAT_BOLD, "Project info");
  console.log("");

  const revision = await datasource.readRevision();
  printInfoLine("Revision", revision);

  console.log("");

  const attributes = await datasource.listAttributes();
  const segments = await datasource.listSegments();
  const features = await datasource.listFeatures();
  const schemas = await datasource.listSchemas();
  const targets = await datasource.listTargets();
  const variables = await datasource.listVariables();
  // a datasource from before queries, such as a custom one, keeps none
  const queries: string[] =
    typeof datasource.listQueries === "function" ? await datasource.listQueries() : [];

  let variablesCount = 0;
  for (const featureKey of features) {
    const feature = await datasource.readFeature(featureKey);

    if (feature.variablesSchema) {
      variablesCount += Object.keys(feature.variablesSchema).length;
    }
  }

  printInfoLine("Total attributes", attributes.length);
  printInfoLine("Total segments", segments.length);
  printInfoLine("Total features", features.length);
  printInfoLine("Total Variables", variables.length);
  printInfoLine("Total Variables (in features)", variablesCount);
  printInfoLine("Total schemas", schemas.length);
  printInfoLine("Total targets", targets.length);
  printInfoLine("Total queries", queries.length);

  console.log("");

  const tests = await datasource.listTests();
  printInfoLine("Total test specs", tests.length);

  let assertionsCount = 0;
  for (const test of tests) {
    const testSpec = await datasource.readTest(test);

    for (const assertion of testSpec.assertions) {
      if ("matrix" in assertion && assertion.matrix) {
        const combinations = getMatrixCombinations(assertion.matrix);
        assertionsCount += combinations.length;
      } else {
        assertionsCount += 1;
      }
    }
  }

  printInfoLine("Total assertions", assertionsCount);

  const scenarios = await datasource.listScenarios();
  printInfoLine("Total scenario specs", scenarios.length);

  let scenarioCasesCount = 0;
  for (const key of scenarios) {
    const scenario = await datasource.readScenario(key);
    scenarioCasesCount += scenario.matrix ? getMatrixCombinations(scenario.matrix).length : 1;
  }

  printInfoLine("Total scenario cases", scenarioCasesCount);
}

export const infoPlugin: Plugin = {
  command: "info",
  handler: async function ({ rootDirectoryPath, projectConfig, datasource, parsed }) {
    const executions = await getProjectSetExecutions(projectConfig, datasource, parsed.set);

    for (const execution of executions) {
      printSetHeader(projectConfig, execution.set);

      await showProjectInfo({
        rootDirectoryPath,
        projectConfig: execution.projectConfig,
        datasource: execution.datasource,
        options: parsed,
      });
    }
  },
  examples: [
    {
      command: "info",
      description: "Show project statistics",
    },
  ],
};
