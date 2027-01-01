import type { Featurevisor, FeaturevisorChildInstance } from "@featurevisor/sdk";
import type { Context } from "@featurevisor/types";

import { SchemaHandleImpl, type CheckWrapper, type HandleShared } from "./handle.js";
import { CONTEXT_EVENTS, getStore } from "./store.js";
import type { HandleOptions, Schemas, SchemasOptions, ValidateOptions } from "./types.js";

/** An instance's internals, for its framework entries. */
export interface SchemasInternals {
  /** A handle that reads its options each time it validates, for a component's inline options. */
  createHandle(
    key: string,
    getOptions: () => HandleOptions<any, any> | undefined,
    wrapCheck?: CheckWrapper,
    scope?: () => Context | undefined,
  ): SchemaHandleImpl;
  /**
   * Calls back on every datafile the SDK instance accepts, and on every change
   * of its context or sticky values, until the returned function is called.
   * `version` says whether any of it concerns a schema.
   */
  subscribe(callback: () => void): () => void;
  /**
   * What a datafile holds for a key, which changes when the schema does, and
   * with the context for a schema whose keywords or conditions read it.
   */
  version(key: string): unknown;
  /** Whether what a schema says or accepts follows the context. */
  followsContext(key: string): boolean;
  /**
   * Reports a schema the datafile lacks, as validating with it does, for a
   * form that waits for it and so never validates: at once when the instance
   * has a datafile, and after each one it accepts, until the returned function
   * is called.
   */
  expectSchema(key: string): () => void;
  /**
   * Reads every value as it is written, for lint, whose values are a file's
   * own and not what someone enters: nothing is blank, trimmed or left over.
   */
  readAsWritten(): void;
}

/** The revision of an instance no datafile has reached. */
const NO_REVISION = "unknown";

const INTERNALS = Symbol.for("@featurevisor/schemas/internals");

/**
 * Calls back when an instance's context changes, or for a child, when its own
 * or its instance's does, until the returned function is called. A child's
 * `context_set` tells only of its own, and its answers follow both.
 */
export function onContext(
  f: Featurevisor | FeaturevisorChildInstance,
  callback: () => void,
): () => void {
  const listener = () => callback();
  const stop = f.on("context_set", listener);
  if (!("parent" in f)) return stop;
  const stopParent = f.onParent("context_set", listener);
  return () => {
    stop();
    stopParent();
  };
}

/**
 * Validates data against the schemas the SDK instance's datafile carries. The
 * instance holds no copy of them: every handle reads the current datafile when
 * it is used, so a new datafile takes effect at the next validation.
 *
 * ```ts
 * const s = createSchemas(f)
 * const result = s.validate("signUp", input)
 * ```
 *
 * The first one made is the one `f.getExtension("schemas")` finds, and what
 * hooks validate with. On a child it answers with the child's context and
 * sticky values, and only the child finds it.
 */
export function createSchemas<
  TSchemas extends object = Record<string, unknown>,
  TVocabularies extends object = Record<string, unknown>,
  TContext extends Context = Context,
>(
  f: Featurevisor | FeaturevisorChildInstance,
  options: SchemasOptions = {},
): Schemas<TSchemas, TVocabularies, TContext> {
  const store = getStore(f);
  const unsubscribes = new Set<() => void>();
  const listenTo =
    (events: ReadonlyArray<Parameters<Featurevisor["on"]>[0]>) => (callback: () => void) => {
      const stops = events.map((event) =>
        event === "context_set" ? onContext(f, callback) : f.on(event, () => callback()),
      );
      const stop = () => stops.forEach((unsubscribe) => unsubscribe());
      unsubscribes.add(stop);
      return () => {
        unsubscribes.delete(stop);
        stop();
      };
    };
  const listen = listenTo(["datafile_set", ...CONTEXT_EVENTS]);
  const listenToDatafiles = listenTo(["datafile_set"]);
  const shared: HandleShared = { sdk: f, store, options, listen, lists: new Map() };
  const plain = new Map<string, SchemaHandleImpl>();
  const withOptions = new WeakMap<object, Map<string, SchemaHandleImpl>>();

  const get = (key: string, handleOptions?: HandleOptions<any, any>) => {
    let handles = handleOptions ? withOptions.get(handleOptions) : plain;
    if (!handles) withOptions.set(handleOptions!, (handles = new Map()));
    let handle = handles.get(key);
    if (!handle) {
      handle = new SchemaHandleImpl(shared, key, () => handleOptions);
      // Only for a key the datafile has, so asking for keys it lacks keeps nothing.
      if (store.entry(key)) handles.set(key, handle);
    }
    return handle;
  };

  const internals: SchemasInternals = {
    createHandle: (key, getOptions, wrapCheck, scope) =>
      new SchemaHandleImpl(shared, key, getOptions, [], wrapCheck, undefined, scope),
    subscribe: listen,
    version: (key) => store.contextualVersion(key),
    followsContext: (key) => store.followsContext(key),
    expectSchema: (key) => {
      const report = () => {
        // Before the first datafile, a form is waiting and nothing is missing yet.
        if (store.api.getRevision() !== NO_REVISION && !store.entry(key)) store.reportMissing(key);
      };
      report();
      return listenToDatafiles(report);
    },
    readAsWritten: () => store.readAsWritten(),
  };

  const schemas = {
    get,
    // Options as a handle's methods take them, which refuse a context passed in their place.
    validate: (key: string, value: unknown, options?: ValidateOptions) =>
      get(key).validate(value, options),
    isValid: (key: string, value: unknown, options?: ValidateOptions) =>
      get(key).isValid(value, options),
    parse: (key: string, value: unknown, options?: ValidateOptions) =>
      get(key).parse(value, options),
    keys: () => store.keys(),
    has: (key: string) => Boolean(store.entry(key)),
    close() {
      for (const stop of unsubscribes) stop();
      unsubscribes.clear();
    },
    [INTERNALS]: internals,
  };

  if (options.register !== false) {
    unsubscribes.add(
      store.api.registerExtension("schemas", schemas, {
        child: "parent" in f ? f : undefined,
        replace: options.register,
        forChild: (child) => createSchemas(child, { ...options, register: false }),
      }),
    );
  }

  return schemas as unknown as Schemas<TSchemas, TVocabularies, TContext>;
}

/** The internals of an instance made by `createSchemas`. */
export function getInternals(schemas: Schemas<any, any>): SchemasInternals {
  const internals = (schemas as unknown as Record<symbol, SchemasInternals>)[INTERNALS];
  if (!internals)
    throw new Error("Expected an instance made by createSchemas from @featurevisor/schemas.");
  return internals;
}
