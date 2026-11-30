import type { BucketBy, Conditions, Context, FeatureKey } from "@featurevisor/types";

import type { ConditionReaders, Evaluation, EvaluationOptions } from "./evaluate.js";
import type { BucketKey, BucketValue } from "./bucketer.js";
import type { TrackResult } from "./reads.js";
import type {
  FeaturevisorDiagnosticHandler,
  FeaturevisorModuleReportedDiagnostic,
  FeaturevisorModuleDiagnosticOptions,
} from "./diagnostics.js";

/**
 * bucketKey
 */
export interface ConfigureBucketKeyOptions {
  featureKey: FeatureKey;
  context: Context;
  bucketBy: BucketBy;
  bucketKey: string; // the initial bucket key, which can be modified by modules
}

export type ConfigureBucketKey = (options: ConfigureBucketKeyOptions) => BucketKey;

/**
 * bucketValue
 */
export interface ConfigureBucketValueOptions {
  featureKey: FeatureKey;
  bucketKey: string;
  context: Context;
  bucketValue: number; // the initial bucket value, which can be modified by modules
}

export type ConfigureBucketValue = (options: ConfigureBucketValueOptions) => BucketValue;

export type FeaturevisorUnsubscribe = () => void;
export type FeaturevisorModuleUnsubscribe = () => Promise<void>;

/** Types of the entries Featurevisor's packages evaluate, such as a schema. */
export type PackageEvaluationType = "schema";

/**
 * What `beforeEvaluation` gets when a package evaluates one of its entries. The
 * getter fields it never has are listed as absent, so a module that reads them
 * without checking `type` first reads the types it did before.
 */
export interface PackageEvaluationOptions {
  type: PackageEvaluationType;
  /** The entry's key, such as a schema's. */
  key: string;
  context: Context;
  variableKey?: never;
  defaultVariableValue?: never;
  dependencyOf?: never;
  dependencyPurpose?: never;
}

/**
 * Runs before a getter evaluates a flag, a variation or a variable, and before
 * a package evaluates one of its entries, which `options.type` tells apart.
 */
export type BeforeEvaluation = <TOptions extends EvaluationOptions | PackageEvaluationOptions>(
  options: TOptions,
) => TOptions;

/** A package's evaluation of one of its entries, such as `{ type: "schema", key: "signUp" }`. */
export interface PackageEvaluationRequest {
  /** The package's own type, such as `schema`, which modules see as the evaluation's `type`. */
  type: PackageEvaluationType;
  /** The entry's key. */
  key: string;
  /** Merged over the instance's context, as a getter's is. */
  context?: Context;
}

/** What a package evaluation's callback reads with. */
export interface PackageEvaluationScope {
  /** The context after every module's `beforeEvaluation`, as a getter's conditions see it. */
  readonly context: Context;
  /**
   * Answers conditions with that context, in the evaluation's one dependency
   * session, as `matchConditions` on the module API does otherwise.
   */
  matchConditions: (
    conditions: Conditions | string,
    options?: { readers?: ConditionReaders },
  ) => boolean;
}

export interface FeaturevisorModuleApi {
  getRevision: () => string;
  onDiagnostic: (
    handler: FeaturevisorDiagnosticHandler,
    options?: FeaturevisorModuleDiagnosticOptions,
  ) => FeaturevisorUnsubscribe;
  reportDiagnostic: (diagnostic: FeaturevisorModuleReportedDiagnostic) => void;
  /**
   * Runs `callback` and returns its result with what the evaluations inside it
   * read: attributes, segments, features and variables. Nothing is recorded
   * outside it, so getters cost what they did before.
   */
  track: <T>(callback: () => T) => TrackResult<T>;
  /**
   * An entry of a datafile section, such as `getEntry("schemas", "signUp")`, as
   * stored and never copied, so treat it as read only. Undefined when the
   * section or the entry is missing. A section is any top level datafile key
   * besides the SDK's own whose value is an object.
   */
  getEntry: (section: string, key: string) => unknown;
  /** The keys of a datafile section's entries, or an empty list for a missing section. */
  getEntryKeys: (section: string) => string[];
  /**
   * Answers conditions as Core writes them in datafiles, for a package's own
   * entries, with the instance's engine: segments, attributes, and feature and
   * variable leaves, which read through the getters in one dependency session,
   * with sticky values and modules, as `dependencyOf: { type, key }`. `readers`
   * answer leaves only the package knows, such as `{ input: "country", ... }`,
   * and `valueFrom` naming a reader, `{ input: "password" }`, compares two
   * reads. `value` is always a value, never read.
   * `context` is merged over the instance's, as a getter's is. A condition that
   * cannot be answered, such as a dependency cycle, reports `evaluation_error`
   * and does not match.
   */
  matchConditions: (
    conditions: Conditions | string,
    context: Context,
    options?: { type?: string; key?: string; readers?: ConditionReaders },
  ) => boolean;
  /**
   * Evaluates a package's entry as a getter evaluates a flag: the request's
   * context merged over the instance's, then every module's `beforeEvaluation`
   * in registration order, with `{ type, key, context }` in the options, so a
   * module that adds context reaches the package's conditions too. `callback`
   * runs with that context and a `matchConditions` bound to it, and its result
   * is returned. `afterEvaluation` does not run, since the result is the
   * package's own, not an evaluation of a flag or a variable. `callback` must
   * be synchronous: the evaluation's session ends when it returns, so an async
   * callback loses the session after its first `await`.
   */
  evaluate: <T>(
    request: PackageEvaluationRequest,
    callback: (scope: PackageEvaluationScope) => T,
  ) => T;
}

/**
 * Modules
 */
export interface FeaturevisorModule {
  name?: string;

  setup?: (api: FeaturevisorModuleApi) => void;

  beforeEvaluation?: BeforeEvaluation;

  bucketKey?: ConfigureBucketKey;

  bucketValue?: ConfigureBucketValue;

  afterEvaluation?: (evaluation: Evaluation, options: EvaluationOptions) => Evaluation;

  close?: () => void | Promise<void>;
}
