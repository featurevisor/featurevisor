import childProcess from "child_process";
import { createHash } from "crypto";
import * as fs from "fs";
import * as path from "path";
import type {
  Attribute,
  BucketBy,
  ComposeReference,
  HistoryEntry,
  ParsedFeature,
  Scenario,
  Schema,
  Segment,
  Target,
  Test,
  TestScenario,
  ParsedVariable,
} from "@featurevisor/types";

import type {
  ActivityDay,
  CatalogEntityType,
  CatalogIndex,
  CatalogManifest,
  DevEditor,
  EntityDetail,
  EntityPromotion,
  EntityReference,
  EntitySummary,
  HistoryEntity,
  HistoryEntry as CatalogHistoryEntry,
  LastModified,
  SavedQuery,
  SetOverview,
} from "../types";
import { getComparisonReads } from "@featurevisor/expressions";

import { sortSetKeys } from "../entityTypes";
import { swapSides } from "../comparisonSides";
import { getTestReferences } from "../testReferences";
import { getShown, writePieces } from "../components/valuePieces";
import { readJson } from "../components/valueShape";
import {
  NOT_IN_REPORT,
  countTestCases,
  getTestReportCoverage,
  getTestReportStatus,
} from "../testModel";
import { getCatalogInputWatchPaths, watchCatalogInputs } from "./watch";
import {
  canServeFromThread,
  EDITORIAL_DIRECTORY,
  isPathWithinDirectory,
  startCatalogServer,
  startCatalogServerThread,
  type CatalogServerHandle,
} from "./server";
import {
  createCatalogDefinitionCache,
  createCatalogSnapshot,
  createPause,
  invalidateCatalogDefinitions,
  mapLimit,
  type CatalogDefinitionCache,
} from "./snapshot";
import { CatalogStorageWriter } from "./storageWriter";
import { DependencyGraph, fromNodeId, toNodeId } from "../dependencyGraph";
import {
  collectAuthoredReferences,
  groupAuthoredReferences,
  type AuthoredReference,
} from "../dependencyReferences";
import { describeBucketBy } from "../bucketBy";
import { getDatafileName } from "../queryData";
import { encodeCatalogIndex } from "../indexCodec";
import {
  encodeDeadline,
  getDeadlines,
  getMetadataTerms,
  getOwners,
  toMetadataJson,
} from "../metadata";
import { getInheritedEnvironments, withInheritedEntries } from "../environmentInheritance";
import {
  NO_ENVIRONMENT,
  createRolloutReader,
  getFeatureEnvironmentStatus,
  getRollouts,
} from "./featureReach";
import { countRolloutStates, orderEnvironments } from "../rolloutState";
import { rewriteCatalogHtml } from "./html";
import { isCatalogStorageDescriptor } from "../storage";
import {
  getReleaseLanes,
  isSameEverywhere,
  mergeDefinition,
  readPromotions,
  sortSetsByFlows,
  type DefinitionVersions,
} from "./lanes";

export { isLoopbackHost, resolveCatalogRequestPath, type CatalogServerHandle } from "./server";

const CATALOG_SCHEMA_VERSION = "1";
const CATALOG_VERSION: string = require("@featurevisor/catalog/package.json").version;
const CATALOG_HISTORY_PAGE_SIZE = 50;
/**
 * Quiet time after the last file event before rebuilding. An editor's save finishes within a
 * few milliseconds, and events arriving during a rebuild queue another one.
 */
const CATALOG_WATCH_DEBOUNCE_MS = 100;
/** How long a rebuild goes on before open pages say so */
const CATALOG_SLOW_REBUILD_MS = 400;
const CLI_FORMAT_GREEN = "\x1b[32m%s\x1b[0m";
const CLI_FORMAT_DIM = "\x1b[2m%s\x1b[0m";
const CLI_FORMAT_BOLD = "\x1b[1m%s\x1b[0m";

export interface CatalogPluginParsedOptions {
  _: string[];
  [key: string]: any;
}

export interface CatalogPluginHandlerOptions {
  rootDirectoryPath: string;
  projectConfig: any;
  datasource: any;
  parsed: CatalogPluginParsedOptions;
}

export interface CatalogPlugin {
  command: string;
  description?: string;
  /** false fails the command with exit code 1, and a number exits with that code */
  handler: (options: CatalogPluginHandlerOptions) => Promise<void | boolean | number>;
  examples: {
    command: string;
    description: string;
  }[];
}

export interface CatalogRuntime {
  /** Hash effective inputs using Core's report provenance contract. */
  getTestInputFingerprint?: (projectConfig: any, datasource: any) => Promise<string>;
  /** Exact allocation state files used by the report fingerprint. */
  getTestInputStatePaths?: (projectConfig: any) => string[];
  getProjectSetExecutions: (
    projectConfig: any,
    datasource: any,
    selectedSet?: string,
  ) => Promise<Array<{ set: string; projectConfig: any; datasource: any }>>;
  getCatalogTargetMemberships: (
    projectConfig: any,
    datasource: any,
  ) => Promise<Record<string, CatalogTargetMembership>>;
  reloadCatalogProject?: (
    rootDirectoryPath: string,
  ) => Promise<{ projectConfig: any; datasource: any }>;
  /**
   * The path of the module with `createInstructionsHandler`, which `editor` changes the project
   * with. A path, since the server that answers with it runs in a thread of its own.
   */
  instructionsHandlerPath?: string;
  /** The same for `createRepositoryHandler`, which says what is not committed and commits it */
  repositoryHandlerPath?: string;
  /** Apply one authored global override to a value, using the builder's own semantics. */
  resolveOverrideValue?: (variable: any, override: any, baseValue: any) => any;
  /**
   * What promoting everything from each set to the next would change, by definition as `type:key`,
   * and whether it would undo a change made in the set it goes to.
   */
  previewPromotions?: (options: {
    rootDirectoryPath: string;
    projectConfig: any;
    /** In the order a change moves through them */
    sets: Array<{ set: string; datasource: any }>;
    /** Commits that changed a definition in a set */
    getRevisions: (set: string, type: any, key: string) => Array<{ commit: string }>;
    cache?: Map<string, any>;
  }) => Promise<Record<string, EntityPromotion[]>>;
  /** The whole project's datafile per environment, which the Query page evaluates with. */
  getCatalogDatafiles?: (
    projectConfig: any,
    datasource: any,
    /** Only these, by name or null without environments, rather than every environment */
    environments?: Array<string | null>,
  ) => Promise<Array<{ environment: string | null; datafile: unknown }>>;
}

export interface CatalogTargetMembership {
  features: string[];
  variables: string[];
  /** Segments in the Target's datafiles. Without it, segments come from features and variables. */
  segments?: string[];
  /** Schemas the Target's datafiles carry, for @featurevisor/schemas. */
  schemas?: string[];
  /** Members the Target does not select itself, held only because selected entities need them. */
  dependencyFeatures?: string[];
  dependencyVariables?: string[];
  datafiles?: Array<{ environment: string | null; bytes: number; gzipBytes: number }>;
}

export interface CatalogExportOptions {
  outDir?: string;
  copyAssets?: boolean;
  browserRouter?: boolean;
  dev?: boolean;
  devEditors?: DevEditor[];
  devSession?: CatalogDevSession;
  preserveAssets?: boolean;
  /** Path to a `featurevisor test --json` report whose results are shown alongside tests. */
  testReport?: string;
  /** Human readable JSON for local inspection. */
  prettyOutput?: boolean;
  /**
   * Publish immutable blocks and switch the manifest only after success. Defaults to true.
   * The plain layout is for inspection and small projects only.
   */
  compactStorage?: boolean;
  blockSize?: number;
  /** Input events for a dev rebuild; absent means rebuild every set. */
  changedPaths?: string[];
  /** Branch for source and edit links, instead of discovering it from Git. */
  branch?: string;
}

/** The parts of an export its session already has are used, and nothing is written */
export type CatalogPreviewOptions = CatalogExportOptions & { devSession: CatalogDevSession };

export interface CatalogServeOptions {
  outDir?: string;
  port?: number | string;
  browserRouter?: boolean;
  liveReload?: boolean;
  prettyOutput?: boolean;
  blockSize?: number;
  copyAssets?: boolean;
  testReport?: string;
  /** Branch for source and edit links, instead of discovering it from Git. */
  branch?: string;
  /** Serve from a thread of its own, so an export in this one never keeps a page waiting */
  thread?: boolean;
  /** Listen before there is an export, and hold the manifest until the handle's `show` */
  waiting?: boolean;
  /** Let pages change the project, on this machine alone, as `editor` does */
  editorial?: boolean;
}

interface CatalogHistoryIndex {
  entries: CatalogHistoryEntry[];
  bySet: Record<string, CatalogHistoryEntry[]>;
  byEntity: Record<string, CatalogHistoryEntry[]>;
  lastModifiedByEntity: Record<string, LastModified>;
  /** What Git gave, to read only what comes after it the next time */
  read?: CatalogReadHistory;
}

interface CatalogReadHistory {
  /** How it was read. Another configuration reads other commits. */
  signature: string;
  /** The last commit there was */
  head: string;
  /** By set, and the project's own by an empty name */
  entries: Record<string, HistoryEntry[]>;
}

const NO_HISTORY: CatalogHistoryIndex = {
  entries: [],
  bySet: {},
  byEntity: {},
  lastModifiedByEntity: {},
};

type CatalogHistoryEntityType = HistoryEntry["entities"][number]["type"];

interface CatalogDevSession {
  outputDirectoryPath: string;
  devEditors: DevEditor[];
  /** Read while everything else goes on, as it can take the longest of all */
  history: Promise<CatalogHistoryIndex>;
  /** The same, once it is there */
  historyIndex?: CatalogHistoryIndex;
  links: CatalogManifest["links"];
  repositoryRootDirectoryPath: string;
  repositorySourceRootDirectoryPath: string;
  gitFingerprint?: string;
  setIndexes?: Record<string, CatalogIndex>;
  publishedStorage?: CatalogManifest["storage"];
  publishedOutputDirectoryPath?: string;
  exportSignature?: string;
  failedChangedPaths?: string[];
  reportVerifications?: Record<string, CatalogTestReportResult["verification"]>;
  /** Parsed definitions reused across rebuilds while their sources are unchanged. */
  definitions?: CatalogDefinitionCache;
  /** Real paths for editor links, resolved once per session. */
  realPaths?: Map<string, string>;
  /** Definitions as commits left them, read once per session for what promotions would change */
  revisions?: Map<string, unknown>;
}

interface CatalogShownHistory {
  historyIndex: CatalogHistoryIndex;
  /** Commits that changed a definition in one environment's set, where each has one */
  getRevisions?: (set: string, type: string, key: string) => CatalogHistoryEntry[];
}

interface CatalogBuildContext {
  runtime: CatalogRuntime;
  rootDirectoryPath: string;
  repositorySourceRootDirectoryPath: string;
  outputDirectoryPath: string;
  dataDirectoryPath: string;
  /** Waits for history, which Git reads while definitions are read and related to each other */
  getHistory: () => Promise<CatalogShownHistory>;
  devEditors: DevEditor[];
  progress: CatalogProgressReporter;
  writer: Pick<CatalogStorageWriter, "write">;
  compactStorage?: boolean;
  testReport?: CatalogTestReportIndex;
  definitions?: CatalogDefinitionCache;
  realPaths?: Map<string, string>;
  revisions?: Map<string, unknown>;
  /** Writes history, unless false, which is before it is there */
  history?: boolean;
  /** Builds and writes the Query page's datafiles, unless false */
  datafiles?: boolean;
  /**
   * Works out what each Target delivers, unless false. That builds every Target's datafile in
   * every environment, the most a query's data costs, and only the `targets` property reads it.
   * Nothing is written about a Target then.
   */
  targets?: boolean;
}

type CatalogTestReportResult = NonNullable<EntityDetail["report"]>;

interface CatalogTestReportIndex {
  provenance?: {
    version: number;
    algorithm: string;
    sets: Array<{ set: string | null; fingerprint: string }>;
  };
  summary: NonNullable<CatalogManifest["testReport"]>;
  specs: Map<string, CatalogTestReportResult>;
  observedRules: Map<string, NonNullable<EntityDetail["observedRules"]>>;
  observedOverrides: Map<string, NonNullable<EntityDetail["observedOverrides"]>>;
}

function getReportSpecId(set: string | null | undefined, source: string, key: string) {
  return JSON.stringify([set || "", source, key]);
}

function getReportEntityId(set: string | null | undefined, key: string) {
  return JSON.stringify([set || "", key]);
}

/** Read a report version 1 document produced by `featurevisor test --json`. */
function readTestReport(filePath: string): CatalogTestReportIndex {
  const report = JSON.parse(fs.readFileSync(filePath, "utf8"));
  if (!report || report.schemaVersion !== 1 || !Array.isArray(report.results)) {
    throw new Error(`Unsupported test report at ${filePath}; expected report schemaVersion 1.`);
  }

  const specs = new Map<string, CatalogTestReportResult>();
  for (const spec of report.results) {
    const source = spec.type === "scenario" ? "scenario" : "test";
    // Report specs carry the entity key; the public test key is part of each case identity.
    let testKey = spec.key;
    try {
      const identity = JSON.parse(spec.cases?.[0]?.id);
      if (typeof identity?.[2] === "string") testKey = identity[2];
    } catch {
      // Fall back to the spec key when a runner reports no parsable case identity.
    }
    const specId = getReportSpecId(spec.set, source, testKey);
    const result: CatalogTestReportResult = {
      verification: "unverified",
      passed: Boolean(spec.passed),
      cases: (Array.isArray(spec.cases) ? spec.cases : []).map((testCase: any) => {
        let identity: unknown[] = [];
        try {
          identity = JSON.parse(testCase.id);
          if (!Array.isArray(identity)) identity = [];
        } catch {
          identity = [];
        }
        return {
          id:
            Array.isArray(identity) && identity.length === 5 ? JSON.stringify(identity) : undefined,
          assertionKey: typeof identity[3] === "string" ? identity[3] : undefined,
          assertionIndex: typeof identity[3] === "number" ? identity[3] : undefined,
          caseIndex: typeof identity[4] === "number" ? identity[4] : undefined,
          passed: Boolean(testCase.passed),
          errors: (Array.isArray(testCase.errors) ? testCase.errors : []).map((error: any) => ({
            message: String(error.message || "Failed"),
            path: Array.isArray(error.path) ? error.path : undefined,
            expected: error.expected,
            actual: error.actual,
          })),
        };
      }),
    };
    const previous = specs.get(specId);
    if (previous) {
      previous.passed = previous.passed && result.passed;
      // Retain duplicate identities so coverage cannot mistake repeated rows for completeness.
      previous.cases.push(...result.cases);
    } else {
      specs.set(specId, result);
    }
  }

  const observedRules = new Map<string, NonNullable<EntityDetail["observedRules"]>>();
  const observedOverrides = new Map<string, NonNullable<EntityDetail["observedOverrides"]>>();
  for (const selection of report.coverage?.selections || []) {
    if (selection.featureKey && typeof selection.ruleKey === "string") {
      const id = getReportEntityId(selection.set, selection.featureKey);
      const list = observedRules.get(id) || [];
      if (
        !list.some(
          (item) =>
            item.environment === selection.environment && item.ruleKey === selection.ruleKey,
        )
      ) {
        list.push({ environment: selection.environment ?? null, ruleKey: selection.ruleKey });
      }
      observedRules.set(id, list);
    }
    if (selection.variableKey && !selection.featureKey && Array.isArray(selection.overridePath)) {
      const id = getReportEntityId(selection.set, selection.variableKey);
      const list = observedOverrides.get(id) || [];
      const pathKey = JSON.stringify(selection.overridePath);
      if (
        !list.some(
          (item) =>
            item.environment === selection.environment && JSON.stringify(item.path) === pathKey,
        )
      ) {
        list.push({
          environment: selection.environment ?? null,
          path: selection.overridePath.map(String),
        });
      }
      observedOverrides.set(id, list);
    }
  }

  return {
    provenance: report.provenance,
    summary: {
      verification: "unverified",
      runner: String(report.runner || "unknown"),
      passed: Boolean(report.passed),
      summary: report.summary || {},
      hasCoverage: Boolean(report.coverage),
    },
    specs,
    observedRules,
    observedOverrides,
  };
}

type CatalogTestSource = "test" | "scenario";

/** What each environment has of a definition by its "type:key", where each is a set of its own */
type VersionsReader = (id: string) => DefinitionVersions | undefined;

/** A set of the project, or the project itself, as the runtime reads it */
interface CatalogExecution {
  /** Empty for a project without sets */
  set: string;
  projectConfig: any;
  datasource: any;
}

/** One with its definitions, and whether the test report was made from them */
interface CatalogSource extends CatalogExecution {
  maps: EntityMaps;
  verification: "current" | "stale" | "unverified";
}

interface CatalogTestSpec {
  key: string;
  source: CatalogTestSource;
  test: Test;
}

type EntityMaps = {
  feature: Record<string, ParsedFeature>;
  segment: Record<string, Segment>;
  attribute: Record<string, Attribute>;
  target: Record<string, Target>;
  schema: Record<string, Schema>;
  test: Record<string, CatalogTestSpec>;
  variable: Record<string, ParsedVariable>;
};

type RelationshipMaps = {
  featureTargets: Record<string, Set<string>>;
  featureTests: Record<string, Set<string>>;
  featureRequiredBy: Record<string, Set<string>>;
  featureRequired: Record<string, Set<string>>;
  featureSegments: Record<string, Set<string>>;
  featureAttributes: Record<string, Set<string>>;
  featureSchemas: Record<string, Set<string>>;
  segmentsUsedInFeatures: Record<string, Set<string>>;
  attributesUsedInFeatures: Record<string, Set<string>>;
  attributesUsedInSegments: Record<string, Set<string>>;
  segmentSegments: Record<string, Set<string>>;
  segmentFeatures: Record<string, Set<string>>;
  segmentVariables: Record<string, Set<string>>;
  segmentAttributes: Record<string, Set<string>>;
  segmentsUsedInSegments: Record<string, Set<string>>;
  featuresUsedInSegments: Record<string, Set<string>>;
  variablesUsedInSegments: Record<string, Set<string>>;
  segmentTargets: Record<string, Set<string>>;
  attributeTargets: Record<string, Set<string>>;
  schemasUsedInFeatures: Record<string, Set<string>>;
  segmentTests: Record<string, Set<string>>;
  targetFeatures: Record<string, Set<string>>;
  targetVariables: Record<string, Set<string>>;
  targetSegments: Record<string, Set<string>>;
  targetSchemas: Record<string, Set<string>>;
  schemaTargets: Record<string, Set<string>>;
  schemaTests: Record<string, Set<string>>;
  /** For a schema that embeds, the schemas it embeds in any environment, and the reverse. */
  schemaEmbeds: Record<string, Set<string>>;
  schemaEmbeddedBy: Record<string, Set<string>>;
  /** Schemas that embed this one and are used, so it reaches applications through them. */
  schemaUsedThroughEmbed: Record<string, Set<string>>;
  variableFeatures: Record<string, Set<string>>;
  variableSegments: Record<string, Set<string>>;
  variableAttributes: Record<string, Set<string>>;
  variableSchemas: Record<string, Set<string>>;
  variableTargets: Record<string, Set<string>>;
  variableTests: Record<string, Set<string>>;
  featuresUsedInVariables: Record<string, Set<string>>;
  segmentsUsedInVariables: Record<string, Set<string>>;
  attributesUsedInVariables: Record<string, Set<string>>;
  schemasUsedInVariables: Record<string, Set<string>>;
  featureVariables: Record<string, Set<string>>;
  variablesUsedInFeatures: Record<string, Set<string>>;
  variableVariables: Record<string, Set<string>>;
  variablesUsedInVariables: Record<string, Set<string>>;
  /** Schemas that something uses, whose conditions read the segment or attribute, directly or not. */
  schemasReadingSegment: Record<string, Set<string>>;
  schemasReadingAttribute: Record<string, Set<string>>;
};

interface SourceFileInfo {
  sourcePath: string;
  absolutePath: string;
}

function colorize(value: string, colorCode: number) {
  return `\x1b[${colorCode}m${value}\x1b[0m`;
}

function prettyDuration(diffInMs: number) {
  let diff = Math.abs(diffInMs);

  if (diff === 0) {
    return "0ms";
  }

  const ms = diff % 1000;
  diff = (diff - ms) / 1000;
  const secs = diff % 60;
  diff = (diff - secs) / 60;
  const mins = diff % 60;
  const hrs = (diff - mins) / 60;
  const parts: string[] = [];

  if (hrs) parts.push(`${hrs}h`);
  if (mins) parts.push(`${mins}m`);
  if (secs) parts.push(`${secs}s`);
  if (ms) parts.push(`${ms}ms`);

  return parts.join(" ");
}

function pluralize(count: number, singular: string, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}

function formatCatalogPath(rootDirectoryPath: string, filePath: string) {
  const relativePath = path.relative(rootDirectoryPath, filePath);

  if (relativePath && !relativePath.startsWith("..") && !path.isAbsolute(relativePath)) {
    return relativePath;
  }

  return filePath;
}

class CatalogProgressReporter {
  private readonly startedAt = Date.now();

  constructor(
    private readonly rootDirectoryPath: string,
    private readonly outputDirectoryPath: string,
    /** Where the progress goes, nowhere for a Catalog built in memory */
    private readonly log: (...parts: unknown[]) => void = console.log,
  ) {}

  start(options: { browserRouter: boolean; sets: boolean }) {
    this.log("");
    this.log(CLI_FORMAT_BOLD, "Generating Featurevisor catalog");
    this.log(
      `  ${colorize("Output", 36)}: ${formatCatalogPath(
        this.rootDirectoryPath,
        this.outputDirectoryPath,
      )}`,
    );
    this.log(`  ${colorize("Router", 36)}: ${options.browserRouter ? "browser" : "hash"}`);
    this.log(`  ${colorize("Sets", 36)}:   ${options.sets ? "enabled" : "none"}`);
    this.log("");
  }

  step(label: string, detail?: string) {
    const suffix = detail ? `: ${colorize(detail, 2)}` : "";
    this.log(`  ${colorize("•", 36)} ${label}${suffix}`);
    return Date.now();
  }

  done(startedAt: number, detail?: string) {
    const suffix = detail ? ` ${detail}` : "";
    this.log(CLI_FORMAT_DIM, `    done in ${prettyDuration(Date.now() - startedAt)}${suffix}`);
  }

  setStart(set: string | undefined) {
    this.log("");
    this.log(CLI_FORMAT_BOLD, set ? `Set "${set}"` : "Root catalog");
    return Date.now();
  }

  complete() {
    this.log("");
    this.log(
      CLI_FORMAT_GREEN,
      `Catalog exported to ${formatCatalogPath(this.rootDirectoryPath, this.outputDirectoryPath)}`,
    );
    this.log(CLI_FORMAT_BOLD, `Time: ${prettyDuration(Date.now() - this.startedAt)}`);
  }
}

function encodeKeyPath(key: string) {
  return key
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join(path.sep);
}

function encodeKeyUrlPath(key: string) {
  return key
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function toPosixPath(value: string) {
  return value.split(path.sep).join("/");
}

function getRealPath(value: string) {
  try {
    return fs.realpathSync.native(value);
  } catch {
    return value;
  }
}

function runGit(rootDirectoryPath: string, args: string[]) {
  return childProcess.execFileSync("git", ["-C", rootDirectoryPath, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
}

async function readAll<T>(keys: string[], read: (key: string) => Promise<T>) {
  const values = await mapLimit(keys, read);
  return Object.fromEntries(keys.map((key, index) => [key, values[index]]));
}

function normalizeScenario(value: Scenario, key: string): TestScenario {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Scenario must be an object");
  }
  const authored = value as unknown as Record<string, unknown>;

  if ("assertions" in authored) {
    throw new Error("Scenarios use checks at the root, without assertions.");
  }
  if (!Array.isArray(authored.checks) || !authored.checks.length) {
    throw new Error("Scenarios require nonempty checks at the root");
  }

  const allowed = [
    "promotable",
    "description",
    "matrix",
    "environment",
    "target",
    "at",
    "context",
    "stickyFeatures",
    "stickyVariables",
    "checks",
    "children",
  ];
  for (const property of Object.keys(authored)) {
    if (!allowed.includes(property)) {
      throw new Error(`Unknown scenario property "${property}"`);
    }
  }

  const { promotable, ...assertion } = authored;
  const children = authored.children;
  if (children !== undefined) {
    if (!Array.isArray(children) || !children.length) {
      throw new Error("Scenario children must be a nonempty array");
    }

    children.forEach((child: unknown, index: number) => {
      if (!child || typeof child !== "object" || Array.isArray(child)) {
        throw new Error(`Scenario child ${index + 1} must be an object`);
      }

      const authoredChild = child as Record<string, unknown>;
      if ("assertions" in authoredChild) {
        throw new Error(`Scenario child ${index + 1} uses checks, without assertions.`);
      }
      if (!Array.isArray(authoredChild.checks) || !authoredChild.checks.length) {
        throw new Error(`Scenario child ${index + 1} requires nonempty checks`);
      }
      for (const property of Object.keys(authoredChild)) {
        if (
          !["description", "context", "stickyFeatures", "stickyVariables", "checks"].includes(
            property,
          )
        ) {
          throw new Error(`Unknown scenario child property "${property}"`);
        }
      }
    });
  }

  return {
    scenario: key,
    promotable: promotable as boolean | undefined,
    assertions: [assertion as TestScenario["assertions"][number]],
  };
}

function getTestSummaryFields(testSpec: CatalogTestSpec): Partial<EntitySummary> {
  const test = testSpec.test as unknown as Record<string, unknown>;
  const assertions = Array.isArray(test.assertions) ? test.assertions : [];

  if (testSpec.source === "scenario") {
    const root = (assertions[0] || {}) as Record<string, unknown>;
    const checks = Array.isArray(root.checks) ? root.checks.length : 0;
    const children = Array.isArray(root.children) ? root.children.length : 0;

    return {
      description: typeof root.description === "string" ? root.description : undefined,
      testKind: "scenario",
      testSubject: testSpec.key,
      caseCount: checks,
      childCount: children,
    };
  }

  const kind = (["feature", "segment", "variable", "schema"] as const).find(
    (candidate) => typeof test[candidate] === "string",
  );

  return {
    testKind: kind,
    testSubject: kind ? String(test[kind]) : undefined,
    caseCount: countTestCases(testSpec.test),
  };
}

function getCatalogTestIdentity(source: CatalogTestSource, key: string) {
  return JSON.stringify([source, key]);
}

/** The set's saved queries, in key order. One that does not read as a query is left out, as lint reports it. */
async function readSavedQueries(datasource: any): Promise<SavedQuery[]> {
  if (typeof datasource.listQueries !== "function") return [];
  const keys: string[] = [...(await datasource.listQueries())].sort();
  const queries: SavedQuery[] = [];
  for (const key of keys) {
    try {
      const saved = await datasource.readQuery(key);
      if (!saved || typeof saved.query !== "string") continue;
      const owner = saved.metadata?.owner;
      const owners = (Array.isArray(owner) ? owner : [owner]).filter(
        (value): value is string => typeof value === "string",
      );
      queries.push({
        key,
        // A block in YAML ends in a line break, which the editor would show as an empty line
        query: saved.query.trimEnd(),
        ...(typeof saved.description === "string" ? { description: saved.description } : {}),
        ...(owners.length ? { owners } : {}),
      });
    } catch {
      // lint reports a file that does not parse
    }
  }
  return queries;
}

/**
 * Tests by the definition they come from, so what is worked out of a test in one rebuild is there
 * in the next. Only of frozen definitions, which are the same object for as long as nobody edits
 * them.
 */
const testsByDefinition = new WeakMap<object, Test>();

function getCatalogTest(definition: any, create: () => Test): Test {
  if (!definition || typeof definition !== "object" || !Object.isFrozen(definition))
    return create();
  let test = testsByDefinition.get(definition);
  if (!test) testsByDefinition.set(definition, (test = create()));
  return test;
}

async function readCatalogTestSpecs(datasource: any, testKeys: string[], scenarioKeys: string[]) {
  const result: Record<string, CatalogTestSpec> = {};
  const entityKeys = new Set(testKeys);
  for (const key of scenarioKeys) {
    if (entityKeys.has(key)) {
      throw new Error(
        `Test identity collision for "${key}": an entity test and scenario share a public key.`,
      );
    }
  }

  for (const key of testKeys) {
    const definition = await datasource.readTest(key);
    result[getCatalogTestIdentity("test", key)] = {
      key,
      source: "test",
      test: getCatalogTest(definition, () => ({ ...definition, key })),
    };
  }

  for (const key of scenarioKeys) {
    const definition = await datasource.readScenario(key);
    result[getCatalogTestIdentity("scenario", key)] = {
      key,
      source: "scenario",
      test: getCatalogTest(definition, () => ({ ...normalizeScenario(definition, key), key })),
    };
  }

  return result;
}

function sortCatalogTestIdentities(value: Set<string> | undefined, maps: EntityMaps) {
  return Array.from(value || []).sort((left, right) => {
    const leftSpec = maps.test[left];
    const rightSpec = maps.test[right];
    return (
      leftSpec.key.localeCompare(rightSpec.key) || leftSpec.source.localeCompare(rightSpec.source)
    );
  });
}

function getCatalogTestKeys(value: Set<string> | undefined, maps: EntityMaps) {
  return sortCatalogTestIdentities(value, maps).map((identity) => maps.test[identity].key);
}

function sortSet(value?: Set<string>) {
  return Array.from(value || []).sort();
}

function addToSet(map: Record<string, Set<string>>, key: string, value: string) {
  if (!map[key]) {
    map[key] = new Set();
  }

  map[key].add(value);
}

function collectSchemaKeys(schema: unknown, result: Set<string>) {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return;
  const current = schema as Schema;
  if (typeof current.schema === "string") result.add(current.schema);
  if (current.items) collectSchemaKeys(current.items, result);
  if (current.additionalProperties) collectSchemaKeys(current.additionalProperties, result);
  Object.values(current.properties || {}).forEach((entry) => collectSchemaKeys(entry, result));
  (current.oneOf || []).forEach((entry) => collectSchemaKeys(entry, result));
}

function collectSchemaKeysFromVariables(
  variablesSchema: ParsedFeature["variablesSchema"],
  result: Set<string>,
) {
  Object.values(variablesSchema || {}).forEach((schema) => collectSchemaKeys(schema, result));
}

function expandSchemaKeys(schemaKeys: Set<string>, schemas: Record<string, Schema>) {
  const pending = Array.from(schemaKeys);
  for (let index = 0; index < pending.length; index++) {
    const nested = new Set<string>();
    collectSchemaKeys(schemas[pending[index]], nested);
    for (const key of nested) {
      if (!schemaKeys.has(key)) {
        schemaKeys.add(key);
        pending.push(key);
      }
    }
  }
}

function getHistoryEntityKey(type: CatalogHistoryEntityType, key: string, set?: string) {
  return `${set || ""}\x1f${type}\x1f${key}`;
}

function toLastModified(entry: CatalogHistoryEntry): LastModified {
  return {
    commit: entry.commit,
    author: entry.author,
    timestamp: entry.timestamp,
  };
}

/**
 * The oldest commit touching an entity's file, the one that added it. History is read with
 * `--no-renames`, so a moved file counts as created where it now lives.
 */
function getCreated(
  historyIndex: CatalogHistoryIndex,
  type: CatalogHistoryEntityType,
  key: string,
  set?: string,
): LastModified | undefined {
  const entries = historyIndex.byEntity[getHistoryEntityKey(type, key, set)];
  return entries?.length ? toLastModified(entries[entries.length - 1]) : undefined;
}

function getLastModified(
  historyIndex: CatalogHistoryIndex,
  type: CatalogHistoryEntityType,
  key: string,
  set?: string,
): LastModified | undefined {
  return historyIndex.lastModifiedByEntity[getHistoryEntityKey(type, key, set)];
}

/** Deadline types the project declares, for their descriptions in the browser */
function getDeadlineTypes(projectConfig: any) {
  const declared = projectConfig.metadataSchema?.properties?.deadlines?.properties;
  if (!declared || typeof declared !== "object") return undefined;
  return Object.fromEntries(
    Object.entries(declared as Record<string, { description?: unknown }>).map(([type, schema]) => [
      type,
      typeof schema?.description === "string" ? { description: schema.description } : {},
    ]),
  );
}

/** Owners, deadlines and the rest of a definition's metadata, for lists, filters and search */
function getMetadataSummary(entity: Record<string, any>): Partial<EntitySummary> {
  // A TOML or JavaScript date reads as JSON writes it, as everywhere metadata is read
  const metadata = toMetadataJson(entity.metadata);
  if (metadata === undefined) return {};
  const owners = getOwners(metadata);
  const deadlines = getDeadlines(metadata).map(encodeDeadline);
  const metadataTerms = getMetadataTerms(metadata);
  return {
    owners: owners.length ? owners : undefined,
    deadlines: deadlines.length ? deadlines : undefined,
    metadataTerms: metadataTerms.length ? metadataTerms : undefined,
  };
}

function getEntitySummary(
  definition: Partial<EntitySummary>,
  type: CatalogEntityType,
  key: string,
  historyIndex: CatalogHistoryIndex,
  set?: string,
  extra: Partial<EntitySummary> = {},
): EntitySummary {
  return {
    key,
    ...definition,
    ...extra,
    lastModified: getLastModified(historyIndex, type, key, set),
    created: getCreated(historyIndex, type, key, set),
    href: `entities/${type}/${encodeKeyUrlPath(key)}.json`,
  };
}

const SEARCH_TERM_LIMIT = 60;
const SEARCH_VALUE_LENGTH = 120;

/**
 * Authored names and values worth finding from search, as "kind:value" strings.
 * Kinds are rule, override, value and assertion.
 */
function getSearchTerms(type: CatalogEntityType, entity: Record<string, any>) {
  const terms = new Set<string>();
  const add = (kind: string, value: unknown) => {
    if (terms.size >= SEARCH_TERM_LIMIT) return;
    if (typeof value === "number" || typeof value === "boolean") value = String(value);
    if (typeof value !== "string") return;
    const text = value.trim();
    if (!text || text.length > SEARCH_VALUE_LENGTH) return;
    terms.add(`${kind}:${text}`);
  };
  const listsOf = (value: unknown): unknown[][] =>
    Array.isArray(value)
      ? [value]
      : value && typeof value === "object"
        ? Object.values(value).filter(Array.isArray)
        : [];
  const collectConditionValues = (conditions: unknown) => {
    if (Array.isArray(conditions)) {
      conditions.forEach(collectConditionValues);
      return;
    }
    if (typeof conditions === "string") {
      if (conditions !== "*") add("segment", conditions);
      return;
    }
    if (!conditions || typeof conditions !== "object") return;
    const record = conditions as Record<string, unknown>;
    for (const operator of ["and", "or", "not"]) {
      if (operator in record) collectConditionValues(record[operator]);
    }
    // Both sides of a comparison are found by the same words.
    for (const read of getComparisonReads(record)) {
      if (read.kind === "input") continue;
      add(read.kind, read.key);
      add("variable", read.variable);
      add("path", Array.isArray(read.path) ? read.path.join(".") : read.path);
    }
    add("variation", record.variation);
    const values = Array.isArray(record.value) ? record.value : [record.value];
    values.forEach((value) => add("value", value));
  };
  const collectOverrides = (overrides: unknown, parents: string[] = []) => {
    if (!Array.isArray(overrides)) return;
    for (const override of overrides) {
      if (!override || typeof override !== "object") continue;
      const path = typeof override.key === "string" ? [...parents, override.key] : parents;
      if (typeof override.key === "string") add("override", path.join(" › "));
      // Scalars only. Objects and arrays are not searchable text.
      add("value", override.value);
      collectConditionValues(override.conditions);
      collectOverrides(override.overrides, path);
    }
  };

  const collectVariableOverrides = (owner: unknown) => {
    const byVariable = (owner as { variableOverrides?: unknown } | undefined)?.variableOverrides;
    if (!byVariable || typeof byVariable !== "object") return;
    for (const overrides of Object.values(byVariable)) collectOverrides(overrides);
  };

  collectConditionValues(entity.conditions);
  if (type === "feature") {
    for (const rules of listsOf(entity.rules)) {
      for (const rule of rules as Array<Record<string, unknown>>) {
        add("rule", rule?.key);
        collectConditionValues(rule?.conditions);
        collectVariableOverrides(rule);
      }
    }
    for (const forces of listsOf(entity.force)) {
      for (const force of forces as Array<Record<string, unknown>>)
        collectConditionValues(force?.conditions);
    }
    // Variation values and variable keys already have their own index columns, which
    // search reads directly, so they are not repeated here.
    for (const variation of entity.variations || []) collectVariableOverrides(variation);
  } else if (type === "variable") {
    if (typeof entity.compose === "string") add("source", entity.compose);
    for (const [alias, source] of Object.entries(
      typeof entity.compose === "string" ? {} : entity.compose || {},
    ) as Array<[string, { feature?: string; variable?: string }]>) {
      add("alias", alias);
      add("source", source.feature);
      add("source", source.variable);
    }
    add("value", entity.defaultValue);
    add("value", entity.disabledValue);
    for (const overrides of listsOf(entity.overrides)) collectOverrides(overrides);
  } else if (type === "segment") {
    collectConditionValues(entity.conditions);
  } else if (type === "test") {
    for (const assertion of entity.assertions || []) add("assertion", assertion?.description);
  }

  return terms.size ? [...terms] : undefined;
}

function getVariableType(entity: Record<string, any>, maps: EntityMaps): string | undefined {
  if (typeof entity.compose !== "string") {
    return entity.compose !== undefined
      ? "object"
      : typeof entity.type === "string"
        ? entity.type
        : typeof entity.schema === "string"
          ? entity.schema
          : Array.isArray(entity.oneOf)
            ? "oneOf"
            : undefined;
  }
  const visited = new Set<object>();
  let source: Record<string, any> | undefined = maps.variable[entity.compose];
  while (source && !visited.has(source)) {
    visited.add(source);
    if (typeof source.compose === "string") source = maps.variable[source.compose];
    else if (source.compose !== undefined) return "object";
    else if (typeof source.type === "string") return source.type;
    else if (typeof source.schema === "string") source = maps.schema[source.schema];
    else return Array.isArray(source.oneOf) ? "oneOf" : undefined;
  }
  return undefined;
}

function getSummaryTags(entity: Record<string, any>, type: CatalogEntityType) {
  if (type !== "target") return Array.isArray(entity.tags) ? entity.tags : undefined;
  // Summary tags are mentions for filtering, not the Target's selection semantics.
  const tags = new Set<string>();
  const visit = (selector: unknown) => {
    if (typeof selector === "string") tags.add(selector);
    else if (Array.isArray(selector)) selector.forEach(visit);
    else if (selector && typeof selector === "object") {
      for (const operator of ["and", "or", "not"]) visit(selector[operator]);
    }
  };
  visit(entity.tag);
  visit(entity.tags);
  const mentions = [...tags];
  return mentions.length ? mentions : undefined;
}

function toSearchableScalar(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }

  if (typeof value === "string") {
    return value;
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }

  return undefined;
}

function getFeatureVariationValues(feature: ParsedFeature) {
  return (feature.variations || [])
    .map((variation) => toSearchableScalar(variation.value))
    .filter((value): value is string => Boolean(value));
}

function getFeatureVariableKeys(feature: ParsedFeature) {
  return Object.keys(feature.variablesSchema || {}).sort();
}

function getFeatureEnvironmentKeys(feature: ParsedFeature, environments?: string[]) {
  if (!Array.isArray(environments) || environments.length === 0) {
    return undefined;
  }

  const found = new Set<string>();

  for (const key of ["rules", "force", "expose"] as const) {
    const value = feature[key] as Record<string, unknown> | unknown[] | undefined;

    if (value && !Array.isArray(value) && typeof value === "object") {
      for (const environment of Object.keys(value)) {
        if (environments.includes(environment)) {
          found.add(environment);
        }
      }
    }
  }

  return Array.from(found).sort();
}

function stripDescriptions(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripDescriptions);
  if (!value || typeof value !== "object") return value;

  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => key !== "description")
      .map(([key, item]) => [key, stripDescriptions(item)]),
  );
}

/** Whether rules, force entries or exposure differ between environments, ignoring descriptions. */
function getFeatureEnvironmentsDiffer(feature: ParsedFeature, environments?: string[]) {
  if (!environments || environments.length < 2 || Array.isArray(feature.rules)) return undefined;

  const signatures = new Set(
    environments.map((environment) =>
      JSON.stringify(
        stripDescriptions([
          (feature.rules as Record<string, unknown> | undefined)?.[environment],
          (feature.force as Record<string, unknown> | undefined)?.[environment],
          feature.expose && typeof feature.expose === "object"
            ? (feature.expose as Record<string, unknown>)[environment]
            : feature.expose,
        ]),
      ),
    ),
  );

  return signatures.size > 1;
}

function toCatalogHistoryEntry(entry: HistoryEntry, set?: string): CatalogHistoryEntry {
  return {
    commit: entry.commit,
    subject: entry.subject,
    author: entry.author,
    timestamp: entry.timestamp,
    entities: entry.entities.map((entity) => ({
      type: entity.type,
      key: entity.key,
      set,
    })),
  };
}

/** Read commit subjects for the given hashes in one Git call. Missing Git is not an error. */
function readCommitSubjects(rootDirectoryPath: string | undefined, commits: string[]) {
  const subjects = new Map<string, string>();
  if (!rootDirectoryPath || commits.length === 0) return subjects;

  try {
    const output = childProcess.execFileSync(
      "git",
      [
        "-C",
        rootDirectoryPath,
        "log",
        "--no-show-signature",
        "--no-walk",
        "--stdin",
        "--format=%H%x1f%s",
      ],
      { encoding: "utf8", input: commits.join("\n"), stdio: ["pipe", "pipe", "ignore"] },
    );
    const wanted = new Set(commits);
    const lengths = [...new Set(commits.map((commit) => commit.length))];
    for (const line of output.split("\n")) {
      const separator = line.indexOf("\x1f");
      if (separator === -1) continue;
      const hash = line.slice(0, separator);
      const subject = line.slice(separator + 1);
      if (!hash || subject === undefined) continue;
      for (const length of lengths) {
        const commit = hash.slice(0, length);
        if (wanted.has(commit)) subjects.set(commit, subject);
      }
    }
  } catch {
    // Catalog still works without subjects, for example outside a Git checkout.
  }

  return subjects;
}

/** The last commit, unless there is none or older ones may still be fetched before it */
function getHistoryHead(rootDirectoryPath: string) {
  try {
    const [head, shallow] = runGit(rootDirectoryPath, [
      "rev-parse",
      "HEAD",
      "--is-shallow-repository",
    ]).split("\n");
    return shallow === "false" ? head : undefined;
  } catch {
    return undefined;
  }
}

function getHistorySignature(projectConfig: any) {
  return JSON.stringify([
    CATALOG_VERSION,
    projectConfig.sets,
    projectConfig.namespaceCharacter,
    projectConfig.parser?.extension ?? projectConfig.parser,
    ...Object.keys(projectConfig)
      .filter((key) => key.endsWith("DirectoryPath"))
      .sort()
      .map((key) => projectConfig[key]),
  ]);
}

async function getGitHistoryIndex(
  projectConfig: any,
  datasource: any,
  rootDirectoryPath?: string,
  /** For a session, which keeps what is read, and continues what one before it read where it can */
  session?: { known?: CatalogReadHistory },
): Promise<CatalogHistoryIndex> {
  const sets: string[] = projectConfig.sets ? await datasource.listSets() : [];
  const head = session && rootDirectoryPath && getHistoryHead(rootDirectoryPath);
  const signature = getHistorySignature(projectConfig);
  const before = head && session.known?.signature === signature ? session.known : undefined;
  const read = async (source: any, set: string): Promise<HistoryEntry[]> => {
    const entries = before?.entries[set];
    if (entries && before.head === head) return entries;
    const since = entries && (await source.listHistoryEntriesSince?.(before.head));
    return since ? [...since, ...entries] : source.listHistoryEntries();
  };
  const [ofProject, ...ofSets] = await Promise.all([
    read(datasource, ""),
    ...sets.map((set) => read(datasource.forSet(set), set)),
  ]);

  const bySet: Record<string, CatalogHistoryEntry[]> = {};
  const entries = ofProject.map((entry) => toCatalogHistoryEntry(entry));
  sets.forEach((set, position) => {
    bySet[set] = ofSets[position].map((entry) => toCatalogHistoryEntry(entry, set));
    for (const entry of bySet[set]) entries.push(entry);
  });

  entries.sort((a, b) => b.timestamp.localeCompare(a.timestamp));

  const subjects = readCommitSubjects(rootDirectoryPath, [
    ...new Set(entries.filter((entry) => entry.subject === undefined).map((entry) => entry.commit)),
  ]);
  for (const entry of entries) {
    const subject = subjects.get(entry.commit);
    if (entry.subject === undefined && subject) entry.subject = subject;
  }

  return {
    entries,
    bySet,
    ...indexHistoryEntries(entries),
    // A commit made meanwhile may be in it or not
    read:
      head && head === getHistoryHead(rootDirectoryPath)
        ? {
            signature,
            head,
            entries: Object.fromEntries([
              ["", ofProject],
              ...sets.map((set, position) => [set, ofSets[position]]),
            ]),
          }
        : undefined,
  };
}

/** Beside the data rather than in it, as only the next session reads it */
function getHistoryCachePath(outputDirectoryPath: string) {
  return path.join(outputDirectoryPath, ".cache", "history.json");
}

function loadHistory(outputDirectoryPath: string): CatalogReadHistory | undefined {
  try {
    const value = JSON.parse(fs.readFileSync(getHistoryCachePath(outputDirectoryPath), "utf8"));
    return typeof value?.head === "string" && typeof value.entries === "object" ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * For the next session, which then reads only the commits since. Without it that one reads all of
 * history again, which is slower and nothing worse.
 */
async function saveHistory(outputDirectoryPath: string, history: CatalogReadHistory) {
  const file = getHistoryCachePath(outputDirectoryPath);
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(temporary, JSON.stringify(history));
    await fs.promises.rename(temporary, file);
  } catch {
    await fs.promises.rm(temporary, { force: true }).catch(() => undefined);
  }
}

/** Each definition's commits, newest first as the entries are, and the last one of them */
function indexHistoryEntries(entries: CatalogHistoryEntry[]) {
  const byEntity: Record<string, CatalogHistoryEntry[]> = {};
  const lastModifiedByEntity: Record<string, LastModified> = {};

  for (const entry of entries) {
    for (const entity of entry.entities) {
      const key = getHistoryEntityKey(entity.type, entity.key, entity.set);
      if (!byEntity[key]) {
        byEntity[key] = [];
      }

      byEntity[key].push(entry);

      if (!lastModifiedByEntity[key]) {
        lastModifiedByEntity[key] = toLastModified(entry);
      }
    }
  }

  return { byEntity, lastModifiedByEntity };
}

/** One entry for each commit, where every set it changed has one of its own */
function joinCommits(entries: CatalogHistoryEntry[]): CatalogHistoryEntry[] {
  const commits = new Map<string, CatalogHistoryEntry>();
  for (const entry of entries) {
    const known = commits.get(entry.commit);
    if (known) known.entities.push(...entry.entities);
    else commits.set(entry.commit, { ...entry, entities: [...entry.entities] });
  }
  return [...commits.values()];
}

/**
 * The history of a project whose environments are sets, as one project's: a commit that changed a
 * definition in several of them is listed once, with the environments it changed it in.
 */
function mergeLaneHistory(history: CatalogHistoryIndex, lanes: string[]): CatalogHistoryIndex {
  const commits = new Map<
    string,
    {
      entry: CatalogHistoryEntry;
      entities: Map<string, { entity: HistoryEntity; in: Set<string> }>;
    }
  >();
  for (const entry of history.entries) {
    const commit = commits.get(entry.commit) || { entry, entities: new Map() };
    commits.set(entry.commit, commit);
    for (const { set, ...entity } of entry.entities) {
      const id = getHistoryEntityKey(entity.type, entity.key);
      const changed = commit.entities.get(id) || { entity, in: new Set<string>() };
      if (set) changed.in.add(set);
      commit.entities.set(id, changed);
    }
  }
  const entries = [...commits.values()].map(({ entry, entities }) => ({
    ...entry,
    entities: [...entities.values()].map(({ entity, in: changedIn }) =>
      changedIn.size === 0 || changedIn.size === lanes.length
        ? entity
        : { ...entity, environments: lanes.filter((lane) => changedIn.has(lane)) },
    ),
  }));

  return { entries, bySet: {}, ...indexHistoryEntries(entries) };
}

/** Fields of a summary that come from the definition alone, which lists filter and search by */
function getDefinitionSummary(
  type: CatalogEntityType,
  entity: Record<string, any>,
  maps: EntityMaps,
): Partial<EntitySummary> {
  return {
    description: entity.description,
    archived: entity.archived,
    deprecated: entity.deprecated,
    promotable: entity.promotable,
    searchTerms: getSearchTerms(type, entity),
    ...(type === "test" ? {} : getMetadataSummary(entity)),
    tags: type === "test" ? undefined : getSummaryTags(entity, type),
    ...(type === "feature" && {
      bucketBy: describeBucketBy(entity.bucketBy as BucketBy | undefined),
      variationValues: getFeatureVariationValues(entity as ParsedFeature),
      variableKeys: getFeatureVariableKeys(entity as ParsedFeature),
      hasVariations: Boolean(entity.variations?.length),
      hasVariables: Object.keys(entity.variablesSchema || {}).length > 0,
    }),
    ...(type === "variable" && {
      variableType: getVariableType(entity, maps),
      isComposed: entity.compose !== undefined || undefined,
    }),
    ...(type === "attribute" && {
      attributeType:
        typeof entity.type === "string"
          ? entity.type
          : Array.isArray(entity.oneOf)
            ? "oneOf"
            : undefined,
      attributeFormat: typeof entity.format === "string" ? entity.format : undefined,
    }),
  };
}

/** What a variable is unless an override says otherwise, as short as a line of a list has it */
function tellDefault({ defaultValue }: Record<string, any>) {
  if (defaultValue === undefined) return undefined;
  return writePieces(getShown(readJson(defaultValue) ?? defaultValue));
}

/** What the definitions of environments other than the one shown say differently, for search */
function getOtherSummaries(
  type: CatalogEntityType,
  versions: DefinitionVersions | undefined,
  shown: Partial<EntitySummary>,
  maps: EntityMaps,
) {
  const summaries = getOtherVersions(versions).flatMap(({ definition, in: environments }) => {
    const summary = getDefinitionSummary(type, definition, maps);
    const known = new Set(shown.searchTerms);
    const searchTerms = summary.searchTerms?.filter((term) => !known.has(term));
    const differing = Object.entries({
      ...summary,
      searchTerms: searchTerms?.length ? searchTerms : undefined,
    }).filter(
      ([field, value]) =>
        value !== undefined &&
        JSON.stringify(value) !== JSON.stringify(shown[field as keyof EntitySummary]),
    );
    return differing.length > 0 ? [{ ...Object.fromEntries(differing), environments }] : [];
  });
  return summaries.length ? summaries : undefined;
}

/** Commits and the definitions they changed on each day that has any, oldest first */
function getActivity(entries: CatalogHistoryEntry[]): ActivityDay[] {
  const days = new Map<string, ActivityDay>();
  for (const entry of entries) {
    const time = new Date(entry.timestamp).getTime();
    if (Number.isNaN(time)) continue;
    const day = new Date(time).toISOString().slice(0, 10);
    const counted = days.get(day);
    if (counted) {
      counted[1] += 1;
      counted[2] += entry.entities.length;
    } else {
      days.set(day, [day, 1, entry.entities.length]);
    }
  }
  return [...days.values()].sort((a, b) => a[0].localeCompare(b[0]));
}

async function writeHistoryPages(
  writer: Pick<CatalogStorageWriter, "write">,
  outputDirectoryPath: string,
  entries: CatalogHistoryEntry[],
  options: { activity?: boolean } = {},
) {
  const totalPages = Math.max(1, Math.ceil(entries.length / CATALOG_HISTORY_PAGE_SIZE));

  for (let page = 1; page <= totalPages; page++) {
    await writer.write(path.join(outputDirectoryPath, `page-${page}.json`), {
      page,
      pageSize: CATALOG_HISTORY_PAGE_SIZE,
      totalPages,
      entries: entries.slice(
        (page - 1) * CATALOG_HISTORY_PAGE_SIZE,
        page * CATALOG_HISTORY_PAGE_SIZE,
      ),
      ...(options.activity && page === 1 ? { activity: getActivity(entries) } : {}),
    });
  }
}

function getEntityFilePath(
  projectConfig: any,
  datasource: any,
  type: CatalogEntityType,
  key: string,
) {
  const directoryByType: Record<CatalogEntityType, string> = {
    feature: projectConfig.featuresDirectoryPath,
    segment: projectConfig.segmentsDirectoryPath,
    attribute: projectConfig.attributesDirectoryPath,
    target: projectConfig.targetsDirectoryPath,
    variable: projectConfig.variablesDirectoryPath,
    schema: projectConfig.schemasDirectoryPath,
    test: projectConfig.testsDirectoryPath,
  };
  const pathSegments = projectConfig.namespaceCharacter
    ? key.split(projectConfig.namespaceCharacter)
    : [key];
  const testSuffixes = ["spec", "feature", "segment"];

  if (
    type === "test" &&
    pathSegments.length > 1 &&
    testSuffixes.includes(pathSegments[pathSegments.length - 1])
  ) {
    const suffix = pathSegments.pop();
    pathSegments[pathSegments.length - 1] += `.${suffix}`;
  }
  const filePath = pathSegments.join(path.sep);

  return path.join(directoryByType[type], `${filePath}.${datasource.getExtension()}`);
}

function getSourceFileInfo(
  repositorySourceRootDirectoryPath: string,
  projectConfig: any,
  datasource: any,
  type: CatalogEntityType,
  key: string,
  options: {
    resolveAbsolutePath?: boolean;
    /** Real paths already resolved in this watch session. */
    realPaths?: Map<string, string>;
    testSource?: CatalogTestSource;
  } = {},
): SourceFileInfo {
  const filePath = path.resolve(
    type === "test" && options.testSource === "scenario"
      ? datasource.getScenarioSourcePath
        ? datasource.getScenarioSourcePath(key)
        : getEntityFilePath(
            projectConfig,
            datasource,
            type,
            key.endsWith(".spec") ? key : `${key}.spec`,
          )
      : type === "test" && datasource.getTestSourcePath
        ? datasource.getTestSourcePath(key)
        : getEntityFilePath(
            projectConfig,
            datasource,
            type,
            type === "test" && !key.endsWith(".spec") ? `${key}.spec` : key,
          ),
  );
  let absolutePath = filePath;
  if (options.resolveAbsolutePath) {
    absolutePath = options.realPaths?.get(filePath) ?? getRealPath(filePath);
    options.realPaths?.set(filePath, absolutePath);
  }

  return {
    sourcePath: toPosixPath(path.relative(repositorySourceRootDirectoryPath, filePath)),
    absolutePath,
  };
}

function isExecutableFile(filePath: string) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) {
      return false;
    }

    if (process.platform === "win32") {
      return true;
    }

    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function hasCommandInPath(command: string) {
  const pathEntries = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  const extensions =
    process.platform === "win32"
      ? (process.env.PATHEXT || ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean)
      : [""];

  return pathEntries.some((entry) =>
    extensions.some((extension) => isExecutableFile(path.join(entry, `${command}${extension}`))),
  );
}

function hasKnownEditorInstall(editor: DevEditor["id"]) {
  if (hasCommandInPath(editor === "cursor" ? "cursor" : "code")) {
    return true;
  }

  if (process.platform === "darwin") {
    const appName = editor === "cursor" ? "Cursor.app" : "Visual Studio Code.app";

    return [
      path.join("/Applications", appName),
      path.join(process.env.HOME || "", "Applications", appName),
    ].some((appPath) => fs.existsSync(appPath));
  }

  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA || "";
    const programFiles = process.env.ProgramFiles || "";
    const programFilesX86 = process.env["ProgramFiles(x86)"] || "";
    const candidates =
      editor === "cursor"
        ? [
            path.join(localAppData, "Programs", "Cursor", "Cursor.exe"),
            path.join(programFiles, "Cursor", "Cursor.exe"),
            path.join(programFilesX86, "Cursor", "Cursor.exe"),
          ]
        : [
            path.join(localAppData, "Programs", "Microsoft VS Code", "Code.exe"),
            path.join(programFiles, "Microsoft VS Code", "Code.exe"),
            path.join(programFilesX86, "Microsoft VS Code", "Code.exe"),
          ];

    return candidates.some((candidate) => fs.existsSync(candidate));
  }

  return false;
}

function detectDevEditors(): DevEditor[] {
  const editors: DevEditor[] = [];

  if (hasKnownEditorInstall("cursor")) {
    editors.push({ id: "cursor", label: "Cursor" });
  }

  if (hasKnownEditorInstall("vscode")) {
    editors.push({ id: "vscode", label: "VS Code" });
  }

  return editors;
}

function encodeEditorPath(filePath: string) {
  return encodeURI(filePath.split(path.sep).join("/")).replace(/#/g, "%23").replace(/\?/g, "%3F");
}

function getEditorUri(editor: DevEditor["id"], filePath: string) {
  return `${editor === "cursor" ? "cursor" : "vscode"}://file/${encodeEditorPath(filePath)}`;
}

function getEditorLinks(editors: DevEditor[], sourceFileInfo: SourceFileInfo) {
  if (editors.length === 0) {
    return undefined;
  }

  return Object.fromEntries(
    editors.map((editor) => [editor.id, getEditorUri(editor.id, sourceFileInfo.absolutePath)]),
  );
}

function getCurrentBranch(rootDirectoryPath: string) {
  try {
    return runGit(rootDirectoryPath, ["symbolic-ref", "--short", "HEAD"]).trim() || "HEAD";
  } catch {
    return "HEAD";
  }
}

type RepositoryBranch = { name: string; kind: "configured" | "default" | "checkout" };

/**
 * The branch to link to, and how it was found: an explicit option, then origin's default
 * branch, then the checked out branch. Detached CI checkouts often have neither, and no
 * branch is guessed then. Source links fall back to the exported commit instead.
 */
function getRepositoryBranch(
  rootDirectoryPath: string,
  configured?: string,
): RepositoryBranch | undefined {
  if (configured?.trim()) return { name: configured.trim(), kind: "configured" };
  try {
    const remoteHead = runGit(rootDirectoryPath, [
      "symbolic-ref",
      "--short",
      "refs/remotes/origin/HEAD",
    ]).trim();
    if (remoteHead.startsWith("origin/"))
      return { name: remoteHead.slice("origin/".length), kind: "default" };
  } catch {
    // Shallow CI checkouts often have no origin HEAD.
  }
  const current = getCurrentBranch(rootDirectoryPath);
  return current && current !== "HEAD" ? { name: current, kind: "checkout" } : undefined;
}

function getHeadCommit(rootDirectoryPath: string) {
  try {
    return runGit(rootDirectoryPath, ["rev-parse", "HEAD"]).trim() || undefined;
  } catch {
    return undefined;
  }
}

/** Branch names may contain characters that are special in URLs, but keep their slashes. */
function encodeRefPath(value: string) {
  return value.split("/").map(encodeURIComponent).join("/");
}

function getRepositoryRootDirectoryPath(rootDirectoryPath: string) {
  try {
    return (
      getRealPath(runGit(rootDirectoryPath, ["rev-parse", "--show-toplevel"]).trim()) ||
      getRealPath(rootDirectoryPath)
    );
  } catch {
    return getRealPath(rootDirectoryPath);
  }
}

function getRepositorySourceRootDirectoryPath(rootDirectoryPath: string) {
  try {
    const gitRootDirectoryPath =
      runGit(rootDirectoryPath, ["rev-parse", "--show-toplevel"]).trim() || rootDirectoryPath;
    const realRootDirectoryPath = getRealPath(rootDirectoryPath);

    if (realRootDirectoryPath !== rootDirectoryPath) {
      return path.resolve(
        rootDirectoryPath,
        path.relative(realRootDirectoryPath, gitRootDirectoryPath),
      );
    }

    return gitRootDirectoryPath;
  } catch {
    return rootDirectoryPath;
  }
}

function getOwnerAndRepoFromGitRemote(origin: string, host: string) {
  const escapedHost = host.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  const match = origin.match(new RegExp(`${escapedHost}[:/]([^/]+)/(.+?)(?:\\.git)?$`));

  if (!match) {
    return undefined;
  }

  return {
    owner: match[1],
    repo: match[2],
  };
}

function getRepoLinks(
  rootDirectoryPath: string,
  configuredBranch?: string,
): CatalogManifest["links"] {
  try {
    const origin = runGit(rootDirectoryPath, ["config", "--get", "remote.origin.url"]).trim();
    const repositoryBranch = getRepositoryBranch(rootDirectoryPath, configuredBranch);
    const viewRef = repositoryBranch?.name || getHeadCommit(rootDirectoryPath);
    if (!viewRef) return undefined;
    const branch = encodeRefPath(viewRef);
    const providers: Record<
      NonNullable<NonNullable<CatalogManifest["links"]>["provider"]>,
      {
        host: string;
        repository: (owner: string, repo: string) => string;
        source: (owner: string, repo: string) => string;
        edit: (owner: string, repo: string) => string;
        commit: (owner: string, repo: string) => string;
      }
    > = {
      github: {
        host: "github.com",
        repository: (owner, repo) => `https://github.com/${owner}/${repo}`,
        source: (owner, repo) => `https://github.com/${owner}/${repo}/blob/${branch}/{{path}}`,
        edit: (owner, repo) => `https://github.com/${owner}/${repo}/edit/${branch}/{{path}}`,
        commit: (owner, repo) => `https://github.com/${owner}/${repo}/commit/{{hash}}`,
      },
      gitlab: {
        host: "gitlab.com",
        repository: (owner, repo) => `https://gitlab.com/${owner}/${repo}`,
        source: (owner, repo) => `https://gitlab.com/${owner}/${repo}/-/blob/${branch}/{{path}}`,
        edit: (owner, repo) => `https://gitlab.com/${owner}/${repo}/-/edit/${branch}/{{path}}`,
        commit: (owner, repo) => `https://gitlab.com/${owner}/${repo}/-/commit/{{hash}}`,
      },
      bitbucket: {
        host: "bitbucket.org",
        repository: (owner, repo) => `https://bitbucket.org/${owner}/${repo}`,
        source: (owner, repo) => `https://bitbucket.org/${owner}/${repo}/src/${branch}/{{path}}`,
        edit: (owner, repo) =>
          `https://bitbucket.org/${owner}/${repo}/src/${branch}/{{path}}?mode=edit&at=${branch}`,
        commit: (owner, repo) => `https://bitbucket.org/${owner}/${repo}/commits/{{hash}}`,
      },
    };

    for (const provider of Object.keys(providers) as Array<
      NonNullable<NonNullable<CatalogManifest["links"]>["provider"]>
    >) {
      const config = providers[provider];
      const details = getOwnerAndRepoFromGitRemote(origin, config.host);

      if (details) {
        return {
          provider,
          repository: config.repository(details.owner, details.repo),
          source: config.source(details.owner, details.repo),
          // Proposing a change needs a branch. A commit can only be viewed.
          ...(repositoryBranch
            ? {
                edit: config.edit(details.owner, details.repo),
                branch: repositoryBranch.name,
                branchKind: repositoryBranch.kind,
              }
            : {}),
          commit: config.commit(details.owner, details.repo),
        };
      }
    }
  } catch {
    return undefined;
  }
}

type AccumulationStep = NonNullable<EntityDetail["accumulationPreview"]>[string][number];

function hasContinuation(overrides: unknown): boolean {
  return (Array.isArray(overrides) ? overrides : []).some(
    (override) =>
      override?.continue === true ||
      hasContinuation((override as { overrides?: unknown })?.overrides),
  );
}

/**
 * For global variables with continuing overrides, record the value after each
 * step on the path where every selector matches, using the builder's semantics.
 */
function buildAccumulationPreviews(
  maps: EntityMaps,
  resolve?: (variable: any, override: any, baseValue: any) => any,
) {
  const previews = new Map<string, NonNullable<EntityDetail["accumulationPreview"]>>();
  if (!resolve) return previews;

  for (const [variableKey, variable] of Object.entries(maps.variable)) {
    const record = variable as unknown as Record<string, unknown>;
    if (record.compose !== undefined) continue;
    const byEnvironment: Array<[string, unknown]> = Array.isArray(record.overrides)
      ? [["", record.overrides]]
      : Object.entries((record.overrides || {}) as Record<string, unknown>);
    const preview: NonNullable<EntityDetail["accumulationPreview"]> = {};

    for (const [environment, overrides] of byEnvironment) {
      if (!hasContinuation(overrides)) continue;
      const steps: AccumulationStep[] = [];

      const walk = (list: unknown, base: unknown, prefix: string[]): unknown => {
        let value = base;
        const items = Array.isArray(list) ? list : [];
        for (let index = 0; index < items.length; index += 1) {
          const override = (items[index] || {}) as Record<string, unknown>;
          const path = [
            ...prefix,
            typeof override.key === "string" ? override.key : `#${index + 1}`,
          ];
          let error: string | undefined;
          try {
            value = resolve(variable, override, value);
          } catch (caught) {
            error = caught instanceof Error ? caught.message : String(caught);
          }
          steps.push({
            path,
            value: JSON.parse(JSON.stringify(value ?? null)),
            continues: override.continue === true,
            error,
          });
          if (Array.isArray(override.overrides)) value = walk(override.overrides, value, path);
          if (override.continue !== true) {
            items.slice(index + 1).forEach((skipped, skippedIndex) => {
              const skippedRecord = (skipped || {}) as Record<string, unknown>;
              steps.push({
                path: [
                  ...prefix,
                  typeof skippedRecord.key === "string"
                    ? skippedRecord.key
                    : `#${index + skippedIndex + 2}`,
                ],
                skipped: true,
                continues: skippedRecord.continue === true,
              });
            });
            break;
          }
        }
        return value;
      };

      walk(overrides, record.defaultValue, []);
      preview[environment] = steps;
    }

    if (Object.keys(preview).length > 0) previews.set(variableKey, preview);
  }

  return previews;
}

/**
 * Record where each segment, attribute, feature and global variable is used,
 * down to the rule, force entry, override path or requirement that refers to it.
 */
function buildUsageLocations(maps: EntityMaps, versionsOf?: VersionsReader) {
  // For each referenced entity, every owner's references in authored order.
  const usage = new Map<
    string,
    Map<string, { owner: EntityReference; references: AuthoredReference[] }>
  >();

  for (const type of ["feature", "variable", "segment", "schema"] as const) {
    for (const [key, entity] of Object.entries(maps[type])) {
      const ownerId = `${type}:${key}`;
      for (const reference of [
        ...collectAuthoredReferences(type, entity as unknown as Record<string, unknown>),
        ...collectOtherReferences(type, versionsOf?.(ownerId)),
      ]) {
        const target = `${reference.type}:${reference.key}`;
        const byOwner = usage.get(target) || new Map();
        const entry = byOwner.get(ownerId) || { owner: { type, key }, references: [] };
        entry.references.push(reference);
        byOwner.set(ownerId, entry);
        usage.set(target, byOwner);
      }
    }
  }

  const ownerOrder: CatalogEntityType[] = ["feature", "variable", "segment", "schema"];
  const result = new Map<string, NonNullable<EntityDetail["usedBy"]>>();

  for (const [targetId, byOwner] of usage) {
    result.set(
      targetId,
      [...byOwner.values()]
        .map(({ owner, references }) => {
          const [{ locations, checks }] = groupAuthoredReferences(references);
          return { ...owner, locations, ...(checks ? { checks } : {}) };
        })
        .sort(
          (left, right) =>
            ownerOrder.indexOf(left.type) - ownerOrder.indexOf(right.type) ||
            left.key.localeCompare(right.key),
        ),
    );
  }

  return result;
}

/** The other definitions an entity has, each once, with the environments that have it */
function getOtherVersions(versions: DefinitionVersions | undefined) {
  const others = new Map<number, { definition: Record<string, unknown>; in: string[] }>();
  if (!versions) return [];
  const { environments } = versions;
  const shown = versions.versions[environments.indexOf(versions.shown)];
  versions.versions.forEach((version, position) => {
    if (!version || version === shown) return;
    const environment = environments[position];
    const other = others.get(version) || {
      definition: versions.definitions[environment],
      in: [],
    };
    other.in.push(environment);
    others.set(version, other);
  });
  return [...others.values()];
}

/**
 * What an entity refers to only as some environments have it, such as a segment that reads one
 * more attribute in dev. Each place starts with those environments.
 */
function collectOtherReferences(
  type: CatalogEntityType,
  versions: DefinitionVersions | undefined,
): AuthoredReference[] {
  if (!versions || isSameEverywhere(versions.versions)) return [];
  const idOf = ({ type: to, key, location }: AuthoredReference) => `${to}:${key} ${location}`;
  const shown = new Set(
    collectAuthoredReferences(type, versions.definitions[versions.shown]).map(idOf),
  );
  return getOtherVersions(versions).flatMap((other) =>
    collectAuthoredReferences(type, other.definition)
      .filter((reference) => !shown.has(idOf(reference)))
      .map((reference) => ({
        ...reference,
        location: `${other.in.join(", ")} › ${reference.location}`,
      })),
  );
}

const CONDITION_VALUE_LIMIT = 24;

/**
 * Every condition that reads an attribute, wherever it is authored (segments, rules,
 * force entries and variable overrides), grouped by attribute path and operator. This
 * answers "which values does the SDK need to send for this attribute?".
 */
export function buildAttributeConditionValues(
  maps: Pick<EntityMaps, "segment" | "feature" | "variable">,
  versionsOf?: VersionsReader,
) {
  type Owner = { type: "segment" | "feature" | "variable"; key: string };
  type Entry = {
    path: string;
    operator: string;
    values: Map<string, unknown>;
    users: Map<string, Map<string, Owner>>;
    reads: Map<string, unknown>;
    uses: number;
  };
  const byAttribute = new Map<string, Map<string, Entry>>();
  let owner: Owner = { type: "segment", key: "" };
  // The conditions of the definition shown, which its other versions mostly repeat
  let shown = new Set<string>();
  let isOther = false;

  function visit(value: unknown) {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }

    if (!value || typeof value !== "object") return;

    const record = value as Record<string, unknown>;
    if (versionsOf && typeof record.operator === "string") {
      const id = JSON.stringify(record);
      if (isOther && shown.has(id)) return;
      if (!isOther) shown.add(id);
    }

    const entryOf = (attributePath: string, operator: string) => {
      const attributeKey = attributePath.split(".")[0];
      const entries = byAttribute.get(attributeKey) || new Map<string, Entry>();
      const id = `${attributePath}\u0000${operator}`;
      const entry = entries.get(id) || {
        path: attributePath,
        operator,
        values: new Map(),
        users: new Map(),
        reads: new Map(),
        uses: 0,
      };
      entries.set(id, entry);
      byAttribute.set(attributeKey, entries);
      entry.uses += 1;
      return entry;
    };

    // An attribute on the other side of a comparison, listed with the swapped operator and
    // what the left side reads, such as billingCountry notEquals shippingCountry.
    const from = record.valueFrom as Record<string, unknown> | undefined;
    const swapped = from && typeof from.attribute === "string" ? swapSides(record) : undefined;
    if (swapped) {
      const read = swapped.valueFrom as Record<string, unknown>;
      entryOf(swapped.attribute as string, swapped.operator as string).reads.set(
        JSON.stringify(read),
        read,
      );
    }

    if (typeof record.attribute === "string" && typeof record.operator === "string") {
      const entry = entryOf(record.attribute, record.operator);
      if (from && typeof from === "object") entry.reads.set(JSON.stringify(from), from);
      else if ("value" in record) {
        for (const item of Array.isArray(record.value) ? record.value : [record.value]) {
          const id = JSON.stringify(item);
          entry.values.set(id, item);
          const users = entry.users.get(id) || new Map<string, Owner>();
          users.set(`${owner.type}:${owner.key}`, owner);
          entry.users.set(id, users);
        }
      }
      return;
    }
    // A variable or a feature's variable compared with an attribute is done here too.
    if (typeof record.operator === "string") return;

    Object.values(record).forEach(visit);
  }

  for (const type of ["segment", "feature", "variable"] as const) {
    for (const [key, entity] of Object.entries(maps[type])) {
      owner = { type, key };
      shown = new Set();
      isOther = false;
      visit(entity);
      isOther = true;
      for (const other of getOtherVersions(versionsOf?.(`${type}:${key}`))) visit(other.definition);
    }
  }

  const result = new Map<string, NonNullable<EntityDetail["conditionValues"]>>();

  for (const [attributeKey, entries] of byAttribute) {
    result.set(
      attributeKey,
      [...entries.values()]
        .map((entry) => {
          const values = [...entry.values.entries()].sort(([, left], [, right]) =>
            String(left).localeCompare(String(right), undefined, { numeric: true }),
          );
          const shown = values.slice(0, CONDITION_VALUE_LIMIT);

          return {
            path: entry.path,
            operator: entry.operator,
            uses: entry.uses,
            values: shown.map(([, value]) => value),
            ...(entry.reads.size
              ? { reads: [...entry.reads.values()].slice(0, CONDITION_VALUE_LIMIT) }
              : {}),
            users: shown.map(([id]) =>
              [...(entry.users.get(id)?.values() || [])]
                .sort(
                  (left, right) =>
                    left.type.localeCompare(right.type) || left.key.localeCompare(right.key),
                )
                .slice(0, CONDITION_VALUE_LIMIT),
            ),
            // Common values can be compared in thousands of places. The Usage tab lists them all.
            moreUsers: shown.some(
              ([id]) => (entry.users.get(id)?.size || 0) > CONDITION_VALUE_LIMIT,
            )
              ? shown.map(([id]) =>
                  Math.max(0, (entry.users.get(id)?.size || 0) - CONDITION_VALUE_LIMIT),
                )
              : undefined,
            moreValues: Math.max(0, values.length - CONDITION_VALUE_LIMIT) || undefined,
          };
        })
        .sort((left, right) => left.path.localeCompare(right.path) || right.uses - left.uses),
    );
  }

  return result;
}

/** One graph over every direct reference, bucketBy included, since a feature reads that too. */
function buildCatalogDependencyGraph(usage: ReturnType<typeof buildUsageLocations>) {
  const edges: Array<[string, string]> = [];
  for (const [reference, owners] of usage) {
    for (const owner of owners) edges.push([toNodeId(owner.type, owner.key), reference]);
  }
  return new DependencyGraph(edges);
}

/** Whether a graph node names a defined entity, so lists never link to a missing page. */
function createNodeExists(maps: EntityMaps) {
  return (node: string) => {
    const { type, key } = fromNodeId(node);
    const entities = maps[type as keyof EntityMaps] as Record<string, unknown> | undefined;
    return Boolean(entities && Object.prototype.hasOwnProperty.call(entities, key));
  };
}

/**
 * How many features and variables use a segment, attribute or schema, counted once each,
 * directly or through other entities. Zero means none does, which the Catalog reports as unused,
 * even when an unused segment still refers to it.
 */
function getUsedByCount(type: CatalogEntityType, key: string, relationships: RelationshipMaps) {
  const count = (...sets: Array<Set<string> | undefined>) =>
    sets.reduce((total, set) => total + (set?.size || 0), 0);
  if (type === "segment")
    return count(
      relationships.segmentsUsedInFeatures[key],
      relationships.segmentsUsedInVariables[key],
      relationships.schemasReadingSegment[key],
    );
  if (type === "attribute")
    return count(
      relationships.attributesUsedInFeatures[key],
      relationships.attributesUsedInVariables[key],
      relationships.schemasReadingAttribute[key],
    );
  // A schema a Target delivers is used by the applications that load it, and so is one a used
  // schema embeds.
  if (type === "schema")
    return count(
      relationships.schemasUsedInFeatures[key],
      relationships.schemasUsedInVariables[key],
      relationships.schemaTargets[key],
      relationships.schemaUsedThroughEmbed[key],
    );
  return undefined;
}

/** Features and variables depending on an entity, directly or not, for list summaries. */
function getDependentCounts(type: CatalogEntityType, key: string, relationships: RelationshipMaps) {
  const sets: Partial<
    Record<CatalogEntityType, [Set<string> | undefined, Set<string> | undefined]>
  > = {
    feature: [relationships.featureRequiredBy[key], relationships.featuresUsedInVariables[key]],
    variable: [
      relationships.variablesUsedInFeatures[key],
      relationships.variablesUsedInVariables[key],
    ],
    segment: [
      relationships.segmentsUsedInFeatures[key],
      relationships.segmentsUsedInVariables[key],
    ],
    attribute: [
      relationships.attributesUsedInFeatures[key],
      relationships.attributesUsedInVariables[key],
    ],
    schema: [relationships.schemasUsedInFeatures[key], relationships.schemasUsedInVariables[key]],
  };
  const [features, variables] = sets[type] || [];
  return {
    usedInFeatureCount: features?.size || undefined,
    usedInVariableCount: variables?.size || undefined,
  };
}

/**
 * What an entity refers to directly, for the index, and whether anything it depends on, directly
 * or not, is a deprecated feature. Pages rebuild the whole graph from these direct references.
 */
function getDependencySummary(
  type: CatalogEntityType,
  key: string,
  graph: DependencyGraph,
  maps: EntityMaps,
  exists: (node: string) => boolean,
) {
  if (type !== "feature" && type !== "variable" && type !== "segment" && type !== "schema")
    return {};
  const id = toNodeId(type, key);
  const references = graph.direct(id, "dependencies").filter(exists);
  const dependsOnDeprecated = [...graph.reach(id, "dependencies").keys()].some(
    (node) => node.startsWith("feature:") && maps.feature[node.slice(8)]?.deprecated === true,
  );
  return {
    references: references.length ? references : undefined,
    dependsOnDeprecated: dependsOnDeprecated || undefined,
  };
}

/**
 * For each feature and variable in a Target's datafile, the features and variables there that
 * require it, directly or through segments. Pages work out the same for segments from the index.
 */
function getTargetContentRequiredBy(
  targetKey: string,
  relationships: RelationshipMaps,
  graph: DependencyGraph,
) {
  const features = relationships.targetFeatures[targetKey] || new Set<string>();
  const variables = relationships.targetVariables[targetKey] || new Set<string>();
  const result: NonNullable<EntityDetail["contentRequiredBy"]> = {};
  const contents: Array<[CatalogEntityType, Set<string>]> = [
    ["feature", features],
    ["variable", variables],
  ];
  for (const [type, keys] of contents) {
    for (const key of keys) {
      const owners = graph
        .nearestOwners(toNodeId(type, key))
        .map(fromNodeId)
        .filter((owner) =>
          owner.type === "feature" ? features.has(owner.key) : variables.has(owner.key),
        ) as Array<{ type: "feature" | "variable"; key: string }>;
      if (owners.length) result[toNodeId(type, key)] = owners;
    }
  }

  return Object.keys(result).length ? result : undefined;
}

/**
 * Entities a Target holds only because something it selected depends on them, each with the
 * nearest chain back to a selected feature or variable. Core decides which ones these are.
 */
function getTargetContentPulledIn(membership: CatalogTargetMembership, graph: DependencyGraph) {
  const pulledIn = [
    ...(membership.dependencyFeatures || []).map((key) => toNodeId("feature", key)),
    ...(membership.dependencyVariables || []).map((key) => toNodeId("variable", key)),
  ];
  if (!pulledIn.length) return undefined;
  const pulled = new Set(pulledIn);
  const selected = new Set(
    [
      ...membership.features.map((key) => toNodeId("feature", key)),
      ...membership.variables.map((key) => toNodeId("variable", key)),
    ].filter((node) => !pulled.has(node)),
  );
  const result: NonNullable<EntityDetail["contentPulledIn"]> = {};
  for (const node of pulledIn) {
    const parents = graph.reach(node, "dependents");
    const owner = [...parents.keys()].find((candidate) => selected.has(candidate));
    if (!owner) continue;
    result[node] = [owner, ...graph.chain(parents, node, owner, "dependents")].map(fromNodeId);
  }
  return Object.keys(result).length ? result : undefined;
}

function buildRelationships(
  maps: EntityMaps,
  targetMemberships: Record<string, CatalogTargetMembership>,
  graph: DependencyGraph,
): RelationshipMaps {
  const relationships: RelationshipMaps = {
    featureTargets: {},
    featureTests: {},
    featureRequiredBy: {},
    featureRequired: {},
    featureSegments: {},
    featureAttributes: {},
    featureSchemas: {},
    segmentsUsedInFeatures: {},
    attributesUsedInFeatures: {},
    attributesUsedInSegments: {},
    segmentSegments: {},
    segmentFeatures: {},
    segmentVariables: {},
    segmentAttributes: {},
    segmentsUsedInSegments: {},
    featuresUsedInSegments: {},
    variablesUsedInSegments: {},
    segmentTargets: {},
    attributeTargets: {},
    schemasUsedInFeatures: {},
    segmentTests: {},
    targetFeatures: {},
    targetVariables: {},
    targetSegments: {},
    targetSchemas: {},
    schemaTargets: {},
    schemaTests: {},
    schemaEmbeds: {},
    schemaEmbeddedBy: {},
    schemaUsedThroughEmbed: {},
    variableFeatures: {},
    variableSegments: {},
    variableAttributes: {},
    variableSchemas: {},
    variableTargets: {},
    variableTests: {},
    featuresUsedInVariables: {},
    segmentsUsedInVariables: {},
    attributesUsedInVariables: {},
    schemasUsedInVariables: {},
    featureVariables: {},
    variablesUsedInFeatures: {},
    variableVariables: {},
    variablesUsedInVariables: {},
    schemasReadingSegment: {},
    schemasReadingAttribute: {},
  };
  const exists = createNodeExists(maps);
  const forward: Record<string, Partial<Record<CatalogEntityType, Record<string, Set<string>>>>> = {
    feature: {
      feature: relationships.featureRequired,
      variable: relationships.featureVariables,
      segment: relationships.featureSegments,
      attribute: relationships.featureAttributes,
    },
    variable: {
      feature: relationships.variableFeatures,
      variable: relationships.variableVariables,
      segment: relationships.variableSegments,
      attribute: relationships.variableAttributes,
    },
    segment: {
      feature: relationships.segmentFeatures,
      variable: relationships.segmentVariables,
      segment: relationships.segmentSegments,
      attribute: relationships.segmentAttributes,
    },
  };
  const reverse: Record<string, Partial<Record<CatalogEntityType, Record<string, Set<string>>>>> = {
    feature: {
      feature: relationships.featureRequiredBy,
      variable: relationships.variablesUsedInFeatures,
      segment: relationships.segmentsUsedInFeatures,
      attribute: relationships.attributesUsedInFeatures,
    },
    variable: {
      feature: relationships.featuresUsedInVariables,
      variable: relationships.variablesUsedInVariables,
      segment: relationships.segmentsUsedInVariables,
      attribute: relationships.attributesUsedInVariables,
    },
    segment: {
      feature: relationships.featuresUsedInSegments,
      variable: relationships.variablesUsedInSegments,
      segment: relationships.segmentsUsedInSegments,
      attribute: relationships.attributesUsedInSegments,
    },
  };

  // Every list follows the same closure, so a list, a count and a Target always agree.
  for (const type of ["feature", "variable", "segment"] as const) {
    for (const key of Object.keys(maps[type])) {
      for (const node of graph.reach(toNodeId(type, key), "dependencies").keys()) {
        if (!exists(node)) continue;
        const reference = fromNodeId(node);
        const forwardMap = forward[type][reference.type];
        const reverseMap = reverse[type][reference.type];
        if (forwardMap) addToSet(forwardMap, key, reference.key);
        if (reverseMap) addToSet(reverseMap, reference.key, key);
      }
      if (type === "segment") continue;
      const schemas = new Set<string>();
      if (type === "feature")
        collectSchemaKeysFromVariables(maps.feature[key].variablesSchema, schemas);
      else collectSchemaKeys(maps.variable[key], schemas);
      expandSchemaKeys(schemas, maps.schema);
      for (const schema of schemas) {
        addToSet(
          type === "feature" ? relationships.featureSchemas : relationships.variableSchemas,
          key,
          schema,
        );
        addToSet(
          type === "feature"
            ? relationships.schemasUsedInFeatures
            : relationships.schemasUsedInVariables,
          schema,
          key,
        );
      }
    }
  }

  for (const targetKey of Object.keys(maps.target)) {
    const canonicalMembership = targetMemberships[targetKey];
    if (!canonicalMembership) {
      throw new Error(
        `Catalog runtime did not return canonical membership for Target "${targetKey}".`,
      );
    }

    const segments = new Set(canonicalMembership.segments || []);
    const attributes = new Set<string>();
    const collect = (type: "feature" | "variable" | "segment", key: string) => {
      if (type === "segment") segments.add(key);
      for (const segment of forward[type].segment?.[key] || []) segments.add(segment);
      for (const attribute of forward[type].attribute?.[key] || []) attributes.add(attribute);
    };
    for (const featureKey of canonicalMembership.features) {
      addToSet(relationships.targetFeatures, targetKey, featureKey);
      addToSet(relationships.featureTargets, featureKey, targetKey);
      collect("feature", featureKey);
    }
    for (const variableKey of canonicalMembership.variables) {
      addToSet(relationships.targetVariables, targetKey, variableKey);
      addToSet(relationships.variableTargets, variableKey, targetKey);
      collect("variable", variableKey);
    }
    for (const segmentKey of [...segments]) collect("segment", segmentKey);
    for (const segmentKey of segments) {
      addToSet(relationships.segmentTargets, segmentKey, targetKey);
      addToSet(relationships.targetSegments, targetKey, segmentKey);
    }
    for (const attributeKey of attributes) {
      addToSet(relationships.attributeTargets, attributeKey, targetKey);
    }
    for (const schemaKey of canonicalMembership.schemas || []) {
      addToSet(relationships.targetSchemas, targetKey, schemaKey);
      addToSet(relationships.schemaTargets, schemaKey, targetKey);
    }
  }

  // A schema that embeds others has their rules copied into it, so they reach applications
  // whenever it does, though their own keys never do.
  const usedDirectly = (schemaKey: string) =>
    Boolean(
      relationships.schemasUsedInFeatures[schemaKey]?.size ||
      relationships.schemasUsedInVariables[schemaKey]?.size ||
      relationships.schemaTargets[schemaKey]?.size,
    );
  for (const [schemaKey, schema] of Object.entries(maps.schema)) {
    const embed = (schema as { embed?: unknown }).embed;
    if (!embed || typeof embed !== "object" || Array.isArray(embed)) continue;
    for (const embedded of new Set(Object.values(embed as Record<string, unknown>))) {
      if (typeof embedded !== "string" || !maps.schema[embedded]) continue;
      addToSet(relationships.schemaEmbeds, schemaKey, embedded);
      addToSet(relationships.schemaEmbeddedBy, embedded, schemaKey);
      if (usedDirectly(schemaKey))
        addToSet(relationships.schemaUsedThroughEmbed, embedded, schemaKey);
    }
  }

  // A schema's mutations and issues read segments and attributes as an entity's conditions do. That
  // counts as use once something uses the schema: a feature or variable, a Target delivering it,
  // or a used schema that embeds it.
  for (const schemaKey of Object.keys(maps.schema)) {
    if (!usedDirectly(schemaKey) && !relationships.schemaUsedThroughEmbed[schemaKey]?.size)
      continue;
    for (const node of graph.reach(toNodeId("schema", schemaKey), "dependencies").keys()) {
      if (!exists(node)) continue;
      const reference = fromNodeId(node);
      if (reference.type === "segment")
        addToSet(relationships.schemasReadingSegment, reference.key, schemaKey);
      else if (reference.type === "attribute")
        addToSet(relationships.schemasReadingAttribute, reference.key, schemaKey);
    }
  }

  for (const [testIdentity, testSpec] of Object.entries(maps.test)) {
    for (const reference of getTestReferences(testSpec.test)) {
      const index = {
        feature: relationships.featureTests,
        segment: relationships.segmentTests,
        schema: relationships.schemaTests,
        variable: relationships.variableTests,
      }[reference.type];
      addToSet(index, reference.key, testIdentity);
    }
  }

  return relationships;
}

function getEntityRelationships(
  type: CatalogEntityType,
  key: string,
  relationships: RelationshipMaps,
  maps: EntityMaps,
): Record<string, string[]> {
  if (type === "feature") {
    return {
      targets: sortSet(relationships.featureTargets[key]),
      tests: getCatalogTestKeys(relationships.featureTests[key], maps),
      requiredBy: sortSet(relationships.featureRequiredBy[key]),
      usedBySegments: sortSet(relationships.featuresUsedInSegments[key]),
      requiredFeatures: sortSet(relationships.featureRequired[key]),
      segments: sortSet(relationships.featureSegments[key]),
      attributes: sortSet(relationships.featureAttributes[key]),
      schemas: sortSet(relationships.featureSchemas[key]),
      variables: sortSet(relationships.featuresUsedInVariables[key]),
      requiredVariables: sortSet(relationships.featureVariables[key]),
    };
  }

  if (type === "segment") {
    return {
      features: sortSet(relationships.segmentsUsedInFeatures[key]),
      tests: getCatalogTestKeys(relationships.segmentTests[key], maps),
      attributes: sortSet(relationships.segmentAttributes[key]),
      segments: sortSet(relationships.segmentSegments[key]),
      referencedFeatures: sortSet(relationships.segmentFeatures[key]),
      referencedVariables: sortSet(relationships.segmentVariables[key]),
      usedBySegments: sortSet(relationships.segmentsUsedInSegments[key]),
      targets: sortSet(relationships.segmentTargets[key]),
      variables: sortSet(relationships.segmentsUsedInVariables[key]),
      schemas: sortSet(relationships.schemasReadingSegment[key]),
    };
  }

  if (type === "attribute") {
    return {
      features: sortSet(relationships.attributesUsedInFeatures[key]),
      segments: sortSet(relationships.attributesUsedInSegments[key]),
      targets: sortSet(relationships.attributeTargets[key]),
      variables: sortSet(relationships.attributesUsedInVariables[key]),
      schemas: sortSet(relationships.schemasReadingAttribute[key]),
    };
  }

  if (type === "target") {
    return {
      features: sortSet(relationships.targetFeatures[key]),
      variables: sortSet(relationships.targetVariables[key]),
      segments: sortSet(relationships.targetSegments[key]),
      schemas: sortSet(relationships.targetSchemas[key]),
    };
  }

  if (type === "schema") {
    return {
      features: sortSet(relationships.schemasUsedInFeatures[key]),
      variables: sortSet(relationships.schemasUsedInVariables[key]),
      targets: sortSet(relationships.schemaTargets[key]),
      tests: getCatalogTestKeys(relationships.schemaTests[key], maps),
      embeds: sortSet(relationships.schemaEmbeds[key]),
      embeddedBy: sortSet(relationships.schemaEmbeddedBy[key]),
      usedThroughEmbed: sortSet(relationships.schemaUsedThroughEmbed[key]),
    };
  }

  if (type === "variable") {
    return {
      features: sortSet(relationships.variableFeatures[key]),
      segments: sortSet(relationships.variableSegments[key]),
      attributes: sortSet(relationships.variableAttributes[key]),
      schemas: sortSet(relationships.variableSchemas[key]),
      targets: sortSet(relationships.variableTargets[key]),
      tests: getCatalogTestKeys(relationships.variableTests[key], maps),
      requiredVariables: sortSet(relationships.variableVariables[key]),
      requiredByVariables: sortSet(relationships.variablesUsedInVariables[key]),
      requiredByFeatures: sortSet(relationships.variablesUsedInFeatures[key]),
      usedBySegments: sortSet(relationships.variablesUsedInSegments[key]),
    };
  }

  return {};
}

/** Whether the test report was made from a set's definitions as they are now, noted on each result */
async function verifyTestReport(
  context: CatalogBuildContext,
  set: string,
  projectConfig: any,
  datasource: any,
) {
  let verification: "current" | "stale" | "unverified" = "unverified";
  const provenance = context.testReport?.provenance;
  if (
    provenance?.version === 1 &&
    provenance.algorithm === "sha256" &&
    Array.isArray(provenance.sets) &&
    context.runtime.getTestInputFingerprint
  ) {
    const matches = provenance.sets.filter((entry) => entry?.set === (set || null));
    if (
      matches.length === 1 &&
      typeof matches[0].fingerprint === "string" &&
      /^[a-f0-9]{64}$/.test(matches[0].fingerprint)
    ) {
      verification =
        matches[0].fingerprint ===
        (await context.runtime.getTestInputFingerprint(projectConfig, datasource))
          ? "current"
          : "stale";
    }
  }
  if (context.testReport) {
    for (const [identity, report] of context.testReport.specs) {
      if (JSON.parse(identity)[0] === (set || "")) report.verification = verification;
    }
  }
  return verification;
}

async function readEntityMaps(datasource: any): Promise<EntityMaps> {
  const [
    featureKeys,
    segmentKeys,
    attributeKeys,
    targetKeys,
    schemaKeys,
    variableKeys,
    testKeys,
    scenarioKeys,
  ] = await Promise.all([
    datasource.listFeatures(),
    datasource.listSegments(),
    datasource.listAttributes(),
    datasource.listTargets(),
    datasource.listSchemas(),
    datasource.listVariables(),
    datasource.listTests(),
    datasource.listScenarios(),
  ]);

  return {
    feature: await readAll<ParsedFeature>(featureKeys, (key) => datasource.readFeature(key)),
    segment: await readAll<Segment>(segmentKeys, (key) => datasource.readSegment(key)),
    attribute: await readAll<Attribute>(attributeKeys, (key) => datasource.readAttribute(key)),
    target: await readAll<Target>(targetKeys, (key) => datasource.readTarget(key)),
    schema: await readAll<Schema>(schemaKeys, (key) => datasource.readSchema(key)),
    variable: await readAll<ParsedVariable>(variableKeys, (key) => datasource.readVariable(key)),
    test: await readCatalogTestSpecs(datasource, testKeys, scenarioKeys),
  };
}

function own<T>(record: Record<string, T>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}

/** The definitions of every environment's set as one project's, and how each one differs */
function mergeEntityMaps(sources: CatalogSource[]) {
  const lanes = sources.map((source) => source.set);
  const versions = new Map<string, DefinitionVersions>();
  const merge = <T, K extends CatalogEntityType>(
    type: K,
    read: (maps: EntityMaps, id: string) => T | undefined,
  ) => {
    const ids = new Set(sources.flatMap((source) => Object.keys(source.maps[type])));
    return Object.fromEntries(
      [...ids].sort().map((id) => {
        const merged = mergeDefinition<T>(
          type,
          lanes,
          sources.map((source) => read(source.maps, id)),
        );
        versions.set(`${type}:${id}`, merged.versions);
        return [id, merged.definition];
      }),
    );
  };
  const tests = merge<Test, "test">("test", (maps, id) => own(maps.test, id)?.test);
  const specOf = (id: string) =>
    sources.map((source) => own(source.maps.test, id)).find((spec) => spec)!;
  const maps: EntityMaps = {
    feature: merge<ParsedFeature, "feature">("feature", (item, key) => own(item.feature, key)),
    segment: merge<Segment, "segment">("segment", (item, key) => own(item.segment, key)),
    attribute: merge<Attribute, "attribute">("attribute", (item, key) => own(item.attribute, key)),
    target: merge<Target, "target">("target", (item, key) => own(item.target, key)),
    schema: merge<Schema, "schema">("schema", (item, key) => own(item.schema, key)),
    variable: merge<ParsedVariable, "variable">("variable", (item, key) => own(item.variable, key)),
    test: Object.fromEntries(
      Object.entries(tests).map(([id, test]) => [id, { ...specOf(id), test }]),
    ),
  };

  return { maps, versions };
}

/** What each Target delivers in any environment, with its datafile's size in each */
function mergeTargetMemberships(
  sources: CatalogSource[],
  memberships: Array<Record<string, CatalogTargetMembership>>,
) {
  const merged: Record<string, CatalogTargetMembership> = {};
  for (const key of new Set(memberships.flatMap((item) => Object.keys(item)))) {
    const found = memberships.map((item) => own(item, key));
    const union = (field: "features" | "variables" | "segments" | "schemas") =>
      sortSet(new Set(found.flatMap((item) => item?.[field] || [])));
    // Pulled in by others only when no environment's Target selects it itself
    const pulledIn = (
      field: "features" | "variables",
      dependency: "dependencyFeatures" | "dependencyVariables",
    ) => {
      const selected = new Set(
        found.flatMap((item) =>
          (item?.[field] || []).filter((member) => !item?.[dependency]?.includes(member)),
        ),
      );
      return union(field).filter((member) => !selected.has(member));
    };
    merged[key] = {
      features: union("features"),
      variables: union("variables"),
      ...(found.some((item) => item?.segments) ? { segments: union("segments") } : {}),
      ...(found.some((item) => item?.schemas) ? { schemas: union("schemas") } : {}),
      dependencyFeatures: pulledIn("features", "dependencyFeatures"),
      dependencyVariables: pulledIn("variables", "dependencyVariables"),
      datafiles: found.flatMap((item, position) =>
        (item?.datafiles || []).map((size) => ({ ...size, environment: sources[position].set })),
      ),
    };
  }
  return merged;
}

/** Results from one environment's set, their cases named as the merged project names them */
function getLaneReport(report: CatalogTestReportResult, environment: string) {
  return {
    ...report,
    environment,
    cases: report.cases.map((item) =>
      item.id ? { ...item, id: JSON.stringify([null, ...JSON.parse(item.id).slice(1)]) } : item,
    ),
  };
}

/** Report case totals per built index. Kept beside the index so they are never stored with it. */
const reportCaseTotals = new WeakMap<CatalogIndex, { executed: number; total: number }>();

/**
 * One Catalog index with its details: a set's, or a whole project's. A project whose environments
 * are sets passes them as `lanes`, in order, with its own configuration naming them as
 * environments, and is written as the one project it is.
 */
async function buildSetCatalog(
  context: CatalogBuildContext,
  { set, projectConfig, datasource: authored }: CatalogExecution,
  outputRelativeDirectory: string,
  lanes?: CatalogExecution[],
) {
  const executions = lanes || [{ set, projectConfig, datasource: authored }];
  const sources: CatalogSource[] = [];
  const outputDirectoryPath = path.join(context.dataDirectoryPath, outputRelativeDirectory);
  const outputLogicalDirectory = set ? `sets/${encodeURIComponent(set)}` : "root";
  const environments = Array.isArray(projectConfig.environments)
    ? projectConfig.environments
    : undefined;
  const setStartedAt = context.progress.setStart(set || undefined);
  const entitiesStartedAt = context.progress.step("Processing entities");
  for (const execution of executions) {
    const datasource = createCatalogSnapshot(
      execution.datasource,
      undefined,
      context.definitions && { cache: context.definitions, scope: execution.set },
    );
    sources.push({
      ...execution,
      datasource,
      verification: await verifyTestReport(
        context,
        execution.set,
        execution.projectConfig,
        datasource,
      ),
      maps: await readEntityMaps(datasource),
    });
  }
  const merged = lanes && mergeEntityMaps(sources);
  // With flows that allow no promotion at all, definitions only differ
  const isPromoted = !projectConfig.promotionFlows || projectConfig.promotionFlows.length > 0;
  // Which way a change goes is in history
  const { getRevisions } = lanes && isPromoted ? await context.getHistory() : {};
  const promotions =
    lanes &&
    getRevisions &&
    (await context.runtime.previewPromotions?.({
      rootDirectoryPath: context.rootDirectoryPath,
      projectConfig,
      sets: sources,
      getRevisions,
      cache: context.revisions,
    }));
  const { maps } = merged || sources[0];
  const versionsOf: VersionsReader = (id) => merged?.versions.get(id);
  const sourceOf = (id: string) =>
    sources.find((source) => source.set === versionsOf(id)?.shown) || sources[0];
  const counts = Object.fromEntries(
    Object.entries(maps).map(([type, entities]) => [type, Object.keys(entities).length]),
  ) as CatalogIndex["counts"];
  const scenarioCount = Object.values(maps.test).filter(
    ({ source }) => source === "scenario",
  ).length;
  context.progress.done(
    entitiesStartedAt,
    `(${[
      pluralize(counts.feature, "feature"),
      pluralize(counts.segment, "segment"),
      pluralize(counts.attribute, "attribute"),
      pluralize(counts.target, "target"),
      pluralize(counts.schema, "schema"),
      pluralize(counts.variable, "variable"),
      pluralize(counts.test - scenarioCount, "test"),
      pluralize(scenarioCount, "scenario"),
    ].join(", ")})`,
  );

  const relationshipsStartedAt = context.progress.step("Mapping relationships");
  // A query that never reads targets gives each Target no members rather than building them
  const targetMemberships: Record<string, CatalogTargetMembership> =
    context.targets === false
      ? Object.fromEntries(
          Object.keys(maps.target).map((key) => [
            key,
            { features: [], variables: [], segments: [] },
          ]),
        )
      : lanes
        ? mergeTargetMemberships(
            sources,
            await mapLimit(sources, (source) =>
              context.runtime.getCatalogTargetMemberships(source.projectConfig, source.datasource),
            ),
          )
        : await context.runtime.getCatalogTargetMemberships(projectConfig, sources[0].datasource);
  const usageLocations = buildUsageLocations(maps, versionsOf);
  const dependencyGraph = buildCatalogDependencyGraph(usageLocations);
  const nodeExists = createNodeExists(maps);
  const relationships = buildRelationships(maps, targetMemberships, dependencyGraph);
  const attributeConditionValues = buildAttributeConditionValues(maps, lanes && versionsOf);
  const accumulationPreviews = new Map<string, NonNullable<EntityDetail["accumulationPreview"]>>();
  for (const source of sources) {
    const previews = buildAccumulationPreviews(source.maps, context.runtime.resolveOverrideValue);
    for (const [key, preview] of previews) {
      // Each set's overrides are one flat list, which starts from its own default
      const named = lanes ? { [source.set]: preview[""] } : preview;
      accumulationPreviews.set(key, { ...accumulationPreviews.get(key), ...named });
    }
  }
  context.progress.done(relationshipsStartedAt);

  const { historyIndex } = await context.getHistory();
  const history = set ? historyIndex.bySet[set] || [] : historyIndex.entries;
  const index: CatalogIndex = {
    set,
    counts,
    entities: {
      feature: [],
      segment: [],
      attribute: [],
      target: [],
      schema: [],
      test: [],
      variable: [],
    },
  };
  const queries = new Map<string, SavedQuery>();
  for (const source of sources) {
    for (const query of await readSavedQueries(source.datasource)) queries.set(query.key, query);
  }
  if (queries.size) {
    index.queries = [...queries.values()].sort((left, right) => (left.key < right.key ? -1 : 1));
  }

  const historyStartedAt = context.progress.step("Writing history pages");
  const writeHistory: typeof writeHistoryPages = async (...args) => {
    if (context.history !== false) await writeHistoryPages(...args);
  };
  await writeHistory(context.writer, path.join(outputDirectoryPath, "history"), history, {
    activity: true,
  });
  context.progress.done(historyStartedAt, `(${pluralize(history.length, "entry", "entries")})`);

  const entityPlan: Array<{
    type: CatalogEntityType;
    keys: string[];
    entities: Record<string, any>;
  }> = [
    { type: "feature", keys: Object.keys(maps.feature), entities: maps.feature },
    { type: "segment", keys: Object.keys(maps.segment), entities: maps.segment },
    { type: "attribute", keys: Object.keys(maps.attribute), entities: maps.attribute },
    { type: "target", keys: Object.keys(maps.target), entities: maps.target },
    { type: "schema", keys: Object.keys(maps.schema), entities: maps.schema },
    { type: "variable", keys: Object.keys(maps.variable), entities: maps.variable },
  ];

  // Each feature's rollout per environment, counting what the features it depends on get there,
  // for the status dot and every rollout shown. Each environment is walked once per set.
  const rolloutReaders = sources.map((source) =>
    createRolloutReader({
      features: source.maps.feature,
      segments: source.maps.segment,
      inheritEnvironments: projectConfig.inheritEnvironments,
    }),
  );
  const rolloutOf = (key: string, environment: string) =>
    lanes
      ? rolloutReaders[environments!.indexOf(environment)](key, NO_ENVIRONMENT)
      : rolloutReaders[0](key, environment);
  // A project of sets ends at the last of them, whatever it is called
  const production = lanes ? environments![environments!.length - 1] : undefined;

  const describeSource = (
    source: CatalogSource,
    type: CatalogEntityType,
    key: string,
    testSource?: CatalogTestSource,
  ) => {
    const info = getSourceFileInfo(
      context.repositorySourceRootDirectoryPath,
      source.projectConfig,
      source.datasource,
      type,
      key,
      {
        resolveAbsolutePath: context.devEditors.length > 0,
        realPaths: context.realPaths,
        testSource,
      },
    );
    return { sourcePath: info.sourcePath, editLinks: getEditorLinks(context.devEditors, info) };
  };
  const reportOf = (source: CatalogSource, spec: CatalogTestSpec) => {
    const report = context.testReport?.specs.get(
      getReportSpecId(source.set, spec.source, spec.key),
    );
    return report && lanes ? getLaneReport(report, source.set) : report;
  };
  /** A spec's results where each environment that has it ran its own, which may differ */
  const resultsOf = (identity: string) =>
    sources.flatMap((source) => {
      const spec = own(source.maps.test, identity);
      if (!spec) return [];
      const report = reportOf(source, spec);
      const coverage = getTestReportCoverage(report || { passed: true, cases: [] }, spec.test, set);
      const passed =
        report?.verification === "current" && coverage.complete && coverage.passed === report.passed
          ? report.passed
          : undefined;
      return [{ source, spec, report, coverage, passed }];
    });
  type SpecResult = ReturnType<typeof resultsOf>[number];
  /** How a spec's cases ended, in one line: every environment's together, or the one to look at */
  const getSpecStatus = (all: SpecResult[], { source, spec, report }: SpecResult) => {
    if (!context.testReport) return undefined;
    if (lanes && all.every((result) => result.passed)) {
      const total = all.reduce((sum, result) => sum + result.coverage.total, 0);
      return `${pluralize(total, "case")} passed`;
    }
    const status = report ? getTestReportStatus(report, spec.test, set) : NOT_IN_REPORT;
    return lanes && report ? status.replace(/(?=\. |$)/, ` in ${source.set}`) : status;
  };
  const resultsByTest = new Map<string, { all: SpecResult[]; shown: SpecResult }>();
  for (const identity of Object.keys(maps.test)) {
    const all = resultsOf(identity);
    // One that fails says more than where a test is usually shown from
    const shown =
      all.find((result) => result.passed === false) ||
      all.find((result) => result.source === sourceOf(`test:${identity}`)) ||
      all[0];
    resultsByTest.set(identity, { all, shown });
  }
  const getPerEnvironment = (
    type: CatalogEntityType,
    id: string,
    key: string,
    testSource?: CatalogTestSource,
  ): EntityDetail["perEnvironment"] => {
    const versions = versionsOf(id);
    if (!versions) return undefined;
    const numberOf = (environment: string) =>
      versions.versions[versions.environments.indexOf(environment)];
    const undone = (promotions?.[id] || []).flatMap(({ from, to, changes }) => {
      const own = changes.filter((change) => change.undoes);
      // One it took out is said by its name alone, rather than with all it would bring back
      return own.length > 0
        ? [{ from, to, changes: own.map((change) => (change.path.length ? change : { path: [] })) }]
        : [];
    });
    return {
      shown: versions.shown,
      versions: type === "test" ? versions.versions : getPromotion(type, id)!.versions,
      undone: undone.length ? undone : undefined,
      others: Object.fromEntries(
        sources
          .filter((source) => source.set !== versions.shown && numberOf(source.set) > 0)
          .map((source) => [
            source.set,
            {
              entity:
                numberOf(source.set) === numberOf(versions.shown)
                  ? undefined
                  : versions.definitions[source.set],
              ...describeSource(source, type, key, testSource),
              report: resultsByTest
                .get(id.slice(type.length + 1))
                ?.all.find((result) => type === "test" && result.source === source)?.report,
            },
          ]),
      ),
    };
  };
  /** Rules or overrides tests reached, in the sets whose results are current */
  const getObserved = <T extends { environment: string | null }>(
    observed: Map<string, T[]> | undefined,
    key: string,
  ) => {
    const found = sources
      .filter((source) => source.verification === "current")
      .flatMap((source) =>
        (observed?.get(getReportEntityId(source.set, key)) || []).map((item) =>
          lanes ? { ...item, environment: source.set } : item,
        ),
      );
    return found.length ? found : undefined;
  };
  /** Where a definition is: the environments whose set has it */
  const getPresentEnvironments = (id: string) => {
    const versions = versionsOf(id);
    return versions?.environments.filter((_, position) => versions.versions[position] > 0);
  };
  /** What promotions would do to a definition, where each environment has a set of its own */
  const getPromotion = (type: CatalogEntityType, id: string) => {
    const versions = versionsOf(id);
    return versions && readPromotions(type, versions, promotions && (promotions[id] || []));
  };

  const detailsStartedAt = context.progress.step("Writing entity details");
  const pause = createPause();
  for (const plan of entityPlan) {
    for (const key of plan.keys) {
      const pausing = pause();
      if (pausing) await pausing;
      const entity = plan.entities[key];
      // Drift is about behaviour, so it reads what each environment inherits too
      const resolved = withInheritedEntries(entity, projectConfig.inheritEnvironments);
      const featureEnvironmentStatus =
        plan.type === "feature"
          ? {
              ...getFeatureEnvironmentStatus(
                (environment) => rolloutOf(key, environment).reach,
                environments,
                production,
              ),
              rollouts: getRollouts((environment) => rolloutOf(key, environment), environments),
            }
          : {};
      const id = `${plan.type}:${key}`;
      const summary = getDefinitionSummary(plan.type, entity, maps);
      const promotion = getPromotion(plan.type, id);
      const differing =
        promotion && !isSameEverywhere(promotion.versions) ? promotion.versions : undefined;
      const lastModified = getLastModified(historyIndex, plan.type, key, set);
      const entityRelationships = getEntityRelationships(plan.type, key, relationships, maps);
      const testIdentities = (
        {
          feature: relationships.featureTests,
          segment: relationships.segmentTests,
          variable: relationships.variableTests,
          schema: relationships.schemaTests,
        } as Record<string, Record<string, Set<string>> | undefined>
      )[plan.type]?.[key];
      const entityTests = sortCatalogTestIdentities(testIdentities, maps).map((identity) => {
        const { spec, report } = resultsByTest.get(identity)!.shown;
        return report ? ({ ...spec.test, report } as unknown as Test) : spec.test;
      });
      // Dependency links are kept separate from specs that explicitly test an entity.
      const related = new Map<string, NonNullable<EntityDetail["relatedScenarios"]>[number]>();
      if (plan.type === "segment") {
        const relate = (
          identity: string,
          via: NonNullable<EntityDetail["relatedScenarios"]>[number]["via"][number],
        ) => {
          const entry = related.get(identity) || { key: maps.test[identity].key, via: [] };
          entry.via.push(via);
          related.set(identity, entry);
        };
        const segmentId = toNodeId("segment", key);
        // Scenarios of the features and variables requiring this segment, through segments only.
        for (const owner of dependencyGraph.nearestOwners(segmentId).map(fromNodeId)) {
          if (!nodeExists(toNodeId(owner.type, owner.key))) continue;
          const tests =
            owner.type === "feature" ? relationships.featureTests : relationships.variableTests;
          for (const identity of sortCatalogTestIdentities(tests[owner.key], maps)) {
            if (maps.test[identity].source !== "scenario" || testIdentities?.has(identity))
              continue;
            relate(identity, owner as { type: "feature" | "variable"; key: string });
          }
        }
        // Specs of segments built on this one exercise it too.
        const segmentParents = dependencyGraph.reach(segmentId, "dependents", (node) =>
          node.startsWith("segment:"),
        );
        for (const node of segmentParents.keys()) {
          if (!node.startsWith("segment:") || !nodeExists(node)) continue;
          const segmentKey = fromNodeId(node).key;
          for (const identity of sortCatalogTestIdentities(
            relationships.segmentTests[segmentKey],
            maps,
          )) {
            if (testIdentities?.has(identity)) continue;
            relate(identity, { type: "segment", key: segmentKey });
          }
        }
      }
      const detail: EntityDetail = {
        type: plan.type,
        key,
        entity,
        ...describeSource(sourceOf(id), plan.type, key),
        lastModified,
        relationships: entityRelationships,
        aliasSourceType:
          plan.type === "variable" && typeof entity.compose === "string"
            ? getVariableType(entity, maps)
            : undefined,
        composedSourceAliases:
          plan.type === "variable" &&
          entity.compose !== undefined &&
          typeof entity.compose !== "string"
            ? Object.entries(entity.compose as Record<string, ComposeReference>)
                .filter(
                  ([, source]) =>
                    source.feature === undefined &&
                    source.variable !== undefined &&
                    maps.variable[source.variable]?.compose !== undefined,
                )
                .map(([alias]) => alias)
                .sort()
            : undefined,
        tests: entityTests?.length ? entityTests : undefined,
        usedBy: usageLocations.get(id),
        // The schemas a schema embeds, as written, so its pages can show each environment's.
        embeddedSchemas:
          plan.type === "schema" && relationships.schemaEmbeds[key]?.size
            ? Object.fromEntries(
                sortSet(relationships.schemaEmbeds[key]).map((embedded) => [
                  embedded,
                  maps.schema[embedded] as unknown as Record<string, unknown>,
                ]),
              )
            : undefined,
        conditionValues: plan.type === "attribute" ? attributeConditionValues.get(key) : undefined,
        observedRules:
          plan.type === "feature" ? getObserved(context.testReport?.observedRules, key) : undefined,
        observedOverrides:
          plan.type === "variable"
            ? getObserved(context.testReport?.observedOverrides, key)
            : undefined,
        accumulationPreview: plan.type === "variable" ? accumulationPreviews.get(key) : undefined,
        relatedScenarios: related.size
          ? [...related.values()].sort((a, b) => a.key.localeCompare(b.key))
          : undefined,
        datafiles: plan.type === "target" ? targetMemberships[key]?.datafiles : undefined,
        contentRequiredBy:
          plan.type === "target"
            ? getTargetContentRequiredBy(key, relationships, dependencyGraph)
            : undefined,
        contentPulledIn:
          plan.type === "target"
            ? getTargetContentPulledIn(targetMemberships[key], dependencyGraph)
            : undefined,
        environments,
        perEnvironment: getPerEnvironment(plan.type, id, key),
        historyPath: `${path.posix.join(
          "data",
          outputLogicalDirectory,
          "entity-history",
          plan.type,
          encodeKeyUrlPath(key),
        )}`,
      };

      if (plan.type !== "target" || context.targets !== false) {
        await context.writer.write(
          path.join(outputDirectoryPath, "entities", plan.type, `${encodeKeyPath(key)}.json`),
          detail,
        );
      }

      await writeHistory(
        context.writer,
        path.join(outputDirectoryPath, "entity-history", plan.type, encodeKeyPath(key)),
        historyIndex.byEntity[getHistoryEntityKey(plan.type, key, set)] || [],
      );

      index.entities[plan.type].push(
        getEntitySummary(summary, plan.type, key, historyIndex, set, {
          targets:
            plan.type === "feature"
              ? sortSet(relationships.featureTargets[key])
              : plan.type === "segment"
                ? sortSet(relationships.segmentTargets[key])
                : plan.type === "attribute"
                  ? sortSet(relationships.attributeTargets[key])
                  : plan.type === "variable"
                    ? sortSet(relationships.variableTargets[key])
                    : plan.type === "schema"
                      ? sortSet(relationships.schemaTargets[key])
                      : undefined,
          ...getDependentCounts(plan.type, key, relationships),
          usedByCount: getUsedByCount(plan.type, key, relationships),
          defaultValue: plan.type === "variable" ? tellDefault(entity) : undefined,
          ...getDependencySummary(plan.type, key, dependencyGraph, maps, nodeExists),
          environments:
            getPresentEnvironments(id) ||
            (plan.type === "feature"
              ? getFeatureEnvironmentKeys(resolved, environments)
              : environments),
          inheritedEnvironments:
            plan.type === "feature" || plan.type === "variable"
              ? getInheritedEnvironments(entity, projectConfig.inheritEnvironments)
              : undefined,
          hasTests:
            plan.type === "feature" || plan.type === "segment" || plan.type === "variable"
              ? Boolean(entityTests?.length)
              : undefined,
          environmentsDiffer:
            Boolean(differing) ||
            (plan.type === "feature"
              ? getFeatureEnvironmentsDiffer(resolved as ParsedFeature, projectConfig.environments)
              : undefined),
          ...(differing && { ...promotion, versions: differing }),
          undone: promotion?.undone,
          elsewhere: getOtherSummaries(plan.type, versionsOf(id), summary, maps),
          ...featureEnvironmentStatus,
        }),
      );
    }

    index.entities[plan.type].sort((a, b) => a.key.localeCompare(b.key));
  }

  for (const [identity, testSpec] of Object.entries(maps.test)) {
    const storageKey = testSpec.key;
    const id = `test:${identity}`;
    const historyType: CatalogHistoryEntityType = testSpec.source;
    const lastModified = getLastModified(historyIndex, historyType, testSpec.key, set);
    const { all, shown } = resultsByTest.get(identity)!;
    if (context.testReport) {
      const totals = reportCaseTotals.get(index) || { executed: 0, total: 0 };
      for (const { report, coverage } of all) {
        totals.executed += report ? coverage.executed : 0;
        totals.total += coverage.total;
      }
      reportCaseTotals.set(index, totals);
    }
    const allPassed = all.every((result) => result.passed === true);
    const detail: EntityDetail<Test> = {
      type: "test",
      key: testSpec.key,
      entity: testSpec.test,
      report: all.find((result) => result.source === sourceOf(id))?.report,
      ...describeSource(sourceOf(id), "test", testSpec.key, testSpec.source),
      lastModified,
      relationships: {},
      environments,
      perEnvironment: getPerEnvironment("test", id, testSpec.key, testSpec.source),
      historyPath: path.posix.join(
        "data",
        outputLogicalDirectory,
        "entity-history",
        "test",
        encodeKeyUrlPath(storageKey),
      ),
    };

    await context.writer.write(
      path.join(outputDirectoryPath, "entities", "test", `${encodeKeyPath(storageKey)}.json`),
      detail,
    );
    await writeHistory(
      context.writer,
      path.join(outputDirectoryPath, "entity-history", "test", encodeKeyPath(storageKey)),
      historyIndex.byEntity[getHistoryEntityKey(historyType, testSpec.key, set)] || [],
    );
    index.entities.test.push({
      ...getEntitySummary(
        getDefinitionSummary("test", testSpec.test, maps),
        "test",
        testSpec.key,
        historyIndex,
        set,
        {
          ...getTestSummaryFields(testSpec),
          testPassed: allPassed ? true : shown.passed,
          testReportStatus: getSpecStatus(all, shown),
          ...(lanes
            ? {
                environments: getPresentEnvironments(id),
              }
            : {}),
        },
      ),
      lastModified,
      created: getCreated(historyIndex, historyType, testSpec.key, set),
      href: `entities/test/${encodeKeyUrlPath(storageKey)}.json`,
    });
  }
  index.entities.test.sort(
    (left, right) => left.key.localeCompare(right.key) || left.href.localeCompare(right.href),
  );
  context.progress.done(detailsStartedAt);

  await context.writer.write(
    path.join(outputDirectoryPath, "index.json"),
    context.compactStorage ? encodeCatalogIndex(index) : index,
  );

  // Datafiles for the Query page, built by Core, each its own content addressed document
  if (context.datafiles !== false && context.runtime.getCatalogDatafiles) {
    const datafilesStartedAt = context.progress.step("Writing datafiles");
    let written = 0;
    for (const source of sources) {
      const datafiles = await context.runtime.getCatalogDatafiles(
        source.projectConfig,
        source.datasource,
      );
      for (const { environment, datafile } of datafiles) {
        await context.writer.write(
          path.join(outputDirectoryPath, getDatafileName(lanes ? source.set : environment)),
          datafile,
        );
      }
      written += datafiles.length;
    }
    context.progress.done(datafilesStartedAt, `(${pluralize(written, "datafile")})`);
  }
  context.progress.done(setStartedAt);

  // With the snapshot it read through, so datafiles built afterwards reuse its parsed definitions
  return { index, datasource: sources[0].datasource };
}

function getCatalogAssetsPath() {
  const catalogPackagePath = path.dirname(require.resolve("@featurevisor/catalog/package.json"));
  const catalogDistPath = path.join(catalogPackagePath, "dist");

  if (!fs.existsSync(catalogDistPath)) {
    throw new Error(
      "Catalog UI assets are missing. Run `npm run build --workspace @featurevisor/catalog` first.",
    );
  }

  return catalogDistPath;
}

/** All of the app but the code that edits, which only the server of `editor` has */
async function copyCatalogAssets(outputDirectoryPath: string) {
  const catalogDistPath = getCatalogAssetsPath();
  const editorialPath = path.join(catalogDistPath, EDITORIAL_DIRECTORY);

  await fs.promises.cp(catalogDistPath, outputDirectoryPath, {
    recursive: true,
    filter: (source) => source !== editorialPath,
  });
}

async function setCatalogBasePath(outputDirectoryPath: string, basePath?: string) {
  const indexPath = path.join(outputDirectoryPath, "index.html");
  if (!fs.existsSync(indexPath)) return;
  const html = await fs.promises.readFile(indexPath, "utf8");
  const updated = rewriteCatalogHtml(html, basePath || "/");
  if (updated !== html) await fs.promises.writeFile(indexPath, updated);
}

/** One set's Catalog index, built in memory as the export builds it, for reports run from the CLI */
export interface CatalogQueryData {
  index: CatalogIndex;
  /** The set's own project configuration and datasource, which build its datafiles */
  projectConfig: any;
  datasource: any;
  /** Empty for a project without sets */
  set: string;
}

/** The one set a query runs against, or an error naming the sets to choose from */
export async function getCatalogQueryExecution(
  runtime: CatalogRuntime,
  projectConfig: any,
  datasource: any,
  set?: string,
) {
  const executions = await runtime.getProjectSetExecutions(projectConfig, datasource, set);
  if (executions.length !== 1) {
    const available = executions.map((execution) => execution.set);
    throw Object.assign(
      new Error(`Pass --set=<set> to choose a set. Available sets: ${available.join(", ")}.`),
      { code: "missing_set", details: { available } },
    );
  }
  return executions[0];
}

/**
 * The index `catalog export` writes for one set, built with the same code and nothing written, so
 * a report from the CLI answers exactly as the Query page does on a fresh export. A project with
 * sets needs `set`.
 */
export async function buildCatalogQueryData(
  runtime: CatalogRuntime,
  rootDirectoryPath: string,
  projectConfig: any,
  datasource: any,
  set?: string,
  /** `targets: false` leaves out which Targets deliver what, for a query that never reads it */
  options: { targets?: boolean } = {},
): Promise<CatalogQueryData> {
  const execution = await getCatalogQueryExecution(runtime, projectConfig, datasource, set);
  const history = getGitHistoryIndex(projectConfig, datasource, rootDirectoryPath).then(
    (historyIndex): CatalogShownHistory => ({ historyIndex }),
  );
  // A definition that cannot be read ends this sooner, with an error of its own
  history.catch(() => undefined);
  const context: CatalogBuildContext = {
    runtime,
    // The report builds only the datafiles it reads, after it parses
    datafiles: false,
    rootDirectoryPath,
    repositorySourceRootDirectoryPath: getRepositorySourceRootDirectoryPath(rootDirectoryPath),
    // Nothing is written, so these only name where files would go
    outputDirectoryPath: rootDirectoryPath,
    dataDirectoryPath: rootDirectoryPath,
    getHistory: () => history,
    devEditors: [],
    progress: new CatalogProgressReporter(rootDirectoryPath, rootDirectoryPath, () => {}),
    writer: { write: async () => {} },
    compactStorage: true,
    targets: options.targets,
  };
  const { index, datasource: snapshot } = await buildSetCatalog(
    context,
    execution,
    projectConfig.sets ? path.join("sets", execution.set) : "root",
  );
  return {
    index,
    projectConfig: execution.projectConfig,
    // The snapshot the index read, so building a datafile does not read and parse every
    // definition again, which doubled a large project's query
    datasource: snapshot,
    set: execution.set,
  };
}

/** The project as the Catalog shows it, which is one where its sets are its environments */
interface CatalogProject {
  projectConfig: any;
  executions: CatalogExecution[];
  setKeys: string[];
  /** The sets that are its environments, in the order promotions lead through them */
  laneKeys?: string[];
  lanes?: CatalogExecution[];
}

async function getCatalogProject(
  runtime: CatalogRuntime,
  projectConfig: any,
  datasource: any,
): Promise<CatalogProject> {
  const executions = await runtime.getProjectSetExecutions(projectConfig, datasource);
  const setKeys = executions.map((execution) => execution.set);
  const laneKeys = projectConfig.sets ? getReleaseLanes(projectConfig, setKeys) : undefined;
  if (!laneKeys) return { projectConfig, executions, setKeys };

  const shown = { ...projectConfig, sets: false, environments: laneKeys };
  return {
    projectConfig: shown,
    executions: [{ set: "", projectConfig: shown, datasource }],
    setKeys,
    laneKeys,
    lanes: laneKeys.map((key) => executions.find((execution) => execution.set === key)!),
  };
}

/** Its history the same way, with where to find the commits of one of its sets */
function getShownHistory(
  { laneKeys }: CatalogProject,
  history: CatalogHistoryIndex,
): CatalogShownHistory {
  if (!laneKeys) return { historyIndex: history };
  return {
    historyIndex: mergeLaneHistory(history, laneKeys),
    getRevisions: (set, type, key) =>
      history.byEntity[getHistoryEntityKey(type as CatalogHistoryEntityType, key, set)] || [],
  };
}

/** What an export depends on besides the project's definitions and history */
function getExportSignature(
  { projectConfig, laneKeys }: CatalogProject,
  options: CatalogExportOptions,
  devEditors: DevEditor[],
) {
  const settings = JSON.stringify({
    version: CATALOG_VERSION,
    router: options.browserRouter !== false,
    basePath: projectConfig.catalogBasePath,
    prettyOutput: !!options.prettyOutput,
    blockSize: options.blockSize,
    devEditors,
    testReport: options.testReport,
    tags: projectConfig.tags,
    environments: projectConfig.environments,
    sets: projectConfig.sets,
    lanes: laneKeys,
    promotionFlows: projectConfig.promotionFlows,
    inheritEnvironments: projectConfig.inheritEnvironments,
    namespaceCharacter: projectConfig.namespaceCharacter,
    conditionExpressions: projectConfig.conditionExpressions,
    deadlineTypes: getDeadlineTypes(projectConfig),
  });
  return createHash("sha256").update(settings).digest("hex");
}

function createManifest(
  { projectConfig, executions, setKeys, lanes }: CatalogProject,
  options: CatalogExportOptions,
  parts: {
    links: CatalogManifest["links"];
    dev: CatalogManifest["dev"];
    setIndexes: Record<string, CatalogIndex>;
    history: CatalogHistoryIndex;
    testReport?: CatalogTestReportIndex;
  },
): CatalogManifest {
  const { setIndexes, testReport } = parts;
  return {
    schemaVersion: CATALOG_SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    router: options.browserRouter === false ? "hash" : "browser",
    sets: projectConfig.sets,
    setKeys: projectConfig.sets
      ? sortSetsByFlows(projectConfig, setKeys) || sortSetKeys(setKeys)
      : [],
    projectConfig: {
      tags: projectConfig.tags,
      environments: Array.isArray(projectConfig.environments)
        ? projectConfig.environments
        : undefined,
      environmentSets: lanes ? true : undefined,
      inheritEnvironments: projectConfig.inheritEnvironments,
      conditionExpressions: projectConfig.conditionExpressions === true || undefined,
      namespaceCharacter: projectConfig.namespaceCharacter,
      deadlineTypes: getDeadlineTypes(projectConfig),
    },
    dev: parts.dev,
    testReport: testReport && {
      ...testReport.summary,
      cases: Object.values(setIndexes).reduce(
        (totals, setIndex) => {
          const item = reportCaseTotals.get(setIndex);
          return item
            ? { executed: totals.executed + item.executed, total: totals.total + item.total }
            : totals;
        },
        { executed: 0, total: 0 },
      ),
    },
    links: parts.links,
    paths: {
      projectHistory: "data/project/history/page-1.json",
      root: projectConfig.sets ? undefined : "data/root/index.json",
      sets: projectConfig.sets
        ? Object.fromEntries(
            executions.map((execution) => [
              execution.set,
              `data/sets/${encodeURIComponent(execution.set)}/index.json`,
            ]),
          )
        : undefined,
    },
    counts: Object.fromEntries(Object.keys(setIndexes).map((key) => [key, setIndexes[key].counts])),
    setOverviews: projectConfig.sets
      ? Object.fromEntries(
          Object.keys(setIndexes).map((key) => [
            key,
            getSetOverview(setIndexes[key], projectConfig.environments, parts.history.bySet[key]),
          ]),
        )
      : undefined,
  };
}

/** A Catalog before anything of the project was read, whose every page waits */
async function outlineCatalog(
  runtime: CatalogRuntime,
  projectConfig: any,
  datasource: any,
  options: CatalogPreviewOptions,
): Promise<CatalogManifest> {
  const { devEditors, links } = options.devSession;
  const project = await getCatalogProject(runtime, projectConfig, datasource);
  return {
    ...createManifest(project, options, {
      links,
      dev: {
        editors: devEditors,
        signature: getExportSignature(project, options, devEditors),
        pending: ["definitions", "history", "targets", "datafiles"],
      },
      setIndexes: {},
      history: NO_HISTORY,
    }),
    storage: { version: 2, documents: {}, groups: {} },
  };
}

/** The Catalog in the output directory, when exporting it now would make one just like it */
async function readPreviousManifest(
  outputDirectoryPath: string,
  outline: CatalogManifest,
): Promise<CatalogManifest | undefined> {
  try {
    const previous: CatalogManifest = JSON.parse(
      await fs.promises.readFile(path.join(outputDirectoryPath, "data", "manifest.json"), "utf8"),
    );
    const documents = Object.values(previous.storage!.documents);
    return previous.schemaVersion === outline.schemaVersion &&
      previous.dev?.signature === outline.dev!.signature &&
      isCatalogStorageDescriptor(previous.storage) &&
      documents.every((document) => fs.existsSync(path.join(outputDirectoryPath, document)))
      ? previous
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The Catalog as far as definitions alone tell it, in memory, for a page to show while the rest is
 * on its way: what each Target delivers, the Query page's datafiles, and history unless the session
 * has it by now. In a large project those are most of the wait.
 */
export async function previewCatalog(
  runtime: CatalogRuntime,
  rootDirectoryPath: string,
  authoredConfig: any,
  datasource: any,
  options: CatalogPreviewOptions,
): Promise<{ manifest: CatalogManifest; blocks: Map<string, string> }> {
  const session = options.devSession;
  const { outputDirectoryPath, devEditors } = session;
  const dataDirectoryPath = path.join(outputDirectoryPath, "data");
  const project = await getCatalogProject(runtime, authoredConfig, datasource);
  const history = session.historyIndex;
  const shownHistory = getShownHistory(project, history || NO_HISTORY);
  const blocks = new Map<string, string>();
  const writer = new CatalogStorageWriter(dataDirectoryPath, {
    compactStorage: true,
    targetBlockBytes: options.blockSize,
    memory: blocks,
  });
  const context: CatalogBuildContext = {
    compactStorage: true,
    runtime,
    rootDirectoryPath,
    repositorySourceRootDirectoryPath: session.repositorySourceRootDirectoryPath,
    outputDirectoryPath,
    dataDirectoryPath,
    // Without what promotions would change, which waits for the export
    getHistory: async () => ({ historyIndex: shownHistory.historyIndex }),
    history: Boolean(history),
    targets: false,
    datafiles: false,
    devEditors,
    progress: new CatalogProgressReporter(rootDirectoryPath, outputDirectoryPath, () => {}),
    writer,
    definitions: session.definitions,
    realPaths: session.realPaths,
  };

  if (history) {
    await writeHistoryPages(
      writer,
      path.join(dataDirectoryPath, "project", "history"),
      joinCommits(shownHistory.historyIndex.entries),
      { activity: true },
    );
  }
  const setIndexes: Record<string, CatalogIndex> = Object.create(null);
  for (const execution of project.executions) {
    const { index } = await buildSetCatalog(
      context,
      execution,
      project.projectConfig.sets ? path.join("sets", execution.set) : "root",
      project.lanes,
    );
    setIndexes[execution.set || "root"] = index;
  }

  const manifest = await writer.publish(
    path.join(dataDirectoryPath, "manifest.json"),
    createManifest(project, options, {
      links: session.links,
      dev: {
        editors: devEditors,
        pending: [...(history ? [] : ["history" as const]), "targets", "datafiles"],
      },
      setIndexes,
      history: shownHistory.historyIndex,
    }),
  );
  return { manifest, blocks };
}

export async function exportCatalog(
  runtime: CatalogRuntime,
  rootDirectoryPath: string,
  projectConfig: any,
  datasource: any,
  exportOptions: CatalogExportOptions = {},
) {
  // Compact storage is the default for every caller, as it is for the CLI. The plain layout
  // repeats each commit's entity list in every entity history page, so it grows with the
  // square of a commit's size. It remains available for inspection with compactStorage: false.
  const options = { ...exportOptions, compactStorage: exportOptions.compactStorage ?? true };
  const outputDirectoryPath = options.outDir
    ? path.resolve(rootDirectoryPath, options.outDir)
    : projectConfig.catalogDirectoryPath;
  const dataDirectoryPath = path.join(outputDirectoryPath, "data");
  const progress = new CatalogProgressReporter(rootDirectoryPath, outputDirectoryPath);
  const writer = new CatalogStorageWriter(dataDirectoryPath, {
    compactStorage: options.compactStorage,
    targetBlockBytes: options.blockSize,
    prettyOutput: options.prettyOutput,
  });

  try {
    progress.start({
      browserRouter: options.browserRouter !== false,
      sets: projectConfig.sets === true,
    });

    let stepStartedAt = progress.step("Preparing output directory");
    // Never delete the last successful generation while its replacement is building.
    await fs.promises.mkdir(dataDirectoryPath, { recursive: true });
    // What is exported to be published goes without what only watch mode reads
    if (!options.dev)
      await fs.promises.rm(getHistoryCachePath(outputDirectoryPath), { force: true });
    progress.done(stepStartedAt);

    // Git takes the longest in most projects, and works on it while all else is found out and read
    const reading =
      options.devSession?.history ||
      getGitHistoryIndex(projectConfig, datasource, rootDirectoryPath);
    // What fails before it is waited for ends the export with an error of its own
    reading.catch(() => undefined);

    if (options.copyAssets !== false) {
      stepStartedAt = progress.step("Copying Catalog UI assets");
      await copyCatalogAssets(outputDirectoryPath);
      progress.done(stepStartedAt);
    }
    await setCatalogBasePath(outputDirectoryPath, projectConfig.catalogBasePath);

    const devEditors = options.dev
      ? options.devSession?.devEditors || options.devEditors || detectDevEditors()
      : [];

    stepStartedAt = progress.step("Resolving repository links");
    const repositoryRootDirectoryPath =
      options.devSession?.repositoryRootDirectoryPath ||
      getRepositoryRootDirectoryPath(rootDirectoryPath);
    const repositorySourceRootDirectoryPath =
      options.devSession?.repositorySourceRootDirectoryPath ||
      getRepositorySourceRootDirectoryPath(rootDirectoryPath);
    const links =
      options.devSession?.links || getRepoLinks(repositoryRootDirectoryPath, options.branch);
    progress.done(stepStartedAt, links?.repository ? `(${links.repository})` : "(none)");

    let testReport: CatalogTestReportIndex | undefined;
    if (options.testReport) {
      stepStartedAt = progress.step("Reading test report");
      testReport = readTestReport(path.resolve(rootDirectoryPath, options.testReport));
      progress.done(stepStartedAt, `(${testReport.specs.size} specs)`);
    }

    let shownHistory: Promise<CatalogShownHistory> | undefined;
    const readShownHistory = async () => {
      const startedAt = progress.step("Reading Git history");
      const history = await reading;
      progress.done(startedAt, `(${pluralize(history.entries.length, "commit")})`);
      return getShownHistory(project, history);
    };
    const context: CatalogBuildContext = {
      compactStorage: options.compactStorage,
      testReport,
      runtime,
      rootDirectoryPath,
      repositorySourceRootDirectoryPath,
      outputDirectoryPath,
      dataDirectoryPath,
      getHistory: () => (shownHistory ||= readShownHistory()),
      devEditors,
      progress,
      writer,
      definitions: options.devSession?.definitions,
      realPaths: options.devSession?.realPaths,
      revisions: options.devSession?.revisions,
    };
    // Fingerprints already catch edits. Paths the watcher reports are dropped regardless,
    // including their real paths, in case a symbolic link was replaced.
    if (options.changedPaths) {
      const changed = options.changedPaths.map((file) => path.resolve(file));
      if (context.definitions) invalidateCatalogDefinitions(context.definitions, changed);
      for (const file of changed) context.realPaths?.delete(file);
    }

    stepStartedAt = progress.step("Discovering project sets");
    const project = await getCatalogProject(runtime, projectConfig, datasource);
    const { executions, setKeys, laneKeys } = project;
    // From here on it may be one project, with an environment for each of its sets
    projectConfig = project.projectConfig;
    progress.done(
      stepStartedAt,
      projectConfig.sets
        ? `(${setKeys.join(", ") || "none"})`
        : laneKeys
          ? `(${laneKeys.join(" → ")}, as environments)`
          : "(root)",
    );

    const setIndexes: Record<string, CatalogIndex> = Object.create(null);
    const changedPaths = options.changedPaths && [
      ...options.changedPaths,
      ...(options.devSession?.failedChangedPaths || []),
    ];
    const exportSignature = getExportSignature(project, options, devEditors);
    let canReuse =
      options.compactStorage &&
      options.devSession?.publishedStorage &&
      options.devSession.publishedStorage.version === 2 &&
      options.devSession.publishedOutputDirectoryPath === path.resolve(outputDirectoryPath) &&
      options.devSession.exportSignature === exportSignature;
    if (canReuse) {
      try {
        const previous = JSON.parse(
          await fs.promises.readFile(path.join(dataDirectoryPath, "manifest.json"), "utf8"),
        );
        canReuse =
          JSON.stringify(previous.storage) === JSON.stringify(options.devSession!.publishedStorage);
      } catch {
        canReuse = false;
      }
    }
    const reportChanged =
      options.testReport &&
      changedPaths?.some(
        (file) => path.resolve(file) === path.resolve(rootDirectoryPath, options.testReport!),
      );
    const changedSets =
      canReuse && !reportChanged && projectConfig.sets && changedPaths?.length
        ? getChangedCatalogSets(
            projectConfig,
            changedPaths,
            executions.map((item) => item.set),
            testReport && runtime.getTestInputStatePaths
              ? new Map(
                  executions.map((item) => [
                    item.set,
                    runtime.getTestInputStatePaths!(item.projectConfig).map((file) =>
                      path.resolve(rootDirectoryPath, file),
                    ),
                  ]),
                )
              : undefined,
          )
        : undefined;
    for (const execution of executions) {
      const previous = options.devSession?.setIndexes?.[execution.set];
      if (options.compactStorage && changedSets && !changedSets.has(execution.set) && previous) {
        if (testReport) {
          for (const [identity, report] of testReport.specs) {
            if (JSON.parse(identity)[0] === execution.set)
              report.verification =
                options.devSession?.reportVerifications?.[identity] || "unverified";
          }
        }
        await writer.retainPrefix(`data/sets/${encodeURIComponent(execution.set)}/`);
        setIndexes[execution.set] = previous;
        continue;
      }
      const outputRelativeDirectory = projectConfig.sets
        ? path.join("sets", execution.set)
        : "root";
      const built = await buildSetCatalog(
        context,
        execution,
        outputRelativeDirectory,
        project.lanes,
      );
      setIndexes[execution.set || "root"] = built.index;
    }

    const { historyIndex } = await context.getHistory();
    stepStartedAt = progress.step("Writing project history");
    const projectHistory = joinCommits(historyIndex.entries);
    await writeHistoryPages(
      writer,
      path.join(dataDirectoryPath, "project", "history"),
      projectHistory,
      { activity: true },
    );
    progress.done(stepStartedAt, `(${pluralize(projectHistory.length, "entry", "entries")})`);

    stepStartedAt = progress.step("Writing manifest");
    if (testReport) {
      const statuses = [...testReport.specs.values()].map((spec) => spec.verification);
      testReport.summary.verification =
        statuses.length && statuses.every((status) => status === "current")
          ? "current"
          : statuses.includes("stale")
            ? "stale"
            : "unverified";
    }
    let manifest = createManifest(project, options, {
      links,
      dev: options.dev ? { editors: devEditors, signature: exportSignature } : undefined,
      setIndexes,
      history: historyIndex,
      testReport,
    });

    manifest = await writer.publish(path.join(dataDirectoryPath, "manifest.json"), manifest);
    if (options.devSession) {
      options.devSession.setIndexes = setIndexes;
      options.devSession.reportVerifications =
        testReport &&
        Object.fromEntries(
          [...testReport.specs].map(([key, report]) => [key, report.verification]),
        );
      options.devSession.publishedStorage = manifest.storage;
      options.devSession.publishedOutputDirectoryPath = path.resolve(outputDirectoryPath);
      options.devSession.exportSignature = exportSignature;
      options.devSession.failedChangedPaths = [];
    }
    progress.done(stepStartedAt);
    progress.complete();

    return {
      outputDirectoryPath,
      manifest,
    };
  } catch (error) {
    if (options.devSession) {
      options.devSession.failedChangedPaths = [
        ...new Set([
          ...(options.devSession.failedChangedPaths || []),
          ...(options.changedPaths?.length ? options.changedPaths : [rootDirectoryPath]),
        ]),
      ];
    }
    await writer.abort();
    throw error;
  }
}

/** What a set comes to, for the page about all of a project's sets */
function getSetOverview(
  index: CatalogIndex,
  environments: unknown,
  history: CatalogHistoryEntry[] = [],
): SetOverview {
  const names = Array.isArray(environments) ? environments : undefined;
  const last = orderEnvironments(names).pop();
  const latest = history.reduce<CatalogHistoryEntry | undefined>(
    (last, entry) => (last && last.timestamp >= entry.timestamp ? last : entry),
    undefined,
  );
  return {
    rollouts: countRolloutStates(index.entities.feature, names, last),
    lastModified: latest && { timestamp: latest.timestamp, author: latest.author },
  };
}

/** Unknown or shared inputs always invalidate the complete export. */
export function getChangedCatalogSets(
  config: any,
  changedPaths: string[],
  sets: string[],
  statePathsBySet?: Map<string, string[]>,
) {
  if (!config.sets || !changedPaths.length) return undefined;
  const changed = new Set<string>();
  for (const file of changedPaths) {
    const stateSets = [...(statePathsBySet || [])]
      .filter(([, files]) => files.includes(path.resolve(file)))
      .map(([set]) => set);
    if (stateSets.length) {
      stateSets.forEach((set) => changed.add(set));
      continue;
    }
    const relative = path.relative(config.setsDirectoryPath, file);
    const set = relative.split(path.sep)[0];
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative) || !sets.includes(set))
      return undefined;
    changed.add(set);
  }
  return changed;
}

/** Said in a sentence, as `catalog` and `editor` both start on the same port */
function toServeError(error: unknown, port: number) {
  if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") return error;
  const message = `Port ${port} is in use. Choose another with --port.`;
  return Object.assign(new Error(message), { code: "port_unavailable" });
}

/** Serve an export on this machine, made first where there is none */
export async function serveCatalog(
  runtime: CatalogRuntime,
  rootDirectoryPath: string,
  projectConfig: any,
  datasource: any,
  options: CatalogServeOptions = {},
): Promise<CatalogServerHandle> {
  const port = Number(options.port ?? 3000);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw Object.assign(new Error("--port takes a number from 0 to 65535."), {
      code: "invalid_cli_arguments",
    });
  }
  const outputDirectoryPath = options.outDir
    ? path.resolve(rootDirectoryPath, options.outDir)
    : projectConfig.catalogDirectoryPath;

  if (!options.waiting && !fs.existsSync(path.join(outputDirectoryPath, "data", "manifest.json"))) {
    await exportCatalog(runtime, rootDirectoryPath, projectConfig, datasource, {
      outDir: outputDirectoryPath,
      browserRouter: options.browserRouter,
      compactStorage: true,
      prettyOutput: options.prettyOutput,
      blockSize: options.blockSize,
      copyAssets: options.copyAssets,
      testReport: options.testReport,
      branch: options.branch,
    });
  }

  const { instructionsHandlerPath, repositoryHandlerPath } = runtime;
  if (options.editorial && !(instructionsHandlerPath && repositoryHandlerPath)) {
    throw new Error("This version of the CLI has no editor.");
  }

  const name = options.editorial ? "Editor" : "Catalog";
  const basePath = projectConfig.catalogBasePath || "/";
  const start =
    options.thread && canServeFromThread() ? startCatalogServerThread : startCatalogServer;
  const handle = await start(
    {
      outputDirectoryPath,
      port,
      basePath,
      liveReload: options.liveReload,
      waiting: options.waiting,
      editorial: options.editorial
        ? {
            rootDirectoryPath,
            instructionsHandlerPath: instructionsHandlerPath!,
            repositoryHandlerPath: repositoryHandlerPath!,
            assetsDirectoryPath: getCatalogAssetsPath(),
          }
        : undefined,
    },
    (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE") return;
      console.error(`Unable to serve ${name.toLowerCase()} on http://127.0.0.1:${port}/`);
      console.error(error);
      process.exitCode = 1;
    },
  ).catch((error) => {
    throw toServeError(error, port);
  });
  console.log(`${name} running at http://127.0.0.1:${port}${basePath}`);
  if (options.editorial) console.log("Saving a change writes this project's files.");
  return handle;
}

export async function createCatalogDevSession(
  rootDirectoryPath: string,
  projectConfig: any,
  datasource: any,
  options: CatalogExportOptions = {},
  /** History the session before this one read, to continue from */
  known?: CatalogReadHistory,
): Promise<CatalogDevSession> {
  const outputDirectoryPath = options.outDir
    ? path.resolve(rootDirectoryPath, options.outDir)
    : projectConfig.catalogDirectoryPath;
  const before = known || loadHistory(outputDirectoryPath);
  // Before the history is read, so that what is committed meanwhile still counts as a change
  const gitFingerprint = getGitFingerprint(rootDirectoryPath);
  // Git works on it while the rest is found out
  const history = getGitHistoryIndex(projectConfig, datasource, rootDirectoryPath, {
    known: before,
  });
  const repositoryRootDirectoryPath = getRepositoryRootDirectoryPath(rootDirectoryPath);
  const repositorySourceRootDirectoryPath = getRepositorySourceRootDirectoryPath(rootDirectoryPath);

  const session: CatalogDevSession = {
    outputDirectoryPath,
    devEditors: options.devEditors || detectDevEditors(),
    history,
    links: getRepoLinks(repositoryRootDirectoryPath, options.branch),
    repositoryRootDirectoryPath,
    repositorySourceRootDirectoryPath,
    gitFingerprint,
    setIndexes: Object.create(null),
    definitions: createCatalogDefinitionCache(),
    realPaths: new Map(),
    revisions: new Map(),
  };
  history.then(
    (index) => {
      session.historyIndex = index;
      const { read } = index;
      if (read && (read.head !== before?.head || read.signature !== before.signature))
        void saveHistory(outputDirectoryPath, read);
    },
    // The export that waits for it says so
    () => undefined,
  );
  return session;
}

function getGitFingerprint(root: string) {
  try {
    return runGit(root, ["rev-parse", "HEAD"]).trim() + ":" + getCurrentBranch(root);
  } catch {
    return "unborn";
  }
}

function getGitWatchPaths(root: string) {
  try {
    let reference = "";
    try {
      reference = runGit(root, ["symbolic-ref", "-q", "HEAD"]).trim();
    } catch {
      /* detached */
    }
    return ["HEAD", "packed-refs", "config", reference]
      .filter(Boolean)
      .map((name) => path.resolve(root, runGit(root, ["rev-parse", "--git-path", name]).trim()));
  } catch {
    return [];
  }
}

function catalogTestInputsChanged(config: any, changedPaths: string[], rootDirectoryPath: string) {
  return changedPaths.some((file) => {
    if (!config.sets) {
      return (
        typeof config.testsDirectoryPath === "string" &&
        (isPathWithinDirectory(config.testsDirectoryPath, file) ||
          isPathWithinDirectory(file, config.testsDirectoryPath))
      );
    }
    if (typeof config.setsDirectoryPath !== "string") return true;
    // Custom adapters may map set test sources differently from the default layout.
    if (
      typeof config.testsDirectoryPath !== "string" ||
      path.resolve(config.testsDirectoryPath) !== path.resolve(rootDirectoryPath, "tests")
    )
      return true;
    if (isPathWithinDirectory(file, config.setsDirectoryPath)) return true;
    if (!isPathWithinDirectory(config.setsDirectoryPath, file)) return false;
    const parts = path.relative(config.setsDirectoryPath, file).split(path.sep);
    return parts.length === 1 || parts[1] === "tests";
  });
}

export function createCatalogApi(runtime: CatalogRuntime) {
  return {
    exportCatalog: (
      rootDirectoryPath: string,
      projectConfig: any,
      datasource: any,
      options: CatalogExportOptions = {},
    ) => exportCatalog(runtime, rootDirectoryPath, projectConfig, datasource, options),
    previewCatalog: (
      rootDirectoryPath: string,
      projectConfig: any,
      datasource: any,
      options: CatalogPreviewOptions,
    ) => previewCatalog(runtime, rootDirectoryPath, projectConfig, datasource, options),
    serveCatalog: (
      rootDirectoryPath: string,
      projectConfig: any,
      datasource: any,
      options: CatalogServeOptions = {},
    ) => serveCatalog(runtime, rootDirectoryPath, projectConfig, datasource, options),
  };
}

function shouldCopyAssets(parsed: CatalogPluginParsedOptions) {
  return parsed.assets !== false && parsed.noAssets !== true && parsed["no-assets"] !== true;
}

function getCatalogSerializationOptions(parsed: CatalogPluginParsedOptions) {
  return {
    prettyOutput: parsed.prettyOutput ?? parsed["pretty-output"],
    blockSize: parsed.blockSize ?? parsed["block-size"],
  };
}

function getCatalogOutputDirectoryPath(
  rootDirectoryPath: string,
  projectConfig: any,
  parsed: CatalogPluginParsedOptions,
) {
  return parsed.outDir
    ? path.resolve(rootDirectoryPath, parsed.outDir)
    : projectConfig.catalogDirectoryPath;
}

function getCatalogIgnoredDirectoryPaths(rootDirectoryPath: string, outputDirectoryPath: string) {
  return [
    path.join(rootDirectoryPath, ".git"),
    path.join(rootDirectoryPath, "node_modules"),
    path.join(rootDirectoryPath, ".featurevisor"),
    path.join(rootDirectoryPath, "datafiles"),
    path.join(rootDirectoryPath, "catalog"),
    outputDirectoryPath,
  ];
}

export async function startCatalogDevMode(
  runtime: CatalogRuntime,
  api: ReturnType<typeof createCatalogApi>,
  rootDirectoryPath: string,
  initialProjectConfig: any,
  initialDatasource: any,
  parsed: CatalogPluginParsedOptions,
  /** Whether its pages can change the project */
  editorial = false,
) {
  const name = editorial ? "editor" : "catalog";
  const browserRouter = !(parsed.hashRouter || parsed["hash-router"]);
  let projectConfig = initialProjectConfig;
  let datasource = initialDatasource;
  let outputDirectoryPath = getCatalogOutputDirectoryPath(rootDirectoryPath, projectConfig, parsed);
  const exportOptions = {
    outDir: parsed.outDir,
    browserRouter,
    dev: true,
    testReport: parsed.testReport || parsed["test-report"],
    compactStorage: true,
    ...getCatalogSerializationOptions(parsed),
  };

  // The page comes first. It opens on the last Catalog or an empty one, and what is made
  // from here on takes its place as it is ready.
  await fs.promises.mkdir(outputDirectoryPath, { recursive: true });
  if (shouldCopyAssets(parsed)) await copyCatalogAssets(outputDirectoryPath);
  await setCatalogBasePath(outputDirectoryPath, projectConfig.catalogBasePath);
  const server = await api.serveCatalog(rootDirectoryPath, projectConfig, datasource, {
    outDir: parsed.outDir,
    port: parsed.port || parsed.p,
    browserRouter,
    liveReload: true,
    thread: true,
    waiting: true,
    editorial,
  });
  /** The server would otherwise keep a process alive that has nothing left to do */
  const orClose = async <T>(run: () => T | Promise<T>) => {
    try {
      return await run();
    } catch (error) {
      await server.close();
      throw error;
    }
  };
  let servedOutputDirectoryPath = outputDirectoryPath;
  /** The last good Catalog, which stays up while a newer one is made or when that fails */
  let shown: CatalogManifest | undefined;
  const show = (manifest: CatalogManifest | undefined, blocks?: Map<string, string>) => {
    if (manifest) server.show({ manifest: JSON.stringify(manifest), blocks });
    else server.show();
    server.triggerReload();
  };
  const showWith = (state: Pick<NonNullable<CatalogManifest["dev"]>, "updating" | "error">) => {
    if (shown) show({ ...shown, dev: { editors: [], ...shown.dev, ...state } });
  };
  const showError = (error: unknown) => {
    if (shown) showWith({ error: error instanceof Error ? error.message : String(error) });
    else show(undefined);
  };

  let devSession =
    typeof datasource.listHistoryEntries === "function"
      ? await orClose(() =>
          createCatalogDevSession(rootDirectoryPath, projectConfig, datasource, {
            outDir: parsed.outDir,
            branch: parsed.branch,
          }),
        )
      : undefined;
  let gitWatchPaths = await orClose(() => getGitWatchPaths(rootDirectoryPath));
  const getStateWatchPaths = async () => {
    if (!(parsed.testReport || parsed["test-report"]) || !runtime.getTestInputStatePaths) return [];
    const executions = await runtime.getProjectSetExecutions(projectConfig, datasource);
    return [
      ...new Set(
        executions
          .flatMap((execution) => runtime.getTestInputStatePaths!(execution.projectConfig))
          .map((file) => path.resolve(rootDirectoryPath, file)),
      ),
    ].sort();
  };
  let stateWatchPaths = await orClose(getStateWatchPaths);

  let exportInFlight = false;
  let exportQueued = false;
  let stopped = false;
  let closing: Promise<void> | undefined;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let activeRebuild: Promise<void> | undefined;
  let stopWatchingProject = () => {};
  const pendingChangedPaths = new Set<string>();
  const configPath = path.resolve(rootDirectoryPath, "featurevisor.config.js");
  let watcherSignature: string | undefined;

  const configureWatcher = () => {
    if (stopped) return;
    const ignored = getCatalogIgnoredDirectoryPaths(rootDirectoryPath, outputDirectoryPath);
    const extras = [
      ...gitWatchPaths,
      ...stateWatchPaths,
      ...(parsed.testReport || parsed["test-report"]
        ? [path.resolve(rootDirectoryPath, parsed.testReport || parsed["test-report"])]
        : []),
    ];
    const signature = JSON.stringify([
      getCatalogInputWatchPaths(rootDirectoryPath, projectConfig),
      ignored,
      extras,
    ]);
    // Polling's initial invalidation can reload unchanged config. Keep its snapshot
    // instead of restarting polling and triggering another initial invalidation.
    if (signature === watcherSignature) return;
    stopWatchingProject();
    stopWatchingProject = watchCatalogInputs(
      rootDirectoryPath,
      projectConfig,
      ignored,
      (changedPaths) => {
        if (stopped) return;
        changedPaths.forEach((changedPath) => pendingChangedPaths.add(path.resolve(changedPath)));
        if (debounceTimer) {
          clearTimeout(debounceTimer);
        }
        debounceTimer = setTimeout(() => {
          debounceTimer = null;
          queueRebuild();
        }, CATALOG_WATCH_DEBOUNCE_MS);
      },
      extras,
    );
    watcherSignature = signature;
  };

  const runRebuildAndReload = async () => {
    if (stopped) return;
    if (exportInFlight) {
      exportQueued = true;
      return;
    }

    exportInFlight = true;
    // Most rebuilds are over before anyone could read that there is one
    const slow = setTimeout(() => showWith({ updating: true }), CATALOG_SLOW_REBUILD_MS);
    const changedPaths = Array.from(pendingChangedPaths);
    pendingChangedPaths.clear();
    console.log(`\n[${name}] Rebuilding because project files changed`);

    try {
      const configChanged = changedPaths.includes(configPath);
      const gitChanged =
        changedPaths.some((file) => gitWatchPaths.includes(file)) ||
        (devSession && devSession.gitFingerprint !== getGitFingerprint(rootDirectoryPath));
      const testsChanged = catalogTestInputsChanged(projectConfig, changedPaths, rootDirectoryPath);

      if (configChanged) {
        if (!runtime.reloadCatalogProject) {
          throw new Error(
            "Catalog watch mode cannot reload this project's configuration. Restart the Catalog process.",
          );
        }

        const reloaded = await runtime.reloadCatalogProject(rootDirectoryPath);
        const nextOutputDirectoryPath = getCatalogOutputDirectoryPath(
          rootDirectoryPath,
          reloaded.projectConfig,
          parsed,
        );
        projectConfig = reloaded.projectConfig;
        datasource = reloaded.datasource;
        outputDirectoryPath = nextOutputDirectoryPath;
      }

      let nextDevSession = devSession;
      // Without history it could not be read, and is tried again
      if (configChanged || gitChanged || testsChanged || !devSession?.historyIndex) {
        nextDevSession =
          typeof datasource.listHistoryEntries === "function"
            ? await createCatalogDevSession(
                rootDirectoryPath,
                projectConfig,
                datasource,
                { outDir: parsed.outDir, branch: parsed.branch },
                devSession?.historyIndex?.read,
              )
            : undefined;
        // Parsed definitions stay valid across Git and test input changes, because each is
        // reused only while its source fingerprint matches. A configuration change can swap
        // the parser or directories, so it starts empty.
        if (nextDevSession && devSession && !configChanged) {
          nextDevSession.definitions = devSession.definitions;
          nextDevSession.realPaths = devSession.realPaths;
        }
      }
      const nextStateWatchPaths = await getStateWatchPaths();
      const statePathsChanged =
        JSON.stringify(nextStateWatchPaths) !== JSON.stringify(stateWatchPaths);
      stateWatchPaths = nextStateWatchPaths;
      if (configChanged || gitChanged || statePathsChanged) {
        gitWatchPaths = getGitWatchPaths(rootDirectoryPath);
        configureWatcher();
        // Nobody told of a commit to another branch from before that was watched
        exportQueued ||=
          nextDevSession !== undefined &&
          nextDevSession.gitFingerprint !== getGitFingerprint(rootDirectoryPath);
      }
      if (stopped) return;

      const outputDirectoryChanged =
        path.resolve(outputDirectoryPath) !== path.resolve(servedOutputDirectoryPath);
      const exported = await api.exportCatalog(rootDirectoryPath, projectConfig, datasource, {
        ...exportOptions,
        copyAssets: outputDirectoryChanged ? shouldCopyAssets(parsed) : false,
        preserveAssets: !outputDirectoryChanged,
        devSession: nextDevSession,
        changedPaths: configChanged || gitChanged || testsChanged ? undefined : changedPaths,
      });
      devSession = nextDevSession;
      if (stopped) return;
      server.setOutputDirectoryPath(outputDirectoryPath);
      server.setBasePath(projectConfig.catalogBasePath || "/");
      servedOutputDirectoryPath = outputDirectoryPath;
      clearTimeout(slow);
      shown = exported.manifest;
      show(undefined);
    } catch (error) {
      changedPaths.forEach((file) => pendingChangedPaths.add(file));
      console.error(`[${name}] Export failed during watch mode`);
      console.error(error);
      clearTimeout(slow);
      if (!stopped) showError(error);
    } finally {
      clearTimeout(slow);
      exportInFlight = false;

      if (exportQueued && !stopped) {
        exportQueued = false;
        queueRebuild();
      }
    }
  };

  const queueRebuild = () => {
    if (stopped) return;
    if (exportInFlight) {
      exportQueued = true;
      return;
    }
    activeRebuild = runRebuildAndReload();
  };

  await orClose(configureWatcher);
  const stop = () => {
    if (stopped) return;
    stopped = true;
    process.off("exit", stop);
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    stopWatchingProject();
    pendingChangedPaths.clear();
    exportQueued = false;
  };
  process.on("exit", stop);

  // Edits from here on wait for the first Catalog rather than being missed
  exportInFlight = true;
  try {
    if (devSession) {
      const options = { ...exportOptions, devSession };
      const outline = await outlineCatalog(runtime, projectConfig, datasource, options);
      const previous = await readPreviousManifest(outputDirectoryPath, outline);
      shown = previous || outline;
      if (previous) showWith({ updating: true });
      else {
        show(outline);
        const preview = await api.previewCatalog(
          rootDirectoryPath,
          projectConfig,
          datasource,
          options,
        );
        shown = preview.manifest;
        show(preview.manifest, preview.blocks);
      }
    }
    const exported = await api.exportCatalog(rootDirectoryPath, projectConfig, datasource, {
      ...exportOptions,
      copyAssets: false,
      preserveAssets: true,
      devSession,
    });
    shown = exported.manifest;
    show(undefined);
  } catch (error) {
    // Watching goes on, and the page says what to put right
    console.error(`[${name}] Export failed`);
    console.error(error);
    showError(error);
  } finally {
    exportInFlight = false;
    if (exportQueued && !stopped) {
      exportQueued = false;
      queueRebuild();
    }
  }

  return {
    stop: () => {
      if (closing) return closing;
      stop();
      closing = Promise.all([server.close(), activeRebuild]).then(() => undefined);
      return closing;
    },
  };
}

export function createCatalogPlugin(
  runtime: CatalogRuntime,
  api: ReturnType<typeof createCatalogApi> = createCatalogApi(runtime),
): CatalogPlugin {
  return {
    command: "catalog [subcommand]",
    handler: async ({ rootDirectoryPath, projectConfig, datasource, parsed }) => {
      const allowedSubcommands = ["export", "serve"];
      const browserRouter = !(parsed.hashRouter || parsed["hash-router"]);

      if (!parsed.subcommand) {
        await startCatalogDevMode(
          runtime,
          api,
          rootDirectoryPath,
          projectConfig,
          datasource,
          parsed,
        );
        return;
      }

      if (allowedSubcommands.indexOf(parsed.subcommand) === -1) {
        console.log("Please specify a subcommand: `export` or `serve`");
        return false;
      }

      if (parsed.subcommand === "export") {
        await api.exportCatalog(rootDirectoryPath, projectConfig, datasource, {
          outDir: parsed.outDir,
          copyAssets: shouldCopyAssets(parsed),
          browserRouter,
          testReport: parsed.testReport || parsed["test-report"],
          compactStorage: true,
          branch: parsed.branch,
          ...getCatalogSerializationOptions(parsed),
        });
      }

      if (parsed.subcommand === "serve") {
        await api.serveCatalog(rootDirectoryPath, projectConfig, datasource, {
          outDir: parsed.outDir,
          port: parsed.port || parsed.p,
          browserRouter,
          ...getCatalogSerializationOptions(parsed),
          copyAssets: shouldCopyAssets(parsed),
          testReport: parsed.testReport || parsed["test-report"],
          branch: parsed.branch,
        });
      }
    },
    examples: [
      {
        command: "catalog",
        description: "Generate and serve the static Catalog locally",
      },
      {
        command: "catalog export",
        description: "Generate a static Catalog with project data",
      },
      {
        command: "catalog serve",
        description: "Serve the generated Catalog locally",
      },
    ],
  };
}

/** The Catalog with pages that change the project, which is never exported */
export function createEditorPlugin(
  runtime: CatalogRuntime,
  api: ReturnType<typeof createCatalogApi> = createCatalogApi(runtime),
): CatalogPlugin {
  return {
    command: "editor",
    handler: async ({ rootDirectoryPath, projectConfig, datasource, parsed }) => {
      await startCatalogDevMode(
        runtime,
        api,
        rootDirectoryPath,
        projectConfig,
        datasource,
        parsed,
        true,
      );
    },
    examples: [
      {
        command: "editor",
        description: "Change definitions in the browser, on this machine only",
      },
      {
        command: "editor --port=4000",
        description: "Serve the editor on another port",
      },
    ],
  };
}
