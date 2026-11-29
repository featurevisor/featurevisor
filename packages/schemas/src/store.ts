import type { Featurevisor, FeaturevisorModuleApi } from "@featurevisor/sdk";
import type { Context, DatafileSchema, SchemaMessages } from "@featurevisor/types";

import {
  childOf,
  compileNode,
  isPlainObject,
  MAX_REFERENCE_DEPTH,
  type Failure,
  type Matcher,
  type Resolve,
  type Validate,
} from "./engine.js";
import type { MessageLookup, MessageScope } from "./messages.js";
import { hasOwn, type PathStep } from "./paths.js";
import type { Adjust } from "./view.js";

/** What every schemas instance on one SDK instance shares: its module API and compiled schemas. */
export interface Store {
  readonly api: FeaturevisorModuleApi;
  /** A schema of the current datafile, compiled, or undefined when the datafile has none. */
  readonly resolve: Resolve;
  /** A node's validator, compiled once per node object for every handle of the SDK instance. */
  compile(node: unknown): Validate;
  /** The entry as the datafile holds it. */
  entry(key: string): DatafileSchema | undefined;
  /** The keys of the schemas the datafile holds. */
  keys(): string[];
  /** What changes when the schema does, through the schemas it references too, since its hash covers them. */
  version(key: string): unknown;
  /** Reports `schema_not_found` once per key. */
  reportMissing(key: string): void;
  /**
   * Runs `callback` in a package evaluation of the schema, as a getter runs a
   * flag's: modules' `beforeEvaluation` sees `{ type: "schema", key, context }`,
   * and every condition reads the context they leave, so a segment or an
   * attribute means in a schema what it means in a flag.
   */
  evaluate<T>(key: string, context: Context | undefined, callback: (scope: Scope) => T): T;
}

/** What a schema's package evaluation gives: its context and a matcher for its conditions. */
export interface Scope {
  readonly context: Context;
  readonly match: Matcher;
}

const stores = new WeakMap<Featurevisor, Store>();

const SECTION = "schemas";

/**
 * The first release of @featurevisor/sdk and @featurevisor/react this package
 * works with, the one that first ships it. Its peer range on
 * @featurevisor/react names the same version, which a test keeps in step.
 */
export const FIRST_RELEASE = "4.14.0";

function registerModule(f: Featurevisor): FeaturevisorModuleApi {
  if (typeof (f as Partial<Featurevisor>).addModule !== "function") {
    throw new Error(
      "@featurevisor/schemas takes the instance createFeaturevisor returns, not a child. Pass a child's context to validate instead.",
    );
  }

  let api: FeaturevisorModuleApi | undefined;
  const setup = (moduleApi: FeaturevisorModuleApi) => {
    api = moduleApi;
  };
  // A frozen module without evaluation hooks costs evaluations nothing.
  f.addModule(Object.freeze({ name: "@featurevisor/schemas", setup }));
  // Another copy of this package on the same instance took the name first.
  if (!api) f.addModule(Object.freeze({ setup }));

  if (!api || typeof api.getEntry !== "function" || typeof api.evaluate !== "function") {
    throw new Error(
      `@featurevisor/schemas needs an @featurevisor/sdk whose modules can read datafile sections, ${FIRST_RELEASE} or later.`,
    );
  }
  return api;
}

/** The store for an SDK instance, created and registered on first use. */
export function getStore(f: Featurevisor): Store {
  const existing = stores.get(f);
  if (existing) return existing;

  const api = registerModule(f);
  // Kept per store, never for the module, since two SDK instances can share node
  // objects while their references resolve to different schemas.
  const compiled = new WeakMap<object, Validate>();
  const reported = new Set<string>();

  const entry = (key: string): DatafileSchema | undefined => {
    const value = api.getEntry(SECTION, key);
    return isPlainObject(value) ? (value as DatafileSchema) : undefined;
  };

  // Validators are kept by node object. A new datafile that changes a schema compiles
  // it again, a view's nodes compile once, since they are the same object for the same
  // mutations, and references resolve at call time.
  const compile = (node: unknown): Validate => {
    let validate = compiled.get(node as object);
    if (!validate) {
      validate = compileNode(node, resolve);
      if (isPlainObject(node)) compiled.set(node, validate);
    }
    return validate;
  };
  const resolve = (key: string) => {
    const node = entry(key);
    return node && { node, validate: compile(node) };
  };
  // Compiling reads the nodes of the schemas a node references without compiling them.
  resolve.node = entry;
  // A schema that fails values closed says why once, as an error.
  resolve.fail = (failure: Failure) => {
    const id =
      failure.code === "schema_pattern_unsupported"
        ? `pattern ${failure.pattern}`
        : `${failure.code} ${failure.schema}`;
    if (reported.has(id)) return;
    reported.add(id);
    if (failure.code === "schema_pattern_unsupported") {
      api.reportDiagnostic({
        level: "error",
        code: failure.code,
        message: `Pattern ${JSON.stringify(failure.pattern)} does not compile as a regular expression with the u flag, so it fails every value.`,
        details: { pattern: failure.pattern },
      });
    } else if (failure.code === "schema_mutation_error") {
      api.reportDiagnostic({
        level: "error",
        code: failure.code,
        message: `A mutation of schema ${JSON.stringify(failure.schema)} cannot be applied, so the rules it changes fail every value.`,
        details: { schemaKey: failure.schema },
        originalError: failure.error,
      });
    } else {
      api.reportDiagnostic({
        level: "error",
        code: failure.code,
        message: `Schema ${JSON.stringify(failure.schema)} follows references more than ${MAX_REFERENCE_DEPTH} deep, so it fails the value. A schema that references itself must read deeper into the value each time.`,
        details: { schemaKey: failure.schema },
      });
    }
  };

  const store: Store = {
    api,
    resolve,
    compile,
    entry,
    keys: () => api.getEntryKeys(SECTION),
    version(key) {
      const node = entry(key);
      return node ? (node.hash ?? node) : undefined;
    },
    evaluate(key, context, callback) {
      return api.evaluate({ type: "schema", key, context }, (scope) =>
        callback({
          context: scope.context,
          match: (conditions, readers) => scope.matchConditions(conditions as never, { readers }),
        }),
      );
    },
    reportMissing(key: string) {
      if (reported.has(`missing ${key}`)) return;
      reported.add(`missing ${key}`);
      api.reportDiagnostic({
        level: "warn",
        code: "schema_not_found",
        message: `Schema "${key}" is not in the datafile. Check that a target delivers it.`,
        details: { schemaKey: key },
      });
    },
  };
  stores.set(f, store);
  return store;
}

/** A field inside a schema: its node, and the message path and messages around it. */
export interface FieldLocation {
  readonly node: unknown;
  readonly mpath: string[];
  /** Schema messages of the nodes on the way, not the field's own, which validating it adds. */
  readonly scopes: MessageScope[];
  /** The field's value in a view's values. */
  readonly value?: unknown;
  /** Whether the object the field sits in requires it, after that object's mutations in a view. */
  readonly required?: boolean;
}

/** How a view walks: its values, from which step they apply, and what applies a node's matching mutations. */
export interface Walk {
  readonly value: unknown;
  readonly from: number;
  readonly adjust: Adjust;
}

/** The items of an array without `items`, which are strings, as one object, so its validator is kept. */
const STRING_ITEMS = Object.freeze({ type: "string" });

/**
 * Follows a path from a node, through references, `properties`, array items and
 * the values an open object allows. It stops at `oneOf`, and gives undefined for
 * a path the schema does not describe. In a view, each node on the way, and each
 * schema it references, has its matching mutations applied for the value there.
 */
export function locate(
  resolve: Resolve,
  root: unknown,
  steps: ReadonlyArray<PathStep>,
  /** Where the root sits: its message path and the messages around it, which are copied. */
  start: MessageLookup = { mpath: [], scopes: [] },
  walk?: Walk,
): FieldLocation | undefined {
  let node = root;
  let value = walk && walk.value;
  let required = false;
  const mpath = [...start.mpath];
  const scopes = [...start.scopes];

  for (let index = 0; index < steps.length; index++) {
    const step = steps[index];
    const inView = walk && index >= walk.from;
    const adjust = inView ? walk.adjust : undefined;
    required = false;
    // The node's messages, then those of each schema it references, at the same depth.
    const seen: string[] = [];
    let resolved = adjust ? adjust(node, value) : node;
    for (;;) {
      if (!isPlainObject(resolved)) return undefined;
      if (isPlainObject(resolved.messages))
        scopes.push({ messages: resolved.messages as SchemaMessages, base: mpath.length });
      const key = resolved.schema;
      if (typeof key !== "string") break;
      if (seen.indexOf(key) !== -1) return undefined;
      seen.push(key);
      const target = resolve.node(key);
      resolved = adjust ? adjust(target, value) : target;
    }
    if (Array.isArray(resolved.oneOf)) return undefined;

    if (step.kind === "key") {
      const properties = resolved.properties;
      if (isPlainObject(properties) && hasOwn(properties, step.key)) {
        node = properties[step.key];
        mpath.push(step.key);
        required = Array.isArray(resolved.required) && resolved.required.indexOf(step.key) !== -1;
      } else if (isPlainObject(resolved.additionalProperties)) {
        node = resolved.additionalProperties;
        mpath.push("*");
      } else return undefined;
      if (inView) value = childOf(value, step.key);
      continue;
    }

    if (step.kind === "values") {
      if (!isPlainObject(resolved.additionalProperties)) return undefined;
      node = resolved.additionalProperties;
      mpath.push("*");
      // `*` names no one value.
      if (inView) value = undefined;
      continue;
    }

    // An index or `[]`: every item of an array is described alike.
    if (resolved.type !== "array") return undefined;
    node = resolved.items === undefined ? STRING_ITEMS : resolved.items;
    mpath.push("[]");
    if (inView)
      value = step.kind === "index" && Array.isArray(value) ? value[step.index] : undefined;
  }

  return { node, mpath, scopes, value, required };
}
