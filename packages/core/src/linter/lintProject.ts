// for use in node only
import * as fs from "fs";
import * as path from "path";

import type {
  Attribute,
  ParsedFeature,
  Segment,
  ParsedVariable,
  Schema,
  Target,
} from "@featurevisor/types";
import { ZodError } from "zod";

import { getAttributeZodSchema } from "./attributeSchema";
import { createReadOther, getConditionsZodSchema } from "./conditionSchema";
import { getArchivedReferenceIssues, getDeprecatedReferenceWarnings } from "./definitionReferences";
import type { ReferenceIndex, ReferringEntityType } from "./definitionReferences";
import { getConditionKindIssues } from "./conditionKinds";
import { getSegmentZodSchema } from "./segmentSchema";
import { getFeatureZodSchema } from "./featureSchema";
import { assertNoLegacyDatasourceGroups } from "../config/removedGroups";
import { getSchemaZodSchema } from "./schema";
import { getMessageWarnings } from "./messageWarnings";
import { findMergeKeys, isMergeKeyIssue, MERGE_KEY_MESSAGE } from "./mergeKeys";
import { getSchemaAnnotationFindings } from "./schemaAnnotations";
import { getVocabularyBuiltIns } from "./schemaVocabulary";
import { getSchemaMutationFindings } from "./schemaMutations";
import { getBacktrackingError, getPortableRegexError } from "./regexSafety";
import { getSchemaPatternError, getSchemaPatterns } from "./schemaPatterns";
import { describeReferenceLoop, findReferenceLoop } from "./schemaReferences";
import {
  getEmbeddedVersionFindings,
  getSchemaEmbedFindings,
  getSchemaLintViews,
  listed,
  mergeViewFindings,
  type SchemaLintView,
} from "./schemaEmbed";
import { getSchemaExclusionFindings } from "./schemaReading";
import { getOneOfRuleFindings, getSchemaRuleFindings } from "./schemaRules";
import { getEmbeddedSchemaKey } from "../builder/schemas";
import { getSchemaMessages, getSchemaTitles } from "../schemaMessages";
import { hasEmbed } from "../schemaNodes";
import { getTargetSchemaKeys, matchesFeaturePatterns } from "../targeting";
import { getScenariosZodSchema, getTestsZodSchema } from "./testSchema";
import { getTargetZodSchema } from "./targetSchema";
import { getQueryZodSchema } from "./querySchema";
import type { FqlProject } from "@featurevisor/catalog";
import { describeSchemaV2TargetIssue, findSchemaV2TargetIssues } from "./schemaV2Targets";
import { describeEnginesIssue, findEnginesIssues } from "../engines";
import { getFeaturevisorVersion } from "../utils/featurevisorVersion";
import { getVariableZodSchema } from "./variableSchema";

import { getLintIssuesFromZodError } from "./printError";
import { Dependencies } from "../dependencies";
import {
  CLI_FORMAT_BOLD_UNDERLINE,
  CLI_FORMAT_GREEN,
  CLI_FORMAT_RED,
  CLI_FORMAT_YELLOW,
} from "../tester/cliFormat";
import { Plugin } from "../cli";
import { parseRegexOption } from "../cli/validation";
import { assertProjectSetJsonSelection, getProjectSetExecutions, printSetHeader } from "../sets";
import {
  isDependencyCycleError,
  findDependencyCycles,
  buildDependencyGraph,
} from "../datasource/dependencies";
import { DEFAULT_RESERVED_KEYS } from "../config";
import { estimateDependencyExpansion } from "./requiredVariableCost";
import {
  findInheritedPropertyNames,
  findReservedSchemaNames,
  getInheritedPropertyNameError,
  getReservedSchemaNameError,
} from "./reservedNames";
import {
  DEPENDENCY_HANDOFF_LIMIT,
  PORTABLE_DEPENDENCY_HANDOFFS,
  describeDependencyChain,
  findDeepDependencyChains,
} from "./dependencyDepth";
import { getMutationOrderChanges } from "./mutationOrder";
import { getTestContextWarnings } from "./contextWarnings";
import { getDeadlineWarnings } from "./deadlineWarnings";
import { LINT_WARNING_CODES, isLintWarningCode } from "./warningCodes";
import { suggestKey } from "./diagnostics";
import { FeaturevisorCLIError } from "../error";
import { assertNowOption, getDeadlineClock } from "../metadata";
import { createCompositionWarningInspector } from "./compositionWarnings";
import { diagnosticParseOptions } from "./diagnostics";
import { EntityParseError } from "../datasource/parseError";
import { TestKeyCollisionError, type TestKeyCollisionDetail } from "../datasource/testKeys";
import { isEntityKey } from "@featurevisor/expressions";
import type { ExpressionPosition } from "@featurevisor/expressions";
import { ConditionExpressionError, getConditionExpressions } from "../datasource/expressions";
import type { ConditionExpressionRecord } from "../datasource/expressions";
import {
  createExpressionLocator,
  findExpressionRange,
  isInsideFailedExpression,
} from "./expressionDiagnostics";
import {
  ATTRIBUTE_NAMESPACE_MESSAGE,
  AttributeNamespaceError,
} from "../datasource/attributeNamespaces";

export type LintEntityType =
  | "attribute"
  | "segment"
  | "feature"
  | "schema"
  | "target"
  | "variable"
  | "test"
  | "scenario"
  | "query";

export interface LintProjectOptions {
  keyPattern?: string;
  entityType?: string;
  authors?: boolean;
  json?: boolean;
  pretty?: boolean;
  v3MutationOrder?: boolean;
  verbose?: boolean;
  /** The moment deadlines are checked at, as an ISO 8601 timestamp. Now, when left out */
  now?: string;
  /** Warning codes reported as errors, so they fail lint */
  failOn?: string[];
  /** Reads a definition's file for positions inside it, when the project is not as it is on disk */
  readFile?: (filePath: string) => string;
}

export interface LintErrorItem {
  filePath: string;
  entityType: LintEntityType;
  key: string;
  message: string;
  path: (string | number)[];
  code?: string;
  value?: unknown;
  /** Where in the file, for problems inside expressions. One based. */
  line?: number;
  column?: number;
  endLine?: number;
  endColumn?: number;
  /** A suggestion, when one is obvious. */
  hint?: string;
}

export interface LintResult {
  hasError: boolean;
  errors: LintErrorItem[];
  warnings?: LintErrorItem[];
}

const ENTITY_NAME_REGEX_ERROR =
  "Names must be alphanumeric and can contain _, -, /, ., and the configured namespace character";

const ATTRIBUTE_NAME_REGEX = /^[a-zA-Z0-9_\-]+$/;
const ATTRIBUTE_NAME_REGEX_ERROR =
  "Attribute names must be alphanumeric and can contain _ and -. Dots, directory separators and the configured namespace character are not allowed.";

/** One rule for key shapes, shared with expressions, which read a string of this shape as a segment. */
function isValidEntityKey(key: string, namespaceCharacter: string): boolean {
  return isEntityKey(key, { namespaceCharacter });
}

function isReservedKey(key: string, reservedKeys: string[]): boolean {
  return reservedKeys.includes(key);
}

function getPathSegmentsFromKey(
  key: string,
  namespaceCharacter: string,
  entityType?: LintEntityType,
): string[] {
  const pathSegments = key.split(namespaceCharacter);

  if (
    (entityType === "test" || entityType === "scenario") &&
    pathSegments.length > 1 &&
    ["spec", "feature", "segment"].includes(pathSegments[pathSegments.length - 1])
  ) {
    const suffix = pathSegments[pathSegments.length - 1];
    pathSegments[pathSegments.length - 2] = `${pathSegments[pathSegments.length - 2]}.${suffix}`;
    pathSegments.pop();
  }

  return pathSegments;
}

function getReservedNameCheckValue(
  entityType: LintEntityType,
  name: string,
  isFile: boolean,
  extension: string,
): string {
  let value =
    isFile && name.endsWith(`.${extension}`) ? name.slice(0, -extension.length - 1) : name;

  if ((entityType === "test" || entityType === "scenario") && isFile) {
    for (const suffix of [".spec", ".feature", ".segment"]) {
      if (value.endsWith(suffix)) {
        value = value.slice(0, -suffix.length);
        break;
      }
    }
  }

  return value;
}

async function getAuthorsOfEntity(datasource, entityType, entityKey): Promise<string[]> {
  const entries = await datasource.listHistoryEntries(entityType, entityKey);
  const authors: string[] = Array.from(new Set(entries.map((entry) => entry.author)));

  return authors;
}

function collectExplicitAttributePaths(
  attributeKey: string,
  attribute: Attribute,
  result: Set<string>,
): void {
  result.add(attributeKey);

  function visit(prefix: string, schema: Attribute | Attribute["properties"][string]) {
    if (!schema || schema.type !== "object" || !schema.properties) {
      return;
    }

    for (const propertyKey of Object.keys(schema.properties)) {
      const propertyPath = `${prefix}.${propertyKey}`;
      result.add(propertyPath);
      visit(propertyPath, schema.properties[propertyKey]);
    }
  }

  visit(attributeKey, attribute);
}

/** The reads of definitions that several passes of one run ask for. */
const READS = [
  "readAttribute",
  "readFeature",
  "readSchema",
  "readSegment",
  "readVariable",
] as const;

/**
 * A datasource for one run of lint that reads and parses each definition once.
 * Every pass gets the same object for a definition, so none may change it.
 */
function readingOnce(datasource: Dependencies["datasource"]): Dependencies["datasource"] {
  const once = Object.create(datasource);
  for (const name of READS) {
    const kept = new Map<string, Promise<unknown>>();
    once[name] = (key: string) => {
      let read = kept.get(key);
      if (!read)
        kept.set(
          key,
          (read = (datasource[name] as (key: string) => Promise<unknown>).call(datasource, key)),
        );
      return read;
    };
  }
  return once;
}

export async function lintProject(
  deps: Dependencies,
  options: LintProjectOptions = {},
): Promise<LintResult> {
  const { projectConfig } = deps;
  const datasource = readingOnce(deps.datasource);
  await assertNoLegacyDatasourceGroups(datasource);

  const isJsonMode = options.json === true;
  const errors: LintErrorItem[] = [];
  const warnings: LintErrorItem[] = [];
  const deadlineClock = getDeadlineClock(options.now);
  const failOn = new Set(options.failOn || []);
  /** The file whose header was printed last, while only its errors have followed it */
  let lastHeaderPath: string | undefined;
  const reportedParseErrors = new Set<string>();

  function log(...args: unknown[]) {
    if (!isJsonMode) {
      lastHeaderPath = undefined;
      console.log(...args);
    }
  }

  function logProgress(count: number, entityType: LintEntityType) {
    const plural = entityType === "query" ? "queries" : `${entityType}s`;
    log(`Linting ${count} ${count === 1 ? entityType : plural}...\n`);
  }

  function getFullPathFromKey(type: LintEntityType, key: string, relative = false) {
    const fileName = `${getPathSegmentsFromKey(key, projectConfig.namespaceCharacter, type).join(
      path.sep,
    )}.${datasource.getExtension()}`;
    let fullPath = "";

    if (type === "attribute") {
      fullPath = path.join(
        projectConfig.attributesDirectoryPath,
        `${key}.${datasource.getExtension()}`,
      );
    } else if (type === "segment") {
      fullPath = path.join(projectConfig.segmentsDirectoryPath, fileName);
    } else if (type === "feature") {
      fullPath = path.join(projectConfig.featuresDirectoryPath, fileName);
    } else if (type === "schema") {
      fullPath = path.join(projectConfig.schemasDirectoryPath, fileName);
    } else if (type === "target") {
      fullPath = path.join(projectConfig.targetsDirectoryPath, fileName);
    } else if (type === "variable") {
      fullPath = path.join(projectConfig.variablesDirectoryPath, fileName);
    } else if (type === "query") {
      fullPath = path.join(projectConfig.queriesDirectoryPath, fileName);
    } else {
      fullPath = path.join(projectConfig.testsDirectoryPath, fileName);
    }

    if (relative) {
      fullPath = path.relative(process.cwd(), fullPath);
    }

    return fullPath;
  }

  function getEntityDirectoryPath(type: LintEntityType): string {
    if (type === "attribute") {
      return projectConfig.attributesDirectoryPath;
    }
    if (type === "segment") {
      return projectConfig.segmentsDirectoryPath;
    }
    if (type === "feature") {
      return projectConfig.featuresDirectoryPath;
    }
    if (type === "schema") {
      return projectConfig.schemasDirectoryPath;
    }
    if (type === "target") {
      return projectConfig.targetsDirectoryPath;
    }
    if (type === "variable") {
      return projectConfig.variablesDirectoryPath;
    }
    if (type === "query") {
      return projectConfig.queriesDirectoryPath;
    }

    return projectConfig.testsDirectoryPath;
  }

  async function lintReservedNamespaceCharacterInPathNames(
    entityType: LintEntityType,
    directoryPath: string,
  ) {
    if (!fs.existsSync(directoryPath)) {
      return;
    }

    const extension = datasource.getExtension();
    const namespaceCharacter = projectConfig.namespaceCharacter;
    const entries = fs.readdirSync(directoryPath, { withFileTypes: true });

    for (const entry of entries) {
      const entryPath = path.join(directoryPath, entry.name);
      const isFile = entry.isFile();
      const isDirectory = entry.isDirectory();

      if (!isDirectory && !(isFile && entry.name.endsWith(`.${extension}`))) {
        continue;
      }

      const nameToCheck = getReservedNameCheckValue(entityType, entry.name, isFile, extension);

      if (nameToCheck.includes(namespaceCharacter)) {
        await reportSimpleError({
          entityType,
          key: path.relative(getEntityDirectoryPath(entityType), entryPath),
          fullPath: entryPath,
          message: `Invalid file or directory name: "${entry.name}"`,
          detail: `Namespace character "${namespaceCharacter}" is not allowed in entity file or directory names.`,
          code: "invalid_name",
        });
      }

      if (isDirectory) {
        await lintReservedNamespaceCharacterInPathNames(entityType, entryPath);
      }
    }
  }

  async function lintReservedNamespaceCharacterInEntityPaths(entityType: LintEntityType) {
    await lintReservedNamespaceCharacterInPathNames(entityType, getEntityDirectoryPath(entityType));
  }

  async function printEntityHeader(entityType: LintEntityType, key: string, fullPath: string) {
    if (isJsonMode) {
      return;
    }

    lastHeaderPath = fullPath;
    console.log(CLI_FORMAT_BOLD_UNDERLINE, fullPath);

    if (options.authors) {
      const authors = await getAuthorsOfEntity(datasource, entityType, key);
      console.log(`     Authors: ${authors.join(", ")}\n`);
    }
  }

  // Expressions: problems inside them point to the exact file, line and column.
  const locateExpression = createExpressionLocator(
    datasource.getExtension() === "yml",
    options.readFile,
  );
  /** The expressions of the definition being linted, so its problems can be located. */
  let expressionContext: { fullPath: string; records: ConditionExpressionRecord[] } | undefined;
  /** Code frames to print, kept out of JSON output. */
  const expressionFrames = new WeakMap<LintErrorItem, string[]>();
  /** Aliased YAML repeats expressions, so one location is reported once. */
  const reportedExpressionLocations = new Set<string>();
  /** Definitions for hints inside expressions, filled once they are loaded. */
  const expressionLookup: {
    attributes: Record<string, Attribute>;
    features: Record<string, ParsedFeature>;
    variables: Record<string, ParsedVariable>;
  } = { attributes: {}, features: {}, variables: {} };

  function locateExpressionItem(
    item: LintErrorItem,
    fullPath: string,
    stringPath: (string | number)[],
    range: { start: ExpressionPosition; end: ExpressionPosition },
    within = "expression",
  ): LintErrorItem {
    const location = locateExpression(fullPath, stringPath, range.start, range.end);
    if (!location) {
      return {
        ...item,
        message: `${item.message} (line ${range.start.line}, column ${range.start.column} of the ${within})`,
      };
    }
    const located: LintErrorItem = {
      ...item,
      line: location.line,
      column: location.column,
      endLine: location.endLine,
      endColumn: location.endColumn,
    };
    expressionFrames.set(located, location.frame);
    return located;
  }

  /** Points a problem on a leaf compiled from an expression at its place in the expression. */
  function withExpressionLocation(item: LintErrorItem): LintErrorItem {
    if (item.line !== undefined) return item;
    const range = expressionContext
      ? findExpressionRange(expressionContext.records, item.path)
      : undefined;
    if (!expressionContext || !range) {
      // In a project writing expressions, advise them for plain strings too.
      return projectConfig.conditionExpressions
        ? { ...item, message: rewordForExpressions(item.message) }
        : item;
    }
    return locateExpressionItem(
      { ...item, message: rewordForExpressions(item.message) },
      expressionContext.fullPath,
      range.record.path,
      range,
    );
  }

  /** Tree advice in an expression's own terms. */
  function rewordForExpressions(message: string): string {
    const state =
      /^Unknown feature variable "([^"]+)"\. To require feature "([^"]+)" to be enabled, leave out "variable"\.$/.exec(
        message,
      );
    if (state) {
      return `Unknown feature variable "${state[1]}". feature('${state[2]}') alone requires the feature to be enabled, and feature('${state[2]}') == false requires it to be off.`;
    }
    const unknownSegment = /^Unknown segment "([^"]+)"\./.exec(message);
    if (!unknownSegment) return message;
    const name = unknownSegment[1];
    const prefix = `Unknown segment "${name}".`;
    if (Object.prototype.hasOwnProperty.call(expressionLookup.attributes, name)) {
      const type = (expressionLookup.attributes[name] as { type?: unknown }).type;
      const example =
        type === "boolean"
          ? `${name} == true`
          : type === "string"
            ? `${name} == '...'`
            : type === "integer" || type === "number"
              ? `${name} >= 1`
              : `${name} exists`;
      return `${prefix} "${name}" is an attribute: compare it, such as ${example}.`;
    }
    if (Object.prototype.hasOwnProperty.call(expressionLookup.features, name)) {
      return `${prefix} "${name}" is a feature: write feature('${name}').`;
    }
    if (Object.prototype.hasOwnProperty.call(expressionLookup.variables, name)) {
      return `${prefix} "${name}" is a global variable: compare it, such as variable('${name}') == true.`;
    }
    return message;
  }

  function isRepeatedExpressionLocation(item: LintErrorItem): boolean {
    if (item.line === undefined && !String(item.code).startsWith("expression_")) return false;
    const id = JSON.stringify([
      item.filePath,
      item.line ?? item.path.join("."),
      item.column,
      item.code,
      item.message,
    ]);
    if (reportedExpressionLocations.has(id)) return true;
    reportedExpressionLocations.add(id);
    return false;
  }

  function printExpressionDetails(
    item: LintErrorItem,
    print: (...args: unknown[]) => void = console.log,
  ) {
    const frame = expressionFrames.get(item);
    if (item.line !== undefined && frame) {
      print(`     ${item.filePath}:${item.line}:${item.column}`);
      for (const line of frame) print(`       ${line}`);
    }
    if (item.hint) print(`     Hint: ${item.hint}`);
  }

  /** Records an error, located inside an expression where it applies. Undefined when already reported. */
  function recordError(error: LintErrorItem): LintErrorItem | undefined {
    const item = withExpressionLocation(error);
    if (isRepeatedExpressionLocation(item)) return undefined;
    errors.push(item);
    return item;
  }

  async function reportWarning(warning: LintErrorItem) {
    const item = withExpressionLocation(warning);
    if (isRepeatedExpressionLocation(item)) return;
    if (item.code && failOn.has(item.code)) {
      // `--fail-on` makes this warning an error, printed and counted as one, under the file's
      // header unless that header is what was printed last
      errors.push(item);
      if (!isJsonMode) {
        const fullPath = path.resolve(process.cwd(), item.filePath);
        if (lastHeaderPath !== fullPath)
          await printEntityHeader(item.entityType, item.key, fullPath);
        console.log(CLI_FORMAT_RED, `  => Error: ${item.message}`);
        printExpressionDetails(item);
        if (item.line === undefined || !expressionFrames.has(item))
          console.log("     Path:", item.path.join(".") || "(root)");
        console.log("");
      }
      return;
    }
    warnings.push(item);
    if (!isJsonMode) {
      lastHeaderPath = undefined;
      console.log(
        `  => Warning: ${item.message} (${item.entityType} ${item.key}: ${item.path.join(".")})`,
      );
      printExpressionDetails(item);
    }
  }

  /**
   * Reports what expansion found while reading a definition: expressions that do not compile, their
   * warnings, expressions in a project that has not allowed them, and checks that need the
   * project's attributes.
   */
  async function reportConditionExpressions(
    entityType: LintEntityType,
    key: string,
    fullPath: string,
    records: ConditionExpressionRecord[],
    definition?: unknown,
  ) {
    const filePath = path.relative(process.cwd(), fullPath);
    for (const record of records) {
      if (!projectConfig.conditionExpressions) {
        const lines = record.source.split("\n");
        const item = locateExpressionItem(
          {
            filePath,
            entityType,
            key,
            path: record.path,
            code: "expression_not_allowed",
            message: "Condition expressions are not allowed in this project.",
            hint: "Set conditionExpressions: true in featurevisor.config.js to write conditions as expressions, or write this condition as a YAML tree.",
          },
          fullPath,
          record.path,
          {
            start: { offset: 0, line: 1, column: 1 },
            end: {
              offset: record.source.length,
              line: lines.length,
              column: lines[lines.length - 1].length + 1,
            },
          },
        );
        await printExpressionError(item, fullPath);
      }
      for (const error of record.errors) {
        const item = locateExpressionItem(
          {
            filePath,
            entityType,
            key,
            path: record.path,
            code: error.code,
            message: error.message,
            ...(error.hint ? { hint: error.hint } : {}),
          },
          fullPath,
          record.path,
          error,
        );
        await printExpressionError(item, fullPath);
      }
      for (const warning of record.warnings) {
        const item = locateExpressionItem(
          {
            filePath,
            entityType,
            key,
            path: record.path,
            code: warning.code,
            message: warning.message,
            ...(warning.hint ? { hint: warning.hint } : {}),
          },
          fullPath,
          record.path,
          warning,
        );
        await reportWarning(item);
      }
    }
    if (definition)
      await reportExpressionSemverText(entityType, key, fullPath, records, definition);
  }

  /** `appVersion == '5.5.0'` compares text, which is rarely meant for a version attribute. */
  async function reportExpressionSemverText(
    entityType: LintEntityType,
    key: string,
    fullPath: string,
    records: ConditionExpressionRecord[],
    definition: unknown,
  ) {
    for (const record of records) {
      for (const span of record.spans) {
        let leaf: unknown = definition;
        for (const part of span.path) {
          leaf =
            leaf && typeof leaf === "object" ? (leaf as Record<string, unknown>)[part] : undefined;
        }
        if (!leaf || typeof leaf !== "object") continue;
        const condition = leaf as { attribute?: unknown; operator?: unknown; value?: unknown };
        if (typeof condition.attribute !== "string") continue;
        if (condition.operator !== "equals" && condition.operator !== "notEquals") continue;
        const attribute = expressionLookup.attributes[condition.attribute];
        if (!attribute || (attribute as { format?: unknown }).format !== "semver") continue;
        if (typeof condition.value !== "string") continue;
        const symbol = condition.operator === "equals" ? "==" : "!=";
        await reportWarning(
          locateExpressionItem(
            {
              filePath: path.relative(process.cwd(), fullPath),
              entityType,
              key,
              path: span.path,
              code: "expression_semver_text",
              message: `"${condition.attribute}" holds versions, so ${symbol} compares them as text.`,
              hint: `Write ${condition.attribute} ${symbol} semver('${condition.value}') to compare versions, so 5.5 matches 5.5.0.`,
            },
            fullPath,
            record.path,
            span.operator ?? span,
          ),
        );
      }
    }
  }

  async function printExpressionError(item: LintErrorItem, fullPath: string) {
    if (isRepeatedExpressionLocation(item)) return;
    errors.push(item);
    if (!isJsonMode) {
      await printEntityHeader(item.entityType, item.key, fullPath);
      console.log(CLI_FORMAT_RED, `  => Error: ${item.message}`);
      printExpressionDetails(item);
      // Inside an expression the code frame shows the place. The tree path would name keys the file lacks.
      if (item.line === undefined || !expressionFrames.has(item))
        console.log("     Path:", item.path.join(".") || "(root)");
      console.log("");
    }
  }

  async function reportSimpleError({
    entityType,
    key,
    fullPath,
    message,
    detail,
    pathParts = [],
    code,
    value,
  }: {
    entityType: LintEntityType;
    key: string;
    fullPath: string;
    message: string;
    detail?: string;
    pathParts?: (string | number)[];
    code?: string;
    value?: unknown;
  }) {
    const item = recordError({
      filePath: path.relative(process.cwd(), fullPath),
      entityType,
      key,
      message,
      path: pathParts,
      code,
      value,
    });

    if (!isJsonMode && item) {
      await printEntityHeader(entityType, key, fullPath);
      console.log(CLI_FORMAT_RED, `  => Error: ${item.message}`);
      if (detail) {
        console.log(CLI_FORMAT_RED, `     ${detail}`);
      }
      printExpressionDetails(item);
      // A path says where in the file, as other errors do, unless a code frame already shows it.
      if (item.path.length && (item.line === undefined || !expressionFrames.has(item)))
        console.log("     Path:", item.path.join("."));
      console.log("");
    }
  }

  async function reportThrownError(
    entityType: LintEntityType,
    key: string,
    fullPath: string,
    error: unknown,
  ) {
    const pathFromError =
      error &&
      typeof error === "object" &&
      "featurevisorFilePath" in error &&
      typeof error.featurevisorFilePath === "string"
        ? error.featurevisorFilePath
        : undefined;
    if (error instanceof ConditionExpressionError) {
      // Reported against the definition holding the expression, whoever read it.
      await reportConditionExpressions(
        error.entityType,
        error.entityKey,
        getFullPathFromKey(error.entityType, error.entityKey),
        error.expressions,
        error.definition,
      );
      return;
    }
    const targetPath = pathFromError || fullPath;
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof EntityParseError) {
      if (reportedParseErrors.has(targetPath)) return;
      reportedParseErrors.add(targetPath);
      for (const type of [
        "attribute",
        "segment",
        "feature",
        "variable",
        "schema",
        "target",
        "test",
        "scenario",
      ] as const) {
        if (targetPath === fullPath) break;
        const relativePath = path.relative(getEntityDirectoryPath(type), targetPath);
        if (relativePath.startsWith(`..${path.sep}`) || path.isAbsolute(relativePath)) continue;
        entityType = type;
        key = relativePath
          .slice(0, -(datasource.getExtension().length + 1))
          .split(path.sep)
          .join(projectConfig.namespaceCharacter);
        break;
      }
    }

    recordError({
      filePath: path.relative(process.cwd(), targetPath),
      entityType,
      key,
      message,
      path: [],
      code: error instanceof Error ? error.name : undefined,
    });

    if (!isJsonMode) {
      await printEntityHeader(entityType, key, targetPath);
      console.log(CLI_FORMAT_RED, `  => Error: ${message}`);
      if (options.verbose || deps.options.verbose) {
        console.log(error instanceof EntityParseError ? error.cause : error);
      }
      console.log("");
    }
  }

  async function reportZodValidationError(
    entityType: LintEntityType,
    key: string,
    fullPath: string,
    error: ZodError,
    { ignoreUnknownReferences = false }: { ignoreUnknownReferences?: boolean } = {},
  ) {
    // `<<` is reported by `reportMergeKeys`, in its own words.
    const issues = getLintIssuesFromZodError(
      new ZodError(error.issues.filter((issue) => !isMergeKeyIssue(issue))),
    ).filter(
      (issue) =>
        !(ignoreUnknownReferences && issue.unknownReference) &&
        // An expression that did not compile is reported once, as itself.
        !(expressionContext && isInsideFailedExpression(expressionContext.records, issue.path)),
    );
    // checks stricter than earlier versions had warn until the next major version
    for (const issue of issues.filter((issue) => issue.warning)) {
      await reportWarning({
        filePath: path.relative(process.cwd(), fullPath),
        entityType,
        key,
        message: issue.message,
        path: issue.path,
        code: issue.code,
      });
    }
    const errors = issues.filter((issue) => !issue.warning);
    if (errors.length === 0) return;

    const items: LintErrorItem[] = [];
    for (const issue of errors) {
      const item = recordError({
        filePath: path.relative(process.cwd(), fullPath),
        entityType,
        key,
        message: issue.message,
        path: issue.path,
        code: issue.code,
        value: issue.value,
      });
      if (item) items.push(item);
    }

    if (isJsonMode || items.length === 0) return;
    await printEntityHeader(entityType, key, fullPath);
    // Features have always printed to stdout and other definitions to stderr.
    const print = entityType === "feature" ? console.log : console.error;
    for (const item of items) {
      print(CLI_FORMAT_RED, `  => Error: ${item.message}`);
      printExpressionDetails(item, print);
      // Inside an expression the code frame shows the place. The tree path would name keys the file lacks.
      if (item.line === undefined || !expressionFrames.has(item))
        print("     Path:", item.path.join(".") || "(root)");
      if (typeof item.value !== "undefined" && item.value !== "undefined") {
        print("     Value:", item.value);
      }
      print("");
    }
  }

  const keyPattern = options.keyPattern
    ? parseRegexOption("--keyPattern", options.keyPattern)
    : null;

  if (keyPattern) {
    log("");
    log(`Linting only keys matching pattern: ${keyPattern}`);
    log("");
  }

  // List schemas and load parsed schemas for attribute and feature validation.
  const schemas = await datasource.listSchemas();
  const schemasByKey: Record<string, Schema> = {};
  for (const key of schemas) {
    try {
      schemasByKey[key] = await datasource.readSchema(key);
    } catch {
      // Schema file may be invalid; skip for cross-entity resolution and let schema linting report it.
    }
  }

  // lint attributes
  let attributes: string[];
  try {
    attributes = await datasource.listAttributes();
  } catch (error) {
    if (!(error instanceof AttributeNamespaceError)) throw error;
    attributes = error.validKeys;
    for (const { key, filePath } of error.invalidAttributes) {
      await reportSimpleError({
        entityType: "attribute",
        key,
        fullPath: filePath,
        message: ATTRIBUTE_NAMESPACE_MESSAGE,
        code: "invalid_attribute_namespace",
      });
    }
  }
  const attributeZodSchema = getAttributeZodSchema(projectConfig);
  const attributesByKey: Record<string, Attribute> = {};

  for (const key of attributes) {
    try {
      attributesByKey[key] = await datasource.readAttribute(key);
    } catch {
      // Attribute read failures are reported during attribute linting below.
    }
  }

  if (!options.entityType || options.entityType === "attribute") {
    const filteredKeys = !keyPattern
      ? attributes
      : attributes.filter((key) => keyPattern.test(key));

    if (filteredKeys.length > 0) {
      logProgress(filteredKeys.length, "attribute");
    }

    for (const key of filteredKeys) {
      const fullPath = getFullPathFromKey("attribute", key);

      if (!ATTRIBUTE_NAME_REGEX.test(key)) {
        await reportSimpleError({
          entityType: "attribute",
          key,
          fullPath,
          message: `Invalid name: "${key}"`,
          detail: ATTRIBUTE_NAME_REGEX_ERROR,
          code: "invalid_name",
        });
      }

      const reservedName = getInheritedPropertyNameError(key, "Attribute name");
      if (reservedName) {
        await reportSimpleError({
          entityType: "attribute",
          key,
          fullPath,
          message: reservedName,
          code: "reserved_name",
        });
      }

      try {
        const parsed = attributesByKey[key] ?? (await datasource.readAttribute(key));
        for (const property of findInheritedPropertyNames(parsed)) {
          await reportSimpleError({
            entityType: "attribute",
            key,
            fullPath,
            message: getInheritedPropertyNameError(property.name, "Property name")!,
            pathParts: property.path,
            code: "reserved_name",
          });
        }
        const result = attributeZodSchema.safeParse(parsed, diagnosticParseOptions);

        if (!result.success && "error" in result) {
          await reportZodValidationError("attribute", key, fullPath, result.error);
        }
        await reportMergeKeys("attribute", key, fullPath, parsed);
        await reportDeadlines("attribute", key, fullPath, parsed);
      } catch (error) {
        await reportThrownError("attribute", key, fullPath, error);
      }
    }
  }

  const explicitAttributePaths = new Set<string>();
  for (const key of attributes) {
    const parsed = attributesByKey[key];
    if (!parsed) {
      continue;
    }

    collectExplicitAttributePaths(key, parsed, explicitAttributePaths);
  }
  const flattenedAttributes = Array.from(explicitAttributePaths);

  // Load both key spaces before linting either one so a focused feature or
  // variable lint can report collisions independently.
  const variables = await datasource.listVariables();
  const variablesByKey: Record<string, ParsedVariable> = {};
  for (const key of variables) {
    try {
      variablesByKey[key] = await datasource.readVariable(key);
    } catch (error) {
      // An invalid expression is reported below. Its valid parts still serve as a reference.
      if (error instanceof ConditionExpressionError) {
        variablesByKey[key] = error.definition as ParsedVariable;
      }
      // Variable read failures are reported during variable linting below.
    }
  }

  // lint features
  const features = await datasource.listFeatures();
  const featuresByKey: Record<string, ParsedFeature> = {};
  for (const key of features) {
    try {
      featuresByKey[key] = await datasource.readFeature(key);
    } catch (error) {
      if (error instanceof ConditionExpressionError) {
        featuresByKey[key] = error.definition as ParsedFeature;
      }
      // Feature read failures are reported during feature linting below.
    }
  }
  // lint segments
  const segments = await datasource.listSegments();
  const segmentsByKey: Record<string, Segment> = {};
  for (const key of segments) {
    try {
      segmentsByKey[key] = await datasource.readSegment(key);
    } catch (error) {
      if (error instanceof ConditionExpressionError) {
        segmentsByKey[key] = error.definition as Segment;
      }
      // Read errors are reported alongside the segment's schema diagnostics.
    }
  }
  expressionLookup.attributes = attributesByKey;
  expressionLookup.features = featuresByKey;
  expressionLookup.variables = variablesByKey;
  const referenceIndex: ReferenceIndex = {
    attributes: attributesByKey,
    segments: segmentsByKey,
    features: featuresByKey,
    variables: variablesByKey,
  };
  async function reportArchivedReferences(
    entityType: ReferringEntityType,
    key: string,
    fullPath: string,
    definition: unknown,
  ) {
    for (const issue of getArchivedReferenceIssues(entityType, definition, referenceIndex)) {
      await reportSimpleError({
        entityType,
        key,
        fullPath,
        message: issue.message,
        pathParts: issue.path,
        code: "archived_reference",
      });
    }
  }

  /** A YAML merge key, which YAML 1.2 reads as a key named `<<`, so a value silently lacks what it meant to merge. */
  async function reportMergeKeys(
    entityType: LintEntityType,
    key: string,
    fullPath: string,
    definition: unknown,
  ) {
    for (const at of findMergeKeys(definition)) {
      await reportSimpleError({
        entityType,
        key,
        fullPath,
        message: MERGE_KEY_MESSAGE,
        pathParts: at,
        code: "yaml_merge_key",
      });
    }
  }

  /** Open deadlines that are overdue or due today warn, and never fail lint */
  async function reportDeadlines(
    entityType: LintEntityType,
    key: string,
    fullPath: string,
    definition: unknown,
  ) {
    for (const warning of getDeadlineWarnings(definition, deadlineClock)) {
      await reportWarning({
        filePath: path.relative(process.cwd(), fullPath),
        entityType,
        key,
        path: warning.path,
        code: warning.code,
        message: warning.message,
      });
    }
  }

  async function reportDeprecatedReferences(
    entityType: "segment" | "feature" | "variable" | "schema",
    key: string,
    fullPath: string,
    definition: unknown,
  ) {
    for (const warning of getDeprecatedReferenceWarnings(entityType, definition, referenceIndex)) {
      await reportWarning({
        filePath: path.relative(process.cwd(), fullPath),
        entityType,
        key,
        path: warning.path,
        code: "deprecated_reference",
        message: warning.message,
      });
    }
  }
  async function reportConditionKinds(
    entityType: "segment" | "feature" | "variable" | "schema",
    key: string,
    fullPath: string,
    definition: unknown,
  ) {
    for (const issue of getConditionKindIssues(
      entityType,
      definition,
      projectConfig.allowedConditions,
    )) {
      await reportSimpleError({
        entityType,
        key,
        fullPath,
        message: issue.message,
        pathParts: issue.path,
        code: "disallowed_condition",
      });
    }
  }
  const isArchived = (definition: unknown) =>
    !!definition &&
    typeof definition === "object" &&
    (definition as { archived?: unknown }).archived === true;

  const conditionsZodSchema = getConditionsZodSchema(
    projectConfig,
    attributesByKey,
    schemasByKey,
    featuresByKey,
    variablesByKey,
    segments,
  );
  const segmentZodSchema = getSegmentZodSchema(projectConfig, conditionsZodSchema);
  // Archived definitions never reach a datafile. Lint checks their shape alone, resolving
  // no attribute, segment, feature or global variable, so what they used can change or go.
  const isolatedConditionsZodSchema = getConditionsZodSchema(
    projectConfig,
    {},
    schemasByKey,
    {},
    {},
    [],
  );
  const isolatedSegmentZodSchema = getSegmentZodSchema(projectConfig, isolatedConditionsZodSchema);

  if (!options.entityType || options.entityType === "segment") {
    await lintReservedNamespaceCharacterInEntityPaths("segment");

    const filteredKeys = !keyPattern ? segments : segments.filter((key) => keyPattern.test(key));

    if (filteredKeys.length > 0) {
      logProgress(filteredKeys.length, "segment");
    }

    for (const key of filteredKeys) {
      const fullPath = getFullPathFromKey("segment", key);

      if (!isValidEntityKey(key, projectConfig.namespaceCharacter)) {
        await reportSimpleError({
          entityType: "segment",
          key,
          fullPath,
          message: `Invalid name: "${key}"`,
          detail: ENTITY_NAME_REGEX_ERROR,
          code: "invalid_name",
        });
      }

      try {
        const parsed = segmentsByKey[key] ?? (await datasource.readSegment(key));
        expressionContext = { fullPath, records: getConditionExpressions(parsed) };
        await reportConditionExpressions(
          "segment",
          key,
          fullPath,
          expressionContext.records,
          parsed,
        );
        const archived = isArchived(parsed);
        const result = (archived ? isolatedSegmentZodSchema : segmentZodSchema).safeParse(
          parsed,
          diagnosticParseOptions,
        );

        if (!result.success && "error" in result) {
          await reportZodValidationError("segment", key, fullPath, result.error, {
            ignoreUnknownReferences: archived,
          });
        }
        await reportArchivedReferences("segment", key, fullPath, parsed);
        await reportConditionKinds("segment", key, fullPath, parsed);
        await reportDeprecatedReferences("segment", key, fullPath, parsed);
        await reportMergeKeys("segment", key, fullPath, parsed);
        await reportDeadlines("segment", key, fullPath, parsed);
      } catch (error) {
        await reportThrownError("segment", key, fullPath, error);
      } finally {
        expressionContext = undefined;
      }
    }
  }

  const featureZodSchema = getFeatureZodSchema(
    projectConfig,
    conditionsZodSchema,
    flattenedAttributes as [string, ...string[]],
    segments as [string, ...string[]],
    features as [string, ...string[]],
    schemas,
    schemasByKey,
    featuresByKey,
    variablesByKey,
  );
  const isolatedFeatureZodSchema = getFeatureZodSchema(
    projectConfig,
    isolatedConditionsZodSchema,
    [] as unknown as [string, ...string[]],
    [] as unknown as [string, ...string[]],
    [] as unknown as [string, ...string[]],
    schemas,
    schemasByKey,
    {},
    {},
  );

  if (!options.entityType || options.entityType === "feature") {
    await lintReservedNamespaceCharacterInEntityPaths("feature");

    const filteredKeys = !keyPattern ? features : features.filter((key) => keyPattern.test(key));

    if (filteredKeys.length > 0) {
      logProgress(filteredKeys.length, "feature");
    }

    for (const key of filteredKeys) {
      const fullPath = getFullPathFromKey("feature", key);

      if (isReservedKey(key, projectConfig.reservedKeys || DEFAULT_RESERVED_KEYS)) {
        await reportSimpleError({
          entityType: "feature",
          key,
          fullPath,
          message: `Feature key "${key}" is reserved and cannot be used`,
          detail: "Choose another key, or customize reservedKeys in featurevisor.config.js.",
          code: "reserved_key",
        });
      }

      if (
        options.entityType === "feature" &&
        !projectConfig.allowFeatureAndVariableKeyCollisions &&
        variables.includes(key)
      ) {
        await reportSimpleError({
          entityType: "feature",
          key,
          fullPath,
          message: `Feature "${key}" conflicts with a global variable using the same key`,
          detail:
            "Rename either entity, or set allowFeatureAndVariableKeyCollisions to true in featurevisor.config.js.",
          code: "feature_variable_key_collision",
        });
      }

      if (!isValidEntityKey(key, projectConfig.namespaceCharacter)) {
        await reportSimpleError({
          entityType: "feature",
          key,
          fullPath,
          message: `Invalid name: "${key}"`,
          detail: ENTITY_NAME_REGEX_ERROR,
          code: "invalid_name",
        });
      }

      let parsed;

      try {
        parsed = featuresByKey[key] ?? (await datasource.readFeature(key));
        expressionContext = { fullPath, records: getConditionExpressions(parsed) };
        await reportConditionExpressions(
          "feature",
          key,
          fullPath,
          expressionContext.records,
          parsed,
        );
        const archived = isArchived(parsed);

        const result = (archived ? isolatedFeatureZodSchema : featureZodSchema).safeParse(
          parsed,
          diagnosticParseOptions,
        );

        if (!result.success && "error" in result) {
          await reportZodValidationError("feature", key, fullPath, result.error, {
            ignoreUnknownReferences: archived,
          });
        } else if (result.success && !archived) {
          for (const [name, schema] of Object.entries(parsed.variablesSchema || {})) {
            for (const warning of getOneOfRuleFindings(schema, schemasByKey, [
              "variablesSchema",
              name,
            ])) {
              await reportWarning({
                ...(warning as LintErrorItem),
                filePath: path.relative(process.cwd(), fullPath),
                entityType: "feature",
                key,
              });
            }
          }
        }
        await reportArchivedReferences("feature", key, fullPath, parsed);
        await reportConditionKinds("feature", key, fullPath, parsed);
        await reportDeprecatedReferences("feature", key, fullPath, parsed);
        await reportMergeKeys("feature", key, fullPath, parsed);
        await reportDeadlines("feature", key, fullPath, parsed);
        if (options.v3MutationOrder) {
          for (const change of getMutationOrderChanges(parsed)) {
            await reportWarning({
              filePath: path.relative(process.cwd(), fullPath),
              entityType: "feature",
              key,
              path: change.path,
              code: "mutation_order_changed",
              message: change.message,
            });
          }
        }
      } catch (error) {
        await reportThrownError("feature", key, fullPath, error);
      } finally {
        expressionContext = undefined;
      }
    }
  }

  // lint global variables
  const getCompositionWarnings = createCompositionWarningInspector(
    featuresByKey,
    variablesByKey,
    schemasByKey,
  );
  let currentVariableKey = "value";
  const variableZodSchema = getVariableZodSchema(
    projectConfig,
    attributesByKey,
    segments,
    featuresByKey,
    schemasByKey,
    variablesByKey,
    () => currentVariableKey,
  );
  const isolatedVariableZodSchema = getVariableZodSchema(
    projectConfig,
    {},
    [],
    {},
    schemasByKey,
    {},
    () => currentVariableKey,
  );
  if (!options.entityType || options.entityType === "variable") {
    await lintReservedNamespaceCharacterInEntityPaths("variable");

    const filteredKeys = !keyPattern ? variables : variables.filter((key) => keyPattern.test(key));

    if (filteredKeys.length > 0) {
      logProgress(filteredKeys.length, "variable");
    }

    for (const key of filteredKeys) {
      const fullPath = getFullPathFromKey("variable", key);

      if (isReservedKey(key, projectConfig.reservedKeys || DEFAULT_RESERVED_KEYS)) {
        await reportSimpleError({
          entityType: "variable",
          key,
          fullPath,
          message: `Variable key "${key}" is reserved and cannot be used`,
          detail: "Choose another key, or customize reservedKeys in featurevisor.config.js.",
          code: "reserved_key",
        });
      }

      if (!projectConfig.allowFeatureAndVariableKeyCollisions && features.includes(key)) {
        await reportSimpleError({
          entityType: "variable",
          key,
          fullPath,
          message: `Variable "${key}" conflicts with a feature using the same key`,
          detail:
            "Rename either entity, or set allowFeatureAndVariableKeyCollisions to true in featurevisor.config.js.",
          code: "feature_variable_key_collision",
        });
      }

      if (!isValidEntityKey(key, projectConfig.namespaceCharacter)) {
        await reportSimpleError({
          entityType: "variable",
          key,
          fullPath,
          message: `Invalid name: "${key}"`,
          detail: ENTITY_NAME_REGEX_ERROR,
          code: "invalid_name",
        });
      }

      try {
        const parsed = variablesByKey[key] ?? (await datasource.readVariable(key));
        expressionContext = { fullPath, records: getConditionExpressions(parsed) };
        await reportConditionExpressions(
          "variable",
          key,
          fullPath,
          expressionContext.records,
          parsed,
        );
        currentVariableKey = key;
        const archived = isArchived(parsed);
        const result = (archived ? isolatedVariableZodSchema : variableZodSchema).safeParse(
          parsed,
          diagnosticParseOptions,
        );
        await reportArchivedReferences("variable", key, fullPath, parsed);
        await reportConditionKinds("variable", key, fullPath, parsed);
        await reportDeprecatedReferences("variable", key, fullPath, parsed);
        await reportMergeKeys("variable", key, fullPath, parsed);
        await reportDeadlines("variable", key, fullPath, parsed);

        if (!result.success && "error" in result) {
          await reportZodValidationError("variable", key, fullPath, result.error, {
            ignoreUnknownReferences: archived,
          });
        } else if (result.success && !archived) {
          for (const warning of [
            ...getCompositionWarnings(result.data),
            ...getOneOfRuleFindings(parsed, schemasByKey),
          ]) {
            await reportWarning({
              ...(warning as LintErrorItem),
              filePath: path.relative(process.cwd(), fullPath),
              entityType: "variable",
              key,
            });
          }
        }
      } catch (error) {
        await reportThrownError("variable", key, fullPath, error);
      } finally {
        expressionContext = undefined;
      }
    }
  }

  // lint schemas (schemas and schemasByKey already loaded above for feature linting)
  const schemaZodSchema = getSchemaZodSchema(schemas, schemasByKey, projectConfig);
  // A schema other files reference as a vocabulary may require the built in names it cannot declare.
  const vocabularyBuiltIns = getVocabularyBuiltIns(schemasByKey);
  const vocabularyZodSchemas = new Map<string, typeof schemaZodSchema>();
  // A view that reads a schema that embeds as the one an environment embeds checks with its own.
  const schemaZodSchemaFor = (key: string, view?: SchemaLintView) => {
    const builtIns = Object.prototype.hasOwnProperty.call(vocabularyBuiltIns, key)
      ? vocabularyBuiltIns[key]
      : undefined;
    const embeds = view && Object.keys(view.embeds).length > 0 ? view.embeds : undefined;
    if (!builtIns && !embeds) return schemaZodSchema;
    const id = JSON.stringify([builtIns ? [...builtIns].sort() : [], embeds ?? {}]);
    if (!vocabularyZodSchemas.has(id))
      vocabularyZodSchemas.set(
        id,
        getSchemaZodSchema(
          schemas,
          embeds ? view!.schemasByKey : schemasByKey,
          projectConfig,
          builtIns,
        ),
      );
    return vocabularyZodSchemas.get(id)!;
  };
  const schemaMessagePattern = projectConfig.schemaMessagePattern
    ? new RegExp(projectConfig.schemaMessagePattern, "u")
    : undefined;
  // Conditions as features take them, with `input` leaves over the value a schema validates.
  const schemaConditionsZodSchema = getConditionsZodSchema(
    projectConfig,
    attributesByKey,
    schemasByKey,
    featuresByKey,
    variablesByKey,
    segments,
    { input: true },
  );

  if (!options.entityType || options.entityType === "schema") {
    await lintReservedNamespaceCharacterInEntityPaths("schema");

    const filteredKeys = !keyPattern ? schemas : schemas.filter((key) => keyPattern.test(key));

    if (filteredKeys.length > 0) {
      logProgress(filteredKeys.length, "schema");
    }

    for (const key of filteredKeys) {
      const fullPath = getFullPathFromKey("schema", key);

      if (!isValidEntityKey(key, projectConfig.namespaceCharacter)) {
        await reportSimpleError({
          entityType: "schema",
          key,
          fullPath,
          message: `Invalid name: "${key}"`,
          detail: ENTITY_NAME_REGEX_ERROR,
          code: "invalid_name",
        });
      } else {
        // A dot separates a key's namespaces.
        const reservedKey = getReservedSchemaNameError(key, "Schema key", { dots: true });
        if (reservedKey) {
          await reportSimpleError({
            entityType: "schema",
            key,
            fullPath,
            message: reservedKey,
            code: "reserved_name",
          });
        }
      }

      try {
        const parsed = await datasource.readSchema(key);
        // Fields, and keys of mutations and issues, that paths cannot name or objects inherit.
        for (const reserved of findReservedSchemaNames(parsed)) {
          await reportSimpleError({
            entityType: "schema",
            key,
            fullPath,
            message: reserved.message,
            pathParts: reserved.path,
            code: "reserved_name",
          });
        }
        // A mutation's conditions can be expressions, so issues inside them point at their text.
        expressionContext = { fullPath, records: getConditionExpressions(parsed) };
        await reportConditionExpressions(
          "schema",
          key,
          fullPath,
          expressionContext.records,
          parsed,
        );

        // Checked once, or once for each set of schemas that embed and are reached through
        // references, as environments read them.
        const views = getSchemaLintViews(key, schemasByKey, projectConfig);
        const results = views.map((view) =>
          schemaZodSchemaFor(key, view).safeParse(parsed, diagnosticParseOptions),
        );

        if (results.some((result) => !result.success)) {
          const issues = mergeViewFindings(
            views,
            results.map((result) =>
              !result.success && "error" in result ? result.error.issues : [],
            ),
          );
          await reportZodValidationError("schema", key, fullPath, new ZodError(issues));
        } else {
          type Finding = { path: (string | number)[]; message: string; code?: string };
          const checked = views.map((view) => {
            // Changes per environment and under conditions, checked with lint's own schema rules.
            const mutationFindings = getSchemaMutationFindings(parsed, {
              projectConfig,
              schemasByKey: view.schemasByKey,
              schemaZodSchema: schemaZodSchemaFor(key, view),
              conditionsZodSchema: schemaConditionsZodSchema,
              readOther: createReadOther(
                attributesByKey,
                view.schemasByKey,
                featuresByKey,
                variablesByKey,
                { input: true },
              ),
            });
            // Annotations against the file's vocabularies, which read values with the schemas engine.
            const annotationFindings = getSchemaAnnotationFindings(parsed, view.schemasByKey);
            // A loop of references at the same value fails every value closed in applications.
            const loop = findReferenceLoop(key, view.schemasByKey);
            const exclusionFindings = getSchemaExclusionFindings(
              parsed,
              view.schemasByKey,
              Array.isArray(projectConfig.environments) ? projectConfig.environments : undefined,
            );
            // Rules that do nothing, and those no value can meet, in the file as it is written.
            const ruleFindings = getSchemaRuleFindings(
              parsed,
              view.schemasByKey,
              loop ? undefined : key,
            );
            const ofRules = [...ruleFindings, ...mutationFindings, ...exclusionFindings];
            return {
              errors: [
                ...annotationFindings.errors,
                ...ofRules.filter((finding) => !finding.warning),
              ] as Finding[],
              loops: loop
                ? [
                    {
                      path: loop.path,
                      message: describeReferenceLoop(key, loop),
                      code: "schema_reference_loop",
                    },
                  ]
                : [],
              mutationWarnings: ofRules.filter((finding) => finding.warning),
              annotationWarnings: annotationFindings.warnings,
              messageWarnings: getMessageWarnings(parsed, view.schemasByKey),
            };
          });
          // The schema each environment embeds, and what embedding it gives each environment, and
          // for a schema others embed, whether each environment that embeds it gets the same rules.
          const embedFindings = [
            ...getSchemaEmbedFindings(key, parsed, {
              projectConfig,
              schemaKeys: schemas,
              schemasByKey,
            }),
            ...getEmbeddedVersionFindings(key, parsed, { projectConfig, schemasByKey }),
          ];
          const errors: Finding[] = [
            ...mergeViewFindings(
              views,
              checked.map((view) => view.errors),
            ),
            ...embedFindings.filter((finding) => !finding.warning),
            ...mergeViewFindings(
              views,
              checked.map((view) => view.loops),
            ),
          ];
          // Written as text once for a whole project, such as its translation keys, and titles with them.
          if (schemaMessagePattern) {
            const reported = new Set<string>();
            const check = (kind: string, text: string, at: (string | number)[]) => {
              const place = JSON.stringify(at);
              if (schemaMessagePattern.test(text) || reported.has(place)) return;
              reported.add(place);
              errors.push({
                path: at,
                message: `${kind} ${JSON.stringify(text)} does not match the project's schemaMessagePattern, ${schemaMessagePattern.source}`,
                code: "schema_message_pattern",
              });
            };
            for (const { message, path: at } of getSchemaMessages(parsed))
              check("Message", message, at);
            for (const { title, path: at } of getSchemaTitles(parsed)) check("Title", title, at);
          }
          if (errors.length > 0) {
            await reportZodValidationError(
              "schema",
              key,
              fullPath,
              new ZodError(
                errors.map(({ path: at, message, code }) => ({
                  code: "custom" as const,
                  path: at,
                  message,
                  input: undefined,
                  ...(code ? { params: { code } } : {}),
                })),
              ),
            );
          }
          for (const warning of [
            ...mergeViewFindings(
              views,
              checked.map((view) => view.mutationWarnings),
            ),
            ...embedFindings.filter((finding) => finding.warning),
          ]) {
            await reportWarning({
              filePath: path.relative(process.cwd(), fullPath),
              entityType: "schema",
              key,
              path: warning.path,
              code: warning.code,
              message: warning.message,
            });
          }
          for (const warning of mergeViewFindings(
            views,
            checked.map((view) => view.annotationWarnings),
          )) {
            await reportWarning({
              filePath: path.relative(process.cwd(), fullPath),
              entityType: "schema",
              key,
              path: warning.path,
              code: "option_without_title",
              message: warning.message,
            });
          }
          for (const warning of mergeViewFindings(
            views,
            checked.map((view) => view.messageWarnings),
          )) {
            await reportWarning({
              filePath: path.relative(process.cwd(), fullPath),
              entityType: "schema",
              key,
              path: warning.path,
              code: warning.code,
              message: warning.message,
            });
          }
        }
        await reportArchivedReferences("schema", key, fullPath, parsed);
        await reportDeprecatedReferences("schema", key, fullPath, parsed);
        await reportMergeKeys("schema", key, fullPath, parsed);
        await reportDeadlines("schema", key, fullPath, parsed);
        await reportConditionKinds("schema", key, fullPath, parsed);
      } catch (error) {
        await reportThrownError("schema", key, fullPath, error);
      } finally {
        expressionContext = undefined;
      }
    }
  }

  // lint targets
  const targets = await datasource.listTargets();
  const targetZodSchema = getTargetZodSchema(projectConfig);
  const parsedTargets = new Map<string, Target>();
  const checkedTargets = new Set<string>();

  if (!options.entityType || options.entityType === "target") {
    await lintReservedNamespaceCharacterInEntityPaths("target");

    const filteredKeys = !keyPattern ? targets : targets.filter((key) => keyPattern.test(key));

    if (filteredKeys.length > 0) {
      logProgress(filteredKeys.length, "target");
    }

    for (const key of filteredKeys) {
      const fullPath = getFullPathFromKey("target", key);

      if (!isValidEntityKey(key, projectConfig.namespaceCharacter)) {
        await reportSimpleError({
          entityType: "target",
          key,
          fullPath,
          message: `Invalid name: "${key}"`,
          detail: ENTITY_NAME_REGEX_ERROR,
          code: "invalid_name",
        });
      }

      checkedTargets.add(key);
      try {
        const parsed = await datasource.readTarget(key);

        const result = targetZodSchema.safeParse(parsed, diagnosticParseOptions);

        if (!result.success && "error" in result) {
          await reportZodValidationError("target", key, fullPath, result.error);
        } else {
          parsedTargets.set(key, parsed);
        }
        await reportMergeKeys("target", key, fullPath, parsed);
        await reportDeadlines("target", key, fullPath, parsed);
        await reportArchivedReferences("target", key, fullPath, parsed);
      } catch (error) {
        await reportThrownError("target", key, fullPath, error);
      }
    }
  }

  // Definitions that schemaVersion "2" targets carry must have a schema "2"
  // form, and what a target with `engines` delivers must be within it. Projects
  // without such a target only read their target files.
  if (
    !options.entityType ||
    ["feature", "segment", "variable", "schema", "target"].includes(options.entityType)
  ) {
    // Targets the loop above skipped, because of --entityType or --keyPattern.
    for (const key of targets) {
      if (checkedTargets.has(key)) continue;
      try {
        const parsed = await datasource.readTarget(key);
        if (targetZodSchema.safeParse(parsed, diagnosticParseOptions).success) {
          parsedTargets.set(key, parsed);
        }
      } catch {
        // Linting targets reports this.
      }
    }
    const byTarget = options.entityType === "target";
    const schemaV2Issues = await findSchemaV2TargetIssues(
      projectConfig,
      datasource,
      [...parsedTargets]
        .filter(([key]) => !byTarget || !keyPattern || keyPattern.test(key))
        .map(([key, target]) => ({ ...target, key })),
    );
    for (const issue of schemaV2Issues) {
      if (!byTarget && options.entityType && options.entityType !== issue.entityType) continue;
      if (!byTarget && keyPattern && !keyPattern.test(issue.key)) continue;
      await reportSimpleError({
        entityType: issue.entityType,
        key: issue.key,
        fullPath: getFullPathFromKey(issue.entityType, issue.key),
        message: describeSchemaV2TargetIssue(issue),
        pathParts: issue.path,
        code: "schema_v2_unsupported",
        value: { targets: issue.targets, environments: issue.environments },
      });
    }

    // Constructs newer than a target's engines, in the definitions it delivers.
    const enginesIssues = await findEnginesIssues(
      projectConfig,
      datasource,
      [...parsedTargets]
        .filter(([key]) => !byTarget || !keyPattern || keyPattern.test(key))
        .map(([key, target]) => ({ ...target, key })),
      getFeaturevisorVersion(),
    );
    for (const issue of enginesIssues) {
      if (!byTarget && options.entityType && options.entityType !== issue.entityType) continue;
      if (!byTarget && keyPattern && !keyPattern.test(issue.key)) continue;
      await reportSimpleError({
        entityType: issue.entityType,
        key: issue.key,
        fullPath: getFullPathFromKey(issue.entityType, issue.key),
        message: describeEnginesIssue(issue),
        pathParts: issue.path,
        code: "engines_unsupported",
        value: { construct: issue.construct, targets: issue.targets },
      });
    }
  }

  // Schemas whose rules reach applications only copied into a delivered schema that embeds them:
  // for each, the schemas that embed it, with the targets delivering them and where they embed it.
  const embeddedThrough = new Map<
    string,
    Map<string, { targets: Set<string>; environments: Set<string> }>
  >();
  // Patterns in a target's `includeSchemas` and `excludeSchemas` must match a schema, and
  // schema "2" targets deliver none. Returns the targets that deliver each schema.
  async function reportTargetSchemaPatterns() {
    const deliveringTargets = new Map<string, string[]>();
    for (const targetKey of targets) {
      let target = parsedTargets.get(targetKey);
      if (!target) {
        try {
          const parsed = await datasource.readTarget(targetKey);
          if (targetZodSchema.safeParse(parsed, diagnosticParseOptions).success) target = parsed;
        } catch {
          // Linting targets reports this.
        }
      }
      if (!target) continue;
      const reportsTarget =
        (!options.entityType || options.entityType === "target") &&
        (!keyPattern || keyPattern.test(targetKey));

      if (reportsTarget) {
        for (const field of ["includeSchemas", "excludeSchemas"] as const) {
          const patterns = target[field];
          if (!Array.isArray(patterns)) continue;
          for (const [index, pattern] of patterns.entries()) {
            if (schemas.some((schemaKey) => matchesFeaturePatterns(schemaKey, [pattern]))) continue;
            await reportSimpleError({
              entityType: "target",
              key: targetKey,
              fullPath: getFullPathFromKey("target", targetKey),
              message: `"${pattern}" in \`${field}\` matches no schema.`,
              pathParts: [field, index],
              code: "unknown_schema",
            });
          }
        }
      }

      const delivered = getTargetSchemaKeys(target, schemas, schemasByKey);
      if (delivered.length === 0) continue;
      if (target.schemaVersion === "2") {
        if (reportsTarget) {
          await reportSimpleError({
            entityType: "target",
            key: targetKey,
            fullPath: getFullPathFromKey("target", targetKey),
            message: `A target with \`schemaVersion: "2"\` cannot deliver schemas, since its datafiles are for the v3 SDK. It selects ${delivered.map((schemaKey) => `"${schemaKey}"`).join(", ")}.`,
            detail:
              'Leave the schemas out with `excludeSchemas`, or deliver them from a target with schema "4".',
            pathParts: ["schemaVersion"],
            code: "schema_v2_unsupported",
          });
        }
        continue;
      }
      for (const schemaKey of delivered) {
        deliveringTargets.set(schemaKey, [...(deliveringTargets.get(schemaKey) || []), targetKey]);
        // A schema that embeds brings each environment's schema's rules, and so its patterns.
        const root = schemasByKey[schemaKey];
        if (!hasEmbed(root) || !Array.isArray(projectConfig.environments)) continue;
        for (const environment of projectConfig.environments) {
          const { key: embedded } = getEmbeddedSchemaKey(root, environment, projectConfig);
          if (embedded === undefined || !schemasByKey[embedded]) continue;
          const roots = embeddedThrough.get(embedded) || new Map();
          embeddedThrough.set(embedded, roots);
          const through = roots.get(schemaKey) || { targets: new Set(), environments: new Set() };
          roots.set(schemaKey, through);
          through.targets.add(targetKey);
          through.environments.add(environment);
        }
      }
    }
    return deliveringTargets;
  }

  // Every `pattern` a target delivers is portable and cannot backtrack exponentially, by the
  // strict rules, since applications test untrusted input against it. So is every pattern of an
  // `input` leaf, whose conditions lint already holds to the conditions' subset and those rules.
  async function reportDeliveredSchemaPatterns(deliveringTargets: Map<string, string[]>) {
    const quoted = (keys: Iterable<string>) => [...keys].map((one) => `"${one}"`).join(", ");
    // A schema delivered under its own key says so, and one only embedded names what embeds it.
    const reasons = new Map<string, string>();
    for (const [schemaKey, targetKeys] of deliveringTargets)
      reasons.set(schemaKey, `target ${quoted(targetKeys)} delivers this schema`);
    for (const [schemaKey, roots] of embeddedThrough) {
      if (reasons.has(schemaKey)) continue;
      const [[root, { targets, environments }]] = [...roots];
      const more = roots.size > 1 ? ` and ${roots.size - 1} more` : "";
      reasons.set(
        schemaKey,
        `target ${quoted(targets)} delivers this schema as "${root}"${more} in ${listed([...environments])}`,
      );
    }
    for (const [schemaKey, reason] of reasons) {
      if (keyPattern && !keyPattern.test(schemaKey)) continue;
      const schema = schemasByKey[schemaKey];
      const fullPath = getFullPathFromKey("schema", schemaKey);
      // A leaf compiled from an expression is reported at its place in the expression.
      expressionContext = { fullPath, records: getConditionExpressions(schema) };
      try {
        for (const { pattern, path: patternPath, operator } of getSchemaPatterns(schema)) {
          if (
            operator &&
            (getPortableRegexError(pattern) || getBacktrackingError(pattern, { strict: true }))
          )
            continue;
          const portableError = getSchemaPatternError(pattern);
          const backtrackingError =
            !portableError && getBacktrackingError(pattern, { strict: true });
          if (!portableError && !backtrackingError) continue;
          const what = operator ? `The pattern of \`${operator}\`` : "`pattern`";
          await reportSimpleError({
            entityType: "schema",
            key: schemaKey,
            fullPath,
            message: portableError
              ? `${what} ${portableError} in the cross-SDK regex subset, since ${reason} to applications.`
              : `${what} ${backtrackingError}. T${reason.slice(1)} to applications, which test untrusted input against it.`,
            pathParts: patternPath,
            code: portableError ? "unportable_regex" : "regex_backtracking",
          });
        }
      } finally {
        expressionContext = undefined;
      }
    }
  }

  // Schemas that targets deliver to applications.
  if (!options.entityType || options.entityType === "target" || options.entityType === "schema") {
    const deliveringTargets = await reportTargetSchemaPatterns();
    if (!options.entityType || options.entityType === "schema") {
      await reportDeliveredSchemaPatterns(deliveringTargets);
    }
  }

  // Spec files that share a test key stop tests and scenarios from being listed, so lint
  // reports every collision as an issue of its own and checks the specs once they are fixed
  let testKeyCollisionsReported = false;
  async function reportTestKeyCollisions(collisions: TestKeyCollisionDetail[]) {
    for (const collision of collisions) {
      if (keyPattern && !keyPattern.test(collision.key)) continue;
      const [kept, ...others] = collision.filePaths;
      for (const filePath of others) {
        const rename = collision.renames.find((candidate) => candidate.from === filePath);
        await reportSimpleError({
          entityType: "test",
          key: collision.key,
          fullPath: filePath,
          message: `Test key "${collision.key}" is also used by ${path.relative(process.cwd(), kept)}.`,
          detail: `A test key drops a final ".spec", so both files are one test. Rename this one${rename ? `, for example to ${path.basename(rename.to)}` : ""}.`,
          code: "test_key_collision",
        });
      }
    }
    if (!isJsonMode) {
      console.log(CLI_FORMAT_YELLOW, "Test specs are linted once their keys are unique.");
      console.log("");
    }
  }
  async function listSpecs(list: () => Promise<string[]>): Promise<string[]> {
    try {
      return await list();
    } catch (error) {
      if (!(error instanceof TestKeyCollisionError)) throw error;
      if (!testKeyCollisionsReported) {
        testKeyCollisionsReported = true;
        if (
          !options.entityType ||
          options.entityType === "test" ||
          options.entityType === "scenario"
        )
          await reportTestKeyCollisions(error.collisions);
      }
      return [];
    }
  }

  // lint queries kept in the project: their shape, then their FQL against the project's names
  // a datasource from before queries, such as a custom one, keeps none
  const queries: string[] =
    typeof datasource.listQueries === "function" ? await datasource.listQueries() : [];

  if (!options.entityType || options.entityType === "query") {
    await lintReservedNamespaceCharacterInEntityPaths("query");

    const filteredKeys = !keyPattern ? queries : queries.filter((key) => keyPattern.test(key));

    if (filteredKeys.length > 0) {
      logProgress(filteredKeys.length, "query");
    }

    const queryZodSchema = getQueryZodSchema(projectConfig);
    // Catalog's parser, loaded only for a project that keeps queries
    let parsing: { parseFql: typeof import("@featurevisor/catalog").parseFql; project: FqlProject };
    const parserFor = async () => {
      if (parsing) return parsing;
      const { parseFql } = await import("@featurevisor/catalog");
      const featureVariables: Record<string, string[]> = {};
      for (const key of features) {
        featureVariables[key] = Object.keys(featuresByKey[key]?.variablesSchema || {});
      }
      parsing = {
        parseFql,
        project: {
          environments: projectConfig.environments || [],
          features: featureVariables,
          variables,
          attributes,
          // Their values take a time and a timezone, as FQL then checks
          timestamps: attributes.filter((key) => attributesByKey[key]?.format === "date-time"),
        },
      };
      return parsing;
    };

    for (const key of filteredKeys) {
      const fullPath = getFullPathFromKey("query", key);

      if (!isValidEntityKey(key, projectConfig.namespaceCharacter)) {
        await reportSimpleError({
          entityType: "query",
          key,
          fullPath,
          message: `Invalid name: "${key}"`,
          detail: ENTITY_NAME_REGEX_ERROR,
          code: "invalid_name",
        });
      }

      try {
        const parsed = await datasource.readQuery(key);
        const result = queryZodSchema.safeParse(parsed, diagnosticParseOptions);

        if (!result.success && "error" in result) {
          await reportZodValidationError("query", key, fullPath, result.error);
        } else {
          const { parseFql, project } = await parserFor();
          // Each at its line and column in the file, with the line and carets under the place
          for (const error of parseFql(parsed.query, project).errors) {
            const item = locateExpressionItem(
              {
                filePath: path.relative(process.cwd(), fullPath),
                entityType: "query",
                key,
                path: ["query"],
                code: "invalid_query",
                message: `The query does not parse: ${error.message}`,
              },
              fullPath,
              ["query"],
              {
                start: { offset: error.start, line: error.line, column: error.column },
                end: {
                  offset: error.end,
                  line: error.line,
                  column: error.column + error.end - error.start,
                },
              },
              "query",
            );
            await printExpressionError(item, fullPath);
          }
        }
        await reportMergeKeys("query", key, fullPath, parsed);
        await reportDeadlines("query", key, fullPath, parsed);
      } catch (error) {
        await reportThrownError("query", key, fullPath, error);
      }
    }
  }

  // lint tests
  const tests = await listSpecs(() => datasource.listTests());

  const testsZodSchema = getTestsZodSchema(
    projectConfig,
    features as [string, ...string[]],
    segments as [string, ...string[]],
    targets as [string, ...string[]],
    variables as [string, ...string[]],
    featuresByKey,
    segmentsByKey,
    schemas,
  );

  if (!options.entityType || options.entityType === "test") {
    await lintReservedNamespaceCharacterInEntityPaths("test");

    const filteredKeys = !keyPattern ? tests : tests.filter((key) => keyPattern.test(key));

    if (filteredKeys.length > 0) {
      logProgress(filteredKeys.length, "test");
    }

    for (const key of filteredKeys) {
      const fullPath = datasource.getTestSourcePath
        ? datasource.getTestSourcePath(key)
        : getFullPathFromKey("test", key);

      if (!isValidEntityKey(key, projectConfig.namespaceCharacter)) {
        await reportSimpleError({
          entityType: "test",
          key,
          fullPath,
          message: `Invalid name: "${key}"`,
          detail: ENTITY_NAME_REGEX_ERROR,
          code: "invalid_name",
        });
      }

      try {
        const parsed = await datasource.readTest(key);

        for (const warning of getTestContextWarnings(parsed, attributesByKey, schemasByKey)) {
          await reportWarning({
            filePath: path.relative(process.cwd(), fullPath),
            entityType: "test",
            key,
            path: warning.path,
            code: "context_value_mismatch",
            message: warning.message,
          });
        }

        const result = testsZodSchema.safeParse(parsed, diagnosticParseOptions);

        if (!result.success && "error" in result) {
          await reportZodValidationError("test", key, fullPath, result.error);
        }
        await reportMergeKeys("test", key, fullPath, parsed);
        await reportArchivedReferences("test", key, fullPath, parsed);
      } catch (error) {
        await reportThrownError("test", key, fullPath, error);
      }
    }
  }

  // lint scenarios
  const scenarios = await listSpecs(() => datasource.listScenarios());
  const scenariosZodSchema = getScenariosZodSchema(
    projectConfig,
    features as [string, ...string[]],
    segments as [string, ...string[]],
    targets as [string, ...string[]],
    variables as [string, ...string[]],
    featuresByKey,
  );

  if (!options.entityType || options.entityType === "scenario") {
    if (options.entityType === "scenario") {
      await lintReservedNamespaceCharacterInEntityPaths("scenario");
    }

    const filteredKeys = !keyPattern ? scenarios : scenarios.filter((key) => keyPattern.test(key));

    if (filteredKeys.length > 0) {
      logProgress(filteredKeys.length, "scenario");
    }

    for (const key of filteredKeys) {
      let fullPath = getFullPathFromKey("scenario", key);
      try {
        fullPath = datasource.getScenarioSourcePath(key);
      } catch {
        // Custom adapters may not expose a source path.
      }

      if (!isValidEntityKey(key, projectConfig.namespaceCharacter)) {
        await reportSimpleError({
          entityType: "scenario",
          key,
          fullPath,
          message: `Invalid name: "${key}"`,
          detail: ENTITY_NAME_REGEX_ERROR,
          code: "invalid_name",
        });
      }

      try {
        const parsed = await datasource.readScenario(key);
        for (const warning of getTestContextWarnings(parsed, attributesByKey, schemasByKey, true)) {
          await reportWarning({
            filePath: path.relative(process.cwd(), fullPath),
            entityType: "scenario",
            key,
            path: warning.path,
            code: "context_value_mismatch",
            message: warning.message,
          });
        }
        const result = scenariosZodSchema.safeParse(parsed, diagnosticParseOptions);

        if (!result.success && "error" in result) {
          await reportZodValidationError("scenario", key, fullPath, result.error);
        }
        await reportMergeKeys("scenario", key, fullPath, parsed);
        await reportArchivedReferences("scenario", key, fullPath, parsed);
      } catch (error) {
        await reportThrownError("scenario", key, fullPath, error);
      }
    }
  }

  if (
    !options.entityType ||
    options.entityType === "feature" ||
    options.entityType === "variable" ||
    options.entityType === "segment"
  ) {
    const reportDependencyError = async (error: unknown) => {
      const cycleError = isDependencyCycleError(error) ? error : null;
      const cycleOrigin = cycleError?.origin;
      const entityType: LintEntityType = cycleOrigin
        ? cycleOrigin[0] === "variable"
          ? "variable"
          : cycleOrigin[0] === "segment"
            ? "segment"
            : "feature"
        : variables.length > 0
          ? "variable"
          : "feature";
      const key = cycleOrigin
        ? cycleOrigin[1]
        : entityType === "variable"
          ? variables[0] || ""
          : features[0] || "";
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof EntityParseError || error instanceof ConditionExpressionError) {
        await reportThrownError(entityType, key, getFullPathFromKey(entityType, key), error);
      } else if (
        !message.startsWith("Legacy feature `required` was removed") ||
        !errors.some((item) => item.path.join(".") === "required")
      ) {
        await reportSimpleError({
          entityType,
          key,
          fullPath: key ? getFullPathFromKey(entityType, key) : process.cwd(),
          message,
          pathParts: cycleError ? cycleError.path : [],
          code: cycleError ? cycleError.code : "dependency_validation_failed",
        });
      }
    };
    try {
      const graph = await buildDependencyGraph(datasource);
      const cycles = await findDependencyCycles(datasource, graph);
      for (const cycle of cycles) await reportDependencyError(cycle);
      // Depth and cost estimation are useful only for an acyclic evaluation graph.
      const deepChains = cycles.length
        ? []
        : findDeepDependencyChains(graph, PORTABLE_DEPENDENCY_HANDOFFS);
      for (const chain of deepChains) {
        const node = JSON.parse(chain.root) as string[];
        const entityType: LintEntityType = node[0] === "variable" ? "variable" : "feature";
        const key = node[1];
        if (options.entityType && options.entityType !== entityType) continue;
        const location =
          node[0] === "feature-variable"
            ? ["variablesSchema", node[2]]
            : entityType === "variable" && variablesByKey[key]?.compose
              ? ["compose"]
              : ["conditions"];
        const description = describeDependencyChain(chain.nodes);
        if (chain.handoffs > DEPENDENCY_HANDOFF_LIMIT) {
          await reportSimpleError({
            entityType,
            key,
            fullPath: getFullPathFromKey(entityType, key),
            message: `Evaluation needs ${chain.handoffs} dependency handoffs, more than the runtime limit of ${DEPENDENCY_HANDOFF_LIMIT}, so SDKs fail it: ${description}. Shorten the chain.`,
            pathParts: location,
            code: "dependency_depth_exceeded",
          });
        } else {
          await reportWarning({
            filePath: path.relative(process.cwd(), getFullPathFromKey(entityType, key)),
            entityType,
            key,
            path: location,
            code: "dependency_depth",
            message: `Evaluation needs ${chain.handoffs} dependency handoffs: ${description}. Small native thread stacks, such as 512 KB mobile threads, can fail deep chains. Keep chains at ${PORTABLE_DEPENDENCY_HANDOFFS} or fewer where you can.`,
          });
        }
      }
      for (const estimate of cycles.length ? [] : estimateDependencyExpansion(graph)) {
        const node = JSON.parse(estimate.root) as string[];
        const entityType: LintEntityType =
          node[0] === "variable" ? "variable" : node[0] === "segment" ? "segment" : "feature";
        const key = node[1];
        if (options.entityType && options.entityType !== entityType) continue;
        await reportWarning({
          filePath: path.relative(process.cwd(), getFullPathFromKey(entityType, key)),
          entityType,
          key,
          path:
            entityType === "variable" && variablesByKey[key]?.compose
              ? ["compose"]
              : ["conditions"],
          code: "dependency_expansion_cost",
          message: `More than 1000 distinct dependency edges are reachable from this request (estimate capped at 1001). Memoization avoids counting shared paths repeatedly.`,
        });
      }
    } catch (error) {
      await reportDependencyError(error);
    }
  }

  return {
    hasError: errors.length > 0,
    errors,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

export const lintPlugin: Plugin = {
  command: "lint",
  handler: async function (options) {
    const { rootDirectoryPath, projectConfig, datasource, parsed } = options;

    assertProjectSetJsonSelection(projectConfig, parsed.set, parsed.json);
    assertNowOption(parsed.now);
    const failOn: string[] = ([] as unknown[]).concat(parsed.failOn ?? []).map(String);
    for (const code of failOn) {
      if (!isLintWarningCode(code)) {
        throw new FeaturevisorCLIError(
          `Invalid --fail-on: ${JSON.stringify(code)} is not a lint warning code.${
            suggestKey(code, [...LINT_WARNING_CODES]) ||
            ` The warning codes are ${LINT_WARNING_CODES.join(", ")}.`
          }`,
          { code: "invalid_cli_arguments", details: { option: "failOn", value: code } },
        );
      }
    }

    const executions = await getProjectSetExecutions(projectConfig, datasource, parsed.set);
    let hasError = false;

    for (const execution of executions) {
      printSetHeader(projectConfig, execution.set, parsed.json);

      const result = await lintProject(
        {
          rootDirectoryPath,
          projectConfig: execution.projectConfig,
          datasource: execution.datasource,
          options: parsed,
        },
        {
          keyPattern: parsed.keyPattern,
          entityType: parsed.entityType,
          authors: parsed.authors,
          json: parsed.json,
          pretty: parsed.pretty,
          v3MutationOrder: parsed.v3MutationOrder,
          verbose: parsed.verbose,
          now: parsed.now,
          failOn,
        },
      );

      if (parsed.json) {
        const payload = { errors: result.errors, warnings: result.warnings || [] };
        console.log(parsed.pretty ? JSON.stringify(payload, null, 2) : JSON.stringify(payload));
      }

      if (result.hasError) {
        hasError = true;
      }
    }

    if (hasError) {
      return false;
    }

    if (!parsed.json) {
      console.log("");
      console.log(CLI_FORMAT_GREEN, "✔ No lint errors found");
    }
  },
  examples: [
    {
      command: "lint",
      description: "Lint all entities",
    },
    {
      command: "lint --v3-mutation-order",
      description: "Show values that change because v4 applies mutations in authored order",
    },
    {
      command: "lint --entity-type=feature",
      description: "Lint only features",
    },
    {
      command: "lint --entity-type=segment",
      description: "Lint only segments",
    },
    {
      command: "lint --entity-type=schema",
      description: "Lint only schemas",
    },
    {
      command: "lint --entity-type=test",
      description: "Lint only tests",
    },
    {
      command: "lint --entity-type=scenario",
      description: "Lint only scenarios",
    },
    {
      command: 'lint --key-pattern="abc"',
      description: `Lint only entities with keys containing "abc"`,
    },
    {
      command: "lint --now=2027-03-01T09:00:00Z",
      description: "Warn about deadlines as they stand at a moment",
    },
    {
      command: "lint --fail-on=deadline_overdue",
      description: "Fail on overdue deadlines, as well as on errors",
    },
    {
      command: "lint --json",
      description: "Print lint errors as JSON",
    },
    {
      command: "lint --json --pretty",
      description: "Print lint errors as pretty JSON",
    },
  ],
};
