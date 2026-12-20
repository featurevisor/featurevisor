// React server components cannot create a context or use hooks, so this runs on the client.
"use client";

import * as React from "react";
import type { Featurevisor } from "@featurevisor/sdk";
import type { Context } from "@featurevisor/types";
import { useScopeContext, useSdk } from "@featurevisor/react";

import { createSchemas } from "@featurevisor/schemas";
import {
  assignOwn,
  EMPTY_LIST,
  getInternals,
  isNeverAborted,
  isPromise,
  parseResult,
  readValues,
  standardProps,
  validity,
  type CheckWrapper,
  type SchemaHandleImpl,
} from "@featurevisor/schemas/internal";
import type {
  CheckAnswer,
  CheckResult,
  ChoiceOf,
  CodeMessages,
  HandleOptions,
  SchemaHandle,
  SchemaIssue,
  SchemaOption,
  SchemaResult,
  Schemas,
  SchemasOptions,
  SearchOnlyOptions,
  SearchOptions,
  ValidateOptions,
} from "@featurevisor/schemas";

/** `T` as written, never inferred from where it is used, so options never type the schema. */
type Uninferred<T> = [T][T extends unknown ? 0 : never];

const SchemasContext = React.createContext<Schemas<any, any> | undefined>(undefined);

/** What words issues for the instance a provider creates: a new object when its messages or translate change. */
interface Words {
  readonly messages?: CodeMessages;
  readonly translate?: SchemasOptions["translate"];
}

const WordsContext = React.createContext<Words | undefined>(undefined);

/** Whether two sets of messages hold the same message for each code. */
function sameMessages(one: CodeMessages | undefined, other: CodeMessages | undefined): boolean {
  if (one === other) return true;
  if (!one || !other) return false;
  const codes = Object.keys(one) as Array<keyof CodeMessages>;
  return (
    codes.length === Object.keys(other).length &&
    codes.every((code) => Object.is(one[code], other[code]))
  );
}

/** One instance per SDK instance, for hooks under a FeaturevisorProvider without a SchemasProvider. */
const fallbacks = new WeakMap<Featurevisor, Schemas<any, any>>();

function fallbackFor(f: Featurevisor): Schemas<any, any> {
  let schemas = fallbacks.get(f);
  if (!schemas) {
    schemas = createSchemas(f);
    fallbacks.set(f, schemas);
  }
  return schemas;
}

/**
 * Either the messages for the instance the provider creates, or an instance
 * created elsewhere, which has its own: never both, since a given instance
 * would not read them.
 */
export type SchemasProviderProps =
  | {
      /**
       * Messages per issue code, for the instance this provider creates. The latest are used,
       * and other messages word the issues `useValidation` shows again.
       */
      messages?: CodeMessages;
      /**
       * The translating function, for the instance this provider creates. The latest is used,
       * and another function words the issues `useValidation` shows again, such as after a
       * language switch.
       */
      translate?: SchemasOptions["translate"];
      schemas?: undefined;
      children: React.ReactNode;
    }
  | {
      /** An instance created elsewhere, which needs no FeaturevisorProvider above. */
      schemas: Schemas<any, any>;
      messages?: undefined;
      translate?: undefined;
      children: React.ReactNode;
    };

/**
 * Configures the schemas instance for the hooks below. An application with a
 * FeaturevisorProvider and nothing to configure needs none.
 */
export function SchemasProvider(props: SchemasProviderProps): React.ReactElement {
  const sdk = useSdk();
  const latest = React.useRef(props);
  latest.current = props;

  const schemas = React.useMemo(() => {
    if (props.schemas) return props.schemas;
    if (!sdk) return undefined;
    // Read on every validation, so a language switch takes effect at the next one.
    return createSchemas(sdk, {
      get messages() {
        return latest.current.messages;
      },
      get translate() {
        return latest.current.translate;
      },
    });
  }, [props.schemas, sdk]);

  // Messages written inline are the same words while they hold the same messages.
  const words = React.useRef<Words>({});
  const { messages, translate } = props;
  if (words.current.translate !== translate || !sameMessages(words.current.messages, messages))
    words.current = { messages, translate };

  return (
    <SchemasContext.Provider value={schemas}>
      <WordsContext.Provider value={props.schemas ? undefined : words.current}>
        {props.children}
      </WordsContext.Provider>
    </SchemasContext.Provider>
  );
}

/**
 * The schemas instance for the nearest SchemasProvider, or else for the nearest
 * FeaturevisorProvider's SDK instance. Reads through it do not render the
 * component again.
 */
export function useSchemas<
  TSchemas extends object = Record<string, unknown>,
  TVocabularies extends object = Record<string, unknown>,
>(): Schemas<TSchemas, TVocabularies> {
  const provided = React.useContext(SchemasContext);
  const sdk = useSdk();
  if (provided) return provided as Schemas<TSchemas, TVocabularies>;
  if (sdk) return fallbackFor(sdk) as Schemas<TSchemas, TVocabularies>;
  throw new Error(
    "@featurevisor/schemas-react needs a SchemasProvider or a FeaturevisorProvider above it.",
  );
}

const { useSyncExternalStore } = React as Partial<typeof React>;

/** What the datafile holds for a key, read again when a datafile is set, or a context the schema reads. */
function useSchemaVersion(schemas: Schemas<any, any>, key: string): unknown {
  const internals = getInternals(schemas);
  const read = () => internals.version(key);
  // The instance's own listener, the same function for its whole life.
  const { subscribe } = internals;

  if (useSyncExternalStore) return useSyncExternalStore(subscribe, read, read);

  // React 16.8 and 17 read while rendering and listen in an effect.
  const [, refresh] = React.useReducer((count: number) => count + 1, 0);
  const version = read();
  const latest = React.useRef(version);
  latest.current = version;
  React.useEffect(() => {
    const update = () => {
      if (read() !== latest.current) refresh();
    };
    const stop = subscribe(update);
    // What changed between rendering and listening.
    update();
    return stop;
  }, [subscribe, key]);
  return version;
}

function valueKey(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "undefined";
  } catch {
    return String(value);
  }
}

/**
 * A hook's context: the one given merged over the enclosing scopes', as the
 * flag hooks merge theirs. Keys are defined, so `__proto__` stays a key.
 */
/** Whether two contexts hold the same attributes, each the same value. */
function sameContext(first: Context | undefined, second: Context | undefined): boolean {
  if (first === second) return true;
  if (!first || !second) return false;
  const keys = Object.keys(first);
  if (keys.length !== Object.keys(second).length) return false;
  return keys.every(
    (key) =>
      Object.prototype.hasOwnProperty.call(second, key) && Object.is(first[key], second[key]),
  );
}

function withScope(scope: Context | undefined, context: Context | undefined): Context | undefined {
  return scope ? assignOwn({}, scope, context) : context;
}

interface Call {
  /** The check's or source's key, for forgetting its answers. */
  key: string;
  answered: boolean;
  answer?: unknown;
  promise?: Promise<unknown>;
  controller?: AbortController;
  waiting: number;
}

/** A component's kept answers, which its handles, their views and their fields share. */
interface AnswerKeeper {
  readonly wrap: CheckWrapper;
  /** Forgets the answers of the check or source with this key, or of every one, so the next validation asks again. */
  forget(key?: string): void;
  /** Counts the calls validations have waited on, so a hook can tell whether one waits for a check. */
  readonly waited: number;
}

/** What a check has been seen to read from what it is given beside its value. */
interface Seen {
  input: boolean;
  context: boolean;
}

/** A value's key, worked out once for the same object, as a validation's input is for each of its rows. */
function keyOnce(): (value: unknown) => string {
  let last: { value: unknown; key: string } | undefined;
  return (value) => {
    if (!last || last.value !== value) last = { value, key: valueKey(value) };
    return last.key;
  };
}

/**
 * Keeps each check's and each lookup's answer for the component's life, by
 * what the answer read: the value, the values its `reads` name, and the whole
 * input and the context once the check has been seen to read them. It shares
 * one call between validations waiting on the same answer. A call nobody
 * waits for any more is aborted, and a call that failed is asked again next time.
 */
function createAnswerKeeper(): AnswerKeeper {
  const calls = new Map<string, Call>();
  const seen = new WeakMap<object, Seen>();
  const inputKey = keyOnce();
  const contextKey = keyOnce();
  const keeper = {
    waited: 0,
    forget(key?: string) {
      calls.forEach((call, id) => {
        if (key === undefined || call.key === key) calls.delete(id);
      });
    },
    wrap: ((owner, check) => (value, info) => {
      let reads = seen.get(owner);
      if (!reads) seen.set(owner, (reads = { input: false, context: false }));
      const what = reads;
      // A check that names what it reads is kept by those values, and one that names nothing by the input it reads.
      const named = Array.isArray(owner.reads) && owner.reads.length > 0;
      // A refinement and an option source can share a key, so each kind keeps its own answers.
      const kind = "check" in owner ? "refine" : "optionSource";
      const idOf = () =>
        [
          kind,
          valueKey(owner.key),
          valueKey(value),
          named ? valueKey(readValues(owner, info.input)) : "",
          what.input && !named ? inputKey(info.input) : "",
          what.context ? contextKey(info.context) : "",
        ].join("\u0000");
      let id = idOf();
      const kept = calls.get(id);
      if (kept && kept.answered) return kept.answer;

      let call = kept;
      if (!call) {
        const controller = new AbortController();
        const given = { ...info, signal: controller.signal };
        // Reading the input or the context makes them part of what keeps this check's answers.
        // Defined on the copy, since a spread compiled for older browsers calls a getter at once.
        Object.defineProperties(given, {
          input: {
            enumerable: true,
            get: () => ((what.input = true), info.input),
          },
          context: {
            enumerable: true,
            get: () => ((what.context = true), info.context),
          },
        });
        const outcome = check(value, given);
        // What it read while answering keys its answer.
        id = idOf();
        if (!isPromise(outcome)) {
          calls.set(id, { key: owner.key, answered: true, answer: outcome, waiting: 0 });
          return outcome;
        }
        call = { key: owner.key, answered: false, controller, waiting: 0 };
        const current = call;
        const asked = id;
        call.promise = outcome.then(
          (answer) => {
            current.answered = true;
            current.answer = answer;
            current.promise = undefined;
            return answer;
          },
          (error) => {
            // Unless it was forgotten, and a newer call took its place.
            if (calls.get(asked) === current) calls.delete(asked);
            throw error;
          },
        );
        calls.set(id, call);
      }

      const shared = call;
      const sharedId = id;
      keeper.waited++;
      // A caller that can never abort, such as `lookup` without a signal, waits for good.
      if (isNeverAborted(info.signal)) return shared.promise;
      shared.waiting++;
      info.signal.addEventListener(
        "abort",
        () => {
          shared.waiting--;
          if (shared.waiting === 0 && shared.promise) {
            if (calls.get(sharedId) === shared) calls.delete(sharedId);
            shared.controller?.abort(info.signal.reason);
          }
        },
        { once: true },
      );
      return shared.promise;
    }) as CheckWrapper,
  };
  return keeper;
}

const SUPERSEDED = Symbol("superseded by a newer validation");

/** A validation still waiting on its checks, for a newer one to settle. */
interface Flight {
  readonly controller: AbortController;
  readonly settleWith: (result: SchemaResult<unknown> | Promise<SchemaResult<unknown>>) => void;
}

/** The validation in flight for each of a component's handles, kept when new rules make the handles anew. */
type Flights = WeakMap<object, Flight>;

/**
 * What a hook's views share while nothing that describes their fields
 * changes: the rules, the context, and the values the schema's conditions and
 * the checks and sources read. A field's handle is then the same object from
 * view to view while its own value is, and says what it said.
 */
interface Family {
  readonly described: string;
  /** Each field's handle by its path, with the value it was made for. */
  readonly fields: Map<string, { value: unknown; handle: HookHandle }>;
  readonly flights: Flights;
}

/** The most field handles a family keeps, as a long lived form can be asked for any row. */
const MAX_FAMILY_FIELDS = 10_000;

/** A path of plain keys and indexes, whose value can be read by its dots. */
const PLAIN_PATH = /^[^.[\]*"'\u0000]+(\.[^.[\]*"'\u0000]+)*$/;

/** A value's own key, or undefined. */
function ownValue(value: unknown, key: string): unknown {
  return value && typeof value === "object" && Object.prototype.hasOwnProperty.call(value, key)
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

/** A read through every row, `[]`, or every value of an object, `*`, which reaches many places. */
const MANY_PLACES = /[[*]/;

const PLACE = Symbol("place");

/** What JSON writes for a value read in its place: the place, then the value. */
const PLACED = {
  toJSON(this: { [PLACE]: [string, unknown] }) {
    return this[PLACE];
  },
};

/**
 * A copy of an input whose values each carry their place, read as the input
 * would be: the same rows and keys, with every value a leaf no path reads
 * into, which JSON writes with where it was.
 */
function withPlaces(value: unknown, place: string): unknown {
  if (Array.isArray(value))
    return value.map((item, index) => withPlaces(item, `${place}\u0001${index}`));
  if (value && typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype === Object.prototype || prototype === null) {
      // Without a prototype, a key such as `__proto__` stays a key.
      const copy: Record<string, unknown> = Object.create(null);
      for (const key of Object.keys(value))
        copy[key] = withPlaces((value as Record<string, unknown>)[key], `${place}\u0001${key}`);
      return copy;
    }
  }
  if (value === undefined) return undefined;
  const leaf = Object.create(PLACED);
  leaf[PLACE] = [place, value];
  return leaf;
}

/** Whether two lists hold the same items in the same order. */
function sameItems(one: ReadonlyArray<unknown>, other: ReadonlyArray<unknown>): boolean {
  return one.length === other.length && one.every((item, index) => item === other[index]);
}

const NO_SCOPE = () => undefined;

/**
 * A component's handle: the instance's, with the latest validation winning. A
 * newer validation aborts the older one's checks, and the older one settles
 * with the newer one's result, so a slow answer never lands after a newer one.
 */
class HookHandle {
  private readonly handles = new Map<SchemaHandleImpl, HookHandle>();
  private listed?: { keys: ReadonlyArray<string>; fields: HookHandle[] };
  /** The last view, kept while the input, the context and the rules are the same, so its field handles are too. */
  private lastView?: {
    input: unknown;
    context: Context | undefined;
    version: string;
    view: HookHandle;
    family?: Family;
  };
  /** What a field of a family said first, which it says for as long as it is kept. */
  private said?: Record<string, unknown>;
  /** The reads of the schema's conditions, as a check's are written, for reading their values. */
  private conditionReads?: {
    reads: ReadonlyArray<string>;
    owner: { key: string; reads: ReadonlyArray<string> };
  };
  readonly "~standard": SchemaHandleImpl["~standard"];

  constructor(
    /** A kept field's is the latest view's, which says the same of the field. */
    public inner: SchemaHandleImpl,
    /** The enclosing scopes' context where the hook was called, read when validating. */
    private readonly scope: () => Context | undefined,
    /** The component's kept answers, which its views and fields share. */
    readonly keeper: AnswerKeeper,
    private readonly flights: Flights = new WeakMap(),
    /** In a hook's view: the family that keeps its fields' handles, and the value this handle was made for. */
    private readonly family?: Family,
    private readonly own?: unknown,
    /** For the hook's own handle: its checks and sources, whose reads its views follow. */
    private readonly getOptions?: () => HandleOptions<any, any> | undefined,
  ) {
    this["~standard"] = standardProps(this);
  }

  /** What the inner handle says, the first time for a field of a family, which says the same while it is kept. */
  private kept<T>(name: string, read: () => T): T {
    if (!this.family) return read();
    const said = this.said || (this.said = {});
    if (!(name in said)) said[name] = read();
    return said[name] as T;
  }

  get key() {
    return this.inner.key;
  }
  get path() {
    return this.inner.path;
  }
  get constraints() {
    return this.kept("constraints", () => this.inner.constraints);
  }
  get options() {
    return this.kept("options", () => this.inner.options);
  }
  get renderAs() {
    return this.inner.renderAs;
  }
  get name() {
    return this.inner.name;
  }
  get annotations() {
    return this.kept("annotations", () => this.inner.annotations);
  }
  get fields(): ReadonlyArray<HookHandle> {
    const keys = this.inner.fieldKeys();
    if (!this.listed || this.listed.keys !== keys) {
      const fields = keys.map((key) => this.child(key));
      // A kept field's list is the same while its fields' handles are.
      const before = this.listed && this.listed.fields;
      this.listed = { keys, fields: before && sameItems(before, fields) ? before : fields };
    }
    return this.listed.fields;
  }
  option(value: unknown) {
    return this.inner.option(value);
  }

  private searcher?: {
    inner: NonNullable<SchemaHandleImpl["search"]>;
    run: NonNullable<SchemaHandleImpl["search"]>;
  };

  /** The inner handle's search with the enclosing scopes' context, keeping its identity while the source does. */
  get search() {
    const inner = this.inner.search;
    if (!inner) return undefined;
    if (!this.searcher || this.searcher.inner !== inner) {
      this.searcher = {
        inner,
        run: (query: string, options: SearchOptions = {}) =>
          inner(query, { ...options, context: withScope(this.scope(), options.context) }),
      };
    }
    return this.searcher.run;
  }

  lookup(value: unknown, options: SearchOptions = {}) {
    return this.inner.lookup(value, {
      ...options,
      context: withScope(this.scope(), options.context),
    });
  }

  searchDependencies() {
    return this.inner.searchDependencies();
  }
  checkDependencies() {
    return this.inner.checkDependencies();
  }

  subscribe(listener: () => void) {
    return this.inner.subscribe(listener);
  }
  /** Read under the mutations of the enclosing scopes' context, under one given here. */
  fromFormData(
    data: FormData | URLSearchParams | string | Iterable<readonly [string, string]>,
    options: { context?: Context } = {},
  ) {
    return this.inner.fromFormData(data, {
      ...options,
      context: withScope(this.scope(), options.context),
    });
  }
  validateRules(value: unknown, options: ValidateOptions = {}) {
    return this.inner.validateRules(value, {
      ...options,
      context: withScope(this.scope(), options.context),
    });
  }
  hasChecks() {
    return this.inner.hasChecks();
  }

  field(path: string): HookHandle {
    const inner = this.inner.field(path);
    if (this.family && PLAIN_PATH.test(path))
      return this.member(inner, path.split(".").reduce(ownValue, this.own));
    return this.wrap(inner);
  }

  get reads() {
    return this.inner.reads;
  }

  dependents(path: string) {
    return this.inner.dependents(path);
  }

  get progress() {
    return this.kept("progress", () => this.inner.progress);
  }

  get hash() {
    return this.inner.hash;
  }

  /** The inner handle's, which digests what the rules read in the enclosing scopes' context too. */
  get version() {
    return this.inner.version;
  }

  get excluded() {
    return this.inner.excluded;
  }

  get payload() {
    return this.kept("payload", () => this.inner.payload);
  }

  /**
   * A view with the enclosing scopes' context, under one given here, so its own
   * handles add no scope again. The same input object, with the same context
   * and rules, gives the same view. From the hook's own handle, a field's handle
   * stays the same object from view to view, with what it says, while its own
   * value does and no value the schema's conditions or the checks read changes,
   * so a memoized field component renders again only when what it shows can.
   */
  withInput(input: unknown, options: { context?: Context } = {}): HookHandle {
    const context = withScope(this.scope(), options.context);
    const version = this.inner.version;
    const last = this.lastView;
    const same = !!last && last.version === version && sameContext(last.context, context);
    // Options with another key go on to the inner handle, which refuses them.
    const plain = Object.keys(options).every((key) => key === "context");
    if (same && plain && last!.input === input) return last!.view;
    const inner = this.inner.withInput(input, { ...options, context });
    // The hook's own handle keeps its views' field handles while nothing that describes them changes.
    let family: Family | undefined;
    if (this.getOptions) {
      const described = this.describedBy(input);
      family =
        same && last!.family && last!.family.described === described
          ? last!.family
          : { described, fields: new Map(), flights: new WeakMap() };
    }
    const view = family
      ? new HookHandle(inner, NO_SCOPE, this.keeper, family.flights, family, input)
      : new HookHandle(inner, NO_SCOPE, this.keeper);
    this.lastView = { input, context, version, view, family };
    return view;
  }

  /**
   * The values in an input that the schema's conditions read, and its checks
   * and sources, each with its place, as text: while it is the same, so is
   * what every field says. A read through rows or an object's values reads
   * each value with its place, so a row removed or moved above another, or a
   * key gone where it was read, changes it.
   */
  private describedBy(input: unknown): string {
    const { reads } = this.inner;
    if (!this.conditionReads || this.conditionReads.reads !== reads)
      this.conditionReads = { reads, owner: { key: "", reads } };
    const options = this.getOptions!() || {};
    const owners: Array<{ key: string; reads?: ReadonlyArray<string> }> = [
      this.conditionReads.owner,
      ...(options.refine || []),
      ...(options.optionSources || []),
    ];
    let placed: { input: unknown } | undefined;
    return valueKey(
      owners.map((owner) => {
        if (!owner.reads || !owner.reads.length) return 0;
        // A path without `[]` or `*` reads one place, whose value alone says where it is.
        if (!owner.reads.some((read) => MANY_PLACES.test(read)))
          return readValues(owner as never, input);
        if (!placed) placed = { input: withPlaces(input, "") };
        return readValues(owner as never, placed.input);
      }),
    );
  }

  startingValues(saved?: unknown, options: { context?: Context } = {}) {
    return this.inner.startingValues(saved, {
      ...options,
      context: withScope(this.scope(), options.context),
    });
  }

  child(key: string): HookHandle {
    const inner = this.inner.child(key);
    return this.family ? this.member(inner, ownValue(this.own, key)) : this.wrap(inner);
  }

  /** A field of a family: the handle kept for its path while its value is the same, else a new one. */
  private member(inner: SchemaHandleImpl, value: unknown): HookHandle {
    const family = this.family!;
    const kept = family.fields.get(inner.path);
    if (kept && Object.is(kept.value, value)) {
      kept.handle.inner = inner;
      return kept.handle;
    }
    const handle = new HookHandle(inner, this.scope, this.keeper, family.flights, family, value);
    if (family.fields.size >= MAX_FAMILY_FIELDS) family.fields.clear();
    family.fields.set(inner.path, { value, handle });
    return handle;
  }

  /** One wrapper per inner handle, so a field from `fields` is the one `field` gives. */
  private wrap(inner: SchemaHandleImpl): HookHandle {
    let field = this.handles.get(inner);
    if (!field) {
      field = new HookHandle(inner, this.scope, this.keeper, this.flights);
      this.handles.set(inner, field);
    }
    return field;
  }

  validate(value: unknown, options: ValidateOptions = {}) {
    const controller = new AbortController();
    const outer = options.signal;
    const forward = () => controller.abort(outer!.reason);
    if (outer) {
      if (outer.aborted) forward();
      else outer.addEventListener("abort", forward, { once: true });
    }
    const release = () => outer && outer.removeEventListener("abort", forward);

    const { flights, inner } = this;
    // A kept field's inner handle changes from view to view, so its flight is its own.
    const flight = this.family ? this : inner;
    const previous = flights.get(flight);
    flights.delete(flight);
    // Called once this validation has joined the checks they share, so none is asked twice.
    const supersede = (next: SchemaResult<unknown> | Promise<SchemaResult<unknown>>) => {
      if (!previous) return;
      previous.controller.abort(SUPERSEDED);
      previous.settleWith(next);
    };
    let result: SchemaResult<unknown> | Promise<SchemaResult<unknown>>;
    try {
      result = this.inner.validate(value, {
        context: withScope(this.scope(), options.context),
        signal: controller.signal,
      });
    } catch (error) {
      // An older validation waits on this one, so it fails with it. The rejection is made only
      // for one that waits, so none goes unhandled.
      if (previous) supersede(Promise.reject(error));
      release();
      throw error;
    }
    if (!isPromise(result)) {
      supersede(result);
      release();
      return result;
    }

    let settleWith!: (next: SchemaResult<unknown> | Promise<SchemaResult<unknown>>) => void;
    const settled = new Promise<SchemaResult<unknown>>((resolve, reject) => {
      settleWith = (next) => {
        release();
        Promise.resolve(next).then(resolve, reject);
      };
      result.then(
        (answer) => {
          release();
          if (flights.get(flight)?.controller === controller) flights.delete(flight);
          resolve(answer);
        },
        (error) => {
          // A newer validation settles this one through settleWith.
          if (error === SUPERSEDED) return;
          release();
          reject(error);
        },
      );
    });
    flights.set(flight, { controller, settleWith });
    // The older validation settles as this one does, which a newer one settles in turn.
    supersede(settled);
    return settled;
  }

  isValid(value: unknown, options?: ValidateOptions) {
    return validity(this.validate(value, options));
  }

  parse(value: unknown, options?: ValidateOptions) {
    return parseResult(this.key, this.validate(value, options));
  }
}

/**
 * The handle for a schema, which renders the component again when the
 * datafile changes the schema. It is a new object when the schema's rules, or
 * the context they read, change, and the same one until then, so it works in
 * dependencies, in `memo` and under the React Compiler, as any value does.
 * Options can be written inline, since it reads the latest when it validates.
 * It validates with the context of any FeaturevisorScope around it, under a
 * context given to `validate`. Checks in code keep their answers, share calls
 * and let the latest validation win, for the component's life.
 */
export function useSchema<T = unknown, V = unknown>(
  key: string,
  options?: SearchOnlyOptions<Uninferred<T>, CheckAnswer>,
): SchemaHandle<T, false, V>;
/**
 * A check that can answer later, or a lookup, makes the handle validate
 * asynchronously in its types, as `s.get` does, and a handle can hold checks
 * that answer at once beside those that answer later.
 */
export function useSchema<T = unknown, V = unknown>(
  key: string,
  options: HandleOptions<Uninferred<T>, CheckResult>,
): SchemaHandle<T, true, V>;
export function useSchema(
  key: string,
  options?: HandleOptions<unknown, CheckResult>,
): SchemaHandle<unknown, boolean, unknown> {
  const schemas = useSchemas();
  const latest = React.useRef(options);
  latest.current = options;
  const scope = useScopeContext();
  const latestScope = React.useRef(scope);
  latestScope.current = scope;

  const internals = getInternals(schemas);
  // What lasts for the component: the schema's own handle, its checks' answers and those in flight.
  const lasting = React.useMemo(() => {
    const around = () => latestScope.current;
    const keeper = createAnswerKeeper();
    const inner = getInternals(schemas).createHandle(
      key,
      () => latest.current,
      keeper.wrap,
      around,
    );
    return {
      inner,
      around,
      keeper,
      options: () => latest.current,
      flights: new WeakMap() as Flights,
    };
  }, [schemas, key]);

  const version = useSchemaVersion(schemas, key);
  // What the rules read in the scope's context, as a digest, so another scope's context the rules
  // do not read keeps the handle. The scope is the latest by now, so it is read here.
  const around = scope && internals.followsContext(key) ? lasting.inner.version : "";
  const handle = React.useMemo(
    () =>
      new HookHandle(
        lasting.inner,
        lasting.around,
        lasting.keeper,
        lasting.flights,
        undefined,
        undefined,
        lasting.options,
      ),
    [lasting, version, around],
  );
  return handle as unknown as SchemaHandle<unknown, boolean, unknown>;
}

/**
 * Forgets the answers a component's handle keeps for the check or option
 * source with this key, or for every one without a key, so the next
 * validation asks again: after the server refuses a value the form was told
 * is free, or before a last validation that must ask. It takes the handle
 * `useSchema` gives, or a view or field of it, which share its answers. A
 * plain handle keeps none.
 */
export function forgetAnswers(handle: SchemaHandle<any, boolean, any>, key?: string): void {
  if (handle instanceof HookHandle) handle.keeper.forget(key);
}

export interface ValidationOptions {
  /** Milliseconds to wait after the value changes before running checks in code. Rules never wait. */
  debounce?: number;
}

/**
 * A result, and whether checks in code are due: waiting for the pause or
 * running once the rules pass, and running where the rules fail elsewhere.
 */
export type ValidationResult<T> = SchemaResult<T> & { readonly validating: boolean };

/** What the hook needs from a handle to validate. */
type RulesHandle = Pick<
  SchemaHandleImpl,
  "key" | "checkDependencies" | "validateRules" | "hasChecks" | "validate"
>;

/**
 * The enclosing scopes' context for a handle that has none of its own: a plain
 * handle, such as `s.get(key)` gives. A hook's handle adds its own, and a view
 * holds the context it was given.
 */
function scopeFor(handle: unknown, scope: Context | undefined): Context | undefined {
  return handle instanceof HookHandle || (handle as SchemaHandleImpl).viewValues() !== undefined
    ? undefined
    : scope;
}

type Issues = ReadonlyArray<SchemaIssue>;

const NO_ISSUES: Issues = [];

/** What checks in code said of a value: their issues alone, beside the rules'. */
interface Checked {
  /** The value, the datafile, the scope's context and what the checks read, as one text. */
  readonly for: string;
  /** All of it but the value, for knowing which issues still hold for another value. */
  readonly around: string;
  readonly value: unknown;
  readonly issues: Issues;
  /** The provider's words when they were checked, which worded their issues. */
  readonly words: Words | undefined;
}

/** An issue's place and reason, without its wording, which can change with the language. */
function issueKey(issue: SchemaIssue): string {
  return valueKey([issue.path, issue.code, issue.params]);
}

/** The issues of a validation that its rules did not report: those of checks in code. */
function checksOf(result: SchemaResult<unknown>, rules: SchemaResult<unknown>): Issues {
  if (!result.issues) return NO_ISSUES;
  const counts: Record<string, number> = {};
  for (const issue of rules.issues || []) {
    const key = issueKey(issue);
    counts[key] = (counts[key] || 0) + 1;
  }
  return result.issues.filter((issue) => {
    const key = issueKey(issue);
    if (!counts[key]) return true;
    counts[key]--;
    return false;
  });
}

/** Whether a path starts with another, so an issue sits at or inside a place. */
function isAtOrInside(path: ReadonlyArray<unknown>, place: ReadonlyArray<unknown>): boolean {
  return place.length <= path.length && place.every((part, index) => path[index] === part);
}

/** The value at a path, through own keys only. */
function valueAt(value: unknown, path: ReadonlyArray<unknown>): unknown {
  let current = value;
  for (const part of path) {
    if (!current || typeof current !== "object") return undefined;
    if (!Object.prototype.hasOwnProperty.call(current, part as PropertyKey)) return undefined;
    current = (current as Record<PropertyKey, unknown>)[part as PropertyKey];
  }
  return current;
}

/**
 * The issues checks gave an earlier value that still hold while this one is
 * checked: nothing they read has changed, nor the value at their place, and no
 * rule fails there now. So typing in one field keeps another field's issue.
 */
function stillHeld(checked: Checked, around: string, value: unknown, rules: SchemaResult<unknown>) {
  if (checked.around !== around || checked.issues.length === 0) return NO_ISSUES;
  const held = checked.issues.filter((issue) => {
    const before = valueAt(checked.value, issue.path);
    const now = valueAt(value, issue.path);
    if (!Object.is(before, now) && valueKey(before) !== valueKey(now)) return false;
    return !(rules.issues || []).some((rule) => isAtOrInside(rule.path, issue.path));
  });
  return held.length === checked.issues.length ? checked.issues : held;
}

/**
 * Validates a value while rendering, for a field checked as the user types, or
 * a whole form. The first argument is a schema's key or a handle, such as
 * `signUp.field("username")`. It validates with the context of any
 * FeaturevisorScope around it, and a view with the context it was given. Rules
 * answer at once. Checks in code wait for `debounce`, and run where the rules
 * found nothing, as `validate` does, and the result says when they run.
 */
export function useValidation<T = unknown>(
  keyOrHandle: string | SchemaHandle<T, boolean, any>,
  value: unknown,
  options: ValidationOptions = {},
): ValidationResult<T> {
  const schemas = useSchemas();
  const handle = React.useMemo(
    () => (typeof keyOrHandle === "string" ? schemas.get(keyOrHandle) : keyOrHandle),
    [schemas, keyOrHandle],
  ) as unknown as RulesHandle;
  const version = useSchemaVersion(schemas, handle.key);
  const scope = useScopeContext();

  // Rules are worked out on every render, so the result holds the value as they read it now.
  const rules = handle.validateRules(value, { context: scopeFor(handle, scope) });
  const needsChecks = handle.hasChecks();

  const [checked, setChecked] = React.useState<Checked | undefined>();
  // The validation whose checks are running, where the rules fail elsewhere.
  const [running, setRunning] = React.useState<string | undefined>();
  const latestValue = React.useRef(value);
  latestValue.current = value;
  const latestHandle = React.useRef(handle);
  latestHandle.current = handle;
  const latestRules = React.useRef(rules);
  latestRules.current = rules;
  const words = React.useContext(WordsContext);
  const latestWords = React.useRef(words);
  latestWords.current = words;
  // Checks run again when the value, the datafile, the scope's context, the field, or a value
  // its checks' `reads` name in the view changes, and never for another field typed in. A
  // handle from `withInput` is a new object on every render, so the handle itself never keys them.
  // A field without checks keys nothing, so a large form's values are not written out per render.
  const around = needsChecks
    ? `${String(version)}\u0000${valueKey(scope)}\u0000${valueKey(handle.checkDependencies())}`
    : "";
  const forKey = needsChecks ? `${valueKey(value)}\u0000${around}` : "";

  /** Validates the latest value, and keeps what its checks say, unless `isActive` says it is stale. */
  const check = (isActive: () => boolean, onRunning?: () => void) => {
    // The scope is current here, since a new scope's context changes forKey.
    const current = latestHandle.current;
    const checking = latestValue.current;
    const ruled = latestRules.current;
    const worded = latestWords.current;
    const keeper = current instanceof HookHandle ? current.keeper : undefined;
    const waited = keeper ? keeper.waited : 0;
    // An error wording an issue, such as in a check's message or a translate, reaches the
    // nearest error boundary, as one in a rule's does while rendering.
    const fail = (error: unknown) => {
      if (isActive())
        setChecked(() => {
          throw error;
        });
    };
    let outcome: SchemaResult<unknown> | Promise<SchemaResult<unknown>>;
    try {
      outcome = current.validate(checking, { context: scopeFor(current, scope) });
    } catch (error) {
      fail(error);
      return;
    }
    // Running once it waits for a check: one the component's answers wait on, or any later answer.
    if (onRunning && isPromise(outcome) && (!keeper || keeper.waited !== waited)) onRunning();
    Promise.resolve(outcome).then((result) => {
      if (isActive())
        setChecked({
          for: forKey,
          around,
          value: checking,
          issues: checksOf(result, ruled),
          words: worded,
        });
      // A validation a newer one made stale settles with the newer one's result, or fails with
      // its error, which that one shows.
    }, fail);
  };

  React.useEffect(() => {
    if (!needsChecks) return;
    let active = true;
    const timer = setTimeout(
      () =>
        check(
          () => active,
          () => setRunning(forKey),
        ),
      options.debounce || 0,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [forKey, needsChecks, options.debounce]);

  const settled = needsChecks && checked !== undefined && checked.for === forKey;
  // Issues from checks worded by other messages, or another translate, are worded again at once.
  // The answers are kept, so a hook's handle asks nothing again.
  const reword = settled && checked.issues.length > 0 && checked.words !== words;
  React.useEffect(() => {
    if (!reword) return;
    let active = true;
    check(() => active);
    return () => {
      active = false;
    };
  }, [reword, words, forKey]);

  const checks =
    !needsChecks || !checked
      ? NO_ISSUES
      : settled
        ? checked.issues
        : stillHeld(checked, around, value, rules);
  // The rules' issues come first, then the checks', as `validate` gives them.
  const issues = checks.length > 0 ? [...(rules.issues || []), ...checks] : rules.issues;
  const validating = needsChecks && !settled && (!rules.issues || running === forKey);
  const result = (
    issues ? { issues, validating } : { ...rules, validating }
  ) as ValidationResult<T>;
  // The same answer is the same object, so an effect can depend on it or on its issues.
  const last = React.useRef(result);
  if (!sameAnswer(last.current, result)) last.current = result;
  return last.current;
}

/** Whether two results say the same of the same value. */
function sameAnswer(one: ValidationResult<unknown>, other: ValidationResult<unknown>): boolean {
  return (
    one === other ||
    (one.validating === other.validating &&
      (one as { value?: unknown }).value === (other as { value?: unknown }).value &&
      valueKey(one.issues) === valueKey(other.issues))
  );
}

export interface SearchHookOptions {
  /** Milliseconds to wait after the query changes before searching. */
  debounce?: number;
  /** The fewest characters a query needs before it searches. A shorter one gives no options. */
  minLength?: number;
}

/** What `useSearch` gives: the latest options, and whether a newer search is on its way. */
export interface SearchState<TOption> {
  /** The latest search's options, kept while a newer one waits or runs, so a list never flickers empty. */
  readonly options: ReadonlyArray<TOption>;
  /** Whether a search is waiting for the pause or running. */
  readonly searching: boolean;
  /** Why the latest search failed, or undefined. Its options are then none. */
  readonly error: unknown;
}

/** What a hook needs from a handle to search. */
type SearchHandle = Pick<SchemaHandleImpl, "key" | "search" | "searchDependencies">;

/**
 * Suggestions for a query from a field's option source, such as cities as
 * someone types. It waits for `debounce`, aborts a search the next query makes
 * stale, and searches again when the query, the values the source's `reads`
 * name in the handle's input, or the enclosing scopes' context change.
 */
export function useSearch<T>(
  field: SchemaHandle<T, boolean, any>,
  query: string | undefined,
  options: SearchHookOptions = {},
): SearchState<SchemaOption<ChoiceOf<T>, unknown>> {
  // A controlled input's value can start undefined, before anything is typed.
  const text = query ?? "";
  const handle = field as unknown as SearchHandle;
  const latest = React.useRef(handle);
  latest.current = handle;
  const scope = useScopeContext();
  // A new datafile can change the field the source answers for, so it searches again.
  const version = useSchemaVersion(useSchemas(), handle.key);
  const dependencies = handle.searchDependencies();
  const active = dependencies !== undefined && text.length >= (options.minLength || 0);
  const forKey = valueKey([dependencies, text, scope, String(version)]);

  const [state, setState] = React.useState<{
    for: string;
    options: ReadonlyArray<SchemaOption>;
    error: unknown;
  }>({ for: "", options: EMPTY_LIST, error: undefined });

  React.useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const search = latest.current.search;
      if (!search) return;
      search(text, { signal: controller.signal, context: scopeFor(latest.current, scope) }).then(
        (options) => setState({ for: forKey, options, error: undefined }),
        (error) => {
          // A newer query aborted it, and settles on its own.
          if (!controller.signal.aborted) setState({ for: forKey, options: EMPTY_LIST, error });
        },
      );
    }, options.debounce || 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [forKey, active, options.debounce]);

  if (!active) return { options: EMPTY_LIST, searching: false, error: undefined };
  const settled = state.for === forKey;
  return {
    options: state.options as ReadonlyArray<SchemaOption<ChoiceOf<T>, unknown>>,
    searching: !settled,
    error: settled ? state.error : undefined,
  };
}
