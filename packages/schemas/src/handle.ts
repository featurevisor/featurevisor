import type { Featurevisor, FeaturevisorChildInstance } from "@featurevisor/sdk";
import type { Context, DatafileSchema } from "@featurevisor/types";

import {
  allowsOtherKeys,
  EMPTY,
  EMPTY_LIST,
  fieldKeys,
  getAnnotations,
  getConstraints,
  getRenderAs,
  getOptions,
  toOption,
} from "./derived.js";
import {
  childOf,
  isPlainObject,
  MAX_REFERENCE_DEPTH,
  missingField,
  missingParams,
  report,
  sameJson,
  textOf,
  titleOf,
  translate,
  type Matcher,
  type Position,
  type Reading,
  type Resolve,
  type Run,
  type Validate,
} from "./engine.js";
import { valueOf } from "./errors.js";
import {
  entriesOf,
  readEntries,
  type FormInput,
  type FormReading,
  type RowPlaces,
} from "./formData.js";
import { fillTemplate, nestFormMessages, type MessageLookup } from "./messages.js";
import {
  assignOwn,
  formatSteps,
  hasOwn,
  isAtOrInside,
  matchesSteps,
  MAX_PATH_STEPS,
  ownValue,
  parsePath,
  PathTree,
  readsAsKey,
  setOwn,
  type PathStep,
} from "./paths.js";
import { readingOf } from "./reading.js";
import { locate, withOpenKeys, type Scope, type Store, type Walk } from "./store.js";
import type { StandardSchemaV1 } from "./standard.js";
import type {
  FieldConstraints,
  OptionSource,
  RenderAs,
  HandleOptions,
  PathKey,
  Refinement,
  SchemaEvaluationDetails,
  SchemaEvaluationReason,
  SchemaIssue,
  SchemaOption,
  SchemaResult,
  SchemasOptions,
  SearchOptions,
  ValidateOptions,
  ViewOptions,
} from "./types.js";
import { canonicalRead, dependentsOf, placeDependent } from "./dependents.js";
import {
  adjustOnce,
  adjuster,
  always,
  contextOnly,
  canPlace,
  place,
  progressOf,
  readsOf,
  referencesOf,
  resolveTree,
  type Adjust,
  type Adjusted,
  type Progress,
} from "./view.js";

/** What an evaluation that failed before it read anything says, for wording the issue it leaves. */
const UNREAD = { match: () => false, read: () => undefined, unsupported: () => undefined };

/** The checks of a handle without any. */
const NO_CHECKS: Check[] = [];

/** A node as it is, where no mutation applies. */
const unchanged: Adjust = (node) => node;

/** How many field handles a handle keeps for the paths asked of it. */
const MAX_FIELD_HANDLES = 4096;

/** How many lists of dependents an instance keeps, since each row a path names can have its own. */
const MAX_LISTS = 10_000;

/** The largest index a path holds, nine digits, so every SDK holds it in a 32 bit integer. */
const MAX_INDEX = 999999999;

/** How often defaults are read again under what they gave. Two that depend on each other never settle. */
const MAX_STARTING_ROUNDS = 10;

/** A copy of a value from the datafile, which every handle shares, for a form to change. */
function copied(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(copied);
  if (!isPlainObject(value)) return value;
  const copy: Record<string, unknown> = {};
  for (const key of Object.keys(value)) setOwn(copy, key, copied(value[key]));
  return copy;
}

/** Whether a value is an object or a list, which a caller could change once it is handed on. */
function isObject(value: unknown): boolean {
  return typeof value === "object" && value !== null;
}

/** Whether two contexts hold the same values. */
function sameValues(one: Context, other: Context): boolean {
  const keys = Object.keys(one);
  return (
    keys.length === Object.keys(other).length &&
    keys.every((key) => hasOwn(other, key) && Object.is(one[key], other[key]))
  );
}

const NO_PROGRESS: Progress = Object.freeze({ required: EMPTY_LIST, missing: EMPTY_LIST });

/** What a check runs for: a refinement, or an option source's lookup. */
export type CheckOwner = Refinement | OptionSource;

/** A check in code, with its path read once, relative to the handle that runs it. */
interface Check {
  readonly owner: CheckOwner;
  /** A refinement's `check`, or an option source's `lookup`, which passes when it finds a choice. */
  readonly kind: "refine" | "lookup";
  readonly steps: PathStep[];
  readonly reads: PathStep[][];
}

/** A check's function: a refinement's `check` or a source's `lookup`. */
type CheckFunction = (value: any, info: any) => unknown;

/** A view's input and context, and the depth of the handle `withInput` was called on, where the input sits. */
interface View {
  readonly values: unknown;
  readonly context?: Context;
  readonly from: number;
  /** What every handle of the view shares, until the datafile or the context changes. */
  shared?: ViewShared;
}

interface ViewShared {
  readonly entry: unknown;
  readonly version: string;
  readonly adjusted: Adjusted;
  /** The values as the rules read them, once a handle has asked. */
  read?: { readonly values: unknown };
  judged?: Judged;
}

/**
 * What validating the fields of a view needs of its own values, worked out
 * once while each field is validated with the value the view holds for it, as
 * a form's are, and kept for the context the rules were answered with.
 */
interface Judged {
  readonly context: Context;
  /** The values as validating reads them. */
  readonly values: unknown;
  /** Where the issue entries report in them, once a field has asked. */
  entries?: PathTree;
}

/** Where a field sits, and how its value is read there. */
interface Located extends MessageLookup {
  readonly validate: Validate;
  readonly node: unknown;
  readonly required?: boolean;
  readonly dependentOn?: string;
  readonly around?: unknown;
  /** Whether the field, or one it sits in, is excluded, so nothing about it is judged. */
  readonly excluded: boolean;
  /** The value as the rules read it. */
  readonly value: unknown;
  /** The whole input as the rules read it, in a view from the schema's root, or the value. */
  readonly input: unknown;
  /** For a field of a view, the view's whole input, whose objects' entries about the field it runs. */
  readonly whole?: Whole;
  /** For a list's item without a title of its own, the list's. */
  readonly listTitle?: string;
}

/** A view's whole input, with a field's value in its place, and where the field sits in it. */
interface Whole {
  readonly validate: Validate;
  readonly value: unknown;
  readonly at: Position;
  /** The field's path from the view's root. */
  readonly inside: PathKey[];
  /** What is kept of the input, where the field's value is the one the view holds. */
  readonly judged?: Judged;
}

/** What a handle describes: its node, in a view resolved, and where its field stands. */
interface Described {
  readonly node: unknown;
  readonly required?: boolean;
  readonly excluded?: boolean;
  /** Whether an object it sits in is read only. */
  readonly readOnly?: boolean;
  /** The field's value in a view, as the rules read it. */
  readonly value?: unknown;
}

/** What a handle needs from the instance that made it. */
export interface HandleShared {
  /** The SDK instance the schemas come from, or a child of one, whose context they read. */
  readonly sdk: Featurevisor | FeaturevisorChildInstance;
  readonly store: Store;
  /** The instance's options, one object whose members are read each time a handle validates. */
  readonly options: SchemasOptions;
  /**
   * Calls back on every datafile the SDK instance accepts, and every change of
   * its context or sticky values, until the instance closes or the returned
   * function is called.
   */
  readonly listen: (callback: () => void) => () => void;
  /** The frozen lists `dependents` has given, by what they say, so every handle gives the same one for the same. */
  readonly lists: Map<string, ReadonlyArray<string>>;
}

/** How a framework adapts a handle's checks in code and lookups, such as React's kept answers. */
export type CheckWrapper = (owner: CheckOwner, check: CheckFunction) => CheckFunction;

const neverAborted = (() => {
  let signal: AbortSignal | undefined;
  return () => (signal ||= new AbortController().signal);
})();

/** Whether a signal is the one given when a caller gives none, which never aborts. */
export function isNeverAborted(signal: AbortSignal): boolean {
  return signal === neverAborted();
}

export function isPromise(value: unknown): value is Promise<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Promise<unknown>).then === "function"
  );
}

function toResult<T>(value: unknown, issues: SchemaIssue[]): SchemaResult<T> {
  return issues.length > 0 ? { issues } : { value: value as T };
}

/** Checks that have answered with a promise, so the handles they are on always answer with one. */
const answeredLater = new WeakSet<object>();

/** Whether a function is written `async`, so it always answers with a promise. */
function isAsyncFunction(check: unknown): boolean {
  return (
    typeof check === "function" && check.constructor && check.constructor.name === "AsyncFunction"
  );
}

/** A value read outside a view: as a field, which can be absent, or as a schema's own value or a list's item. */
function readAlone(
  node: unknown,
  value: unknown,
  steps: ReadonlyArray<PathStep>,
  reading: Reading,
): unknown {
  const last = steps[steps.length - 1];
  if (!last || last.kind === "index" || last.kind === "items") return reading.read(node, value);
  return childOf(reading.read({ properties: { field: node } }, { field: value }), "field");
}

/** The concrete paths a check's steps reach in a value, with the value at each. */
export function expand(
  value: unknown,
  steps: PathStep[],
  index = 0,
  path: PathKey[] = [],
  found: { path: PathKey[]; value: unknown }[] = [],
): { path: PathKey[]; value: unknown }[] {
  if (value === undefined) return found;
  if (index === steps.length) {
    found.push({ path, value });
    return found;
  }
  const step = steps[index];
  if (step.kind === "items") {
    if (Array.isArray(value))
      value.forEach((item, at) => expand(item, steps, index + 1, [...path, at], found));
    return found;
  }
  if (step.kind === "values") {
    if (value && typeof value === "object" && !Array.isArray(value))
      for (const key of Object.keys(value))
        expand((value as Record<string, unknown>)[key], steps, index + 1, [...path, key], found);
    return found;
  }
  const key = step.kind === "index" ? step.index : step.key;
  // An inherited key, such as `constructor`, is never a field.
  if (value && typeof value === "object" && hasOwn(value, key)) {
    expand(
      (value as Record<string | number, unknown>)[key],
      steps,
      index + 1,
      [...path, key],
      found,
    );
  }
  return found;
}

const parsed = new WeakMap<CheckOwner, { steps: PathStep[]; reads: PathStep[][] }>();

/** A check's path and reads, read once per refinement or source object. */
function parsedPaths(owner: CheckOwner): { steps: PathStep[]; reads: PathStep[][] } {
  let paths = parsed.get(owner);
  if (!paths) {
    paths = {
      steps: parsePath(owner.path || ""),
      reads: ((owner.reads || []) as ReadonlyArray<string>).map(parsePath),
    };
    parsed.set(owner, paths);
  }
  return paths;
}

/** The values a check's `reads` name in an input, so its answer can be kept per what it reads. */
export function readValues(owner: CheckOwner, input: unknown): unknown[][] {
  return parsedPaths(owner).reads.map((steps) =>
    expand(input, steps).map((target) => target.value),
  );
}

/** Whether a source's step covers a handle's: `[]` every index, `*` every key. */
function covers(step: PathStep, own: PathStep): boolean {
  if (step.kind === "items") return own.kind === "items" || own.kind === "index";
  if (step.kind === "values") return own.kind === "values" || own.kind === "key";
  if (step.kind === "key") return own.kind === "key" && own.key === step.key;
  return own.kind === "index" && own.index === step.index;
}

/** Whether steps lead to, around or inside what others do, where `[]` is every index and `*` every key. */
function meets(steps: PathStep[], others: PathStep[]): boolean {
  return steps.every((step, at) => {
    const other = others[at];
    return !other || covers(step, other) || covers(other, step);
  });
}

/** Whether two steps are the same: the same key, the same index, or `[]` with `[]`. */
function sameStep(step: PathStep, other: PathStep | undefined): boolean {
  return (
    !!other &&
    step.kind === other.kind &&
    (step.kind !== "key" || step.key === (other as typeof step).key) &&
    (step.kind !== "index" || step.index === (other as typeof step).index)
  );
}

/** Whether steps start with the given ones, each the same. */
function startsWith(steps: PathStep[], start: PathStep[]): boolean {
  return start.every((step, at) => sameStep(step, steps[at]));
}

/**
 * Where a check's params hold more than JSON values, such as a date, a
 * function, `undefined` or `NaN`, as a path from the params, or undefined
 * where they hold JSON values only.
 */
function notJson(value: unknown, at = "", depth = 0): string | undefined {
  if (value === null || typeof value === "string" || typeof value === "boolean") return undefined;
  if (typeof value === "number") return Number.isFinite(value) ? undefined : at;
  if (depth > 64) return at;
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) {
      const found = notJson(value[index], at, depth + 1);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (!isPlainObject(value)) return at;
  for (const key of Object.keys(value)) {
    const found = notJson(value[key], at === "" ? key : at, depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Whether a lookup found a choice: anything but `undefined`, `null` and `false`. */
function isFound(answer: unknown): boolean {
  return answer !== undefined && answer !== null && answer !== false;
}

/** A suggestion as `search` gives it, frozen: `{ value, ...fields }` or a value alone, and undefined for neither. */
function toSuggestion(item: unknown): SchemaOption | undefined {
  if (!isPlainObject(item)) return item === undefined ? undefined : toOption(item);
  return hasOwn(item, "value") ? toOption(item.value, item) : undefined;
}

/** A looked up choice as `lookup` gives it, frozen, for the value asked for. */
function toLookedUp(answer: unknown, value: unknown): SchemaOption | undefined {
  if (isPlainObject(answer)) return toOption(value, answer);
  return isFound(answer) ? toOption(value) : undefined;
}

/**
 * What a source's function answers, read by `then`, abortable. A function that
 * throws rejects with its error, even when the signal has aborted.
 */
function answerOf<T>(
  call: () => unknown,
  then: (answer: unknown) => T,
  signal: AbortSignal,
): Promise<T> {
  let outcome: unknown;
  try {
    outcome = call();
  } catch (error) {
    return Promise.reject(error);
  }
  return abortable(Promise.resolve(outcome).then(then), signal);
}

/** A promise that rejects when the signal aborts, even if what it waits for never listens. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    // Nobody waits for it any more, so a later failure must not go unhandled.
    promise.then(undefined, () => {});
    return Promise.reject(signal.reason);
  }
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    promise.then(
      (answer) => {
        signal.removeEventListener("abort", abort);
        if (signal.aborted) reject(signal.reason);
        else resolve(answer);
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}

/** What validates for Standard Schema's props, a handle or a framework's wrapper of one. */
interface Validator {
  validate(
    value: unknown,
    options: ValidateOptions,
  ): SchemaResult<unknown> | Promise<SchemaResult<unknown>>;
}

/** A handle's Standard Schema props, whose `validate` reads a signal and a context from `libraryOptions`. */
export function standardProps(handle: Validator): StandardSchemaV1.Props {
  return {
    version: 1,
    vendor: "featurevisor",
    validate: (value, options) => {
      const libraryOptions = (options && options.libraryOptions) || {};
      return handle.validate(value, {
        signal: libraryOptions.signal as AbortSignal | undefined,
        context: libraryOptions.context as Context | undefined,
      }) as StandardSchemaV1.Result<unknown> | Promise<StandardSchemaV1.Result<unknown>>;
    },
  };
}

/** Whether a result has no issues, waiting for a promise when there is one. */
export function validity(
  result: SchemaResult<unknown> | Promise<SchemaResult<unknown>>,
): boolean | Promise<boolean> {
  return isPromise(result) ? result.then((settled) => !settled.issues) : !result.issues;
}

/** A step as a path writes it: its key or index, `[]` for every item, or `*` for every value. */
function stepText(step: PathStep): PathKey {
  return step.kind === "key"
    ? step.key
    : step.kind === "index"
      ? step.index
      : step.kind === "items"
        ? "[]"
        : "*";
}

/** The steps of a concrete path, for finding the field it names in a schema. */
function stepsOf(path: ReadonlyArray<PathKey>): PathStep[] {
  return path.map((part) =>
    typeof part === "number" ? { kind: "index", index: part } : { kind: "key", key: part },
  );
}

/** The title an item without one of its own takes: its list's, or the nearest list's with one where lists nest. */
function listTitleOf(
  node: unknown,
  steps: PathStep[],
  resolve: Resolve,
  walk: Walk | undefined,
): string | undefined {
  if (steps.length > MAX_PATH_STEPS) return undefined;
  for (let end = steps.length - 1; end >= 0; end--) {
    const { kind } = steps[end];
    if (kind !== "index" && kind !== "items") return undefined;
    const list = locate(resolve, node, steps.slice(0, end), undefined, walk);
    const title = list && titleOf(list.node, resolve);
    if (title !== undefined) return title;
  }
  return undefined;
}

/** The key of the open object's value that steps lead to, which its issues carry, and undefined elsewhere. */
function openKeyOf(steps: PathStep[], mpath: ReadonlyArray<string>): string | undefined {
  const last = steps[steps.length - 1];
  return last && last.kind === "key" && mpath[mpath.length - 1] === "*" ? last.key : undefined;
}

/** Shared by every valid answer, which has no issues to list. */
const NO_ISSUES: SchemaEvaluationDetails["issues"] = Object.freeze([]) as never;

/**
 * What a validation of the schema's rules answers for modules: its reason, and
 * each issue by its path, its code and its mutation, never a value or a message.
 */
function validationAnswer(
  run: Run,
  entry: { hash?: string } | undefined,
): { reason: SchemaEvaluationReason; details: SchemaEvaluationDetails } {
  const hash = entry && entry.hash;
  if (!run.failed)
    return {
      reason: entry ? "valid" : "schema_not_found",
      details: { valid: true, hash, issues: NO_ISSUES },
    };
  const issues: SchemaEvaluationDetails["issues"] = [];
  for (const issue of run.issues) {
    const item: SchemaEvaluationDetails["issues"][number] = { path: issue.path, code: issue.code };
    // An entry's key tells apart entries that report at one path. It is authored text, never a value.
    if (issue.code === "refine" && typeof issue.params.refine === "string")
      item.refine = issue.params.refine;
    if (issue.mutation !== undefined) item.mutation = issue.mutation;
    issues.push(item);
  }
  return {
    reason: entry ? "invalid" : "schema_not_found",
    details: { valid: false, hash, issues },
  };
}

/**
 * The issues a field's own node cannot report: those the entries of the
 * objects around it report about the field, or a field inside it, judged on
 * the view's whole input. Their paths start at the field, as its own do.
 */
function entriesAround({ validate, value, at, inside, judged }: Whole, run: Run): void {
  const own: Run = {
    ...run,
    issues: [],
    failed: false,
    shapes: undefined,
    depth: undefined,
    following: undefined,
    trials: undefined,
  };
  // Every field of a form asks for the same input, so where its entries report is found once,
  // and only the fields they report about word them.
  if (judged) {
    if (!judged.entries) {
      const entries = new PathTree();
      validate(value, { ...own, entries }, at);
      judged.entries = entries;
    }
    if (!judged.entries.reaches(inside)) return;
  }
  const around: Run = { ...own, entriesAbove: inside.length };
  validate(value, around, at);
  for (const issue of around.issues) {
    if (issue.code !== "refine" || !isAtOrInside(issue.path, inside)) continue;
    run.issues.push(assignOwn({}, issue, { path: issue.path.slice(inside.length) }) as SchemaIssue);
    run.failed = true;
  }
}

/**
 * A schema's handle, or a field's. Everything it does reads the current
 * datafile when it is used, so it stays right for the life of an application.
 */
export class SchemaHandleImpl {
  readonly key: string;
  private shownPath?: string;
  private standard?: StandardSchemaV1.Props;

  private readonly steps: PathStep[];
  private readonly handles = new Map<string, SchemaHandleImpl>();
  private listed?: { keys: ReadonlyArray<string>; fields: SchemaHandleImpl[] };
  /** The node, in a view resolved, and what members derived from it, until the datafile, or a view's context, changes. */
  private memo?: {
    entry: unknown;
    edition: number;
    context?: number;
    scope?: Context;
    described?: Described;
    made: Map<string, unknown>;
  };

  constructor(
    private readonly shared: HandleShared,
    key: string,
    private readonly getOptions: () => HandleOptions<any, any> | undefined,
    steps: PathStep[] = [],
    private readonly wrapCheck?: CheckWrapper,
    private readonly view?: View,
    /** The context around a hook's handle, for what its keywords read outside a view, which holds its own. */
    private readonly scope?: () => Context | undefined,
    /** The handle a field was asked from, the schema's or a view's. */
    private readonly base?: SchemaHandleImpl,
  ) {
    this.key = key;
    this.steps = steps;
  }

  /**
   * What a hook follows for this handle, whichever provider is around it: the
   * SDK instance it reads, and what that instance's datafile holds for its key.
   */
  get origin() {
    const { sdk, listen, store } = this.shared;
    return { sdk, listen, version: () => store.contextualVersion(this.key) };
  }

  /** The handle as a Standard Schema, made when a library first asks, since a view's field handles are many. */
  get "~standard"(): StandardSchemaV1.Props {
    return this.standard || (this.standard = standardProps(this));
  }

  /**
   * The field's path as written, such as `invites[].email`, with a key a path
   * would read otherwise quoted, such as `labels["member.joined"]`, made when
   * first read.
   */
  get path(): string {
    if (this.shownPath === undefined) this.shownPath = formatSteps(this.steps);
    return this.shownPath;
  }

  /**
   * Where this handle's field sits in its schema, or undefined when the datafile
   * lacks it. In a view, the fields around it read the view's values, with the
   * value being validated in the field's place.
   */
  private locateField(
    value: unknown,
    run: Run,
    root: ReturnType<Store["resolve"]>,
  ): Located | undefined {
    const { store } = this.shared;
    if (!root) return undefined;
    const { view, steps } = this;
    const { reading } = run;
    const inside = view ? steps.slice(view.from) : [];
    // A row far past the end of its list, as a request can name, is judged alone rather than placed.
    const placeable = !!view && canPlace(view.values, inside);
    const given = placeable ? place(view.values, inside, value) : view && view.values;
    const holdsEntries = placeable && store.holdsEntries(this.key);
    // Reading the input and judging its entries cost as much as the whole form, so the fields that
    // hold the view's values share them. A field's own object is handed on to the caller, which can
    // change it, so it is read for itself.
    const judged =
      view && (reading || holdsEntries) && given === view.values && !isObject(value)
        ? this.judgedOf(view, run.sources.info.context, root.node, reading)
        : undefined;
    const values = judged ? judged.values : view && this.readView(root.node, given, reading);
    const walk = view
      ? { value: values, from: view.from, adjust: adjuster(run.match, true, run.matched) }
      : this.plainWalk(run.match, true, run.matched);
    const field = locate(store.resolve, root.node, steps, undefined, walk);
    if (!field) return undefined;
    const { node } = field;
    // A path that names one place in a view has been read there. Any other is read alone.
    const placed = placeable && inside.every(({ kind }) => kind === "key" || kind === "index");
    const own = !reading ? value : placed ? field.value : readAlone(node, value, steps, reading);
    // The entries of the objects around a field judge the view's whole input, as validating it would.
    const start =
      holdsEntries && placed && inside.length > 0
        ? view.from === 0
          ? { node: root.node, mpath: [], scopes: [] }
          : locate(store.resolve, root.node, steps.slice(0, view.from))
        : undefined;
    const whole: Whole | undefined = start && {
      validate: store.resolve.compile(start.node),
      value: values,
      at: { path: [], mpath: start.mpath, scopes: start.scopes },
      inside: inside.map((step) =>
        step.kind === "index" ? step.index : (step as { key: string }).key,
      ),
      judged,
    };
    return {
      validate: store.resolve.compile(node),
      node,
      mpath: field.mpath,
      scopes: field.scopes,
      // An optional object the input does not hold, or that holds no values once read, asks for
      // none of its fields, as validating the whole input does not.
      required: field.required && !(placed && inside.length > 1 && field.around === undefined),
      dependentOn: field.dependentOn,
      around: field.around,
      excluded: field.excluded,
      value: own,
      input: this.inRootView() ? values : own,
      whole,
      listTitle: listTitleOf(root.node, steps, store.resolve, walk),
    };
  }

  /** The node as the datafile holds it, whose every mutation and issue says what its rules read. */
  private written(): unknown {
    const { resolve } = this.shared.store;
    const root = resolve(this.key);
    const field = root && locate(resolve, root.node, this.steps);
    return field && field.node;
  }

  /**
   * How a handle outside a view walks: with the mutations whose conditions read
   * no input, answered by `match` in the schema's evaluation, or with those that
   * always apply where nothing answers. Undefined for a schema with neither.
   */
  private plainWalk(match?: Matcher, failClosed = false, matched?: unknown[]): Walk | undefined {
    const { store } = this.shared;
    if (match && store.contextMutates(this.key))
      return {
        value: undefined,
        from: 0,
        adjust: adjuster(contextOnly(match), failClosed, matched),
        open: true,
      };
    return store.alwaysChanges(this.key)
      ? { value: undefined, from: 0, adjust: always, open: true }
      : undefined;
  }

  /** A view's values as the rules read them, from the handle `withInput` was called on. */
  private readView(root: unknown, values: unknown, reading: Reading | undefined): unknown {
    if (!reading) return values;
    const { from } = this.view!;
    const start =
      from === 0
        ? { node: root }
        : locate(this.shared.store.resolve, root, this.steps.slice(0, from));
    return start ? reading.read(start.node, values) : values;
  }

  /**
   * The node this handle describes, in a view with the matching mutations
   * applied at every depth, and whether the object it sits in requires it. With
   * `open`, it keeps every variant, whichever one the view's values say.
   */
  private describe(view?: View, reads = false, open = false): Described | undefined {
    const { store } = this.shared;
    const root = store.resolve(this.key);
    if (!root) return undefined;
    if (!view) {
      const described = (scope?: Scope) => {
        const walk = this.plainWalk(scope && scope.match);
        const field = locate(store.resolve, root.node, this.steps, undefined, walk);
        if (!field || !(reads || walk)) return field;
        const { node, required, excluded, readOnly } = field;
        return {
          node: resolveTree(
            node,
            undefined,
            walk ? walk.adjust : unchanged,
            store.resolve,
            reads ? scope!.read : undefined,
            undefined,
            true,
          ),
          required,
          excluded,
          readOnly,
        };
      };
      // What its keywords read, and the mutations that read the context alone, follow the
      // context around it, with no condition that reads the input matched.
      return reads || store.contextMutates(this.key)
        ? store.read(this.key, this.scope && this.scope(), described)
        : described();
    }
    // A view's mutations match in the schema's evaluation, with the view's context.
    return store.read(this.key, view.context, (scope) => {
      const adjust = adjustOnce(adjuster(scope.match), this.sharedOf(view).adjusted);
      const field = locate(store.resolve, root.node, this.steps, undefined, {
        value: this.valuesOf(view, root.node, adjust),
        from: view.from,
        adjust,
      });
      return field
        ? {
            node: resolveTree(
              field.node,
              field.value,
              adjust,
              store.resolve,
              reads ? scope.read : undefined,
              field.around,
              open || field.open,
            ),
            required: field.required,
            excluded: field.excluded,
            readOnly: field.readOnly,
            value: field.value,
          }
        : undefined;
    });
  }

  /** What a view's handles share, made again once the datafile or the context has changed. */
  private sharedOf(view: View): ViewShared {
    const { store } = this.shared;
    const entry = store.entry(this.key);
    const version = `${store.contextVersion()} ${store.api.getRevision()}`;
    if (!view.shared || view.shared.entry !== entry || view.shared.version !== version)
      view.shared = { entry, version, adjusted: new WeakMap() };
    return view.shared;
  }

  /** What a view keeps of its own values for validating, made again when a module gives another context. */
  private judgedOf(
    view: View,
    context: Context,
    root: unknown,
    reading: Reading | undefined,
  ): Judged {
    const shared = this.sharedOf(view);
    const { judged } = shared;
    if (judged && sameValues(judged.context, context)) return judged;
    return (shared.judged = { context, values: this.readView(root, view.values, reading) });
  }

  /** A view's values as its rules read them, read once for all its handles. */
  private valuesOf(view: View, root: unknown, adjust: Adjust): unknown {
    const { store } = this.shared;
    if (!store.readsInput(this.key)) return view.values;
    const shared = this.sharedOf(view);
    if (!shared.read)
      shared.read = { values: this.readView(root, view.values, readingOf(adjust, store.resolve)) };
    return shared.read.values;
  }

  /**
   * What a handle says of its schema, kept until the datafile, the context or
   * the scope changes. `make` gets the node as the view describes it, which is
   * worked out once and only for what reads it, so `reads`, `dependents` and
   * `progress`, which read the schema as written, never pay for it.
   */
  private derive<T>(
    kind: string,
    make: (node: unknown, resolve: Resolve, required?: boolean, described?: Described) => T,
    describes = true,
  ): T | undefined {
    const { store } = this.shared;
    const entry = store.entry(this.key);
    if (!entry) return undefined;
    const edition = store.edition();
    const reads = store.readsValues(this.key);
    // A handle outside a view follows the context too where mutations read it alone.
    const follows = reads || store.contextMutates(this.key);
    const context = this.view || follows ? store.contextVersion() : undefined;
    const scope = follows && !this.view && this.scope ? this.scope() : undefined;
    let memo = this.memo;
    if (
      !memo ||
      memo.entry !== entry ||
      memo.edition !== edition ||
      memo.context !== context ||
      memo.scope !== scope
    )
      memo = this.memo = {
        entry,
        edition,
        context,
        scope,
        made: new Map(),
      };
    const { made } = memo;
    if (made.has(kind)) return made.get(kind) as T;
    if (describes && !("described" in memo)) memo.described = this.describe(this.view, reads);
    const { described } = memo;
    const found = make(
      described && described.node,
      store.resolve,
      described && described.required,
      described,
    );
    made.set(kind, found);
    return found;
  }

  /**
   * The checks in code this handle runs, its sources' lookups first, then its
   * refinements: its own options', or a field's share of them.
   */
  private checks(): Check[] {
    const options = this.getOptions();
    // A handle from `s.get(key)` has no options, and so no checks to work out.
    if (!options || (!options.refine?.length && !options.optionSources?.length)) return NO_CHECKS;
    const checks: Check[] = [];
    const add = (owner: CheckOwner, kind: Check["kind"]) => {
      const { steps, reads } = parsedPaths(owner);
      if (this.steps.length === 0) {
        checks.push({ owner, kind, steps, reads });
        return;
      }
      // A field's handle carries the checks at or inside it. One that reads other
      // fields needs the whole input, which only a view from the schema's root holds,
      // unless it reads only inside the field, where the issues it is matched against are.
      const whole = this.inRootView();
      if (steps.length < this.steps.length) return;
      if (!whole && !reads.every((read) => startsWith(read, this.steps))) return;
      // A check's `[]` and `*` reach every item and value, so one at an index or a key too.
      const inside = this.steps.every((own, index) => covers(steps[index], own));
      if (inside)
        checks.push({
          owner,
          kind,
          steps: steps.slice(this.steps.length),
          reads: whole ? reads : reads.map((read) => read.slice(this.steps.length)),
        });
    };
    for (const source of options?.optionSources || [])
      if (typeof source.lookup === "function") add(source as OptionSource, "lookup");
    for (const refinement of options?.refine || []) add(refinement, "refine");
    return checks;
  }

  /** The values of the view this handle belongs to, for hooks that key work by them, or undefined outside one. */
  viewValues(): unknown {
    return this.view && this.view.values;
  }

  /** Whether this is a field's handle in a view taken at the schema's root, whose values are the whole input. */
  private inRootView(): boolean {
    return this.steps.length > 0 && this.view !== undefined && this.view.from === 0;
  }

  /**
   * The option source for this handle's field, the first whose path names it,
   * or names the items of the array it is, that has the function asked for.
   */
  private source(has: "search" | "lookup"): OptionSource | undefined {
    for (const source of this.getOptions()?.optionSources || []) {
      if (typeof source[has] !== "function") continue;
      const { steps } = parsedPaths(source as OptionSource);
      const own = this.steps;
      const exact = steps.length === own.length;
      const holder = steps.length === own.length + 1 && steps[own.length].kind === "items";
      if ((exact || holder) && own.every((step, index) => covers(steps[index], step)))
        return source as OptionSource;
    }
    return undefined;
  }

  /**
   * Runs `callback` with a run in the schema's evaluation, so modules see it
   * and its conditions read the context they leave.
   */
  private evaluated<T>(given: Context | undefined, callback: (run: Run) => T): T {
    return this.shared.store.read(this.key, this.contextFor(given), (scope) =>
      callback(this.run(scope)),
    );
  }

  /**
   * Validates `value` against the schema's rules in the schema's evaluation as an
   * answer, so modules see the validation through every phase and observers count
   * it, and answers from what comes back: `valid` drops the rules' issues, and an
   * evaluation that failed, or `invalid` with no issue to show, fails the value
   * closed, since no value can be shown to meet rules that could not be read.
   * `read` is the value as the rules judged it, which is what a valid one answers with:
   * a field that does not apply is never judged, so it is never handed on either.
   */
  private answered(
    given: Context | undefined,
    value: unknown,
  ): { run: Run; located?: Located; read: unknown } {
    const { store } = this.shared;
    let run: Run | undefined;
    let located: Located | undefined;
    let read = value;
    const evaluation = store.evaluate(this.key, this.contextFor(given), (scope) => {
      const root = store.resolve(this.key);
      run = this.run(scope);
      located = this.applyRules(value, run, root);
      if (located && run.reading) read = run.reading.settled(located.node, located.value);
      return validationAnswer(run, root && (root.node as DatafileSchema));
    });
    if (!run) run = this.run({ ...UNREAD, context: this.contextFor(given) || {} });
    if (evaluation.reason === "valid") {
      if (run.issues.length) run.issues.length = 0;
    } else if (evaluation.reason === "error" || run.issues.length === 0) {
      run.issues.length = 0;
      located = undefined;
      report(run, { path: [], mpath: [], scopes: [] }, "refineError", {});
      translate(run);
    }
    return { run, located, read };
  }

  /** The context a call evaluates with: a view's, with one given to the call merged over it. */
  private contextFor(given: Context | undefined): Context | undefined {
    const own = this.view && this.view.context;
    return own ? (given ? assignOwn({}, own, given) : own) : given;
  }

  private run(scope: Scope): Run {
    const { store, options: instance } = this.shared;
    const matched: unknown[] = [];
    return {
      schema: this.key,
      issues: [],
      failed: false,
      match: scope.match,
      read: scope.read,
      unsupported: scope.unsupported,
      matched,
      reading: store.readsInput(this.key)
        ? readingOf(adjuster(scope.match, true, matched), store.resolve)
        : undefined,
      sources: {
        form: nestFormMessages(this.getOptions()?.messages),
        app: instance.messages,
        info: { context: scope.context },
      },
      translate: instance.translate,
    };
  }

  /** The schema's own rules, without checks in code. */
  validateRules(value: unknown, options: ValidateOptions = {}): SchemaResult<unknown> {
    const { run, read } = this.answered(options.context, value);
    return toResult(read, run.issues);
  }

  private applyRules(
    value: unknown,
    run: Run,
    root: ReturnType<Store["resolve"]>,
  ): Located | undefined {
    const { store } = this.shared;
    const located = this.locateField(value, run, root);
    if (!located) {
      // A field the schema lacks is not a schema the datafile lacks.
      if (!store.entry(this.key)) store.reportMissing(this.key);
      const position: Position = { path: [], mpath: [], scopes: [] };
      report(
        run,
        position,
        "schemaNotFound",
        this.steps.length === 0 ? { schema: this.key } : { schema: this.key, field: this.path },
      );
    } else if (located.excluded) {
      // Whatever it holds, what does not apply is not judged.
    } else if (located.value === undefined && this.steps.length > 0) {
      // A field validated alone, as form libraries' field validators do, is absent, and fails only if required.
      if (located.required) {
        // A key an open object requires is worded by its own key, as validating the whole value
        // words it, while its value's rules are worded by `"*"`.
        const openKey = openKeyOf(this.steps, located.mpath);
        report(
          run,
          openKey !== undefined
            ? missingField(
                [],
                [...located.mpath.slice(0, -1), openKey],
                located.scopes,
                undefined,
                store.resolve,
              )
            : missingField([], located.mpath, located.scopes, located.node, store.resolve),
          "required",
          missingParams(this.name as string, located.dependentOn),
        );
      }
    } else {
      // A value of an open object carries its key in its issues, as validating the whole value does.
      located.validate(located.value, run, {
        path: [],
        mpath: located.mpath,
        scopes: located.scopes,
        around: located.around,
        listTitle: located.listTitle,
        valueKey: openKeyOf(this.steps, located.mpath),
      });
    }
    if (located && !located.excluded && located.whole) entriesAround(located.whole, run);
    // Last, once mutations have named their issues.
    translate(run);
    return located;
  }

  /** Whether the handle has checks in code, which can make validation wait for an answer. */
  hasChecks(): boolean {
    return this.checks().length > 0;
  }

  /**
   * Whether a check of the handle can wait, so it answers with a promise every
   * time, also when the rules fail first and no check runs: a lookup, a
   * refinement written `async`, or one that has answered with a promise before.
   */
  private waits(): boolean {
    const options = this.getOptions();
    if (!options) return false;
    for (const source of options.optionSources || [])
      if (typeof source.lookup === "function") return true;
    for (const refinement of options.refine || [])
      if (isAsyncFunction(refinement.check) || answeredLater.has(refinement)) return true;
    return false;
  }

  validate(
    value: unknown,
    options: ValidateOptions = {},
  ): SchemaResult<unknown> | Promise<SchemaResult<unknown>> {
    checkOptions("validate", options, VALIDATE_OPTIONS);
    if (!this.waits()) return this.judge(value, options);
    // A handle that answers with a promise rejects it for an error before any check
    // runs too, such as one the instance's message function throws.
    try {
      return Promise.resolve(this.judge(value, options));
    } catch (error) {
      return Promise.reject(error);
    }
  }

  /** The rules in the schema's evaluation, then checks in code after it. */
  private judge(
    value: unknown,
    options: ValidateOptions,
  ): SchemaResult<unknown> | Promise<SchemaResult<unknown>> {
    const { run, located, read } = this.answered(options.context, value);
    const checks = located ? this.checks() : [];
    return checks.length === 0
      ? toResult(read, run.issues)
      : this.runChecks(read, options, run, located!, checks);
  }

  /** Checks in code after the rules, each where the rules found nothing, with each check's issues in its place. */
  private runChecks(
    read: unknown,
    options: ValidateOptions,
    run: Run,
    located: Located,
    checks: Check[],
  ): SchemaResult<unknown> | Promise<SchemaResult<unknown>> {
    const context = run.sources.info.context;
    const signal = options.signal || neverAborted();

    const ruleIssues = run.issues.slice();
    // In a view from the root, a field's checks see the whole input with the value in its place,
    // as they would validating the schema, and the issues of the fields they read hold them back.
    const whole = this.inRootView();
    const { input } = located;
    let found: SchemaIssue[] | undefined;
    const readIssues = () =>
      (found ||= whole ? this.rootRuleIssues(input, options.context) : ruleIssues);
    const refused = new PathTree();
    for (const issue of ruleIssues) refused.add(issue.path);
    // Each check's issues keep their place, whatever order answers arrive in.
    const slots: SchemaIssue[][] = [];
    const pending: Promise<void>[] = [];
    // What runs for each place a check's path reaches, in the order the checks are given.
    const jobs: Array<{
      run: () => unknown;
      settle: (answer: unknown) => boolean;
      broke: (error: unknown) => void;
      owner: CheckOwner;
      key: string;
    }> = [];

    // A check runs only for a field the value's rules have now, so none runs in a variant the
    // context does not offer, as none runs behind a rule issue.
    const { resolve } = this.shared.store;
    const walk = { value: located.value, from: 0, adjust: adjuster(run.match, false, run.matched) };
    const applies = (path: PathKey[]) => {
      if (path.length === 0) return true;
      const field = locate(resolve, located.node, stepsOf(path), located, walk);
      return !!field && !field.excluded;
    };

    for (const { owner, kind, steps, reads } of checks) {
      const own = (
        kind === "refine" ? (owner as Refinement).check : (owner as OptionSource).lookup!
      ) as CheckFunction;
      const check = this.wrapCheck ? this.wrapCheck(owner, own) : own;
      // An issue in a field the check reads holds back every target, so it is looked for once.
      if (reads.some((read) => readIssues().some((issue) => matchesSteps(issue.path, read))))
        continue;
      // A check sees what the rules do, so none runs for a field that is excluded or blank.
      for (const target of located.excluded ? [] : expand(located.value, steps)) {
        if (refused.reaches(target.path)) continue;
        if (!applies(target.path)) continue;

        const slot: SchemaIssue[] = [];
        slots.push(slot);
        const fail = (code: "refine" | "enum" | "refineError", params?: unknown) =>
          this.reportCheck(run, located, slot, code, owner, kind, target.path, params);
        // A check that throws or rejects fails closed, and says why once, unless aborting made it.
        const broke = (error: unknown) => {
          if (!signal.aborted)
            this.shared.store.resolve.fail({
              code: "schema_check_error",
              schema: this.key,
              check: owner.key,
              path: owner.path || "",
              error,
            });
          fail("refineError");
        };
        jobs.push({
          owner,
          key: JSON.stringify(target.path),
          run: () => check(target.value, { input, context, signal }),
          broke,
          // A refinement passes with `true`, and fails with `false` or `{ params }` for its message.
          // A lookup passes when it finds a choice, and `enum` reports one it does not. Wording the
          // issue is the application's, so an error it throws reaches the caller, as a rule's does.
          settle: (answer) => {
            if (kind === "refine" ? answer === true : isFound(answer)) return true;
            const params = kind === "refine" && isPlainObject(answer) ? answer.params : undefined;
            // An issue's params hold JSON values only, so every SDK and a server's response can carry them.
            const stray = params === undefined ? undefined : notJson(params);
            if (stray === undefined) fail(kind === "refine" ? "refine" : "enum", params);
            else
              broke(
                new TypeError(
                  `Check "${owner.key}" gave params that hold more than JSON values, at ${stray}.`,
                ),
              );
            return false;
          },
        });
      }
    }

    // A validation already aborted asks nothing that can answer later, such as an API, and
    // rejects, since without its checks it cannot say the value passes. Checks that answer at
    // once cost nothing, so a handle of only those answers as ever.
    if (jobs.length > 0 && signal.aborted && this.waits()) throw signal.reason;

    // Checks on one place run in order and stop at the first that fails, so a typo the first
    // finds is never sent to the API the second asks. Places run side by side.
    const places = new Map<string, typeof jobs>();
    for (const job of jobs) {
      const place = places.get(job.key);
      if (place) place.push(job);
      else places.set(job.key, [job]);
    }
    places.forEach((place) => {
      const from = (index: number): Promise<void> | void => {
        for (let at = index; at < place.length; at++) {
          const job = place[at];
          let outcome: unknown;
          try {
            outcome = job.run();
          } catch (error) {
            job.broke(error);
            return;
          }
          if (isPromise(outcome)) {
            answeredLater.add(job.owner);
            return outcome.then(
              (answer) => (job.settle(answer) && !signal.aborted ? from(at + 1) : undefined),
              job.broke,
            );
          }
          if (!job.settle(outcome)) return;
        }
      };
      let chain: Promise<void> | void;
      try {
        chain = from(0);
      } catch (error) {
        // Nobody waits for the places already asked any more, whose issues can fail to be worded too.
        for (const asked of pending) asked.then(undefined, () => {});
        throw error;
      }
      if (chain) pending.push(chain);
    });

    // In a loop, since spreading every slot into one call fails past about 100,000 of them.
    const finish = () => {
      for (const slot of slots) for (const issue of slot) ruleIssues.push(issue);
      return toResult<unknown>(read, ruleIssues);
    };
    // Checks that answered at once have nothing left to abort. Wording an issue can throw
    // too, such as in a translator, which rejects the validation.
    return pending.length === 0 ? finish() : abortable(Promise.all(pending).then(finish), signal);
  }

  /**
   * Issues of an application's own, such as those a form action's function
   * answers with, as validation words its issues last: through the instance's
   * `translate`, with the context, so a key with params becomes text.
   */
  wordIssues(
    given: ReadonlyArray<{
      readonly path: ReadonlyArray<PathKey>;
      readonly message: string;
      readonly code?: string;
      readonly params?: Readonly<Record<string, unknown>>;
    }>,
    context?: Context,
    /** The value the issues are about, whose mutations can bring the fields they name. */
    value?: unknown,
  ): SchemaIssue[] {
    return this.evaluated(context, (run) =>
      given.map((own) => {
        const params: Record<string, unknown> = assignOwn({}, own.params);
        // The field's title, as validation's issues carry it, and its placeholders filled in.
        const title = this.titleAt(own.path, value, run);
        if (title !== undefined) params.title = title;
        const issue = {
          message: fillTemplate(own.message, params),
          path: own.path.slice(),
          code: (own.code ?? "custom") as SchemaIssue["code"],
          params,
          schema: this.key,
        } as SchemaIssue;
        const said = run.translate ? run.translate(issue, run.sources.info) : undefined;
        return typeof said === "string" ? { ...issue, message: said } : issue;
      }),
    );
  }

  /**
   * The title of the field at a path relative to this handle, under the
   * mutations the value matches, or for a list's item without one, the
   * nearest list's, as validation's issues take it.
   */
  private titleAt(path: ReadonlyArray<PathKey>, value: unknown, run: Run): string | undefined {
    const { resolve } = this.shared.store;
    const root = resolve(this.key);
    if (!root) return undefined;
    const steps = [...this.steps, ...stepsOf(path)];
    const walk = { value, from: this.steps.length, adjust: adjuster(run.match) };
    const field = locate(resolve, root.node, steps, undefined, walk);
    return (field && titleOf(field.node, resolve)) ?? listTitleOf(root.node, steps, resolve, walk);
  }

  /** The schema's own rules on a whole input, untranslated, for knowing which fields have issues. */
  private rootRuleIssues(input: unknown, context: Context | undefined): SchemaIssue[] {
    const root = this.shared.store.resolve(this.key);
    if (!root) return [];
    return this.evaluated(context, (run) => {
      root.validate(input, run, { path: [], mpath: [], scopes: [] });
      return run.issues;
    });
  }

  private reportCheck(
    run: Run,
    located: { node: unknown; value: unknown } & MessageLookup,
    slot: SchemaIssue[],
    code: "refine" | "enum" | "refineError",
    owner: CheckOwner,
    kind: Check["kind"],
    path: PathKey[],
    /** What a refinement that failed gave for its message, never over `refine` or `title`. */
    given?: unknown,
  ): void {
    const { resolve } = this.shared.store;
    const steps = stepsOf(path);
    // The field as the value's mutations leave it, as the rules' issues name it, so one a mutation adds has its title.
    const walk = {
      value: located.value,
      from: 0,
      adjust: adjuster(run.match, false, run.matched),
    };
    const field = locate(resolve, located.node, steps, located, walk);
    const listTitle =
      listTitleOf(located.node, steps, resolve, walk) ??
      (path.every((part) => typeof part === "number") ? located.listTitle : undefined);
    const at: Position = field
      ? {
          path,
          mpath: field.mpath,
          scopes: field.scopes,
          title: titleOf(field.node, resolve) ?? listTitle,
          valueKey: openKeyOf([...this.steps, ...steps], field.mpath),
        }
      : { path, mpath: [...located.mpath, ...path.map(String)], scopes: located.scopes };
    const own = code === "refineError" ? undefined : owner.message;
    const extra: Record<string, unknown> = {};
    if (isPlainObject(given))
      for (const name of Object.keys(given))
        if (name !== "refine" && name !== "title") setOwn(extra, name, given[name]);
    const params =
      kind === "refine" ? assignOwn(extra, { refine: owner.key }) : { optionSource: owner.key };
    const before = run.issues.length;
    report(run, at, code, params, own);
    translate(run, before);
    slot.push(...run.issues.splice(before));
  }

  isValid(value: unknown, options?: ValidateOptions): boolean | Promise<boolean> {
    checkOptions("isValid", options, VALIDATE_OPTIONS);
    return validity(this.validate(value, options));
  }

  parse(value: unknown, options?: ValidateOptions): unknown {
    checkOptions("parse", options, VALIDATE_OPTIONS);
    return parseResult(this.key, this.validate(value, options));
  }

  /**
   * Calls back when the handle's version changes: with a datafile that changes
   * the schema, and with a change of the context or sticky values its rules read.
   */
  subscribe(listener: () => void): () => void {
    let version = this.version;
    return this.shared.listen(() => {
      const next = this.version;
      if (next === version) return;
      version = next;
      listener();
    });
  }

  field(path: string | number): SchemaHandleImpl {
    if (typeof path === "number") {
      // A row's index, as a path writes it, which every SDK holds in a 32 bit integer.
      if (!Number.isInteger(path) || path < 0 || path > MAX_INDEX)
        throw new TypeError(
          `field takes a path as text, or a row's index as a whole number from 0 to ${MAX_INDEX}, not ${path}.`,
        );
      path = String(path);
    } else if (typeof path !== "string")
      throw new TypeError(
        `field takes a path as text, or a row's index as a whole number, not ${path === null ? "null" : typeof path}.`,
      );
    const text = path;
    return this.handle(text, () => parsePath(text));
  }

  /**
   * The handle for one of an object's fields by its key, the same handle `field`
   * gives when the key reads as itself, and its own for a key such as `a.b`,
   * `*` or `2024`, which a path would read otherwise.
   */
  child(key: string): SchemaHandleImpl {
    return readsAsKey(key)
      ? this.field(key)
      : this.handle(`\u0000${key}`, () => [{ kind: "key", key }]);
  }

  private handle(id: string, steps: () => PathStep[]): SchemaHandleImpl {
    let field = this.handles.get(id);
    if (!field) {
      const base = this.base || this;
      const own = [...this.steps, ...steps()];
      // The handle the fields are asked from keeps each by its path, so `field("rows").field(1)`
      // is the one `field("rows.1")` gives.
      const path = formatSteps(own.slice(base.steps.length));
      field = base.handles.get(path);
      if (!field) {
        field = new SchemaHandleImpl(
          this.shared,
          this.key,
          this.getOptions,
          own,
          this.wrapCheck,
          this.view,
          this.scope,
          base,
        );
        base.keep(path, field);
      }
      this.keep(id, field);
    }
    return field;
  }

  /** Keeps a field's handle. One handle can be asked for any row a request names, so what it keeps is bounded. */
  private keep(id: string, field: SchemaHandleImpl): void {
    if (this.handles.size >= MAX_FIELD_HANDLES) this.handles.clear();
    this.handles.set(id, field);
  }

  /** Its own key in the object it sits in, such as `city`, or an empty string for the schema itself. */
  get name(): string {
    const step = this.steps[this.steps.length - 1];
    return step ? String(stepText(step)) : "";
  }

  /**
   * The same handle with an input, such as the values a form has so far: its
   * members describe the rules with every mutation whose conditions match that
   * input, and the context, applied at every depth.
   */
  withInput(input: unknown, options: ViewOptions = {}): SchemaHandleImpl {
    checkOptions("withInput", options, VIEW_OPTIONS);
    const { view } = this;
    // A view made from a view keeps its context, under what this one is given.
    const context =
      view && view.context ? { ...view.context, ...options.context } : options.context;
    // A field of a view keeps the view's whole input, with this field's value replaced, so the
    // mutations around it still see the rest. One that names no single place starts at itself.
    const inside = view ? this.steps.slice(view.from) : [];
    const placed =
      view &&
      inside.every(({ kind }) => kind === "key" || kind === "index") &&
      canPlace(view.values, inside);
    return new SchemaHandleImpl(
      this.shared,
      this.key,
      this.getOptions,
      this.steps,
      this.wrapCheck,
      placed
        ? { values: place(view.values, inside, input), context, from: view.from }
        : { values: input, context, from: this.steps.length },
    );
  }

  /**
   * The fields, relative to this handle, that its mutations' and issues'
   * conditions read, and on the schema's handle what its checks in code and
   * option sources say they read.
   */
  get reads(): ReadonlyArray<string> {
    const own =
      this.derive(
        "reads",
        (_node, resolve) => Object.freeze(readsOf(this.written(), resolve)),
        false,
      ) || EMPTY_LIST;
    const checked: string[] = [];
    for (const { reads } of this.checkPaths()) checked.push(...reads.map(canonicalRead));
    const extra = checked.filter(
      (read, at) => own.indexOf(read) === -1 && checked.indexOf(read) === at,
    );
    if (extra.length === 0) return own;
    // The same list while the checks read the same fields, so it works in dependencies.
    const key = extra.join("\n");
    if (!this.readsKept || this.readsKept.own !== own || this.readsKept.key !== key)
      this.readsKept = { own, key, list: Object.freeze([...own, ...extra]) };
    return this.readsKept.list;
  }

  private readsKept?: { own: ReadonlyArray<string>; key: string; list: ReadonlyArray<string> };

  /** The field each check of the schema's handle is on, and what it says it reads. */
  private checkPaths(): Array<{ steps: PathStep[]; reads: PathStep[][] }> {
    const options = this.getOptions();
    if (this.steps.length > 0 || !options) return [];
    return [...(options.optionSources || []), ...(options.refine || [])].map((owner) =>
      parsedPaths(owner as CheckOwner),
    );
  }

  /**
   * The hash the build wrote for the schema, which names the rules that
   * answer, or undefined when the datafile has no such schema. A field's
   * handle gives its schema's.
   */
  get hash(): string | undefined {
    const entry = this.shared.store.entry(this.key);
    return entry ? entry.hash : undefined;
  }

  /** Text that changes whenever the same value could validate otherwise. */
  get version(): string {
    const { store } = this.shared;
    const context = this.view ? this.view.context : this.scope && this.scope();
    const version = store.contextualVersion(this.key, context);
    return typeof version === "string" ? version : `${store.api.getRevision()}`;
  }

  /**
   * The fields, relative to this handle, whose rules read the field at `path`,
   * so a form validates them again when it changes: where a mutation's or an
   * issue entry's conditions read it, the fields that mutation changes and the
   * field that entry reports at, matching now or not. A field told of what is
   * inside it, such as a list whose items may not repeat, is one of what is
   * inside. A row's path, such as `items.2.room`, gives that row's fields,
   * `items.2.price`, and a key of an open object that key's. The same frozen
   * list while it says the same, from a view too, so it can be a memoized
   * field's prop.
   */
  dependents(path: string): ReadonlyArray<string> {
    const own = parsePath(path);
    // No form holds a field so deep, so a path a request makes up costs nothing.
    if (own.length > MAX_PATH_STEPS) return EMPTY_LIST;
    const known = this.derive(
      "dependents",
      (_node, resolve) => dependentsOf(this.written(), resolve),
      false,
    );
    const general = withOpenKeys(own, this.written(), this.shared.store.resolve);
    const read = canonicalRead(general);
    const canonical = parsePath(read);
    const within = (inner: string) =>
      inner.length > read.length &&
      inner.lastIndexOf(read, 0) === 0 &&
      (inner[read.length] === "." || inner[read.length] === "[") &&
      startsWith(parsePath(inner), canonical);
    const outside = (dependent: string) => !startsWith(parsePath(dependent), own);
    const named = (index: Map<string, Set<string>>): string[] => {
      const at = (key: string) =>
        Array.from(index.get(key) || [], (target) => placeDependent(target, key, own));
      // A change inside what a rule reads changes what it reads, so what reads around this field
      // is a dependent too, the nearest first and never the whole value. Only the prefixes are
      // looked up, not the whole index.
      const around: string[] = [];
      for (let length = own.length - 1; length > 0; length--)
        around.push(...at(canonicalRead(general.slice(0, length))));
      // A change here changes everything inside it, so what reads a field inside is a dependent
      // too, except the fields at or inside this one, which validating it covers.
      const inner: string[] = [];
      index.forEach((_targets, key) => {
        if (within(key)) inner.push(...at(key));
      });
      const self = formatSteps(own);
      return Array.from(
        new Set([
          ...at(read).filter((target) => target !== self),
          ...[...around, ...inner].filter(outside),
        ]),
      );
    };
    const list = known ? named(known.index) : [];
    // What a check in code or an option source reads makes its field one to validate again, named
    // as the check names it. One that reads its own field across rows or keys, such as a unique
    // email, makes the fields of the others dependents. A check can name any one row or key, which
    // a schema's rules cannot, so its paths are compared by step.
    const checks = this.checkPaths();
    if (checks.length > 0) {
      const changed = list.map(parsePath);
      const reached = known ? named(known.reaching).map(parsePath) : [];
      // A check also waits while a field it reads, or its own, is malformed, so what changes the
      // rules there changes its answer.
      const waitsFor = (steps: PathStep[]) =>
        changed.some((field) => field.length >= steps.length && meets(steps, field)) ||
        reached.some((field) => meets(steps, field));
      // Asked for every row or key at once, the field of the others is the field itself.
      const others = own.some(({ kind }) => kind === "items" || kind === "values") && read;
      for (const { steps, reads } of checks) {
        const target = formatSteps(steps);
        if (list.indexOf(target) !== -1 || !(outside(target) || target === others)) continue;
        if (
          reads.some((at) => meets(at, own) || waitsFor(at)) ||
          (steps.length < own.length && meets(steps, own)) ||
          waitsFor(steps)
        )
          list.push(target);
      }
    }
    if (list.length === 0) return EMPTY_LIST;
    const { lists } = this.shared;
    const key = JSON.stringify(list);
    const kept = lists.get(key);
    if (kept) return kept;
    // The oldest goes first, so a path a request names never grows it without bound.
    if (lists.size >= MAX_LISTS) lists.delete(lists.keys().next().value!);
    lists.set(key, Object.freeze(list));
    return list;
  }

  /**
   * Every field required now, relative to this handle, under the mutations
   * that match its input and context, inside the objects and rows the input
   * holds, by dots with each row's index, and those of them without a value.
   * It describes, and validates nothing. Without an input, the fields the
   * value itself requires, all missing.
   */
  get progress(): Progress {
    return (
      this.derive(
        "progress",
        () => {
          const { store } = this.shared;
          const root = store.resolve(this.key);
          if (!root) return NO_PROGRESS;
          const view = this.view;
          return store.read(this.key, view && view.context, (scope) => {
            const matching = adjuster(scope.match);
            const adjust = view ? adjustOnce(matching, this.sharedOf(view).adjusted) : matching;
            const walk = view
              ? { value: this.valuesOf(view, root.node, adjust), from: view.from, adjust }
              : undefined;
            const field = locate(store.resolve, root.node, this.steps, undefined, walk);
            if (!field) return NO_PROGRESS;
            const result = progressOf(
              field.node,
              view ? field.value : {},
              adjust,
              store.resolve,
              scope.read,
            );
            return Object.freeze({
              required: Object.freeze(result.required),
              missing: Object.freeze(result.missing),
            });
          });
        },
        false,
      ) || NO_PROGRESS
    );
  }

  /** Whether the field does not apply now, itself or with one it sits in: not judged, and not sent. */
  get excluded(): boolean {
    return (
      this.derive("excluded", (_node, _resolve, _required, described) =>
        Boolean(described && described.excluded),
      ) || false
    );
  }

  /** In a view, its input as the rules read it: without what is excluded or blank, with text trimmed where rules say. */
  get payload(): unknown {
    return this.derive(
      "payload",
      (_node, _resolve, _required, described) => described && described.value,
    );
  }

  /**
   * The values a form starts with: what a saved record holds, then each field's
   * `default` for the keys it lacks. A default can follow what another field
   * starts with, as its mutation says, so they are read again under the values
   * they gave until they give the same.
   */
  startingValues(saved?: unknown, options: ViewOptions = {}): unknown {
    checkOptions("startingValues", options, VIEW_OPTIONS);
    // A record saved as null is no record, as languages without undefined read it.
    if (saved === null) saved = undefined;
    // Nothing says which of a record's keys are the schema's before a datafile has it.
    if (!this.shared.store.entry(this.key)) return {};
    const above = this.path === "" ? [this.key] : [];
    const start = (values: unknown) => this.withInput(values, options).start(saved, above);
    let values = start(saved);
    for (let round = 1; round < MAX_STARTING_ROUNDS; round++) {
      const next = start(values);
      if (sameJson(next, values)) break;
      values = next;
    }
    return values === undefined && this.renderAs === "object" ? {} : values;
  }

  /**
   * What this field starts with, from its saved value or its default, or
   * undefined for neither. `above` holds the schemas it sits in, by key. One
   * that comes back to itself, such as a tree, starts one level deep where
   * nothing is saved, with what a default `written` in it holds left as it is,
   * and goes no deeper than validating does where it is saved.
   */
  private start(
    saved: unknown,
    above: ReadonlyArray<string>,
    written = false,
    optional = false,
  ): unknown {
    const references =
      this.derive("references", (node, resolve) => referencesOf(node, resolve)) || [];
    if ((written || saved === undefined) && references.some((key) => above.indexOf(key) !== -1))
      return saved;
    if (above.length >= MAX_REFERENCE_DEPTH) return saved;
    above = above.concat(references);
    const given = saved === undefined ? copied(this.annotations.default) : saved;
    written = written || saved === undefined;
    // Saved as nothing, which a form shows as an empty input, and never as the default.
    if (given === null) return undefined;
    const { renderAs } = this;
    if (renderAs === "list" && Array.isArray(given))
      return given.map((row, index) =>
        row === null ? row : this.field(`${index}`).start(row, above, written),
      );
    if (renderAs !== "object" || (given !== undefined && !isPlainObject(given))) return given;

    const values: Record<string, unknown> = {};
    // An object nothing was saved for starts only where the object around it requires it.
    const constraints = this.constraints as Record<string, FieldConstraints | undefined>;
    const keep = (key: string, value: unknown, listed = true) => {
      const optional = listed && !(hasOwn(constraints, key) && constraints[key]!.required);
      const child = this.child(key);
      // An optional object saved with no value once read, as a form keeps an untouched group,
      // starts as one nothing was saved for, as validating reads it as absent.
      const saved = optional && child.readsAsNothing(value) ? undefined : value;
      const own = saved === null ? undefined : child.start(saved, above, written, optional);
      if (own !== undefined) setOwn(values, key, own);
    };
    const keys = this.fieldKeys();
    for (const key of keys) keep(key, given && ownValue(given as object, key));
    // Any other key is one the schema allows, or one it would refuse the whole form for. Somebody
    // added it, so it stays whatever it holds.
    if (given && this.derive("open", allowsOtherKeys))
      for (const key of Object.keys(given))
        if (keys.indexOf(key) === -1) keep(key, given[key], false);
    return given || (!optional && Object.keys(values).length > 0) ? values : undefined;
  }

  /**
   * Whether a saved value is an object that holds no value, as an untouched
   * group does: empty, or with every value blank as reading reads it. An
   * excluded field's value is a value, since it starts with it for when it applies.
   */
  private readsAsNothing(saved: unknown): boolean {
    if (!isPlainObject(saved)) return false;
    const empty = (value: unknown) =>
      isPlainObject(value) && Object.keys(value).every((key) => value[key] === undefined);
    if (empty(saved)) return true;
    const { store } = this.shared;
    if (!store.readsInput(this.key)) return false;
    const node = this.derive("node", (described) => described);
    return empty(readingOf(unchanged, store.resolve, true).read(node, saved));
  }

  /**
   * Its annotations, over those of a schema its field references, with
   * `readOnly` where an object it sits in is read only.
   */
  get annotations(): Readonly<Record<string, unknown>> {
    return (
      this.derive("annotations", (node, resolve, _required, described) => {
        const own = getAnnotations(node, resolve);
        return described && described.readOnly && own.readOnly !== true
          ? Object.freeze(assignOwn({}, own, { readOnly: true }))
          : own;
      }) || EMPTY
    );
  }

  /** The keys of an object's fields, in its `order`. */
  fieldKeys(): ReadonlyArray<string> {
    return this.derive("fields", fieldKeys) || EMPTY_LIST;
  }

  /** An object's fields' handles, in its `order`, or none for any other value. */
  get fields(): ReadonlyArray<SchemaHandleImpl> {
    const keys = this.fieldKeys();
    if (!this.listed || this.listed.keys !== keys) {
      this.listed = { keys, fields: keys.map((key) => this.child(key)) };
    }
    return this.listed.fields;
  }

  get constraints() {
    return this.derive("constraints", getConstraints) || EMPTY;
  }

  get options() {
    // An empty list for a missing schema suits both shapes: `options.map` works, and `options.country` is undefined.
    return this.derive("options", getOptions) || EMPTY_LIST;
  }

  option(value: unknown): SchemaOption | undefined {
    const options = this.options;
    return Array.isArray(options)
      ? (options as SchemaOption[]).find((option) => sameJson(option.value, value))
      : undefined;
  }

  /** What a source's functions get: the view's input, the context and the signal. */
  private sourceInfo(options: SearchOptions) {
    const { view } = this;
    const { store } = this.shared;
    const root = store.resolve(this.key);
    return store.read(this.key, this.contextFor(options.context), (scope) => ({
      input:
        view && root
          ? // A context of this call's own reads the input for this call alone.
            this.valuesOf(
              options.context ? { ...view, shared: undefined } : view,
              root.node,
              adjuster(scope.match),
            )
          : undefined,
      context: scope.context,
      signal: options.signal || neverAborted(),
    }));
  }

  /** The function `search` gives, one per source, so it keeps its identity while the source does. */
  private searcher?: {
    source: OptionSource;
    run: (query: string, options?: SearchOptions) => Promise<ReadonlyArray<SchemaOption>>;
  };

  /** Suggestions from the field's option source, or undefined without a source that searches. */
  get search():
    | ((query: string, options?: SearchOptions) => Promise<ReadonlyArray<SchemaOption>>)
    | undefined {
    const source = this.source("search");
    if (!source) return undefined;
    if (!this.searcher || this.searcher.source !== source) {
      this.searcher = {
        source,
        run: (query, options = {}) => {
          checkOptions("search", options, VALIDATE_OPTIONS);
          const info = this.sourceInfo(options);
          return answerOf(
            () => source.search!(query, info as never),
            (answer) => {
              if (!Array.isArray(answer))
                throw new TypeError(
                  `The \`search\` of option source \`${source.key}\` must return a list.`,
                );
              const suggestions = answer.map(toSuggestion);
              // An object without a `value`, such as `{ id, name }`, would vanish from the list unseen.
              if (suggestions.some((item) => !item))
                throw new TypeError(
                  `The \`search\` of option source \`${source.key}\` must return values, or objects with a \`value\`.`,
                );
              return Object.freeze(suggestions as SchemaOption[]);
            },
            info.signal,
          );
        },
      };
    }
    return this.searcher.run;
  }

  /**
   * What a search depends on beside the query: its source's key, and the
   * values its `reads` name in the view's input. Undefined without a source
   * that searches.
   */
  searchDependencies(): unknown {
    const source = this.source("search");
    if (!source) return undefined;
    const input = this.view ? this.view.values : undefined;
    return [this.key, this.path, source.key, readValues(source, input)];
  }

  /**
   * What this handle's checks depend on beside the value: its key and path,
   * and the values each check's `reads` name in the view's input, so a hook
   * checks again only when one of them changes.
   */
  checkDependencies(): unknown {
    const input = this.view ? this.view.values : undefined;
    return [this.key, this.path, this.checks().map((check) => readValues(check.owner, input))];
  }

  /** The choice for a value: the schema's own, or else the one the field's option source looks up. */
  lookup(value: unknown, options: SearchOptions = {}): Promise<SchemaOption | undefined> {
    checkOptions("lookup", options, VALIDATE_OPTIONS);
    const own = this.option(value);
    if (own) return Promise.resolve(own);
    const source = this.source("lookup");
    if (!source) return Promise.resolve(undefined);
    const info = this.sourceInfo(options);
    const lookup = source.lookup as CheckFunction;
    const call = this.wrapCheck ? this.wrapCheck(source, lookup) : lookup;
    return answerOf(
      () => call(value, info),
      (answer) => toLookedUp(answer, value),
      info.signal,
    );
  }

  get renderAs(): RenderAs | undefined {
    return this.derive("renderAs", (node, resolve) => getRenderAs(node, resolve));
  }

  fromFormData(data: FormInput, options: ViewOptions = {}): unknown {
    checkOptions("fromFormData", options, VIEW_OPTIONS);
    const entries = entriesOf(data);
    const { context } = options;
    // It starts from no input at its own place, whatever a view holds there, so a body reads
    // the same however it is reached. Around a field of a view, the view's input stays.
    let reading = this.withInput(undefined, { context }).readForm(entries);
    // Mutations can bring fields a form posts, such as a variant for business accounts, and the
    // variant a value chooses says how a field several share reads, so it is read again under a
    // view of what it read, until a reading comes back. Readings that go round stop at the first
    // one seen again.
    if (!this.shared.store.readsFormAgain(this.key)) return reading.value;
    const seen = [textOf(reading.value)];
    for (let round = 1; round < MAX_STARTING_ROUNDS; round++) {
      reading = this.withInput(reading.value, { context }).readForm(entries, reading.rows);
      const text = textOf(reading.value);
      if (seen.indexOf(text) !== -1) break;
      seen.push(text);
    }
    return reading.value;
  }

  /**
   * What a form posted, read in this handle's view, whose input is the last
   * reading: each name is found as validating walks to it, under the mutations
   * that match the last reading and the context, in the variant it chooses.
   * `rows` says where the last reading's rows sit.
   */
  private readForm(entries: Array<[string, FormDataEntryValue]>, rows?: RowPlaces): FormReading {
    const { store } = this.shared;
    const root = store.resolve(this.key);
    const view = this.view!;
    if (!root) return { value: {} };
    return store.read(this.key, view.context, (scope) => {
      const adjust = adjustOnce(adjuster(scope.match), this.sharedOf(view).adjusted);
      const field = locate(store.resolve, root.node, this.steps, undefined, {
        value: this.valuesOf(view, root.node, adjust),
        from: view.from,
        adjust,
      });
      if (!field) return { value: {} };
      return readEntries(field.node, entries, store.resolve, {
        value: field.value,
        adjust,
        rows,
        read: store.readsValues(this.key) ? scope.read : undefined,
      });
    });
  }
}

/** The options each of a handle's methods takes, by method. */
const VALIDATE_OPTIONS = ["context", "signal"];
const VIEW_OPTIONS = ["context"];

/**
 * Throws a `TypeError` naming the right shape when options hold a key the
 * method does not take, such as a context passed where `{ context }` belongs,
 * since ignoring it could turn a server's rules off without a word.
 */
function checkOptions(method: string, options: unknown, keys: ReadonlyArray<string>): void {
  if (options === undefined) return;
  const given = isPlainObject(options) ? Object.keys(options) : undefined;
  // Every validation comes by here, so nothing is worded before something is wrong.
  if (given && given.every((key) => keys.indexOf(key) !== -1)) return;
  const shape = `{ ${keys.join(", ")} }`;
  if (!given)
    throw new TypeError(
      `${method} takes its options as ${shape}, not ${options === null ? "null" : Array.isArray(options) ? "a list" : typeof options === "object" ? "an instance of a class" : typeof options}.`,
    );
  const unknown = given.filter((key) => keys.indexOf(key) === -1);
  throw new TypeError(
    `${method} takes its options as ${shape}, and ${unknown.map((key) => `"${key}"`).join(", ")} ${unknown.length === 1 ? "is" : "are"} not one of them. A context goes in { context: { ... } }.`,
  );
}

/** A validation's value, as the rules read it, or a thrown `SchemaError`, waiting for a promise when there is one. */
export function parseResult(
  schema: string,
  result: SchemaResult<unknown> | Promise<SchemaResult<unknown>>,
): unknown {
  return isPromise(result)
    ? result.then((settled) => valueOf(schema, settled))
    : valueOf(schema, result);
}
