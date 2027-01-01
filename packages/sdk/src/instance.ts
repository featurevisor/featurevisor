import { createContextSetDetails, mergeContext } from "./context.js";
import type {
  Context,
  Feature,
  FeatureKey,
  Segment,
  SegmentKey,
  StickyFeatures,
  EvaluatedFeatures,
  EvaluatedFeature,
  VariableValue,
  VariationValue,
  VariableKey,
  DatafileContent,
  DatafileVariable,
  Traffic,
  ObjectValue,
  Condition,
  Conditions,
  VariableCondition,
  StickyVariables,
  EvaluatedVariables,
} from "@featurevisor/types";

import type {
  AnyEvaluation,
  FeaturevisorModule,
  FeaturevisorModuleApi,
  FeaturevisorModuleUnsubscribe,
  ObserveEvaluationOptions,
  ExtensionAnswer,
  ExtensionEvaluation,
  ExtensionEvaluationRequest,
  ExtensionEvaluationScope,
} from "./modules.js";
import { evaluateWithModules, beforeEvaluation, afterEvaluation, withDefault } from "./evaluate.js";
import type {
  Evaluation,
  EvaluateDependencies,
  ForceResult,
  VariableEvaluateOptions,
} from "./evaluate.js";
import { FeaturevisorChildInstance } from "./child.js";
import {
  findExtension,
  holdExtension,
  type FeaturevisorExtensionName,
  type FeaturevisorExtensions,
  type HeldExtensions,
} from "./extensions.js";
import { applyVariableOperations, copyVariableObject } from "./mutations.js";
import type {
  ContextSetEventDetails,
  DatafileSetEventDetails,
  EventCallback,
  EventDetailsByName,
  EventName,
} from "./events.js";
import {
  allConditionsAreMatched,
  getValueFromContext,
  parseConditionsIfStringified,
  readsAreMatched,
  valueIsMatched,
} from "./conditions.js";
import type {
  FeaturevisorDiagnostic,
  FeaturevisorDiagnosticHandler,
  FeaturevisorLogLevel,
  FeaturevisorModuleDiagnosticOptions,
  FeaturevisorModuleReportedDiagnostic,
} from "./diagnostics.js";
import {
  FEATUREVISOR_DIAGNOSTIC_PREFIX,
  getConsoleMethodForDiagnostic,
  shouldLog,
} from "./diagnostics.js";
import {
  addDatafileDependencyChanges,
  createDatafileDependencyIndex,
  type DatafileDependencyIndex,
} from "./dependencies.js";
import { getValueByType, type VariableGetter } from "./variable.js";
import { getStickyChangeKeys } from "./keys.js";
import { recordSegment, recordVariable, track } from "./reads.js";
import { matchGroup } from "./groups.js";
import { findUnsupportedCondition, unsupportedDiagnostic } from "./supported.js";
import {
  entityKinds,
  invalidConditions,
  normalizeDatafile,
  normalizeEntity,
  type DatafileEntity,
} from "./normalize.js";
import {
  beginEvaluation,
  endEvaluation,
  inheritEvaluation,
  evaluateDependency,
  trackEvaluationState,
  refreshEvaluationState,
  type StickyState,
  DependencyError,
  evaluateSegment,
  type DependencyOf,
} from "./session.js";

const emptyDatafile: DatafileContent = {
  schemaVersion: "2",
  revision: "unknown",
  segments: {},
  features: {},
  variables: {},
};

function hasOwn(value: object, key: string | number): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

/**
 * Traverse compiled variable paths consistently in evaluations and CLI probes.
 * @internal Shared with the CLI, not a supported application API.
 */
export function getRequiredVariableValueAtPath(
  value: unknown,
  path: string | (string | number)[],
): unknown {
  if (!Array.isArray(path)) throw new Error("Variable requirement path must be compiled");
  for (const part of path) {
    if (part === "__proto__" || part === "prototype" || part === "constructor")
      throw new Error("Unsafe variable requirement path");
    value =
      value !== null &&
      typeof value === "object" &&
      (typeof part !== "number" || (Array.isArray(value) && Number.isInteger(part) && part >= 0)) &&
      hasOwn(value, part)
        ? (value as Record<string | number, unknown>)[part]
        : undefined;
  }
  return value;
}

/**
 * Whether a module takes part in evaluations. A frozen module without hooks,
 * as extensions add, can never gain one, so it costs evaluations nothing. Any
 * other module may set a hook after it is added, and takes part as before.
 */
function takesPartInEvaluations(module: FeaturevisorModule): boolean {
  return (
    !Object.isFrozen(module) ||
    !!(module.beforeEvaluation || module.bucketKey || module.bucketValue || module.afterEvaluation)
  );
}

function createLookup<TValue>(): Record<string, TValue> {
  return Object.create(null) as Record<string, TValue>;
}

function mergeLookup<TValue>(
  previous: Record<string, TValue> | undefined,
  next: Record<string, TValue>,
): Record<string, TValue> {
  return Object.assign(createLookup<TValue>(), previous, next);
}

function assertDatafileContent(datafile: unknown): asserts datafile is DatafileContent {
  if (
    typeof datafile !== "object" ||
    datafile === null ||
    typeof (datafile as DatafileContent).schemaVersion !== "string" ||
    typeof (datafile as DatafileContent).revision !== "string" ||
    typeof (datafile as DatafileContent).segments !== "object" ||
    (datafile as DatafileContent).segments === null ||
    typeof (datafile as DatafileContent).features !== "object" ||
    (datafile as DatafileContent).features === null
  ) {
    throw new Error("Invalid datafile");
  }
}

/**
 * The datafile's own keys, and the names that are never sections, since
 * assigning them would reprototype an object. Every other top level key whose
 * value is an object is a section.
 */
const DATAFILE_KEYS: Record<string, boolean> = {
  ["__proto__"]: true,
  constructor: true,
  prototype: true,
  schemaVersion: true,
  revision: true,
  featurevisorVersion: true,
  segments: true,
  features: true,
  variables: true,
};

type Section = Record<string, { hash?: string } | undefined>;

function isSection(value: unknown): value is Section {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Throws an extension evaluation's kept failure, if it has one. */
function throwFailure(failure: { error: unknown } | undefined): void {
  if (failure) throw failure.error;
}

/**
 * A detailed evaluation for its caller, with `key`, which the SDK sets during the
 * evaluation only when a module or an observer sees it.
 */
function withKey(evaluation: Evaluation): Evaluation {
  if (evaluation.key === undefined) evaluation.key = evaluation.featureKey;
  return evaluation;
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/** A section of a datafile, or undefined for one it lacks or one of the SDK's own keys. */
function getSection(datafile: DatafileContent, key: string): Section | undefined {
  if (hasOwn(DATAFILE_KEYS, key) || !hasOwn(datafile, key)) return undefined;
  const value = (datafile as unknown as Record<string, unknown>)[key];
  return isSection(value) ? value : undefined;
}

/** The sections of a datafile, by key: top level objects the SDK does not define. */
function getSections(datafile: DatafileContent): Record<string, Section> {
  const sections = createLookup<Section>();
  for (const key of Object.keys(datafile)) {
    const section = getSection(datafile, key);
    if (section) sections[key] = section;
  }
  return sections;
}

/** Whether a datafile has a top level key besides the SDK's own, such as a section. */
function hasExtraKeys(datafile: DatafileContent): boolean {
  for (const key in datafile) if (!hasOwn(DATAFILE_KEYS, key)) return true;
  return false;
}

function mergeStoredDatafile(
  existing: DatafileContent,
  incoming: DatafileContent,
): DatafileContent {
  const merged: DatafileContent = {
    schemaVersion: incoming.schemaVersion,
    revision: incoming.revision,
    featurevisorVersion: incoming.featurevisorVersion,
    segments: mergeLookup(existing.segments, incoming.segments),
    features: mergeLookup(existing.features, incoming.features),
    variables: mergeLookup(existing.variables, incoming.variables || {}),
  };

  // Sections merge by entry, as segments do. A top level value that is not an
  // object is carried and replaced whole.
  if (!hasExtraKeys(existing) && !hasExtraKeys(incoming)) return merged;
  const target = merged as unknown as Record<string, unknown>;
  for (const source of [existing, incoming]) {
    for (const key of Object.keys(source)) {
      if (hasOwn(DATAFILE_KEYS, key)) continue;
      const value = (source as unknown as Record<string, unknown>)[key];
      const current = target[key];
      target[key] =
        source === incoming && isSection(value) && isSection(current)
          ? mergeLookup(current, value)
          : value;
    }
  }

  return merged;
}

/** Whether a lookup has no entries. An absent one, such as a datafile without `variables`, has none. */
function isEmptyLookup(value: object | undefined): boolean {
  for (const key in value) if (hasOwn(value as object, key)) return false;
  return true;
}

function getChangedEntityKeys(previous: Section, next: Section): string[] {
  if (isEmptyLookup(previous)) return Object.keys(next);
  const keys: string[] = [];
  for (const key of Object.keys(previous)) {
    if (
      !hasOwn(next, key) ||
      !previous[key]?.hash ||
      !next[key]?.hash ||
      previous[key].hash !== next[key].hash
    ) {
      keys.push(key);
    }
  }
  for (const key of Object.keys(next)) {
    if (!hasOwn(previous, key)) keys.push(key);
  }
  return keys;
}

/**
 * The changed entries of every section in either datafile, by hash: added,
 * changed or, on replace, removed. The first datafile reports every entry.
 */
function getChangedSections(
  previousDatafile: DatafileContent,
  newDatafile: DatafileContent,
): Record<string, string[]> {
  if (!hasExtraKeys(previousDatafile) && !hasExtraKeys(newDatafile)) return {};
  const previous = getSections(previousDatafile);
  const next = getSections(newDatafile);
  const sections: Record<string, string[]> = {};
  for (const key of Object.keys(previous).concat(Object.keys(next))) {
    if (hasOwn(sections, key)) continue;
    sections[key] = getChangedEntityKeys(previous[key] || {}, next[key] || {});
  }
  return sections;
}

function hasUnreportedKey(
  previous: Record<string, unknown>,
  next: Record<string, unknown>,
  reported: string[],
) {
  const reportedKeys: Record<string, 1> = Object.create(null);
  for (const key of reported) reportedKeys[key] = 1;

  return (
    Object.keys(previous).some((key) => !reportedKeys[key]) ||
    Object.keys(next).some((key) => !reportedKeys[key])
  );
}

export interface OverrideOptions {
  defaultVariationValue?: VariationValue;
  defaultVariableValue?: VariableValue;
}

export interface SpawnOptions {
  stickyFeatures?: StickyFeatures;
  stickyVariables?: StickyVariables;
}

interface InternalOverrideOptions extends OverrideOptions {
  __featurevisorChildStickyFeatures?: StickyFeatures;
  __featurevisorChildStickyVariables?: StickyVariables;
  __featurevisorReadStickyState?: () => StickyState;
  /** Set by a bulk getter on the reads it makes, which observers see as `bulk`. */
  __featurevisorBulk?: true;
}

const BULK: InternalOverrideOptions = { __featurevisorBulk: true };

/**
 * The options a bulk getter reads with: the caller's, marked as its own reads, which
 * observers see as `bulk`, whether or not a module observes yet, since one may be added
 * during the read. Without options of the caller's own, one shared object, never written.
 * Object.assign rather than a spread, which a bundler targeting older browsers can turn
 * into Object.defineProperties, measured at about 0.5 µs a call.
 */
function bulkOptions(options: OverrideOptions): InternalOverrideOptions {
  for (const key in options) if (hasOwn(options, key)) return Object.assign({}, options, BULK);
  return BULK;
}

export interface FeaturevisorOptions {
  datafile?: DatafileContent | string;
  context?: Context;
  logLevel?: FeaturevisorLogLevel;
  onDiagnostic?: FeaturevisorDiagnosticHandler;
  stickyFeatures?: StickyFeatures;
  stickyVariables?: StickyVariables;
  modules?: FeaturevisorModule[];
}

interface FeaturevisorModuleDiagnosticSubscription {
  module: FeaturevisorModule;
  handler: FeaturevisorDiagnosticHandler;
  logLevel: FeaturevisorLogLevel;
}

type Listeners = {
  [TEventName in EventName]?: EventCallback<TEventName>[];
};

type InstanceEvaluationDataProvider = EvaluateDependencies["datafile"];

/**
 * Whether conditions read attributes alone, so they are answered without the dependency
 * session. A comparison of an attribute reads attributes alone unless its other side reads a
 * variable or a feature. A leaf of another kind, such as an extension's `input`, is answered in
 * matchConditions, and a group whose value is not a list matches nothing, as matchGroup
 * answers it.
 */
function readsAttributesAlone(conditions: Conditions): boolean {
  if (typeof conditions !== "object" || conditions === null) return false;
  if ("attribute" in conditions)
    return (
      conditions.valueFrom === undefined ||
      typeof (conditions.valueFrom as { attribute?: unknown }).attribute === "string"
    );
  const children = Array.isArray(conditions)
    ? conditions
    : "and" in conditions
      ? conditions.and
      : "or" in conditions
        ? conditions.or
        : "not" in conditions
          ? conditions.not
          : undefined;
  return (
    Array.isArray(children) &&
    children.every(readsAttributesAlone) &&
    !("feature" in conditions || "variable" in conditions)
  );
}

const ALONE = "__featurevisorAttributesAlone";

/**
 * Whether conditions the SDK owns read attributes alone, worked out the first time they are
 * matched and kept on them. The SDK owns every tree of a normalized definition, parsed from
 * text or copied when given as objects, so keeping a property on one changes nothing an
 * application gave it, and the property is one no enumeration, spread or JSON sees. Without a
 * WeakMap this is how the SDK remembers a fact about conditions it reads again and again.
 */
function ownAttributesAlone(conditions: Conditions): boolean {
  if (typeof conditions !== "object" || conditions === null) return false;
  const known = (conditions as unknown as Record<string, boolean | undefined>)[ALONE];
  if (known !== undefined) return known;
  const alone = readsAttributesAlone(conditions);
  if (Object.isExtensible(conditions)) Object.defineProperty(conditions, ALONE, { value: alone });
  return alone;
}

/** An extension's conditions, parsed once when given as text, and what their shape says. */
interface ExtensionCheck {
  conditions: Conditions;
  /** The construct found without readers, or undefined when every set of readers knows all. */
  found: string | undefined;
  /** Whether they read attributes alone, so they are answered without the session. */
  alone: boolean;
  /** For conditions with a leaf only a reader knows, what each set of reader names found. */
  byNames?: Record<string, string>;
}

function checkExtensionConditions(conditions: Conditions): ExtensionCheck {
  return {
    conditions,
    found: findUnsupportedCondition(conditions),
    alone: readsAttributesAlone(conditions),
  };
}

/** What a child lends the SDK, for an extension's evaluations to be the child's. */
interface ChildAccess {
  evaluationGeneration: number;
  getChildContext(context?: Context): Context;
  getChildOptions(): InternalOverrideOptions;
}

export class Featurevisor {
  // from options
  private context: Context = {};
  private logLevel: FeaturevisorLogLevel = "info";
  private onDiagnostic?: FeaturevisorDiagnosticHandler;
  private stickyFeatures?: StickyFeatures;
  private stickyVariables?: StickyVariables;

  // internally created
  private datafile: DatafileContent = emptyDatafile;
  private normalized: Array<Record<string, DatafileEntity>> = [];
  private dependencyIndex?: DatafileDependencyIndex;
  private evaluationGeneration = 0;
  private regexCache: Record<string, RegExp> = {};
  /**
   * An extension's conditions as Core writes them, JSON text, parsed and checked once per text
   * for the current datafile, at most 1,000 texts before starting over.
   */
  private extensionTexts: Record<string, ExtensionCheck> = createLookup();
  private extensionTextCount = 0;
  /**
   * An extension's conditions given as objects, the 32 used last, newest last, with what their
   * shape says. Values are always read as they are now. Without a WeakMap the SDK cannot key
   * on any object, so it compares the few an extension uses again and again.
   */
  private extensionObjects: object[] = [];
  private extensionObjectChecks: ExtensionCheck[] = [];
  /**
   * Constructs reported for an extension's conditions, once per entry, set of readers and
   * construct, at most 1,000 before starting over.
   */
  private extensionReports: Record<string, 1> = createLookup();
  private extensionReportCount = 0;
  /** Every added module, in the order added. */
  private registeredModules: FeaturevisorModule[] = [];
  /** The added modules with evaluation hooks, which evaluations iterate. */
  private modules: FeaturevisorModule[] = [];
  /**
   * The modules that may observe: those with `observeEvaluation`, and any not
   * frozen, which may set it later. Empty when none can, so a getter checks its
   * length once.
   */
  private observers: FeaturevisorModule[] = [];
  /** Modules whose observer threw, reported once per revision. */
  private failedObservers: FeaturevisorModule[] = [];
  private moduleDiagnosticSubscriptions: FeaturevisorModuleDiagnosticSubscription[] = [];
  private listeners: Listeners = {};
  /** The extension each name finds, as `getExtension` gives it. */
  private extensions?: HeldExtensions;
  private closed = false;

  constructor(options: FeaturevisorOptions) {
    // from options
    this.context = options.context || {};
    this.logLevel = options.logLevel || "info";
    this.onDiagnostic = options.onDiagnostic;
    this.stickyFeatures = options.stickyFeatures;
    this.stickyVariables = options.stickyVariables;

    (options.modules || []).forEach((module) => {
      this.addModule(module);
    });

    if (options.datafile) {
      this.setDatafile(options.datafile, true);
    }

    this.reportDiagnostic({
      level: "info",
      code: "sdk_initialized",
      message: "SDK initialized",
      details: {},
    });
  }

  setLogLevel(level: FeaturevisorLogLevel) {
    this.logLevel = level;
  }

  setDatafile(datafile: DatafileContent | string, replace = false): boolean {
    if (this.closed) {
      return false;
    }

    try {
      const incoming = typeof datafile === "string" ? JSON.parse(datafile) : datafile;
      assertDatafileContent(incoming);
      const diagnostics: FeaturevisorDiagnostic[] = [];
      const resolvedDatafile =
        incoming.schemaVersion === "2"
          ? normalizeDatafile(incoming, (diagnostic) => diagnostics.push(diagnostic))
          : incoming;

      const storedDatafile = replace
        ? resolvedDatafile
        : mergeStoredDatafile(this.datafile, resolvedDatafile);
      // Only a datafile_set listener or an info diagnostic receiver reads the
      // details, so only then are they and the dependency closure worked out.
      // The index is dropped unless they keep it, and the next update that is
      // read builds it again from the datafile it has.
      const index = this.dependencyIndex;
      this.dependencyIndex = undefined;
      let details: DatafileSetEventDetails | undefined;
      if (this.receivesEvent("datafile_set", "info")) {
        details = this.getDatafileSetDetails(resolvedDatafile, storedDatafile, replace, index);
      }

      if (replace) {
        this.normalized = [];
      } else {
        for (let kind = 0; kind < 3; kind++) {
          for (const key of Object.keys(incoming[entityKinds[kind]] || {})) {
            if (this.normalized[kind]) delete this.normalized[kind][key];
          }
        }
      }
      this.datafile = storedDatafile;
      this.evaluationGeneration++;
      this.regexCache = {};
      // An observer that threw is reported again for the next revision.
      if (this.failedObservers.length) this.failedObservers = [];
      // Extension memories start over with the datafile, built anew only once used.
      if (this.extensionTextCount) {
        this.extensionTexts = createLookup();
        this.extensionTextCount = 0;
      }
      this.extensionObjects.length = 0;
      this.extensionObjectChecks.length = 0;
      if (this.extensionReportCount) {
        this.extensionReports = createLookup();
        this.extensionReportCount = 0;
      }

      // Report after storage so callbacks can read the newly accepted datafile.
      for (const diagnostic of diagnostics) this.reportDiagnostic(diagnostic);

      if (details) {
        this.reportDiagnostic({
          level: "info",
          code: "datafile_set",
          message: "Datafile set",
          details: details as unknown as Record<string, unknown>,
        });
        this.trigger("datafile_set", details);
      }
      return true;
    } catch (e) {
      this.reportDiagnostic({
        level: "error",
        code: "invalid_datafile",
        message: "Could not parse datafile",
        originalError: e,
        details: {},
      });
      return false;
    }
  }

  /**
   * The details of a datafile_set event: what changed between the current and
   * the stored datafile, following dependencies through the index the
   * instance kept, if any. A merge keeps one for the next update.
   */
  private getDatafileSetDetails(
    resolvedDatafile: DatafileContent,
    storedDatafile: DatafileContent,
    replace: boolean,
    index: DatafileDependencyIndex | undefined,
  ): DatafileSetEventDetails {
    const previous = this.datafile;
    // A replace considers the segments of both datafiles, each once.
    const previousSegments = previous.segments;
    const segmentKeys = !replace
      ? Object.keys(resolvedDatafile.segments)
      : isEmptyLookup(previousSegments)
        ? Object.keys(storedDatafile.segments)
        : Object.keys(previousSegments).concat(
            Object.keys(storedDatafile.segments).filter(
              (segmentKey) => !hasOwn(previousSegments, segmentKey),
            ),
          );
    // The first datafile reports every entity, so it needs no comparisons or
    // dependency index. The index is built on demand by the next update.
    const previousIsEmpty =
      isEmptyLookup(previous.features) &&
      isEmptyLookup(previous.variables) &&
      isEmptyLookup(previousSegments);
    const changedSegments = previousIsEmpty
      ? segmentKeys
      : segmentKeys.filter((segmentKey) => {
          const previousSegment = hasOwn(previousSegments, segmentKey)
            ? previousSegments[segmentKey]
            : undefined;
          const nextSegment = hasOwn(storedDatafile.segments, segmentKey)
            ? storedDatafile.segments[segmentKey]
            : undefined;
          return JSON.stringify(previousSegment) !== JSON.stringify(nextSegment);
        });
    const details: DatafileSetEventDetails = {
      revision: storedDatafile.revision,
      previousRevision: previous.revision,
      revisionChanged: previous.revision !== storedDatafile.revision,
      features: getChangedEntityKeys(previous.features, storedDatafile.features),
      variables: getChangedEntityKeys(previous.variables || {}, storedDatafile.variables || {}),
      segments: changedSegments,
      sections: getChangedSections(previous, storedDatafile),
      replaced: replace,
    };

    const changed =
      details.features.length > 0 || details.variables.length > 0 || changedSegments.length > 0;
    // The first datafile reports everything, with no index to keep. A failure
    // in the dependency work never rejects the datafile: the details then go
    // without the entities it would have added, and the next update builds
    // the index again. It reports no diagnostic, which the size budget lacks
    // the bytes for.
    try {
      if (previousIsEmpty) return details;
      const add = (from: DatafileDependencyIndex) =>
        addDatafileDependencyChanges(details.features, details.variables, changedSegments, from);
      if (!replace) {
        const hasFeatureDefinitions = !isEmptyLookup(resolvedDatafile.features);
        const hasVariableDefinitions = !isEmptyLookup(resolvedDatafile.variables);
        const hasUnreportedDefinitions =
          (hasFeatureDefinitions &&
            hasUnreportedKey({}, resolvedDatafile.features, details.features)) ||
          (hasVariableDefinitions &&
            hasUnreportedKey({}, resolvedDatafile.variables || {}, details.variables));

        if (changed) {
          if (hasUnreportedDefinitions) add(index || createDatafileDependencyIndex(previous));
          // Segment updates can change edges even without incoming getter definitions.
          this.dependencyIndex = createDatafileDependencyIndex(storedDatafile);
          add(this.dependencyIndex);
        } else if (!hasFeatureDefinitions && !hasVariableDefinitions) {
          // Nothing the index holds changed, so it stays.
          this.dependencyIndex = index;
        }
      } else if (changed) {
        if (
          hasUnreportedKey(previous.features, storedDatafile.features, details.features) ||
          hasUnreportedKey(
            previous.variables || {},
            storedDatafile.variables || {},
            details.variables,
          )
        ) {
          add(index || createDatafileDependencyIndex(previous));
          add(createDatafileDependencyIndex(storedDatafile));
        }
      }
    } catch {
      this.dependencyIndex = undefined;
    }

    return details;
  }

  setStickyFeatures(stickyFeatures: StickyFeatures, replace = false) {
    if (this.closed) {
      return;
    }

    const previousStickyFeatures = this.stickyFeatures || {};
    this.stickyFeatures = mergeLookup(replace ? undefined : this.stickyFeatures, stickyFeatures);
    this.evaluationGeneration++;

    const details = {
      features: getStickyChangeKeys(previousStickyFeatures, this.stickyFeatures),
      replaced: replace,
    };

    this.reportDiagnostic({
      level: "info",
      code: "sticky_features_set",
      message: "Sticky features set",
      details,
    });
    this.trigger("sticky_features_set", details);
  }

  setStickyVariables(stickyVariables: StickyVariables, replace = false) {
    if (this.closed) return;

    const previousStickyVariables = this.stickyVariables || {};
    this.stickyVariables = mergeLookup(replace ? undefined : this.stickyVariables, stickyVariables);
    this.evaluationGeneration++;
    const details = {
      variables: getStickyChangeKeys(previousStickyVariables, this.stickyVariables),
      replaced: replace,
    };

    this.reportDiagnostic({
      level: "info",
      code: "sticky_variables_set",
      message: "Sticky variables set",
      details,
    });
    this.trigger("sticky_variables_set", details);
  }

  getRevision(): string {
    return this.datafile.revision;
  }

  getSchemaVersion(): string {
    return this.datafile.schemaVersion;
  }

  getSegment(segmentKey: SegmentKey): Segment | undefined {
    return this.readEntity(1, segmentKey) as Segment | undefined;
  }

  getFeature(featureKey: string): Feature | undefined {
    return this.readEntity(0, featureKey) as Feature | undefined;
  }

  private readEntity(kind: number, key: string): DatafileEntity | undefined {
    const cache = this.normalized[kind] || (this.normalized[kind] = createLookup());
    const cached = cache[key];
    if (cached) return cached;
    const definitions = this.datafile[entityKinds[kind]];
    if (!definitions || !hasOwn(definitions, key)) return undefined;
    const result = normalizeEntity(
      kind,
      key,
      definitions[key],
      false,
      this.datafile.featurevisorVersion,
    );
    // Cache before callbacks so diagnostic handlers can safely reenter getters.
    cache[key] = result.value;
    for (const diagnostic of result.errors || []) this.reportDiagnostic(diagnostic);
    return result.value;
  }

  getFeatureKeys(): string[] {
    return Object.keys(this.datafile.features);
  }

  /** Returns global variable keys when called without a feature key. */
  getVariableKeys(): VariableKey[];
  /** Returns the variable keys owned by a feature. */
  getVariableKeys(featureKey: FeatureKey): VariableKey[];
  getVariableKeys(featureKey?: FeatureKey): string[] {
    if (typeof featureKey === "undefined") {
      return Object.keys(this.datafile.variables || {});
    }

    const feature = this.getFeature(featureKey);

    if (!feature) {
      return [];
    }

    return Object.keys(feature.variablesSchema || {});
  }

  hasVariations(featureKey: FeatureKey): boolean {
    const feature = this.getFeature(featureKey);

    if (!feature) {
      return false;
    }

    return Array.isArray(feature.variations) && feature.variations.length > 0;
  }

  private getRegex(regexString: string, regexFlags?: string): RegExp {
    const flags = regexFlags || "";
    const cacheKey = `${regexString}-${flags}`;

    if (this.regexCache[cacheKey]) {
      return this.regexCache[cacheKey];
    }

    const regex = new RegExp(regexString, flags);
    this.regexCache[cacheKey] = regex;

    return regex;
  }

  private allConditionsAreMatched(conditions: Condition[] | Condition, context: Context): boolean {
    return allConditionsAreMatched(
      conditions,
      context,
      (regexString, regexFlags) => this.getRegex(regexString, regexFlags),
      this.reportDiagnostic,
    );
  }

  private conditionsAreMatched(
    conditions: Conditions,
    dependencies: EvaluateDependencies,
    normalized?: boolean,
  ): boolean {
    try {
      return this.matchConditions(conditions, dependencies, undefined, normalized);
    } catch (error) {
      if (error === invalidConditions) return false;
      throw error;
    }
  }

  private matchConditions(
    conditions: Conditions,
    dependencies: EvaluateDependencies,
    alone?: boolean,
    owned?: boolean,
  ): boolean {
    if (conditions === invalidConditions) throw invalidConditions;
    if (conditions === "*") return true;
    if (!conditions) return false;
    if (typeof conditions === "string") {
      recordSegment(conditions);
      const segment = this.getSegment(conditions);
      if (segment?.conditions === invalidConditions) throw invalidConditions;
      if (segment && ownAttributesAlone(segment.conditions))
        return this.allConditionsAreMatched(segment.conditions, dependencies.context);
      return (
        !!segment &&
        evaluateSegment(dependencies, conditions, () =>
          this.matchConditions(segment.conditions, dependencies, undefined, true),
        )
      );
    }
    // Attribute expressions never allocate or enter the dependency session.
    if (
      alone === undefined
        ? owned
          ? ownAttributesAlone(conditions)
          : readsAttributesAlone(conditions)
        : alone
    )
      return this.allConditionsAreMatched(conditions, dependencies.context);
    const leaf = conditions as unknown as Record<string, never>;
    // An attribute, a variable or a feature's variable compared with what its `valueFrom`
    // reads, with the safe rule for a missing side. Nothing on the right is read when the
    // left side is missing, since nothing can match.
    if (leaf.valueFrom !== undefined && ("attribute" in leaf || "variable" in leaf)) {
      const value = this.read(leaf, dependencies);
      return readsAreMatched(
        value,
        value === undefined ? undefined : this.read(leaf.valueFrom, dependencies),
        leaf as never,
        this.reportDiagnostic,
      );
    }
    if ("variable" in conditions) {
      const value = this.read(leaf, dependencies);
      // A variable with no value has always compared as null with a literal, read whole.
      return valueIsMatched(
        value === undefined && !(conditions.path && conditions.path.length) ? null : value,
        conditions,
        (pattern, flags) => this.getRegex(pattern, flags),
      );
    }
    if ("feature" in conditions) {
      const enabled =
        this.evaluateRequiredFeature("flag", conditions.feature, dependencies).enabled === true;
      if (enabled !== (conditions.enabled ?? true)) return false;
      return (
        conditions.variation === undefined ||
        this.evaluateRequiredFeature("variation", conditions.feature, dependencies)
          .variationValue === conditions.variation
      );
    }
    // A leaf only an extension knows, such as `input`, is read through the extension's reader.
    const readers = dependencies.readers;
    // The unknown check leaves one reader's key per leaf, so walking the readers finds it.
    let kind: string | undefined;
    if (readers)
      for (const name in readers)
        if (hasOwn(leaf, name)) {
          kind = name;
          break;
        }
    if (kind) return this.matchReaders(leaf, kind, readers!, dependencies);
    return matchGroup(
      conditions as Condition[] | { and?: Condition[]; or?: Condition[]; not?: Condition[] },
      (condition: Condition) => this.matchConditions(condition, dependencies, undefined, owned),
    );
  }

  /** A leaf an extension's reader answers, compared with a value or what its `valueFrom` reads. */
  private matchReaders(
    leaf: Record<string, never>,
    kind: string,
    readers: NonNullable<EvaluateDependencies["readers"]>,
    dependencies: EvaluateDependencies,
  ): boolean {
    // `value` is always a value. `valueFrom` reads the other side, such as another input.
    const from = leaf.valueFrom as Record<string, never> | undefined;
    const getRegex = (pattern: string, flags: string) => this.getRegex(pattern, flags);
    const value = readers[kind](leaf[kind]);
    if (from === undefined) return valueIsMatched(value, leaf as never, getRegex);
    let other: string | undefined;
    for (const name in readers)
      if (hasOwn(from, name)) {
        other = name;
        break;
      }
    // An attribute, a variable or a feature's variable is read as any comparison reads them,
    // with the safe rule for a missing side.
    if (!other)
      return readsAreMatched(
        value,
        value === undefined ? undefined : this.read(from, dependencies),
        leaf as never,
        this.reportDiagnostic,
      );
    // Two of an extension's reads keep the answers they have had since 4.14. A pattern read from
    // a value is one nobody reviewed, so it never runs.
    if (/atches$/.test(leaf.operator)) return false;
    return valueIsMatched(
      value,
      { operator: leaf.operator, value: readers[other](from[other]) as never },
      getRegex,
    );
  }

  /**
   * What one side of a comparison reads: an attribute from the context, a key an extension's
   * reader answers, or a global or feature's variable through the dependency session, with its
   * path. A variable with no value reads as missing.
   */
  private read(source: Record<string, never>, dependencies: EvaluateDependencies): unknown {
    if (typeof source.attribute === "string")
      return getValueFromContext(dependencies.context, source.attribute);
    const readers = dependencies.readers;
    if (readers)
      for (const name in readers) if (hasOwn(source, name)) return readers[name](source[name]);
    if (typeof source.variable !== "string") return undefined;
    try {
      const value = this.evaluateRequiredVariable(source as never, dependencies);
      return source.path === undefined ? value : getRequiredVariableValueAtPath(value, source.path);
    } catch (error) {
      throw error instanceof DependencyError ? error : new DependencyError(String(error));
    }
  }

  private getMatchedTraffic(
    traffic: Traffic[],
    dependencies: EvaluateDependencies,
  ): Traffic | undefined {
    return traffic.find(
      (t) =>
        t.conditions !== undefined && this.conditionsAreMatched(t.conditions, dependencies, true),
    );
  }

  private getMatchedForce(
    featureKey: FeatureKey | Feature,
    dependencies: EvaluateDependencies,
  ): ForceResult {
    const result: ForceResult = {
      force: undefined,
      forceIndex: undefined,
    };

    const feature = typeof featureKey === "string" ? this.getFeature(featureKey) : featureKey;

    if (!feature || !feature.force) {
      return result;
    }

    for (let i = 0; i < feature.force.length; i++) {
      const currentForce = feature.force[i];

      if (
        currentForce.conditions &&
        this.conditionsAreMatched(currentForce.conditions, dependencies, true)
      ) {
        result.force = currentForce;
        result.forceIndex = i;
        break;
      }
    }

    return result;
  }

  private async closeModule(module: FeaturevisorModule): Promise<void> {
    try {
      await module.close?.();
    } catch (error) {
      this.reportDiagnostic({
        level: "error",
        code: "module_close_error",
        message: "Module close failed",
        moduleName: module.name,
        originalError: error,
        details: {},
      });
    }
  }

  /** Names of modules whose setup is running, held until it returns. */
  private namesInSetup: string[] = [];

  private releaseName(name: string | undefined): void {
    if (!name) return;
    const index = this.namesInSetup.indexOf(name);
    if (index !== -1) this.namesInSetup.splice(index, 1);
  }

  addModule(module: FeaturevisorModule): FeaturevisorModuleUnsubscribe | undefined {
    if (this.closed) {
      return;
    }

    if (
      module.name &&
      (this.namesInSetup.indexOf(module.name) !== -1 ||
        this.registeredModules.some((existingModule) => existingModule.name === module.name))
    ) {
      this.reportDiagnostic({
        level: "error",
        code: "duplicate_module",
        message: "Duplicate module name",
        moduleName: module.name,
        details: {},
      });

      return;
    }

    // The name is held while setup runs, so a module its setup adds, or a diagnostic
    // handler meanwhile, cannot take it.
    if (module.name) this.namesInSetup.push(module.name);
    try {
      module.setup?.(this.getModuleApi(module));
    } catch (error) {
      this.releaseName(module.name);
      this.clearModuleDiagnosticSubscriptions(module);
      this.reportDiagnostic({
        level: "error",
        code: "module_setup_error",
        message: "Module setup failed",
        moduleName: module.name,
        originalError: error,
        details: {},
      });
      void this.closeModule(module);

      return;
    }
    this.releaseName(module.name);
    this.setRegisteredModules(this.registeredModules.concat(module));
    this.evaluationGeneration++;

    return async () => {
      const moduleExists = this.registeredModules.indexOf(module) !== -1;
      this.setRegisteredModules(
        this.registeredModules.filter((existingModule) => existingModule !== module),
      );
      this.evaluationGeneration++;
      this.clearModuleDiagnosticSubscriptions(module);

      if (moduleExists) {
        await this.closeModule(module);
      }
    };
  }

  /**
   * Whether an evaluation starting now may be observed: an observer exists, or a module or a
   * diagnostic handler, which run while it does, could add one. Only observers read a bulk
   * read's source, so bulk getters mark their reads only then.
   */
  private mayObserve(): boolean {
    return !!(
      this.observers.length ||
      this.modules.length ||
      this.moduleDiagnosticSubscriptions.length ||
      this.onDiagnostic
    );
  }

  private setRegisteredModules(modules: FeaturevisorModule[]): void {
    this.registeredModules = modules;
    this.modules = modules.filter(takesPartInEvaluations);
    this.observers = modules.filter(
      (module) => !Object.isFrozen(module) || !!module.observeEvaluation,
    );
  }

  /**
   * Hands an evaluation the caller gets to every observing module, with how it was
   * reached. An observer that throws changes nothing, and is reported once per revision.
   * A dependency that failed is not handed on: it is seen through the error of the
   * evaluation that asked for it.
   */
  private observe(
    evaluation: Evaluation | ExtensionEvaluation,
    context: Context,
    reached: { dependencyOf?: unknown; bulk?: true },
  ): void {
    if (reached.dependencyOf && evaluation.error instanceof DependencyError) return;
    const observed: ObserveEvaluationOptions = {
      source: reached.dependencyOf ? "dependency" : reached.bulk ? "bulk" : "application",
      context,
    };
    for (const module of this.observers) {
      if (!module.observeEvaluation) continue;
      try {
        module.observeEvaluation(evaluation as AnyEvaluation, observed);
      } catch (error) {
        if (this.failedObservers.indexOf(module) !== -1) continue;
        this.failedObservers.push(module);
        this.reportDiagnostic({
          level: "error",
          code: "module_observer_error",
          message: "observeEvaluation failed",
          moduleName: module.name,
          originalError: error,
          details: { type: evaluation.type, key: evaluation.key },
        });
      }
    }
  }

  async removeModule(name: string): Promise<void> {
    if (this.closed) {
      return;
    }

    const removedModules = this.registeredModules.filter((module) => module.name === name);

    this.setRegisteredModules(this.registeredModules.filter((module) => module.name !== name));
    this.evaluationGeneration++;
    for (const module of removedModules) {
      this.clearModuleDiagnosticSubscriptions(module);
      await this.closeModule(module);
    }
  }

  on<TEventName extends EventName>(
    eventName: TEventName,
    callback: EventCallback<TEventName>,
  ): () => void {
    if (this.closed) {
      return () => {};
    }

    if (!this.listeners[eventName]) {
      this.listeners[eventName] = [];
    }

    const listeners = this.listeners[eventName] as EventCallback<TEventName>[];
    listeners.push(callback);

    let isActive = true;

    return function unsubscribe() {
      if (!isActive) {
        return;
      }

      isActive = false;

      const index = listeners.indexOf(callback);
      if (index !== -1) {
        listeners.splice(index, 1);
      }
    };
  }

  private trigger<TEventName extends EventName>(
    eventName: TEventName,
    details: EventDetailsByName[TEventName],
  ) {
    const listeners = this.listeners[eventName];

    if (!listeners) {
      return;
    }

    listeners.slice().forEach(function (listener) {
      try {
        listener(details as never);
      } catch (err) {
        console.error(err);
      }
    });
  }

  async close() {
    if (this.closed) {
      return;
    }

    this.closed = true;
    this.evaluationGeneration++;
    const modules = this.registeredModules.slice();
    this.setRegisteredModules([]);

    for (const module of modules) {
      this.clearModuleDiagnosticSubscriptions(module);
      await this.closeModule(module);
    }

    this.moduleDiagnosticSubscriptions = [];
    this.listeners = {};
    this.dependencyIndex = undefined;
  }

  /**
   * Whether an event's details reach anyone: a listener, or a receiver of the
   * diagnostic the SDK reports with them, at its level.
   */
  private receivesEvent(event: EventName, level: FeaturevisorLogLevel): boolean {
    const listeners = this.listeners[event];
    return (listeners !== undefined && listeners.length > 0) || this.receivesDiagnostic(level);
  }

  /**
   * Whether a diagnostic at this level reaches anyone: a module's handler other
   * than the reporting module's own, `onDiagnostic` or the console. An error
   * always does, since it also reaches error listeners. These are the checks
   * `reportDiagnostic` makes, so callers can skip building details nobody reads.
   */
  private receivesDiagnostic(
    level: FeaturevisorLogLevel,
    sourceModule?: FeaturevisorModule,
  ): boolean {
    if (level === "error" || shouldLog(this.logLevel, level)) return true;

    const subscriptions = this.moduleDiagnosticSubscriptions;
    for (let index = 0; index < subscriptions.length; index++) {
      const subscription = subscriptions[index];
      if (subscription.module !== sourceModule && shouldLog(subscription.logLevel, level)) {
        return true;
      }
    }

    return false;
  }

  private reportDiagnostic = (
    diagnostic: FeaturevisorDiagnostic,
    sourceModule?: FeaturevisorModule,
  ): void => {
    // Every evaluation reports a debug diagnostic, which usually reaches nobody.
    // Nothing below runs a handler before the instance's level is checked, so
    // returning here changes nothing anyone can see.
    if (!this.receivesDiagnostic(diagnostic.level, sourceModule)) return;

    const normalizedDiagnostic: FeaturevisorDiagnostic = {
      ...diagnostic,
      details: diagnostic.details || {},
    };
    if (normalizedDiagnostic.module === undefined) {
      delete normalizedDiagnostic.module;
    }
    if (normalizedDiagnostic.moduleName === undefined) {
      delete normalizedDiagnostic.moduleName;
    }
    if (normalizedDiagnostic.originalError === undefined) {
      delete normalizedDiagnostic.originalError;
    }

    this.moduleDiagnosticSubscriptions.slice().forEach((subscription) => {
      if (subscription.module === sourceModule) {
        return;
      }

      if (!shouldLog(subscription.logLevel, normalizedDiagnostic.level)) {
        return;
      }

      try {
        subscription.handler(normalizedDiagnostic);
      } catch (error) {
        console.error(FEATUREVISOR_DIAGNOSTIC_PREFIX, "Diagnostic handler failed", error);
      }
    });

    if (shouldLog(this.logLevel, normalizedDiagnostic.level)) {
      if (this.onDiagnostic) {
        try {
          this.onDiagnostic(normalizedDiagnostic);
        } catch (error) {
          console.error(FEATUREVISOR_DIAGNOSTIC_PREFIX, "Diagnostic handler failed", error);
        }
      } else {
        const method = getConsoleMethodForDiagnostic(normalizedDiagnostic.level);
        console[method](
          FEATUREVISOR_DIAGNOSTIC_PREFIX,
          normalizedDiagnostic.message,
          normalizedDiagnostic,
        );
      }
    }

    if (normalizedDiagnostic.level === "error") {
      this.trigger("error", { diagnostic: normalizedDiagnostic });
    }
  };

  private getModuleApi = (module: FeaturevisorModule): FeaturevisorModuleApi => {
    const onDiagnostic = (
      handler: FeaturevisorDiagnosticHandler,
      options: FeaturevisorModuleDiagnosticOptions = {},
    ) => {
      const subscription: FeaturevisorModuleDiagnosticSubscription = {
        module,
        handler,
        logLevel: options.logLevel || "info",
      };

      this.moduleDiagnosticSubscriptions.push(subscription);

      return () => {
        this.moduleDiagnosticSubscriptions = this.moduleDiagnosticSubscriptions.filter(
          (currentSubscription) => currentSubscription !== subscription,
        );
      };
    };

    const reportDiagnostic = (diagnostic: FeaturevisorModuleReportedDiagnostic) => {
      const moduleDiagnostic: FeaturevisorDiagnostic = {
        ...diagnostic,
        details: diagnostic.details || {},
      };

      if (module.name) {
        moduleDiagnostic.module = module.name;
      }

      this.reportDiagnostic(moduleDiagnostic, module);
    };

    return {
      getRevision: () => this.getRevision(),
      getGeneration: (child) =>
        this.evaluationGeneration +
        (child ? (child as unknown as ChildAccess).evaluationGeneration : 0),
      onDiagnostic,
      reportDiagnostic,
      track,
      getEntry: (section: string, key: string) => {
        const entries = getSection(this.datafile, section);
        return entries && hasOwn(entries, key) ? entries[key] : undefined;
      },
      getEntryKeys: (section: string) => {
        const entries = getSection(this.datafile, section);
        return entries ? Object.keys(entries) : [];
      },
      evaluate: (request, callback) =>
        this.evaluateExtension(request, callback as never, true) as never,
      read: (request, callback) => this.evaluateExtension(request, callback, false) as never,
      findUnsupportedCondition: (conditions, options = {}) => {
        // Text that is no JSON, such as a segment key, is a construct every SDK knows.
        const parsed =
          typeof conditions === "string"
            ? parseConditionsIfStringified(conditions, () => undefined)
            : conditions;
        return parsed && typeof parsed === "object"
          ? findUnsupportedCondition(parsed, options.readers)
          : undefined;
      },
      matchConditions: (conditions, context, options = {}) => {
        const type = options.type || module.name || "extension";
        // A session opens when a leaf first reads a dependency, and ends with this call.
        const dependencies = this.getExtensionDependencies(context, options.child, {
          type,
          key: options.key,
          readers: options.readers,
        });
        try {
          return this.matchExtensionConditions(conditions, dependencies, type, options.key);
        } finally {
          endEvaluation(dependencies as never);
        }
      },
      registerExtension: (name, instance, options = {}) =>
        holdExtension(options.child || this, name, instance, options),
    };
  };

  /** What an extension's conditions evaluate with, as the getters of the instance or the child do. */
  private getExtensionDependencies<T extends { type: DependencyOf["type"] }>(
    context: Context | undefined,
    child: FeaturevisorChildInstance | undefined,
    params: T,
  ): EvaluateDependencies & T {
    const access = child as unknown as ChildAccess | undefined;
    return this.getEvaluationDependencies(
      access ? access.getChildContext(context) : context || {},
      access && access.getChildOptions(),
      params,
    );
  }

  /**
   * An extension's evaluation of one of its entries, for the module API's `read`,
   * and for its `evaluate` when `strict` is set. The request's context is
   * merged over the instance's, or the child's, and every module's `beforeEvaluation` runs in
   * the evaluation's session, then the callback runs with the scope. `read`
   * returns what the callback returns. `evaluate` keeps the first failure, a module's or a
   * condition's, fails every condition after it, and answers through
   * `afterEvaluation` and `observeEvaluation`, with `error` after any failure.
   */
  private evaluateExtension<T>(
    request: ExtensionEvaluationRequest,
    callback: (scope: ExtensionEvaluationScope) => T,
    strict: boolean,
  ): T | Evaluation | ExtensionEvaluation {
    const { type, key } = request;
    let options = this.getExtensionDependencies(request.context, request.child, { type, key });
    let failure: { error: unknown } | undefined;
    // The modules run in the evaluation's session, as a getter's do. Those
    // without a beforeEvaluation hook are passed over.
    if (this.modules.length) {
      try {
        options = beforeEvaluation(this.modules, options as never) as typeof options;
      } catch (error) {
        if (strict) failure = { error };
        else
          this.reportDiagnostic({
            level: "error",
            code: "evaluation_error",
            message: "beforeEvaluation failed",
            originalError: error,
            details: { type, key },
          });
      }
    }
    // One copy for every condition of the evaluation, with each call's
    // readers set while it runs, made when a condition or a read first needs
    // it, so an evaluation that reads nothing copies nothing. It keeps the
    // modules' session, or opens one when a leaf first reads a dependency, as
    // matchConditions does, so the evaluation's conditions share it.
    let session: EvaluateDependencies | undefined;
    const sessionOf = (): EvaluateDependencies =>
      session ||
      (session = inheritEvaluation(options, Object.assign({}, options) as EvaluateDependencies));
    // Closures, so a callback may destructure them.
    const scope: ExtensionEvaluationScope = {
      context: options.context,
      matchConditions: (conditions, matchOptions = {}) => {
        if (failure) throw failure.error;
        const own = sessionOf();
        const previous = own.readers;
        own.readers = matchOptions.readers;
        try {
          return this.matchExtensionConditions(conditions, own, type, key, strict);
        } catch (error) {
          failure = { error };
          throw error;
        } finally {
          own.readers = previous;
        }
      },
      read: (source) => {
        if (failure) throw failure.error;
        try {
          return this.read(source as never, sessionOf());
        } catch (error) {
          // As a condition that fails: it fails the whole of evaluate, and only itself in read.
          if (strict) {
            failure = { error };
            throw error;
          }
          this.reportDiagnostic({
            level: "error",
            code: "evaluation_error",
            message: "read failed",
            originalError: error,
            details: { type, key },
          });
          return undefined;
        }
      },
    };
    if (!strict) {
      try {
        return callback(scope);
      } finally {
        endEvaluation((session || options) as never);
      }
    }

    let evaluation: Evaluation | ExtensionEvaluation;
    try {
      const answer = (failure ? undefined : callback(scope)) as unknown as ExtensionAnswer;
      // A failure, a module's or a condition's, fails the answer whatever the
      // callback did with it.
      throwFailure(failure);
      if (!answer || typeof answer.reason !== "string")
        throw new TypeError(
          `The callback of evaluate for ${type} "${key}" answered no reason. Answer { reason, details }, or use read for a result that is not an answer.`,
        );
      // An error is thrown, so it has an error, one diagnostic, and no afterEvaluation.
      if (answer.reason === "error")
        throw new Error(
          `The callback of evaluate for ${type} "${key}" answered error. Throw the error instead.`,
        );
      evaluation = { type, key, reason: answer.reason, details: answer.details };
      // Without modules, afterEvaluation leaves an extension's evaluation as it is.
      if (this.modules.length)
        evaluation = afterEvaluation(this.modules, evaluation as never, options as never);
    } catch (error) {
      evaluation = {
        type,
        key,
        reason: "error",
        error: toError(failure ? failure.error : error),
      } as ExtensionEvaluation;
      this.reportDiagnostic({
        level: "error",
        code: "evaluation_error",
        message: "Extension evaluation failed",
        originalError: evaluation.error,
        details: { type, key },
      });
    } finally {
      endEvaluation((session || options) as never);
    }
    if (this.observers.length) this.observe(evaluation, options.context, options);
    return evaluation;
  }

  /**
   * Whether an extension's conditions match, for both of the module API's
   * matchConditions. Conditions given as text are parsed once per text for the
   * current datafile. Only what parsing changes is kept: conditions given as
   * an object, text that is not JSON, such as a segment key, and text that
   * fails to parse all come back as they are. So text that fails is reported
   * on every call, as before.
   */
  private matchExtensionConditions(
    conditions: Conditions | string,
    dependencies: EvaluateDependencies,
    type: string,
    key: string | undefined,
    rethrow?: boolean,
  ): boolean {
    try {
      const readers = dependencies.readers;
      let check: ExtensionCheck | undefined;
      if (typeof conditions === "string") {
        check = this.extensionTexts[conditions];
        if (!check) {
          const parsed = parseConditionsIfStringified(conditions, this.reportDiagnostic);
          // Text that is not JSON, such as a segment key, is matched as it is.
          if (parsed === conditions) return this.conditionsAreMatched(conditions, dependencies);
          // Text an extension makes up at run time cannot grow the cache without bound.
          if (this.extensionTextCount >= 1000) {
            this.extensionTexts = createLookup();
            this.extensionTextCount = 0;
          }
          this.extensionTextCount++;
          check = this.extensionTexts[conditions] = checkExtensionConditions(parsed as Conditions);
        }
      } else if (conditions && typeof conditions === "object") {
        const objects = this.extensionObjects;
        for (let index = objects.length - 1; index >= 0; index--)
          if (objects[index] === conditions) {
            check = this.extensionObjectChecks[index];
            break;
          }
        if (!check) {
          check = checkExtensionConditions(conditions);
          if (objects.length >= 32) {
            objects.shift();
            this.extensionObjectChecks.shift();
          }
          objects.push(conditions);
          this.extensionObjectChecks.push(check);
        }
      } else return this.conditionsAreMatched(conditions, dependencies);
      // Conditions every set of readers knows answer from what was found. A leaf only a
      // reader knows is checked with the readers given.
      let found = check.found;
      if (found !== undefined && readers) {
        const names = Object.keys(readers).sort().join();
        const byNames = check.byNames || (check.byNames = createLookup());
        let known = byNames[names];
        if (known === undefined)
          byNames[names] = known = findUnsupportedCondition(check.conditions, readers) || "";
        found = known || undefined;
      }
      if (found !== undefined) {
        this.reportExtensionConstruct(found, readers, type, key);
        return false;
      }
      // Conditions parsed from text are the SDK's own, so what their shape says is kept on them.
      return check.alone
        ? this.allConditionsAreMatched(check.conditions, dependencies.context)
        : this.conditionsAreMatched(check.conditions, dependencies, typeof conditions === "string");
    } catch (error) {
      // The module API's evaluate fails the whole evaluation instead, and reports it once.
      if (rethrow) throw error;
      this.reportDiagnostic({
        level: "error",
        code: "evaluation_error",
        message: "matchConditions failed",
        originalError: error,
        details: { type, key },
      });
      return false;
    }
  }

  /**
   * Reports a construct in an extension's conditions that neither this SDK nor the extension's
   * readers know, once per entry, set of readers and construct, so the same construct in
   * several conditions of one entry reports once. Objects carry no identity the SDK keeps
   * without a WeakMap, so it is these, not the conditions, that it remembers.
   */
  private reportExtensionConstruct(
    construct: string,
    readers: EvaluateDependencies["readers"],
    type: string,
    key: string | undefined,
  ): void {
    const names = readers ? Object.keys(readers).sort().join() : "";
    const reported = type + "\n" + key + "\n" + names + "\n" + construct;
    if (this.extensionReports[reported]) return;
    if (this.extensionReportCount >= 1000) {
      this.extensionReports = createLookup();
      this.extensionReportCount = 0;
    }
    this.extensionReportCount++;
    this.extensionReports[reported] = 1;
    this.reportDiagnostic(
      unsupportedDiagnostic(type, key, construct, this.datafile.featurevisorVersion),
    );
  }

  private clearModuleDiagnosticSubscriptions = (module: FeaturevisorModule): void => {
    this.moduleDiagnosticSubscriptions = this.moduleDiagnosticSubscriptions.filter(
      (subscription) => subscription.module !== module,
    );
  };

  /**
   * Context
   */
  setContext(context: Context, replace = false) {
    if (this.closed) {
      return;
    }

    const previousContext = this.context;
    if (replace) {
      this.context = context;
    } else {
      this.context = mergeContext(this.context, context);
    }
    this.evaluationGeneration++;
    // Only a listener or a debug diagnostic handler receives the details, so
    // only then are the changed keys worked out.
    const details = this.receivesEvent("context_set", "debug")
      ? createContextSetDetails(
          this.context,
          replace,
          previousContext,
          replace ? undefined : context,
        )
      : ({ context: this.context, replaced: replace } as ContextSetEventDetails);

    this.trigger("context_set", details);
    this.reportDiagnostic({
      level: "debug",
      code: "context_set",
      message: replace ? "Context replaced" : "Context updated",
      details: details as unknown as Record<string, unknown>,
    });
  }

  getContext(context?: Context): Context {
    return context ? mergeContext(this.context, context) : this.context;
  }

  spawn(context: Context = {}, options: SpawnOptions = {}): FeaturevisorChildInstance {
    return new FeaturevisorChildInstance({
      parent: this,
      context: this.getContext(context),
      stickyFeatures: options.stickyFeatures,
      stickyVariables: options.stickyVariables,
    });
  }

  /**
   * The extension with this name, such as `schemas` once `createSchemas` has
   * made one for this instance, or undefined.
   */
  getExtension<TName extends FeaturevisorExtensionName>(
    name: TName,
  ): FeaturevisorExtensions[TName] | undefined {
    const held = findExtension(this, name, this.reportDiagnostic);
    return held && (held.instance as FeaturevisorExtensions[TName]);
  }

  /**
   * Flag
   */
  private getEvaluationDependencies<
    T extends {
      type: DependencyOf["type"];
      featureKey?: string;
      variableKey?: string;
    },
  >(context: Context, options: InternalOverrideOptions = {}, params: T): EvaluateDependencies & T {
    const dependencies = Object.assign(
      {
        context: this.getContext(context),

        reportDiagnostic: this.reportDiagnostic,
        modules: this.modules,
        // The evaluator only needs this small datafile/matching adapter shape.
        // The methods are private on the instance, so TypeScript needs this
        // internal cast; avoid widening these helpers into public instance APIs.
        datafile: this as unknown as InstanceEvaluationDataProvider,

        stickyFeatures: options.__featurevisorChildStickyFeatures || this.stickyFeatures,
        stickyVariables: options.__featurevisorChildStickyVariables || this.stickyVariables,
        defaultVariationValue: options.defaultVariationValue,
        defaultVariableValue: options.defaultVariableValue,
      },
      params,
    );
    if (options.__featurevisorBulk) (dependencies as EvaluateDependencies).bulk = true;
    // Only modules with hooks, diagnostic handlers and onDiagnostic run while
    // an evaluation does, so only they can change sticky values during one.
    return this.modules.length || this.moduleDiagnosticSubscriptions.length || this.onDiagnostic
      ? trackEvaluationState(
          dependencies,
          options.__featurevisorReadStickyState || this.readStickyState,
        )
      : dependencies;
  }

  private readStickyState = (): StickyState => ({
    stickyFeatures: this.stickyFeatures,
    stickyVariables: this.stickyVariables,
  });

  private evaluateRequiredFeature(
    type: "flag" | "variation",
    featureKey: FeatureKey,
    dependencies: EvaluateDependencies,
    borrowed = false,
  ): Evaluation {
    // An extension's entry key and readers stay with the extension, so the flag is evaluated as itself.
    const options = Object.assign({}, dependencies, {
      type,
      featureKey,
      variableKey: undefined,
      key: undefined,
      readers: undefined,
      modules: this.modules,
      defaultVariableValue: undefined,
      defaultVariationValue: undefined,
    });
    return evaluateDependency(
      dependencies,
      options,
      () => this.evaluationGeneration,
      () => {
        const evaluation = evaluateWithModules(options);
        if (evaluation.error instanceof DependencyError) throw evaluation.error;
        return {
          type,
          featureKey,
          reason: evaluation.reason,
          enabled: evaluation.enabled === true,
          variationValue:
            typeof evaluation.variationValue !== "undefined"
              ? evaluation.variationValue
              : evaluation.variation?.value,
        };
      },
      borrowed,
    );
  }

  /** A variable a composition borrows, null when it has no value. */
  private evaluateRequiredVariable(
    required: Pick<VariableCondition, "feature" | "variable">,
    dependencies: EvaluateDependencies,
    borrowed: true,
  ): VariableValue | null;
  /** A variable a comparison reads, undefined when it has no value. */
  private evaluateRequiredVariable(
    required: Pick<VariableCondition, "feature" | "variable">,
    dependencies: EvaluateDependencies,
  ): VariableValue | null | undefined;
  private evaluateRequiredVariable(
    required: Pick<VariableCondition, "feature" | "variable">,
    dependencies: EvaluateDependencies,
    borrowed = false,
  ): VariableValue | null | undefined {
    // An extension's entry key and readers stay with the extension, so the variable is evaluated as itself.
    const options = Object.assign({}, dependencies, {
      type: "variable" as const,
      featureKey: required.feature,
      variableKey: required.variable,
      key: undefined,
      readers: undefined,
      modules: this.modules,
      defaultVariableValue: undefined,
      defaultVariationValue: undefined,
    });
    return evaluateDependency(
      dependencies,
      options,
      () => this.evaluationGeneration,
      () => {
        const evaluation =
          required.feature === undefined
            ? this.evaluateVariableWithoutFeature(options)
            : evaluateWithModules(options as typeof options & { featureKey: FeatureKey });
        if (evaluation.error instanceof DependencyError) throw evaluation.error;
        const value = evaluation.variableValue;
        // Compositions hold null for a variable with no value. A comparison reads it as missing.
        if (value === undefined) return borrowed ? null : undefined;
        if (
          (evaluation.variableSchema?.type === "json" || evaluation.variable?.type === "json") &&
          typeof value === "string" &&
          !evaluation.variable?.compose
        ) {
          try {
            return JSON.parse(value) as VariableValue;
          } catch (error) {
            this.reportDiagnostic({
              level: "error",
              code: "evaluation_error",
              message: "getVariable failed",
              originalError: error,
              details: { featureKey: required.feature, variableKey: required.variable },
            });
            return null;
          }
        }
        return value;
      },
      borrowed,
    );
  }

  private evaluateVariableWithoutFeature(
    initialOptions: VariableEvaluateOptions & EvaluateDependencies,
  ): Evaluation {
    let evaluationOptions = initialOptions;
    let evaluation: Evaluation;
    let moduleOptions: VariableEvaluateOptions | undefined;
    recordVariable(initialOptions.variableKey);

    try {
      if (this.modules.length) {
        if (this.modules.some((module) => module.beforeEvaluation)) beginEvaluation(initialOptions);
        moduleOptions = {
          type: "variable" as const,
          variableKey: initialOptions.variableKey,
          context: initialOptions.context,
          defaultVariableValue: initialOptions.defaultVariableValue,
        };
        if (initialOptions.dependencyOf) moduleOptions.dependencyOf = initialOptions.dependencyOf;
        if (initialOptions.dependencyPurpose)
          moduleOptions.dependencyPurpose = initialOptions.dependencyPurpose;
        moduleOptions = beforeEvaluation(
          this.modules,
          inheritEvaluation(initialOptions, moduleOptions),
        );
        evaluationOptions = Object.assign(initialOptions, moduleOptions);
        refreshEvaluationState(evaluationOptions);
      }

      const resolvedVariableKey = evaluationOptions.variableKey;
      if (resolvedVariableKey !== initialOptions.variableKey) recordVariable(resolvedVariableKey);
      const variable = this.readEntity(2, resolvedVariableKey) as DatafileVariable | undefined;
      evaluation = {
        type: "variable",
        key: resolvedVariableKey,
        variableKey: resolvedVariableKey,
        reason: "variable_not_found",
      };
      const stickyVariables = evaluationOptions.stickyVariables || {};

      if (hasOwn(stickyVariables, resolvedVariableKey)) {
        evaluation.reason = "sticky";
        evaluation.variable = variable;
        evaluation.variableValue = stickyVariables[resolvedVariableKey];
      } else if (variable) {
        if (
          variable.conditions !== undefined &&
          !this.conditionsAreMatched(variable.conditions, evaluationOptions, true)
        ) {
          evaluation.reason = "conditions_unmet";
          evaluation.conditions = variable.conditions;
          evaluation.variable = variable;
          evaluation.variableValue =
            !variable.compose && variable.useDefaultWhenDisabled
              ? variable.defaultValue
              : variable.compose
                ? (variable.disabledValue ?? null)
                : variable.disabledValue;
          if (Array.isArray(variable.compose) && evaluation.variableValue !== null)
            evaluation.variableValue = copyVariableObject(
              evaluation.variableValue as Record<string, VariableValue>,
            );
        } else if (variable.compose) {
          let value: VariableValue;
          if (typeof variable.compose === "string") {
            value = this.evaluateRequiredVariable(
              { variable: variable.compose },
              evaluationOptions,
              true,
            );
          } else {
            const members: Record<string, VariableValue | null> = {};
            for (const entry of variable.compose) {
              if (["__proto__", "prototype", "constructor"].indexOf(entry.key) !== -1)
                throw new DependencyError("Invalid composition property");
              members[entry.key] =
                entry.variable !== undefined
                  ? this.evaluateRequiredVariable(
                      { feature: entry.feature, variable: entry.variable },
                      evaluationOptions,
                      true,
                    )
                  : entry.variation
                    ? (this.evaluateRequiredFeature(
                        "variation",
                        entry.feature!,
                        evaluationOptions,
                        true,
                      ).variationValue ?? null)
                    : this.evaluateRequiredFeature("flag", entry.feature!, evaluationOptions, true)
                        .enabled === true;
            }
            value = members;
          }
          evaluation.reason = "variable_composed";
          evaluation.variable = variable;
          evaluation.variableValue = value;
        }
        if (
          evaluation.reason === "variable_not_found" ||
          (evaluation.reason === "variable_composed" && variable.overrideProgram)
        ) {
          const program = variable.overrideProgram;
          const overrides = program || variable.overrides || [];
          const appliedPaths: string[][] | undefined = program ? [] : undefined;
          let accumulatedValue: VariableValue = variable.compose
            ? evaluation.variableValue!
            : variable.defaultValue!;
          for (let index = 0; index < overrides.length; ) {
            const override = overrides[index];
            const matched =
              override.conditions === undefined ||
              this.conditionsAreMatched(override.conditions, evaluationOptions, true);
            if (matched) {
              if (program) {
                accumulatedValue = applyVariableOperations(
                  accumulatedValue,
                  program[index].operations,
                );
                // Map compositions own their outer object. String compositions
                // retain the ordinary getter ownership of their source.
                if (
                  variable.compose &&
                  typeof variable.compose !== "string" &&
                  program[index].operations.some((op) => op.op === "set" && op.path.length === 0)
                ) {
                  accumulatedValue = copyVariableObject(
                    accumulatedValue as Record<string, VariableValue>,
                  );
                }
                appliedPaths!.push(override.keyPath || [override.key]);
              }
              // No callbacks observe intermediate matches. Keep one result while
              // accumulating, then publish it after the complete program succeeds.
              evaluation.reason = "variable_override_rule";
              evaluation.variable = variable;
              evaluation.variableValue = program
                ? accumulatedValue
                : variable.overrides![index].value;
              evaluation.variableOverrideIndex = index;
              evaluation.variableOverrideKey = override.key;
              evaluation.variableOverridePath = override.keyPath;
              if (program) evaluation.variableOverridePaths = appliedPaths;
              if (!program) break;
            }
            const next = program
              ? matched
                ? program[index].onMatch
                : program[index].onMiss
              : index + 1;
            if (program && (!Number.isInteger(next) || next <= index || next > overrides.length)) {
              throw new Error("Invalid variable override program jump");
            }
            index = next;
          }

          if (evaluation.reason === "variable_not_found") {
            evaluation.reason = "variable_default";
            evaluation.variable = variable;
            evaluation.variableValue = variable.defaultValue;
          }
        }
        if (variable.deprecated) {
          this.reportDiagnostic({
            level: "warn",
            code: "deprecated_variable",
            message: `Variable "${resolvedVariableKey}" is deprecated`,
            details: { variableKey: resolvedVariableKey, evaluation },
          });
        }
      }

      evaluation = afterEvaluation(
        this.modules,
        evaluation,
        moduleOptions ||
          (this.modules.length
            ? {
                type: "variable",
                variableKey: evaluationOptions.variableKey,
                context: evaluationOptions.context,
                defaultVariableValue: evaluationOptions.defaultVariableValue,
                ...(evaluationOptions.dependencyOf && {
                  dependencyOf: evaluationOptions.dependencyOf,
                  dependencyPurpose: evaluationOptions.dependencyPurpose,
                }),
              }
            : evaluationOptions),
      );

      if (this.receivesDiagnostic("debug")) {
        this.reportDiagnostic({
          level: "debug",
          code: evaluation.reason,
          message: "Global variable evaluated",
          details: { ...evaluation },
        });
      }
    } catch (error) {
      evaluation = {
        type: "variable",
        key: evaluationOptions.variableKey,
        variableKey: evaluationOptions.variableKey,
        reason: "error",
        error: toError(error),
      };
      // Nested getters rethrow dependency failures, so only the public call reports them.
      if (!(error instanceof DependencyError && evaluationOptions.dependencyOf)) {
        this.reportDiagnostic({
          level: "error",
          code: "evaluation_error",
          message: "Global variable evaluation failed",
          originalError: error,
          details: { ...evaluation },
        });
      }
      // The call's default applies whatever failed, as for a feature's variable.
      withDefault(evaluation, evaluationOptions);
    } finally {
      endEvaluation(evaluationOptions);
    }
    // Observed once the evaluation's session has ended, as a getter's is.
    if (this.observers.length) this.observe(evaluation, evaluationOptions.context, initialOptions);
    return evaluation;
  }

  evaluateFlag(
    featureKey: FeatureKey,
    context: Context = {},
    options: OverrideOptions = {},
  ): Evaluation {
    return withKey(this.readFeature("flag", featureKey, context, options));
  }

  /** A flag's or a variation's evaluation, for a getter that reads its value. */
  private readFeature(
    type: "flag" | "variation",
    featureKey: FeatureKey,
    context: Context,
    options: OverrideOptions,
  ): Evaluation {
    return evaluateWithModules(
      this.getEvaluationDependencies(context, options, { type, featureKey }),
    );
  }

  isEnabled(featureKey: FeatureKey, context: Context = {}, options: OverrideOptions = {}): boolean {
    try {
      const evaluation = this.readFeature("flag", featureKey, context, options);

      return evaluation.enabled === true;
    } catch (e) {
      this.reportDiagnostic({
        level: "error",
        code: "evaluation_error",
        message: "isEnabled failed",
        originalError: e,
        details: { featureKey },
      });

      return false;
    }
  }

  /**
   * Variation
   */
  evaluateVariation(
    featureKey: FeatureKey,
    context: Context = {},
    options: OverrideOptions = {},
  ): Evaluation {
    return withKey(this.readFeature("variation", featureKey, context, options));
  }

  /**
   * Returns the evaluated variation. The optional type parameter narrows the
   * compile time result and does not validate or transform the runtime value.
   */
  getVariation<TVariation extends VariationValue = VariationValue>(
    featureKey: FeatureKey,
    context: Context = {},
    options: OverrideOptions = {},
  ): TVariation | null {
    try {
      const evaluation = this.readFeature("variation", featureKey, context, options);

      if (typeof evaluation.variationValue !== "undefined") {
        return evaluation.variationValue as TVariation;
      }

      if (evaluation.variation) {
        return evaluation.variation.value as TVariation;
      }

      return null;
    } catch (e) {
      this.reportDiagnostic({
        level: "error",
        code: "evaluation_error",
        message: "getVariation failed",
        originalError: e,
        details: { featureKey },
      });

      return typeof options.defaultVariationValue !== "undefined"
        ? (options.defaultVariationValue as TVariation)
        : null;
    }
  }

  /**
   * Variable
   */
  evaluateVariable(
    featureKey: FeatureKey,
    variableKey: VariableKey,
    context?: Context,
    options?: OverrideOptions,
  ): Evaluation;
  evaluateVariable(
    variableKey: VariableKey,
    context?: Context,
    options?: OverrideOptions,
  ): Evaluation;
  evaluateVariable(
    featureKeyOrVariableKey: FeatureKey | VariableKey,
    variableKeyOrContext: VariableKey | Context = {},
    contextOrOptions: Context | OverrideOptions = {},
    options: OverrideOptions = {},
  ): Evaluation {
    return withKey(
      this.readVariable(featureKeyOrVariableKey, variableKeyOrContext, contextOrOptions, options),
    );
  }

  /** A feature's or a global variable's evaluation, for a getter that reads its value. */
  private readVariable(
    featureKeyOrVariableKey: FeatureKey | VariableKey,
    variableKeyOrContext: VariableKey | Context = {},
    contextOrOptions: Context | OverrideOptions = {},
    options: OverrideOptions = {},
  ): Evaluation {
    if (typeof variableKeyOrContext !== "string") {
      return this.evaluateVariableWithoutFeature(
        this.getEvaluationDependencies(
          variableKeyOrContext,
          contextOrOptions as InternalOverrideOptions,
          {
            type: "variable",
            variableKey: featureKeyOrVariableKey,
          },
        ),
      );
    }

    return evaluateWithModules(
      this.getEvaluationDependencies(contextOrOptions as Context, options, {
        type: "variable",
        featureKey: featureKeyOrVariableKey,
        variableKey: variableKeyOrContext,
      }),
    );
  }

  /**
   * Returns the evaluated variable. The optional type parameter describes the
   * expected compile time result and does not validate or transform the runtime
   * value.
   *
   * TValue is intentionally unconstrained. TypeScript interfaces with known
   * properties do not implicitly satisfy ObjectValue because they do not declare
   * an index signature.
   */
  getVariable<TValue = VariableValue>(
    featureKey: FeatureKey,
    variableKey: string,
    context?: Context,
    options?: OverrideOptions,
  ): TValue | null;
  getVariable<TValue = VariableValue>(
    variableKey: VariableKey,
    context?: Context,
    options?: OverrideOptions,
  ): TValue | null;
  getVariable<TValue = VariableValue>(
    featureKeyOrVariableKey: FeatureKey | VariableKey,
    variableKeyOrContext: string | Context = {},
    contextOrOptions: Context | OverrideOptions = {},
    options: OverrideOptions = {},
  ): TValue | null {
    try {
      const evaluation =
        typeof variableKeyOrContext === "string"
          ? this.readVariable(
              featureKeyOrVariableKey,
              variableKeyOrContext,
              contextOrOptions as Context,
              options,
            )
          : this.readVariable(featureKeyOrVariableKey, variableKeyOrContext, contextOrOptions);

      if (typeof evaluation.variableValue !== "undefined") {
        if (
          (evaluation.variableSchema?.type === "json" || evaluation.variable?.type === "json") &&
          typeof evaluation.variableValue === "string" &&
          !evaluation.variable?.compose
        ) {
          return JSON.parse(evaluation.variableValue) as TValue;
        }

        return evaluation.variableValue as TValue;
      }

      return null;
    } catch (e) {
      this.reportDiagnostic({
        level: "error",
        code: "evaluation_error",
        message: "getVariable failed",
        originalError: e,
        details: {
          featureKey:
            typeof variableKeyOrContext === "string" ? featureKeyOrVariableKey : undefined,
          variableKey:
            typeof variableKeyOrContext === "string"
              ? variableKeyOrContext
              : featureKeyOrVariableKey,
        },
      });

      const defaultValue = (
        typeof variableKeyOrContext === "string" ? options : (contextOrOptions as OverrideOptions)
      ).defaultVariableValue;
      return typeof defaultValue !== "undefined" ? (defaultValue as TValue) : null;
    }
  }

  getVariableBoolean(
    featureKey: FeatureKey,
    variableKey: string,
    context?: Context,
    options?: OverrideOptions,
  ): boolean | null;
  getVariableBoolean(
    variableKey: VariableKey,
    context?: Context,
    options?: OverrideOptions,
  ): boolean | null;
  getVariableBoolean(
    featureKeyOrVariableKey: FeatureKey | VariableKey,
    variableKeyOrContext: string | Context = {},
    contextOrOptions: Context | OverrideOptions = {},
    options: OverrideOptions = {},
  ): boolean | null {
    const variableValue = (this.getVariable as VariableGetter<OverrideOptions>)(
      featureKeyOrVariableKey,
      variableKeyOrContext,
      contextOrOptions,
      options,
    );

    return getValueByType(variableValue, "boolean") as boolean | null;
  }

  getVariableString(
    featureKey: FeatureKey,
    variableKey: string,
    context?: Context,
    options?: OverrideOptions,
  ): string | null;
  getVariableString(
    variableKey: VariableKey,
    context?: Context,
    options?: OverrideOptions,
  ): string | null;
  getVariableString(
    featureKeyOrVariableKey: FeatureKey | VariableKey,
    variableKeyOrContext: string | Context = {},
    contextOrOptions: Context | OverrideOptions = {},
    options: OverrideOptions = {},
  ): string | null {
    const variableValue = (this.getVariable as VariableGetter<OverrideOptions>)(
      featureKeyOrVariableKey,
      variableKeyOrContext,
      contextOrOptions,
      options,
    );

    return getValueByType(variableValue, "string") as string | null;
  }

  getVariableInteger(
    featureKey: FeatureKey,
    variableKey: string,
    context?: Context,
    options?: OverrideOptions,
  ): number | null;
  getVariableInteger(
    variableKey: VariableKey,
    context?: Context,
    options?: OverrideOptions,
  ): number | null;
  getVariableInteger(
    featureKeyOrVariableKey: FeatureKey | VariableKey,
    variableKeyOrContext: string | Context = {},
    contextOrOptions: Context | OverrideOptions = {},
    options: OverrideOptions = {},
  ): number | null {
    const variableValue = (this.getVariable as VariableGetter<OverrideOptions>)(
      featureKeyOrVariableKey,
      variableKeyOrContext,
      contextOrOptions,
      options,
    );

    return getValueByType(variableValue, "integer") as number | null;
  }

  /** Returns a number variable after runtime type checking, whole or fractional. */
  getVariableNumber(
    featureKey: FeatureKey,
    variableKey: string,
    context?: Context,
    options?: OverrideOptions,
  ): number | null;
  getVariableNumber(
    variableKey: VariableKey,
    context?: Context,
    options?: OverrideOptions,
  ): number | null;
  getVariableNumber(
    featureKeyOrVariableKey: FeatureKey | VariableKey,
    variableKeyOrContext: string | Context = {},
    contextOrOptions: Context | OverrideOptions = {},
    options: OverrideOptions = {},
  ): number | null {
    const variableValue = (this.getVariable as VariableGetter<OverrideOptions>)(
      featureKeyOrVariableKey,
      variableKeyOrContext,
      contextOrOptions,
      options,
    );

    return getValueByType(variableValue, "number") as number | null;
  }

  /**
   * Returns an array variable after runtime type checking. Pass an item type
   * explicitly when its structure is known; otherwise items have type unknown.
   */
  getVariableArray<T = unknown>(
    featureKey: FeatureKey,
    variableKey: string,
    context?: Context,
    options?: OverrideOptions,
  ): T[] | null;
  getVariableArray<T = unknown>(
    variableKey: VariableKey,
    context?: Context,
    options?: OverrideOptions,
  ): T[] | null;
  getVariableArray<T = unknown>(
    featureKeyOrVariableKey: FeatureKey | VariableKey,
    variableKeyOrContext: string | Context = {},
    contextOrOptions: Context | OverrideOptions = {},
    options: OverrideOptions = {},
  ): T[] | null {
    const variableValue = (this.getVariable as VariableGetter<OverrideOptions>)(
      featureKeyOrVariableKey,
      variableKeyOrContext,
      contextOrOptions,
      options,
    );

    return getValueByType(variableValue, "array") as T[] | null;
  }

  /** Returns an object variable after runtime type checking. */
  getVariableObject<T = ObjectValue>(
    featureKey: FeatureKey,
    variableKey: string,
    context?: Context,
    options?: OverrideOptions,
  ): T | null;
  getVariableObject<T = ObjectValue>(
    variableKey: VariableKey,
    context?: Context,
    options?: OverrideOptions,
  ): T | null;
  getVariableObject<T = ObjectValue>(
    featureKeyOrVariableKey: FeatureKey | VariableKey,
    variableKeyOrContext: string | Context = {},
    contextOrOptions: Context | OverrideOptions = {},
    options: OverrideOptions = {},
  ): T | null {
    const variableValue = (this.getVariable as VariableGetter<OverrideOptions>)(
      featureKeyOrVariableKey,
      variableKeyOrContext,
      contextOrOptions,
      options,
    );

    return getValueByType(variableValue, "object") as T | null;
  }

  /** Returns and parses a JSON variable. */
  getVariableJSON<T = VariableValue>(
    featureKey: FeatureKey,
    variableKey: string,
    context?: Context,
    options?: OverrideOptions,
  ): T | null;
  getVariableJSON<T = VariableValue>(
    variableKey: VariableKey,
    context?: Context,
    options?: OverrideOptions,
  ): T | null;
  getVariableJSON<T = VariableValue>(
    featureKeyOrVariableKey: FeatureKey | VariableKey,
    variableKeyOrContext: string | Context = {},
    contextOrOptions: Context | OverrideOptions = {},
    options: OverrideOptions = {},
  ): T | null {
    const variableValue = (this.getVariable as VariableGetter<OverrideOptions>)(
      featureKeyOrVariableKey,
      variableKeyOrContext,
      contextOrOptions,
      options,
    );

    return getValueByType(variableValue, "json") as T | null;
  }

  /** Returns evaluated feature snapshots for all or selected feature keys. */
  getFeatureEvaluations(
    context: Context = {},
    featureKeys: string[] = [],
    options: OverrideOptions = {},
  ): EvaluatedFeatures {
    const read = this.mayObserve() ? bulkOptions(options) : options;
    const result = createLookup<EvaluatedFeature>() as EvaluatedFeatures;
    const keys = featureKeys.length > 0 ? featureKeys : this.getFeatureKeys();
    for (const featureKey of keys) {
      const evaluatedFeature: EvaluatedFeature = {
        enabled: this.isEnabled(featureKey, context, read),
      };

      if (this.hasVariations(featureKey)) {
        const variation = this.getVariation(featureKey, context, read);
        if (variation !== null) evaluatedFeature.variation = variation;
      }

      const variableKeys = this.getVariableKeys(featureKey);
      if (variableKeys.length > 0) {
        evaluatedFeature.variables = createLookup();
        for (const variableKey of variableKeys) {
          evaluatedFeature.variables[variableKey] = this.getVariable(
            featureKey,
            variableKey,
            context,
            read,
          );
        }
      }

      result[featureKey] = evaluatedFeature;
    }
    return result;
  }

  /** Returns evaluated global variable values for all or selected variable keys. */
  getVariableEvaluations(
    context: Context = {},
    variableKeys: VariableKey[] = [],
    options: OverrideOptions = {},
  ): EvaluatedVariables {
    const read = this.mayObserve() ? bulkOptions(options) : options;
    const result = createLookup<VariableValue | null>() as EvaluatedVariables;
    const keys = variableKeys.length > 0 ? variableKeys : this.getVariableKeys();
    for (const variableKey of keys) {
      result[variableKey] = this.getVariable(variableKey, context, read);
    }
    return result;
  }
}

export function createFeaturevisor(options: FeaturevisorOptions = {}): Featurevisor {
  return new Featurevisor(options);
}
