import type { BucketBy, Conditions, Context, FeatureKey, ValueFrom } from "@featurevisor/types";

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

/**
 * The evaluations packages answer, by type. The SDK names none: each package adds
 * its own through declaration merging, so its types reach modules only where it is
 * installed:
 *
 * ```ts
 * declare module "@featurevisor/sdk" {
 *   interface PackageEvaluations {
 *     schema: PackageEvaluation<"schema", "valid" | "invalid" | "schema_not_found", SchemaDetails>;
 *   }
 * }
 * ```
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface PackageEvaluations {}

/** Types of the entries packages evaluate, such as a schema, as they register them. */
export type PackageEvaluationType = keyof PackageEvaluations & string;

/**
 * A package's evaluation of one of its entries, as modules see it: the package's
 * `type`, the entry's `key`, the package's own `reason`, or `error` with the error,
 * and the package's answer in `details`. It never has the fields a feature's
 * evaluation has, but they are typed as a feature's, so a module written for flags
 * that reads or sets them without checking `type` keeps compiling where packages
 * register their evaluations. Check `type` before reading them.
 */
export interface PackageEvaluation<
  TType extends string = string,
  TReason extends string = string,
  TDetails = unknown,
> extends Omit<Evaluation, "type" | "key" | "reason"> {
  type: TType;
  key: string;
  reason: TReason | "error";
  error?: Error;
  details?: TDetails;
}

/** A feature's or a global variable's evaluation, or a registered package's. */
export type AnyEvaluation = Evaluation | PackageEvaluations[PackageEvaluationType];

/** What `observeEvaluation` gets beside the evaluation. */
export interface ObserveEvaluationOptions {
  /**
   * Where the evaluation came from: `application` when the application asked,
   * through a getter, a child's or a package's method, `dependency` when
   * another evaluation asked for it, and `bulk` for the reads `getFeatureEvaluations`
   * and `getVariableEvaluations` make themselves, not those a module makes meanwhile.
   */
  source: "application" | "dependency" | "bulk";
  /** The context after every module's `beforeEvaluation`. */
  context: Readonly<Context>;
}

type ReasonOf<T> = T extends { reason: infer TReason } ? TReason : string;
type DetailsOf<T> = T extends { details?: infer TDetails } ? TDetails : unknown;

/** What a package's callback answers for `evaluate`: its reason and its details. */
export interface PackageAnswer<TType extends PackageEvaluationType = PackageEvaluationType> {
  reason: ReasonOf<PackageEvaluations[TType]>;
  details?: DetailsOf<PackageEvaluations[TType]>;
}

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
export interface PackageEvaluationRequest<
  TType extends PackageEvaluationType = PackageEvaluationType,
> {
  /** The package's own type, such as `schema`, which modules see as the evaluation's `type`. */
  type: TType;
  /** The entry's key. */
  key: string;
  /** Merged over the instance's context, as a getter's is. */
  context?: Context;
}

/**
 * What a package's callback gets for `evaluate` and `read`: the evaluation's
 * context and its conditions, inside the session the SDK opens around the
 * callback.
 */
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
  /**
   * Reads a value as a condition's `valueFrom` does, in the same session: an
   * attribute of that context, or a global or feature's variable with sticky
   * values and modules, as `dependencyOf: { type, key }`. Undefined when it has
   * no value.
   */
  read: (source: PackageRead) => unknown;
}

/** What a package's evaluation can read: `valueFrom`'s sources, apart from a package's own. */
export type PackageRead = Exclude<ValueFrom, { input: string }>;

export interface FeaturevisorModuleApi {
  getRevision: () => string;
  /**
   * A number that grows whenever what evaluations read can have changed: the
   * datafile, the context, sticky values or the modules. It grows before any
   * listener hears of the change, so what a package keeps under it is never
   * older than what a listener sees, whichever of the two came first.
   */
  getGeneration?: () => number;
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
   * The first construct in conditions this SDK does not know, such as an
   * operator from a newer release, in words, or undefined when it knows them
   * all, with the leaves `readers` name known too. Conditions given as text
   * are parsed. `matchConditions` answers such conditions as not matching, so
   * a package whose conditions tighten what it accepts asks this first, to
   * fail closed instead.
   */
  findUnsupportedCondition?: (
    conditions: Conditions | string,
    options?: { readers?: ConditionReaders },
  ) => string | undefined;
  /**
   * Evaluates a package's entry as a getter evaluates a flag, through every
   * phase. The request's context is merged over the instance's, then every
   * module's `beforeEvaluation` runs in registration order with `{ type, key,
   * context }` in the options, so a module that adds context reaches the
   * package's conditions too. The callback runs with that context and a
   * `matchConditions` bound to it, in one session, and answers `{ reason,
   * details }`. The evaluation carries them with its `type` and `key`, goes
   * through `afterEvaluation` and is observed. A failed dependency, such as a
   * cycle, or an exception gives `reason: "error"` with the error and one
   * `evaluation_error`. Once a condition has failed, every later one fails too
   * and the answer is `error` whatever the callback returns, so it can never
   * answer in part. To fail, throw: an answered `error` fails as a thrown one.
   * Build the package's public result from what comes back, since a module's
   * `afterEvaluation` may change it. `callback` must be
   * synchronous: the session ends when it returns, so an async callback loses
   * it after its first `await`.
   */
  evaluate: <TType extends PackageEvaluationType>(
    request: PackageEvaluationRequest<TType>,
    callback: (scope: PackageEvaluationScope) => PackageAnswer<TType>,
  ) => PackageEvaluations[TType];
  /**
   * Reads a package's entry without answering for it, such as a field's
   * description: the context and `beforeEvaluation` as `evaluate` has them, and
   * the callback's result returned as it is. `afterEvaluation` does not run and
   * nothing is observed. A failed condition fails only itself, with an
   * `evaluation_error`, as `matchConditions` does. `callback` must be
   * synchronous.
   */
  read: <T>(request: PackageEvaluationRequest, callback: (scope: PackageEvaluationScope) => T) => T;
}

/**
 * Modules
 */
export interface FeaturevisorModule {
  name?: string;

  setup?: (api: FeaturevisorModuleApi) => void;

  /**
   * Runs before every evaluation, in registration order, and returns the options it
   * continues with. Return new options with a new `context` to change it, rather than
   * writing into the ones given, which other evaluations of the same call share.
   */
  beforeEvaluation?: BeforeEvaluation;

  bucketKey?: ConfigureBucketKey;

  bucketValue?: ConfigureBucketValue;

  /**
   * Runs after every evaluation that completes, a package's included, in
   * registration order, and may replace it. Check `type` before changing one,
   * and return a new evaluation rather than changing the one given: a package's
   * details may be shared between evaluations.
   * Declared as a method, so a module written for flags with `Evaluation` in its
   * signature keeps compiling where packages register their evaluations.
   */
  afterEvaluation?(
    evaluation: AnyEvaluation,
    options: EvaluationOptions | PackageEvaluationOptions,
  ): AnyEvaluation;

  /**
   * Sees every evaluation the caller gets, errors included, once each, after
   * `afterEvaluation`. What it returns is ignored, and an error it throws is
   * reported once per module and revision as `module_observer_error`. The
   * evaluation is the caller's own: read it, never change it.
   */
  observeEvaluation?(evaluation: Readonly<AnyEvaluation>, options: ObserveEvaluationOptions): void;

  close?: () => void | Promise<void>;
}
