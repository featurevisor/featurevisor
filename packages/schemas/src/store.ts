import type {
  Featurevisor,
  FeaturevisorModuleApi,
  PackageEvaluationScope,
} from "@featurevisor/sdk";
import type { Context, DatafileSchema, SchemaMessages } from "@featurevisor/types";

import {
  annotationsOf,
  childOf,
  referenceOf,
  compileNode,
  compilePattern,
  isNode,
  isPlainObject,
  MAX_REFERENCE_DEPTH,
  textOf,
  type Failure,
  type Matcher,
  type Resolve,
  type Validate,
  requiredKeys,
} from "./engine.js";
import type { MessageLookup, MessageScope } from "./messages.js";
import type { SchemaEvaluation, SchemaEvaluationDetails, SchemaEvaluationReason } from "./types.js";
import { compareNames, hasOwn, type PathStep } from "./paths.js";
import type { Reader } from "./keywords.js";
import { nullableOf } from "./derived.js";
import { readsInput } from "./reading.js";
import { isUnchosen, variantFor, variantWith } from "./variants.js";
import {
  alwaysChanges,
  contextMutates,
  followsContext,
  holdsEntries,
  readsFormAgain,
  outsideReadsOf,
  readsValues,
  type Adjust,
  type OutsideReads,
} from "./view.js";

/** What every schemas instance on one SDK instance shares: its module API and compiled schemas. */
export interface Store {
  readonly api: FeaturevisorModuleApi;
  /** A schema of the current datafile, compiled, or undefined when the datafile has none. */
  readonly resolve: Resolve;
  /** The entry as the datafile holds it. */
  entry(key: string): DatafileSchema | undefined;
  /** The keys of the schemas the datafile holds. */
  keys(): string[];
  /** Whether a schema's keywords read values, at any node and through references, so its description follows the context. */
  readsValues(key: string): boolean;
  /** Whether a schema can read a value otherwise than as given: an excluded field, a blank one or trimmed text. */
  readsInput(key: string): boolean;
  /** Reads every value as it is written from now on, for lint. */
  readAsWritten(): void;
  /** Whether a schema has mutations that always apply, which a handle outside a view describes it with. */
  alwaysChanges(key: string): boolean;
  /** Whether a schema has `issues` entries, which a view's field judges on the whole input. */
  holdsEntries(key: string): boolean;
  /** Whether a schema has mutations that read the context alone, which a handle outside a view applies. */
  contextMutates(key: string): boolean;
  /** Whether a schema has mutations or variants, so its form data is read again under what it read. */
  readsFormAgain(key: string): boolean;
  /** What changes when the schema does, through the schemas it references too, since its hash covers them. */
  version(key: string): unknown;
  /**
   * The same, and for a schema whose rules read the context, a digest of what
   * they read answers, in a context merged over the instance's, so a change to
   * an attribute nothing reads changes nothing, and no context is held in clear.
   */
  contextualVersion(key: string, context?: Context): unknown;
  /**
   * A number that changes when any schema does, whatever revision the datafile
   * gives, since what is kept of one schema can rest on those it references.
   */
  edition(): number;
  /** Whether what a schema says or accepts follows the context, through what its rules read. */
  followsContext(key: string): boolean;
  /**
   * A number that changes when the SDK instance's context or sticky values do,
   * which a view's conditions read, and with every datafile it accepts, since
   * one that keeps its revision can still change a segment or a variable they
   * read. It only ever grows.
   */
  contextVersion(): number;
  /** Reports `schema_not_found` once per key and datafile. */
  reportMissing(key: string): void;
  /**
   * Runs `callback` in a read of the schema, as a getter runs a flag's:
   * modules' `beforeEvaluation` sees `{ type: "schema", key, context }`, and
   * every condition reads the context they leave, so a segment or an attribute
   * means in a schema what it means in a flag. Nothing is observed, for what
   * answers nothing on its own, such as a field's description.
   */
  read<T>(key: string, context: Context | undefined, callback: (scope: Scope) => T): T;
  /**
   * Runs `callback` in the schema's evaluation, through every module phase, as
   * `read` does and then `afterEvaluation` and `observeEvaluation`, so modules
   * see the validation. `callback` answers the reason and details. A condition
   * that fails, such as one reading a dependency cycle, makes the answer
   * `error`, while an error of the application's own that `callback` throws,
   * such as a translator's, is thrown again once modules have seen the
   * evaluation fail.
   */
  evaluate(
    key: string,
    context: Context | undefined,
    callback: (scope: Scope) => {
      reason: SchemaEvaluationReason;
      details: SchemaEvaluationDetails;
    },
  ): SchemaEvaluation;
}

/** What a schema's package evaluation gives: its context and a matcher for its conditions. */
export interface Scope {
  readonly context: Context;
  readonly match: Matcher;
  /** What a keyword reads, which an SDK from before keywords could read does not give. */
  readonly read?: Reader;
  /** The first construct in conditions the SDK does not know, where the SDK can say. */
  readonly unsupported?: (conditions: unknown) => string | undefined;
}

/** The readers a schema's conditions take, whose names say which leaves the SDK knows. */
const SCHEMA_READERS = { input: () => undefined };

const stores = new WeakMap<Featurevisor, Store>();

const SECTION = "schemas";

/** What changes the answers of conditions and reads while the datafile stays. */
export const CONTEXT_EVENTS = [
  "context_set",
  "sticky_features_set",
  "sticky_variables_set",
] as const;

/**
 * Set on an SDK instance once a copy of this package registers its named
 * module there. Every copy reads it, since one process can load two, such as
 * the CommonJS and the ES module builds, and the next copy then registers its
 * own module without the name, which would be a duplicate.
 */
const NAMED = Symbol.for("@featurevisor/schemas/module");

/**
 * The first release of @featurevisor/sdk this package works with, the one whose
 * modules answer package evaluations. The peer ranges on the SDK of this package
 * and of @featurevisor/schemas-react name the same version, which a test in each
 * keeps in step.
 */
export const FIRST_SDK_RELEASE = "4.17.0";

function registerModule(f: Featurevisor): FeaturevisorModuleApi {
  if (typeof (f as Partial<Featurevisor>).addModule !== "function") {
    throw new Error(
      "@featurevisor/schemas takes the instance createFeaturevisor returns, not a child. Pass a child's context to validate instead.",
    );
  }

  let api: FeaturevisorModuleApi | undefined;
  const marks = f as unknown as Record<symbol, boolean>;
  // A frozen module without evaluation hooks costs evaluations nothing.
  f.addModule(
    Object.freeze({
      name: marks[NAMED] ? undefined : "@featurevisor/schemas",
      setup: (moduleApi: FeaturevisorModuleApi) => {
        api = moduleApi;
      },
    }),
  );
  marks[NAMED] = true;

  // Only a closed instance skips a module's setup.
  if (!api) throw new Error("@featurevisor/schemas cannot use an SDK instance that is closed.");
  // Reading a datafile section came first. Validations answer through every module
  // phase since the evaluation contract, which renamed the earlier evaluate to read,
  // so an SDK from before has no read.
  if (typeof api.getEntry !== "function" || typeof api.read !== "function") {
    throw new Error(
      `@featurevisor/schemas needs @featurevisor/sdk ${FIRST_SDK_RELEASE} or later, whose modules answer package evaluations.`,
    );
  }
  return api;
}

/** What says which constructs in a schema's conditions the SDK does not know, where it can. */
function unsupportedOf(api: FeaturevisorModuleApi): Scope["unsupported"] {
  // An SDK from before it has no such member, and leaves such conditions to not match.
  const find = (
    api as {
      findUnsupportedCondition?: (
        conditions: unknown,
        options: { readers: typeof SCHEMA_READERS },
      ) => string | undefined;
    }
  ).findUnsupportedCondition;
  return typeof find === "function"
    ? (conditions) => find.call(api, conditions, { readers: SCHEMA_READERS })
    : undefined;
}

/** A package evaluation's scope as the engine reads it. */
function scopeOf(scope: PackageEvaluationScope, api: FeaturevisorModuleApi): Scope {
  return {
    context: scope.context,
    match: (conditions, readers) => scope.matchConditions(conditions as never, { readers }),
    read: scope.read && ((source) => scope.read(source as never)),
    unsupported: unsupportedOf(api),
  };
}

/** Readers for answering a schema's conditions without a value, whose `input` leaves read nothing. */
const NO_INPUT = { input: () => undefined };

/** A short digest of text, FNV-1a in base 36, so a version holds what was read without showing it. */
function digest(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/** What a diagnostic says of a failure: why, what it means for the values, and what to do about it. */
function describeFailure(failure: Failure): { message: string; details: Record<string, unknown> } {
  // A pattern fails alike in every schema, so it names none and is told once whichever carries it.
  if (failure.code === "schema_pattern_unsupported") {
    const { pattern } = failure;
    return {
      message: `Pattern ${JSON.stringify(pattern)} does not compile as a regular expression with the u flag, so it fails every value.`,
      details: { pattern },
    };
  }
  const { schema } = failure;
  const name = JSON.stringify(schema);
  switch (failure.code) {
    case "schema_mutation_error":
      return {
        message: `A mutation of schema ${name} cannot be applied, so the rules it changes fail every value.`,
        details: { schemaKey: schema },
      };
    case "schema_reference_depth":
      return {
        message: `Schema ${name} fails the value closed, since its references nest more than ${MAX_REFERENCE_DEPTH} deep in the value, or come back to it at the same value.`,
        details: { schemaKey: schema },
      };
    case "schema_check_error": {
      const { check, path } = failure;
      return {
        message: `Check ${JSON.stringify(check)} of schema ${name} threw or rejected, so the value it checks fails closed.`,
        details: { schemaKey: schema, check, path },
      };
    }
    case "schema_keyword_unsupported": {
      const { keyword, format, construct } = failure;
      if (construct !== undefined)
        return {
          message: `Schema ${name} has conditions with ${construct}, which this release of the SDK does not read, so the values they apply to fail closed rather than pass a rule that would refuse them. Upgrade the SDK, or keep the conditions out of what this application's target delivers.`,
          details: { schemaKey: schema, keyword, construct },
        };
      const what =
        format !== undefined
          ? `format ${JSON.stringify(format)}`
          : `keyword ${JSON.stringify(keyword)}`;
      return {
        message: `Schema ${name} uses ${what}, which this release of @featurevisor/schemas does not read, so the values it applies to fail closed. Upgrade the package, or keep the keyword out of what this application's target delivers.`,
        details: { schemaKey: schema, keyword, ...(format !== undefined ? { format } : {}) },
      };
    }
    default: {
      const { code, keyword, read } = failure;
      const why = {
        schema_read_missing: `Keyword ${keyword} of schema ${name} reads ${read}, which has no value, so the values it applies to fail closed. Give it one, or say what the keyword does without it with ifMissing.`,
        schema_read_invalid: `Keyword ${keyword} of schema ${name} reads ${read}, whose value it cannot use, so the values it applies to fail closed.`,
        schema_read_skipped: `Schema ${name} validated without ${keyword}, since ${read} has no value.`,
      };
      return { message: why[code], details: { schemaKey: schema, keyword, read } };
    }
  }
}

/** The value of an open object that allows any value, `additionalProperties: true`, which no rule judges. */
const ANY_VALUE = Object.freeze({});

/** The store for an SDK instance, created and registered on first use. */
export function getStore(f: Featurevisor): Store {
  const existing = stores.get(f);
  if (existing) return existing;

  const api = registerModule(f);
  // Kept per store, never for the module, since two SDK instances can share node
  // objects while their references resolve to different schemas.
  const compiled = new WeakMap<object, Validate>();
  // Any value of an open object that allows any is valid, whatever its type.
  compiled.set(ANY_VALUE, () => {});
  // What was reported, and patterns compiled, for the datafile of `revision`, dropped for a new one.
  const MAX_REPORTED = 1024;
  const reported = new Set<string>();
  const patterns = new Map<string, RegExp | null>();
  // What a schema's rules say of it, worked out once per edition, by what it is and the
  // schema's key. Asked on every validation, so it makes no text to look one up.
  // Each is kept with the node it was worked out for, for an SDK that counts no changes.
  const facts = new Map<string, Map<string, { node: unknown; found: boolean }>>();
  const outside = new Map<string, { node: unknown; reads: OutsideReads }>();
  const fact = (
    name: string,
    key: string,
    work: (node: unknown, resolve: Resolve) => boolean,
  ): boolean => {
    fresh();
    let byKey = facts.get(name);
    if (!byKey) facts.set(name, (byKey = new Map()));
    const node = entry(key);
    const kept = byKey.get(key);
    if (kept && kept.node === node) return kept.found;
    const found = work(node, resolve);
    // A key the datafile lacks keeps nothing, so keys a request names cannot grow it.
    if (node !== undefined) byKey.set(key, { node, found });
    return found;
  };
  let revision: string | undefined;
  let generation: number | undefined;
  let edition = 0;
  // The schemas of the edition. A datafile can keep its revision and still change one.
  let entries: unknown[] = [];
  const fresh = () => {
    if (api.getGeneration) {
      const now = api.getGeneration();
      if (now === generation) return;
      generation = now;
      const next = api.getEntryKeys(SECTION).map((key) => api.getEntry(SECTION, key));
      const same =
        next.length === entries.length && next.every((node, index) => node === entries[index]);
      if (same && api.getRevision() === revision) return;
      entries = next;
    } else if (api.getRevision() === revision) return;
    edition++;
    facts.clear();
    outside.clear();
    if (api.getRevision() === revision) return;
    revision = api.getRevision();
    reported.clear();
    patterns.clear();
  };
  type Diagnostic = Parameters<FeaturevisorModuleApi["reportDiagnostic"]>[0];
  const once = (diagnostic: Diagnostic) => {
    fresh();
    const id = `${diagnostic.code} ${diagnostic.message}`;
    if (reported.has(id)) return;
    // Keys a request names can be anything, so what is remembered is bounded, and told again past it.
    if (reported.size >= MAX_REPORTED) reported.clear();
    reported.add(id);
    api.reportDiagnostic(diagnostic);
  };
  let contextChanges = 0;
  let asWritten = false;
  let watching = false;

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
  resolve.edition = () => {
    fresh();
    return edition;
  };
  resolve.compile = compile;
  // A schema that fails values closed says why once per datafile, as an error.
  resolve.fail = (failure: Failure) => {
    const { code } = failure;
    const { message, details } = describeFailure(failure);
    // Every validation that runs without a limit says so, for telemetry that counts them.
    if (code === "schema_read_skipped")
      return api.reportDiagnostic({ level: "debug", code, message, details });
    // The SDK leaves out an `originalError` that is undefined.
    const originalError = "error" in failure ? failure.error : undefined;
    once({ level: "error", code, message, details, originalError });
  };
  // Each pattern compiles once per datafile, whichever nodes, views and mutations carry it.
  resolve.pattern = (source: string) => {
    fresh();
    let pattern = patterns.get(source);
    if (pattern === undefined) patterns.set(source, (pattern = compilePattern(source)));
    return pattern;
  };

  // What each schema reads from outside its value, and the version each last made of it.
  const fingerprints = new Map<string, { version: string; stamp: string; made: string }>();

  const store: Store = {
    api,
    resolve,
    entry,
    // In name order by code point, as every SDK lists them, whatever order the datafile has.
    keys: () => api.getEntryKeys(SECTION).slice().sort(compareNames),
    readsValues: (key) => fact("values", key, readsValues),
    readsInput: (key) => !asWritten && fact("input", key, readsInput),
    readAsWritten: () => (asWritten = true),
    alwaysChanges: (key) => fact("always", key, alwaysChanges),
    holdsEntries: (key) => fact("entries", key, holdsEntries),
    contextMutates: (key) => fact("contextMutates", key, contextMutates),
    readsFormAgain: (key) => fact("formAgain", key, readsFormAgain),
    edition: resolve.edition,
    version(key) {
      const node = entry(key);
      return node ? (node.hash ?? node) : undefined;
    },
    contextualVersion(key, context) {
      const version = store.version(key);
      if (typeof version !== "string" || !store.followsContext(key)) return version;
      // Worked out again only once the context, a sticky value or the datafile has changed,
      // counting datafiles that keep their revision too.
      const stamp = `${store.contextVersion()} ${api.getRevision()} ${textOf(context)}`;
      const kept = fingerprints.get(key);
      if (kept && kept.version === version && kept.stamp === stamp) return kept.made;
      fresh();
      const fact = outside.get(key);
      const reads =
        fact && fact.node === entry(key)
          ? fact.reads
          : (outside.set(key, { node: entry(key), reads: outsideReadsOf(entry(key), resolve) }),
            outside.get(key)!.reads);
      const answers = store.read(key, context, (scope) => {
        const answer = (work: () => unknown) => {
          try {
            return work();
          } catch {
            return "error";
          }
        };
        return [
          ...reads.conditions.map((conditions) => answer(() => scope.match(conditions, NO_INPUT))),
          ...reads.sources.map((source) => answer(() => scope.read && scope.read(source))),
        ];
      });
      const made = `${version} ${digest(textOf(answers))}`;
      if (fingerprints.size >= MAX_REPORTED) fingerprints.clear();
      fingerprints.set(key, { version, stamp, made });
      return made;
    },
    followsContext: (key) => fact("context", key, followsContext),
    contextVersion() {
      if (api.getGeneration) return api.getGeneration();
      // An SDK before it counted is listened to from the first view on, so an instance without one
      // never makes it work out what changed.
      if (!watching) {
        watching = true;
        for (const event of [...CONTEXT_EVENTS, "datafile_set"] as const)
          f.on(event, () => contextChanges++);
      }
      return contextChanges;
    },
    read(key, context, callback) {
      return api.read({ type: "schema", key, context }, (scope) => callback(scopeOf(scope, api)));
    },
    evaluate(key, context, callback) {
      let conditionFailed = false;
      let thrown: { error: unknown } | undefined;
      const evaluation = api.evaluate({ type: "schema", key, context }, (scope) => {
        try {
          return callback({
            context: scope.context,
            unsupported: unsupportedOf(api),
            match: (conditions, readers) => {
              try {
                return scope.matchConditions(conditions as never, { readers });
              } catch (error) {
                conditionFailed = true;
                throw error;
              }
            },
            read:
              scope.read &&
              ((source) => {
                try {
                  return scope.read(source as never);
                } catch (error) {
                  conditionFailed = true;
                  throw error;
                }
              }),
          });
        } catch (error) {
          if (!conditionFailed) thrown = { error };
          throw error;
        }
      });
      if (thrown) throw thrown.error;
      return evaluation;
    },
    reportMissing(key: string) {
      once({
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
  /** The key beside the field, in a view's values, that brings it along through `dependentRequired`. */
  readonly dependentOn?: string;
  /** The object the field sits in, in a view's values. */
  readonly around?: unknown;
  /** Whether the field, or one it sits in, is excluded. */
  readonly excluded: boolean;
  /** Whether an object the field sits in is read only, which makes the field read only too. */
  readonly readOnly?: boolean;
  /** Whether the path names no one value, outside a view or past `[]` or `*`, so any variant can be there. */
  readonly open: boolean;
}

/** How a view walks: its values, from which step they apply, and what applies a node's matching mutations. */
export interface Walk {
  readonly value: unknown;
  readonly from: number;
  readonly adjust: Adjust;
  /** Whether it has no values, and only applies the mutations that always do. */
  readonly open?: boolean;
}

/** The items of an array without `items`, which are strings, as one object, so its validator is kept. */
const STRING_ITEMS = Object.freeze({ type: "string" });

/**
 * The node of an open object's values: its `additionalProperties` schema, or
 * any value where it is `true`, though not in variants no value has chosen,
 * whose `true` only says nobody can tell an extra key yet.
 */
function valuesNode(node: Record<string, unknown>): unknown {
  const { additionalProperties } = node;
  if (isNode(additionalProperties)) return additionalProperties;
  return additionalProperties === true && !isUnchosen(node) ? ANY_VALUE : undefined;
}

/** Whether an object lists a field. */
const hasField = (node: Record<string, unknown>, key: string): boolean =>
  isNode(node.properties) && hasOwn(node.properties, key);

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
  let dependentOn: string | undefined;
  let around: unknown;
  let excluded = false;
  let readOnly = false;
  let open = !walk || Boolean(walk.open);
  const mpath = [...start.mpath];
  const scopes = [...start.scopes];

  for (let index = 0; index < steps.length; index++) {
    const step = steps[index];
    const inView = walk && index >= walk.from;
    const adjust = inView ? walk.adjust : undefined;
    required = false;
    dependentOn = undefined;
    // The node's messages, then those of each schema it references, at the same depth.
    const seen: string[] = [];
    // A nullable branch can lead back to the node it is in, which no path goes through.
    const passed: unknown[] = [];
    let resolved = adjust ? adjust(node, value) : node;
    // An object that is read only makes every field inside it read only, as `excluded` reaches them.
    readOnly =
      readOnly ||
      childOf(annotationsOf(node, resolve), "readOnly") === true ||
      childOf(childOf(resolved, "annotations"), "readOnly") === true;
    for (;;) {
      // Variants of variants are new objects each time, so the count stops them too.
      if (
        !isNode(resolved) ||
        passed.indexOf(resolved) !== -1 ||
        passed.length > MAX_REFERENCE_DEPTH
      )
        return undefined;
      passed.push(resolved);
      if (isNode(resolved.messages))
        scopes.push({ messages: resolved.messages as SchemaMessages, base: mpath.length });
      const key = resolved.schema;
      let variant = typeof key === "string" ? undefined : variantFor(resolved, value, resolve);
      if (variant && step.kind === "key" && !hasField(variant, step.key)) {
        const other = variantWith(resolved, step.key, resolve);
        // In a view, a field of a variant the value does not say it is does not apply.
        if (other && hasField(other, step.key)) {
          variant = other;
          excluded = excluded || Boolean(inView && !open);
        }
      }
      // An object that can be null has the fields of its other branch.
      const inner = variant || (typeof key !== "string" && nullableOf(resolved, resolve));
      if (inner) {
        resolved = adjust ? adjust(inner, value) : inner;
        continue;
      }
      if (Array.isArray(resolved.oneOf)) return undefined;
      if (typeof key !== "string") break;
      if (seen.indexOf(key) !== -1) return undefined;
      seen.push(key);
      const target = referenceOf(resolved, resolve);
      resolved = adjust ? adjust(target, value) : target;
    }

    if (step.kind === "key") {
      const properties = resolved.properties;
      // A key the object requires is required whatever `properties` holds.
      required = Array.isArray(resolved.required) && resolved.required.indexOf(step.key) !== -1;
      if (!required && isNode(resolved.dependentRequired)) {
        const keys = requiredKeys(resolved, value);
        required = keys.has(step.key);
        dependentOn = keys.get(step.key);
      }
      const values = valuesNode(resolved);
      if (isNode(properties) && hasOwn(properties, step.key)) {
        node = properties[step.key];
        // A view that starts at a field has no input for what is around it, so only what is
        // inside it can say the field does not apply, and it is judged rather than let through.
        excluded =
          excluded || (childOf(node, "excluded") === true && (!walk || index >= walk.from));
        mpath.push(step.key);
      } else if (values) {
        node = values;
        mpath.push("*");
      } else return undefined;
      if (inView) {
        around = value;
        value = childOf(value, step.key);
      }
      continue;
    }

    if (step.kind === "values") {
      const values = valuesNode(resolved);
      if (!values) return undefined;
      node = values;
      mpath.push("*");
      // `*` names no one value.
      open = true;
      if (inView) {
        around = value;
        value = undefined;
      }
      continue;
    }

    // An index or `[]`: every item of an array is described alike.
    if (resolved.type !== "array") return undefined;
    node = resolved.items === undefined ? STRING_ITEMS : resolved.items;
    mpath.push("[]");
    open = open || step.kind === "items";
    if (inView)
      value = step.kind === "index" && Array.isArray(value) ? value[step.index] : undefined;
  }

  return { node, mpath, scopes, value, required, dependentOn, around, excluded, readOnly, open };
}

/**
 * A path's steps with `*` for each key an open object does not list, as the
 * paths of what rules read name one. A path the schema does not describe is as
 * it was.
 */
export function withOpenKeys(
  steps: PathStep[],
  root: unknown,
  resolve: Resolve,
): ReadonlyArray<PathStep> {
  const found = locate(resolve, root, steps);
  if (!found || found.mpath.indexOf("*") === -1) return steps;
  return steps.map((step, at) =>
    found.mpath[at] === "*" && step.kind === "key" && step.key !== "*" ? { kind: "values" } : step,
  );
}
