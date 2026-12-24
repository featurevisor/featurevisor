import * as path from "path";

import type { BucketBy, MetadataKind } from "@featurevisor/types";
import { Parser, parsers } from "@featurevisor/parsers";

import { FilesystemAdapter } from "../datasource/filesystemAdapter";
import type { Plugin } from "../cli";
import { CLI_COLOR_CYAN, CLI_FORMAT_BOLD, colorize } from "../tester/cliFormat";
import { comparisonOperators } from "../linter/comparisonOperators";
import { assertNoGroupDefinitions, REMOVED_GROUPS_MESSAGE } from "./removedGroups";
import { assertAllowedConditions } from "./allowedConditions";
import type { AllowedConditions } from "./allowedConditions";
import { assertEnvironmentSettings } from "./environmentSettings";
import type { InheritEnvironments } from "./environmentSettings";
import { assertMetadataSettings } from "./metadataSettings";
import type { MetadataSchema } from "./metadataSettings";

export const FEATURES_DIRECTORY_NAME = "features";
export const SEGMENTS_DIRECTORY_NAME = "segments";
export const ATTRIBUTES_DIRECTORY_NAME = "attributes";
export const SCHEMAS_DIRECTORY_NAME = "schemas";
export const VARIABLES_DIRECTORY_NAME = "variables";
export const TARGETS_DIRECTORY_NAME = "targets";
export const TESTS_DIRECTORY_NAME = "tests";
export const QUERIES_DIRECTORY_NAME = "queries";
export const STATE_DIRECTORY_NAME = ".featurevisor";
export const DATAFILES_DIRECTORY_NAME = "datafiles";
export const DATAFILE_NAME_PATTERN = "featurevisor-%s.json";
export const REVISION_FILE_NAME = "REVISION";
export const CATALOG_DIRECTORY_NAME = "catalog";
export const SETS_DIRECTORY_NAME = "sets";

export const CONFIG_MODULE_NAME = "featurevisor.config.js";
export const ROOT_DIR_PLACEHOLDER = "<rootDir>";

export const DEFAULT_NAMESPACE_CHARACTER = ".";
export const DEFAULT_TAGS = ["all"];
export const DEFAULT_RESERVED_KEYS = ["feature", "variation", "variable"];
export const DEFAULT_BUCKET_BY_ATTRIBUTE = "userId";
export const DEFAULT_SETS = false;

export const DEFAULT_PRETTY_STATE = true;
export const DEFAULT_PRETTY_DATAFILE = false;

export const DEFAULT_PARSER: Parser = "yml";

/** How schemas read what people enter: the `blank` and `trim` of every field that has none. */
export interface SchemaInputConfig {
  blank?: "absent" | "value";
  trim?: boolean;
}

export const DEFAULT_SCHEMA_INPUT: Required<SchemaInputConfig> = { blank: "absent", trim: false };

export interface ProjectConfig {
  promotionFlows?: Array<{
    from: string;
    to: string;
  }>;
  namespaceCharacter: string;
  featuresDirectoryPath: string;
  segmentsDirectoryPath: string;
  attributesDirectoryPath: string;
  schemasDirectoryPath: string;
  variablesDirectoryPath: string;
  targetsDirectoryPath: string;
  testsDirectoryPath: string;
  /** Queries kept in the project, run by key and listed on the Catalog's Query page */
  queriesDirectoryPath: string;
  stateDirectoryPath: string;
  datafilesDirectoryPath: string;
  datafileNamePattern: string;
  revisionFileName: string;
  catalogDirectoryPath: string;
  catalogBasePath?: string;
  setsDirectoryPath: string;
  /**
   * Shows the project's sets as environments of one project in the Catalog, for a project that
   * keeps each environment in a set of its own. Nothing but the Catalog reads it. Without it the
   * Catalog keeps sets apart. Defaults to false.
   */
  catalogSetsAsEnvironments?: boolean;

  environments?: string[];
  /**
   * Environments that use another environment's `rules`, `force`, `expose` and `overrides`
   * wherever a definition leaves theirs out, one level deep.
   */
  inheritEnvironments?: InheritEnvironments;
  /** Environments every feature's `rules` must write out, if only as an empty list. */
  requireRulesIn?: string[];
  /** Environments every global variable's `overrides` must write out, if only as an empty list. */
  requireOverridesIn?: string[];
  /** Validates the `metadata` of every definition, and declares the project's deadline types. */
  metadataSchema?: MetadataSchema;
  /** Kinds of definition that must have `metadata`, archived ones apart. */
  requireMetadataIn?: MetadataKind[];
  sets: boolean;
  tags: string[];
  reservedKeys?: string[];

  adapter: any; // @NOTE: type this properly later
  plugins: Plugin[];

  defaultBucketBy: BucketBy;
  parser: Parser;

  prettyState: boolean;
  prettyDatafile: boolean;
  stringify: boolean;
  /** Resolve ordinary global override mutations during building. Defaults to true. */
  precomputeMutations?: boolean;
  /** Comparison operators forbidden in authored conditions, requirements and checks. */
  disallowOperators?: string[];
  allowFeatureAndVariableKeyCollisions?: boolean;
  requireOverrideKeysInFeatures?: boolean;
  /** Kinds of condition each location accepts. An omitted location accepts every kind. */
  allowedConditions?: AllowedConditions;
  /**
   * Allows expressions as strings in `conditions`. Lint reports them while it is false.
   * Every other command reads them either way. Defaults to false.
   */
  conditionExpressions?: boolean;
  /**
   * Writes each condition in its simplest form that evaluates the same: `fmt` simplifies as
   * with `--simplify`, and promote writes the conditions it changes that way. Defaults to false.
   */
  simplifyConditions?: boolean;
  /**
   * A regular expression every message and title in a schema must match, such as one for
   * translation keys, so lint reports a sentence written where a key belongs. Any text passes
   * without it.
   */
  schemaMessagePattern?: string;
  /**
   * How schemas read what people enter, on every field that does not say for itself. `blank` is
   * `absent` by default, so an input left empty counts as missing, as a browser's `required`
   * reads it, and `value` reads `null`, `NaN` and empty text like any other value. `trim`, off
   * by default, reads text without the white space around it.
   */
  schemaInput?: SchemaInputConfig;

  enforceCatchAllRule?: boolean;
  maxVariableStringLength?: number;
  maxVariableArrayStringifiedLength?: number;
  maxVariableObjectStringifiedLength?: number;
  maxVariableJSONStringifiedLength?: number;
}

// rootDirectoryPath: path to the root directory of the project (without ending with a slash)
export function getProjectConfig(rootDirectoryPath: string): ProjectConfig {
  const baseConfig: ProjectConfig = {
    environments: undefined,
    inheritEnvironments: undefined,
    requireRulesIn: undefined,
    requireOverridesIn: undefined,
    metadataSchema: undefined,
    requireMetadataIn: undefined,
    sets: DEFAULT_SETS,
    promotionFlows: undefined,
    namespaceCharacter: DEFAULT_NAMESPACE_CHARACTER,
    tags: DEFAULT_TAGS,
    reservedKeys: [...DEFAULT_RESERVED_KEYS],
    defaultBucketBy: "userId",

    parser: DEFAULT_PARSER,

    prettyState: DEFAULT_PRETTY_STATE,
    prettyDatafile: DEFAULT_PRETTY_DATAFILE,
    stringify: true,
    precomputeMutations: true,
    disallowOperators: [],
    allowFeatureAndVariableKeyCollisions: false,
    requireOverrideKeysInFeatures: false,
    allowedConditions: undefined,
    conditionExpressions: false,
    simplifyConditions: false,
    schemaMessagePattern: undefined,
    schemaInput: DEFAULT_SCHEMA_INPUT,

    adapter: FilesystemAdapter,

    featuresDirectoryPath: path.join(rootDirectoryPath, FEATURES_DIRECTORY_NAME),
    setsDirectoryPath: path.join(rootDirectoryPath, SETS_DIRECTORY_NAME),
    segmentsDirectoryPath: path.join(rootDirectoryPath, SEGMENTS_DIRECTORY_NAME),
    attributesDirectoryPath: path.join(rootDirectoryPath, ATTRIBUTES_DIRECTORY_NAME),
    schemasDirectoryPath: path.join(rootDirectoryPath, SCHEMAS_DIRECTORY_NAME),
    variablesDirectoryPath: path.join(rootDirectoryPath, VARIABLES_DIRECTORY_NAME),
    targetsDirectoryPath: path.join(rootDirectoryPath, TARGETS_DIRECTORY_NAME),
    testsDirectoryPath: path.join(rootDirectoryPath, TESTS_DIRECTORY_NAME),
    queriesDirectoryPath: path.join(rootDirectoryPath, QUERIES_DIRECTORY_NAME),
    stateDirectoryPath: path.join(rootDirectoryPath, STATE_DIRECTORY_NAME),
    datafilesDirectoryPath: path.join(rootDirectoryPath, DATAFILES_DIRECTORY_NAME),
    datafileNamePattern: DATAFILE_NAME_PATTERN,
    revisionFileName: REVISION_FILE_NAME,
    catalogDirectoryPath: path.join(rootDirectoryPath, CATALOG_DIRECTORY_NAME),
    catalogBasePath: "/",
    catalogSetsAsEnvironments: false,

    enforceCatchAllRule: false,
    plugins: [],

    maxVariableStringLength: undefined,
    maxVariableArrayStringifiedLength: undefined,
    maxVariableObjectStringifiedLength: undefined,
    maxVariableJSONStringifiedLength: undefined,
  };

  const configModulePath = path.join(rootDirectoryPath, CONFIG_MODULE_NAME);
  const customConfig = require(configModulePath);

  const mergedConfig = {};

  Object.keys(baseConfig).forEach((key) => {
    mergedConfig[key] =
      typeof customConfig[key] !== "undefined" ? customConfig[key] : baseConfig[key];

    if (
      key !== "catalogBasePath" &&
      key.endsWith("Path") &&
      mergedConfig[key].indexOf(ROOT_DIR_PLACEHOLDER) !== -1
    ) {
      mergedConfig[key] = mergedConfig[key].replace(ROOT_DIR_PLACEHOLDER, rootDirectoryPath);
    }
  });

  const finalConfig = mergedConfig as ProjectConfig;

  if ("groupsDirectoryPath" in customConfig) {
    throw new Error(`${REMOVED_GROUPS_MESSAGE} Remove groupsDirectoryPath from configuration.`);
  }
  assertNoGroupDefinitions(path.join(rootDirectoryPath, "groups"));

  if (typeof finalConfig.parser === "string") {
    const allowedParsers = Object.keys(parsers);
    if (allowedParsers.indexOf(finalConfig.parser) === -1) {
      throw new Error(`Invalid parser: ${finalConfig.parser}`);
    }

    finalConfig.parser = parsers[finalConfig.parser];
  }

  const parser = finalConfig.parser;
  if (!parser || typeof parser !== "object" || Array.isArray(parser)) {
    throw new Error("Invalid parser: expected a built-in parser name or a custom parser object.");
  }
  if (typeof parser.extension !== "string" || parser.extension.trim().length === 0) {
    throw new Error("Invalid custom parser: extension must be a nonempty string.");
  }
  if (typeof parser.parse !== "function") {
    throw new Error("Invalid custom parser: parse must be a function.");
  }
  if (typeof parser.stringify !== "function") {
    throw new Error(
      "Invalid custom parser: stringify must be a function. It is required when writing definitions, including promotions.",
    );
  }
  if (parser.format !== undefined && typeof parser.format !== "function") {
    throw new Error(
      "Invalid custom parser: format must be a function when given. featurevisor fmt calls it to lay out the parser's files.",
    );
  }
  if (parser.listComments !== undefined && typeof parser.listComments !== "function") {
    throw new Error(
      "Invalid custom parser: listComments must be a function when given. featurevisor fmt calls it to check that formatting keeps every comment.",
    );
  }

  if (typeof finalConfig.sets !== "boolean") {
    throw new Error(`Invalid sets: ${finalConfig.sets}. It must be a boolean.`);
  }

  if (
    typeof finalConfig.catalogBasePath !== "string" ||
    !/^(?:\/|\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\/?)$/.test(finalConfig.catalogBasePath) ||
    finalConfig.catalogBasePath
      .split("/")
      .some((component) => component === "." || component === "..")
  ) {
    throw new Error(
      "Invalid catalogBasePath: use an absolute URL path such as / or /flags.web/ with letters, numbers, dots, underscores and hyphens. Whole . and .. components are not allowed.",
    );
  }
  finalConfig.catalogBasePath = finalConfig.catalogBasePath.replace(/\/$/, "") + "/";

  if (typeof finalConfig.catalogSetsAsEnvironments !== "boolean") {
    throw new Error(
      `Invalid catalogSetsAsEnvironments: ${finalConfig.catalogSetsAsEnvironments}. It must be a boolean.`,
    );
  }
  if (finalConfig.catalogSetsAsEnvironments && !finalConfig.sets) {
    throw new Error(
      "Invalid catalogSetsAsEnvironments: the project has no sets to show as environments. Add sets: true, or remove it.",
    );
  }
  if (finalConfig.catalogSetsAsEnvironments && finalConfig.environments !== undefined) {
    throw new Error(
      "Invalid catalogSetsAsEnvironments: each set stands for one environment, so the project cannot have environments as well. Remove one of the two.",
    );
  }

  if (typeof finalConfig.precomputeMutations !== "boolean") {
    throw new Error(
      `Invalid precomputeMutations: ${finalConfig.precomputeMutations}. It must be a boolean.`,
    );
  }

  if (!Array.isArray(finalConfig.disallowOperators)) {
    throw new Error("Invalid disallowOperators: expected an array of comparison operator names.");
  }
  finalConfig.disallowOperators.forEach((operator: unknown, index: number) => {
    if (typeof operator !== "string" || !comparisonOperators.includes(operator)) {
      throw new Error(
        `Invalid disallowOperators[${index}]: ${String(operator)}. Expected an exact known comparison operator name.`,
      );
    }
  });

  if (typeof finalConfig.allowFeatureAndVariableKeyCollisions !== "boolean") {
    throw new Error(
      `Invalid allowFeatureAndVariableKeyCollisions: ${finalConfig.allowFeatureAndVariableKeyCollisions}. It must be a boolean.`,
    );
  }

  if (typeof finalConfig.requireOverrideKeysInFeatures !== "boolean") {
    throw new Error(
      `Invalid requireOverrideKeysInFeatures: ${finalConfig.requireOverrideKeysInFeatures}. It must be a boolean.`,
    );
  }

  if (typeof finalConfig.allowedConditions !== "undefined") {
    assertAllowedConditions(finalConfig.allowedConditions);
  }

  if (typeof finalConfig.conditionExpressions !== "boolean") {
    throw new Error(
      `Invalid conditionExpressions: ${finalConfig.conditionExpressions}. It must be a boolean.`,
    );
  }

  if (typeof finalConfig.simplifyConditions !== "boolean") {
    throw new Error(
      `Invalid simplifyConditions: ${finalConfig.simplifyConditions}. It must be a boolean.`,
    );
  }

  if (finalConfig.schemaMessagePattern !== undefined) {
    const { schemaMessagePattern } = finalConfig;
    try {
      if (typeof schemaMessagePattern !== "string" || schemaMessagePattern === "") throw undefined;
      new RegExp(schemaMessagePattern, "u");
    } catch (error) {
      throw new Error(
        `Invalid schemaMessagePattern: ${schemaMessagePattern}. It must be a regular expression as text, such as "^[a-z][A-Za-z0-9]*(\\.[A-Za-z0-9]+)+$" for translation keys.${error instanceof Error ? ` ${error.message}` : ""}`,
      );
    }
  }

  const { schemaInput } = finalConfig;
  const knownInput: Record<string, unknown[]> = { blank: ["absent", "value"], trim: [true, false] };
  if (
    !schemaInput ||
    typeof schemaInput !== "object" ||
    Object.entries(schemaInput).some(
      ([key, value]) => !Object.keys(knownInput).includes(key) || !knownInput[key].includes(value),
    )
  ) {
    throw new Error(
      `Invalid schemaInput: ${JSON.stringify(schemaInput)}. It takes \`blank\`, "absent" or "value", and \`trim\`, true or false, such as { blank: "absent", trim: true }.`,
    );
  }
  finalConfig.schemaInput = { ...DEFAULT_SCHEMA_INPUT, ...schemaInput };

  if (!Array.isArray(finalConfig.reservedKeys)) {
    throw new Error(
      `Invalid reservedKeys: ${finalConfig.reservedKeys}. It must be an array of unique, non-empty strings.`,
    );
  }

  const seenReservedKeys = new Set<string>();
  finalConfig.reservedKeys.forEach((reservedKey: unknown, index: number) => {
    if (
      typeof reservedKey !== "string" ||
      reservedKey.length === 0 ||
      reservedKey.trim() !== reservedKey
    ) {
      throw new Error(
        `Invalid reservedKeys[${index}]: ${reservedKey}. It must be a non-empty string without surrounding whitespace.`,
      );
    }
    if (seenReservedKeys.has(reservedKey)) {
      throw new Error(`Invalid reservedKeys: duplicate key "${reservedKey}".`);
    }
    seenReservedKeys.add(reservedKey);
  });

  if (typeof finalConfig.environments !== "undefined") {
    if (!Array.isArray(finalConfig.environments)) {
      throw new Error(
        `Invalid environments: ${finalConfig.environments}. It must be an array of strings when defined.`,
      );
    }

    if (finalConfig.environments.length === 0) {
      throw new Error(
        "Invalid environments: omit environments for a project without environments.",
      );
    }
    const seenEnvironments = new Set<string>();
    finalConfig.environments.forEach((environment: unknown, index: number) => {
      if (typeof environment !== "string") {
        throw new Error(`Invalid environments[${index}]: ${environment}. It must be a string.`);
      }
      if (!environment.length || environment.trim() !== environment) {
        throw new Error(
          `Invalid environments[${index}]: expected a nonempty name without surrounding whitespace.`,
        );
      }
      if (seenEnvironments.has(environment)) {
        throw new Error(`Invalid environments: duplicate name "${environment}".`);
      }
      seenEnvironments.add(environment);
    });
  }

  assertEnvironmentSettings(finalConfig);
  assertMetadataSettings(finalConfig);

  if (
    typeof finalConfig.namespaceCharacter !== "string" ||
    finalConfig.namespaceCharacter.length === 0
  ) {
    throw new Error(
      `Invalid namespaceCharacter: ${finalConfig.namespaceCharacter}. It must be a non-empty string.`,
    );
  }

  if (typeof finalConfig.promotionFlows !== "undefined") {
    if (!Array.isArray(finalConfig.promotionFlows)) {
      throw new Error(
        `Invalid promotionFlows: ${finalConfig.promotionFlows}. It must be an array.`,
      );
    }

    finalConfig.promotionFlows.forEach((entry: any, index: number) => {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
        throw new Error(
          `Invalid promotionFlows[${index}]: ${entry}. Each entry must be an object with exactly "from" and "to" string fields.`,
        );
      }

      const keys = Object.keys(entry).sort();

      if (keys.length !== 2 || keys[0] !== "from" || keys[1] !== "to") {
        throw new Error(
          `Invalid promotionFlows[${index}]: ${JSON.stringify(entry)}. Each entry must contain exactly "from" and "to".`,
        );
      }

      if (typeof entry.from !== "string" || typeof entry.to !== "string") {
        throw new Error(
          `Invalid promotionFlows[${index}]: ${JSON.stringify(entry)}. "from" and "to" must be strings.`,
        );
      }
    });
  }

  return finalConfig as ProjectConfig;
}

export function getProjectConfigForSet(projectConfig: ProjectConfig, set: string): ProjectConfig {
  const setRootDirectoryPath = path.join(projectConfig.setsDirectoryPath, set);
  assertNoGroupDefinitions(path.join(setRootDirectoryPath, "groups"));

  return {
    ...projectConfig,
    featuresDirectoryPath: path.join(setRootDirectoryPath, FEATURES_DIRECTORY_NAME),
    segmentsDirectoryPath: path.join(setRootDirectoryPath, SEGMENTS_DIRECTORY_NAME),
    attributesDirectoryPath: path.join(setRootDirectoryPath, ATTRIBUTES_DIRECTORY_NAME),
    schemasDirectoryPath: path.join(setRootDirectoryPath, SCHEMAS_DIRECTORY_NAME),
    variablesDirectoryPath: path.join(setRootDirectoryPath, VARIABLES_DIRECTORY_NAME),
    targetsDirectoryPath: path.join(setRootDirectoryPath, TARGETS_DIRECTORY_NAME),
    testsDirectoryPath: path.join(setRootDirectoryPath, TESTS_DIRECTORY_NAME),
    queriesDirectoryPath: path.join(setRootDirectoryPath, QUERIES_DIRECTORY_NAME),
    stateDirectoryPath: path.join(projectConfig.stateDirectoryPath, SETS_DIRECTORY_NAME, set),
    datafilesDirectoryPath: path.join(projectConfig.datafilesDirectoryPath, set),
  };
}

export interface ShowProjectConfigOptions {
  json?: boolean;
  pretty?: boolean;
}

export function showProjectConfig(
  projectConfig: ProjectConfig,
  options: ShowProjectConfigOptions = {},
) {
  if (options.json) {
    console.log(
      options.pretty ? JSON.stringify(projectConfig, null, 2) : JSON.stringify(projectConfig),
    );

    return;
  }

  console.log("");
  console.log(CLI_FORMAT_BOLD, "Project configuration");
  console.log("");

  const keys = Object.keys(projectConfig);
  const longestKeyLength = keys.reduce((acc, key) => (key.length > acc ? key.length : acc), 0);
  const ignoreKeys = ["adapter", "parser"];

  for (const key of keys) {
    if (ignoreKeys.indexOf(key) !== -1) {
      continue;
    }

    const value = projectConfig[key];
    console.log(
      `  ${colorize(key.padEnd(longestKeyLength, " "), CLI_COLOR_CYAN)}: ${
        value && typeof value === "object" && !Array.isArray(value) ? JSON.stringify(value) : value
      }`,
    );
  }
}

export const configPlugin: Plugin = {
  command: "config",
  handler: async ({ rootDirectoryPath, parsed }) => {
    const projectConfig = getProjectConfig(rootDirectoryPath);
    showProjectConfig(projectConfig, {
      json: parsed.json,
      pretty: parsed.pretty,
    });
  },
  examples: [
    {
      command: "config",
      description: "Show the project configuration",
    },
    {
      command: "config --json",
      description: "Show the project configuration as JSON",
    },
    {
      command: "config --json --pretty",
      description: "Show the project configuration as formatted JSON",
    },
  ],
};
