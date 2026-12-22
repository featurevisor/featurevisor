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

/** What words issues: messages per issue code, and a translating function. */
interface Wording {
  readonly messages?: CodeMessages;
  readonly translate?: SchemasOptions["translate"];
}

/** A provider's wording as committed: a new object when its messages or translate change. */
interface Words extends Wording {
  /** The same object while the messages say the same, which choose an issue's message. */
  readonly said: object;
}

/**
 * The wording an instance a provider creates reads, a store the hooks listen
 * to: the committed render's, so a render React has not committed never words
 * what is on screen, or a hook's while it validates without translating.
 */
interface WordingCell {
  committed: Words;
  /** The words the listeners last heard of. */
  told: Words;
  rendering?: Wording;
  readonly listeners: Set<() => void>;
  readonly subscribe: (listener: () => void) => () => void;
}

function createWordingCell(messages: CodeMessages | undefined, translate: Wording["translate"]) {
  const committed: Words = { messages, translate, said: {} };
  const listeners = new Set<() => void>();
  const cell: WordingCell = {
    committed,
    told: committed,
    listeners,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  return cell;
}

/** The provider's words, the same object for its life, so a new translate renders no hook that words alike. */
const WordsContext = React.createContext<WordingCell | undefined>(undefined);

/** Runs `work` with the provider's instance reading this wording, as a hook validating unworded asks. */
function speak<T>(cell: WordingCell | undefined, wording: Wording, work: () => T): T {
  if (!cell) return work();
  const before = cell.rendering;
  cell.rendering = wording;
  try {
    return work();
  } finally {
    cell.rendering = before;
  }
}

/**
 * Runs an effect in the commit, before layout effects and any effect of the
 * components below, so what they read is what React committed.
 */
const useCommitEffect: typeof React.useEffect =
  (React as Partial<typeof React>).useInsertionEffect ||
  (typeof document === "undefined" ? React.useEffect : React.useLayoutEffect);

/** Runs an effect once the DOM is committed, before the browser paints. */
const useLayoutEffect: typeof React.useEffect =
  typeof document === "undefined" ? React.useEffect : React.useLayoutEffect;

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
       * Messages per issue code, for the instance this provider creates. Validation reads
       * those of the last render React committed, and other messages word the issues
       * `useValidation` shows again.
       */
      messages?: CodeMessages;
      /**
       * The translating function, for the instance this provider creates. Validation reads
       * the one of the last render React committed. Another function words the issues
       * `useValidation` shows again, such as after a language switch, and renders only a
       * hook whose issues it words otherwise, so one written inline costs no render.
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
  const { messages, translate } = props;
  const [cell] = React.useState(() => createWordingCell(messages, translate));
  // Messages written inline are the same words while they hold the same messages.
  useCommitEffect(() => {
    const before = cell.committed;
    const same = sameMessages(before.messages, messages);
    if (before.translate !== translate || !same)
      cell.committed = { messages, translate, said: same ? before.said : {} };
  });
  // Each hook words its issues with them again, and renders again only where they read otherwise.
  useLayoutEffect(() => {
    if (cell.told === cell.committed) return;
    cell.told = cell.committed;
    cell.listeners.forEach((listener) => listener());
  });

  const schemas = React.useMemo(() => {
    if (props.schemas) return props.schemas;
    if (!sdk) return undefined;
    // Read on every validation: the committed render's words, or a hook's while it validates.
    return createSchemas(sdk, {
      get messages() {
        return (cell.rendering || cell.committed).messages;
      },
      get translate() {
        return (cell.rendering || cell.committed).translate;
      },
    });
  }, [props.schemas, sdk, cell]);

  return (
    <SchemasContext.Provider value={schemas}>
      <WordsContext.Provider value={props.schemas ? undefined : cell}>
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

/**
 * What a store holds, read while rendering, and rendered again when it
 * changes. `subscribe` keeps its identity while the store is the same, and
 * `read` reads what `of` names.
 */
function useStore<T>(
  subscribe: (listener: () => void) => () => void,
  read: () => T,
  of: unknown,
): T {
  if (useSyncExternalStore) return useSyncExternalStore(subscribe, read, read);

  // React 16.8 and 17 read while rendering and listen in an effect, which knows what was rendered.
  const [, refresh] = React.useReducer((count: number) => count + 1, 0);
  const value = read();
  React.useEffect(() => {
    const update = () => {
      if (!Object.is(read(), value)) refresh();
    };
    const stop = subscribe(update);
    // What changed between rendering and listening.
    update();
    return stop;
  }, [subscribe, of, value]);
  return value;
}

/** Listens to an SDK instance's context, one function per instance. */
const contextListeners = new WeakMap<Featurevisor, (listener: () => void) => () => void>();

function listenToContext(sdk: Featurevisor): (listener: () => void) => () => void {
  let listen = contextListeners.get(sdk);
  if (!listen) {
    listen = (listener) => sdk.on("context_set", () => listener());
    contextListeners.set(sdk, listen);
  }
  return listen;
}

/** A context as text, worked out once for each context object, which the SDK replaces when it changes. */
const contextKeys = new WeakMap<object, string>();

function contextKeyOf(context: Context): string {
  let key = contextKeys.get(context);
  if (key === undefined) contextKeys.set(context, (key = valueKey(context)));
  return key;
}

/**
 * The SDK instance's context as text while `follow` says a hook acts on it,
 * so the hook renders again when it changes: checks and sources read it, and
 * messages can.
 */
function useInstanceContext(sdk: Featurevisor, follow: boolean): string {
  return useStore(listenToContext(sdk), () => (follow ? contextKeyOf(sdk.getContext()) : ""), sdk);
}

/** What the datafile holds for a key, read again when a datafile is set, or a context the schema reads. */
function useSchemaVersion(schemas: Schemas<any, any>, key: string): unknown {
  const internals = getInternals(schemas);
  // The instance's own listener, the same function for its whole life.
  return useStore(internals.subscribe, () => internals.version(key), key);
}

/**
 * The SDK instance behind a handle, and its schema's version, as
 * `useSchemaVersion` follows it. It is the handle's own, since a provider can
 * be given schemas of another instance than the one around it.
 */
function useOrigin(handle: SchemaHandleImpl | HookHandle): { sdk: Featurevisor; version: unknown } {
  const { sdk, listen, version } = (handle instanceof HookHandle ? handle.inner : handle).origin;
  return { sdk, version: useStore(listen, version, sdk) };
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
function withScope(scope: Context | undefined, context: Context | undefined): Context | undefined {
  return scope ? assignOwn({}, scope, context) : context;
}

interface Call {
  /** The check's or source's key, for forgetting its answers. */
  key: string;
  /** What its answer is kept by. */
  id: string;
  answered: boolean;
  answer?: unknown;
  promise?: Promise<unknown>;
  controller?: AbortController;
  /** How many callers wait for it, those that can never abort included. */
  waiting: number;
}

/** A component's kept answers, which its handles, their views and their fields share. */
interface AnswerKeeper {
  readonly wrap: CheckWrapper;
  /** Forgets the answers of the check or source with this key, or of every one, so the next validation asks again. */
  forget(key?: string): void;
  /** Counts the calls validations have waited on, so a hook can tell whether one waits for a check. */
  readonly waited: number;
  /** Whether a check or source has been seen to read the context, so a hook asks again when it changes. */
  readonly readsContext: boolean;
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
function createAnswerKeeper(onForget: () => void): AnswerKeeper {
  const calls = new Map<string, Call>();
  const seen = new WeakMap<object, Seen>();
  const inputKey = keyOnce();
  const contextKey = keyOnce();

  // An answer is kept by all its check read, which for one that reads the input is the whole form,
  // so a form open all day lets go of those nobody has asked for in a while. A call still under way
  // stays, since others may wait for it.
  const keep = (call: Call) => {
    calls.set(call.id, call);
    if (calls.size <= MAX_ANSWERS) return;
    for (const [id, { answered }] of Array.from(calls))
      if (answered && id !== call.id && calls.size > MAX_ANSWERS / 2) calls.delete(id);
  };

  const wrap: CheckWrapper = (owner, check) =>
    function ask(value, info): unknown {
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
      const id = idOf();
      const kept = calls.get(id);
      if (kept && kept.answered) {
        // The answers asked for last stay longest.
        calls.delete(id);
        calls.set(id, kept);
        return kept.answer;
      }

      let call = kept;
      let answer: Promise<unknown>;
      if (call) {
        const shared = call;
        // A check can read the input or the context after it has waited for something. The answer
        // is then for whoever asked first alone, and a caller with others asks with its own.
        const isOurs = () => shared.id === idOf() || info.signal.aborted;
        answer = shared.promise!.then(
          (given) => (isOurs() ? given : ask(value, info)),
          (error) => {
            if (isOurs()) throw error;
            return ask(value, info);
          },
        );
      } else {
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
            get: () => ((what.context = keeper.readsContext = true), info.context),
          },
        });
        const outcome = check(value, given);
        // What it read while answering keys its answer.
        const asked: Call = { key: owner.key, id: idOf(), answered: false, waiting: 0 };
        if (!isPromise(outcome)) {
          keep({ ...asked, answered: true, answer: outcome });
          return outcome;
        }
        // It is kept by what it read by the end, unless it was forgotten, and a newer call took
        // its place.
        const settle = (answered: boolean) => {
          const held = calls.get(asked.id) === asked;
          if (held) calls.delete(asked.id);
          asked.id = idOf();
          if (held && answered && !calls.has(asked.id)) keep(asked);
          asked.promise = undefined;
        };
        answer = asked.promise = outcome.then(
          (given) => {
            settle(true);
            asked.answered = true;
            return (asked.answer = given);
          },
          (error) => {
            settle(false);
            throw error;
          },
        );
        asked.controller = controller;
        keep(asked);
        call = asked;
      }

      const shared = call;
      keeper.waited++;
      shared.waiting++;
      // A caller that can never abort, such as `lookup` without a signal, waits for good, so
      // the others leaving never aborts the call.
      if (isNeverAborted(info.signal)) return answer;
      info.signal.addEventListener(
        "abort",
        () => {
          shared.waiting--;
          if (shared.waiting === 0 && shared.promise) {
            if (calls.get(shared.id) === shared) calls.delete(shared.id);
            shared.controller?.abort(info.signal.reason);
          }
        },
        { once: true },
      );
      return answer;
    };

  const keeper = {
    waited: 0,
    readsContext: false,
    forget(key?: string) {
      calls.forEach((call, id) => {
        if (key === undefined || call.key === key) calls.delete(id);
      });
      // The hooks validate again, and ask again where an answer was forgotten.
      onForget();
    },
    wrap,
  };
  return keeper;
}

const SUPERSEDED = Symbol("superseded by a newer validation");

/** A validation still waiting on its checks, for a newer one to settle. */
interface Flight {
  readonly controller: AbortController;
  readonly settleWith: (result: SchemaResult<unknown> | Promise<SchemaResult<unknown>>) => void;
}

/**
 * The validation in flight for each of a component's handles: by path for
 * the hook's handles and their fields, which new rules make anew, and by
 * handle for a view's kept fields.
 */
interface Flights {
  get(key: any): Flight | undefined;
  set(key: any, flight: Flight): unknown;
  delete(key: any): boolean;
}

/**
 * What lasts for a component's `useSchema`: its checks' answers, the
 * validations in flight, and what its committed render gave, which its
 * handles validate with, so a render React has not committed never reaches a
 * check or a message.
 */
interface Lasting {
  readonly schemas: Schemas<any, any>;
  readonly key: string;
  readonly committed: {
    options: HandleOptions<any, any> | undefined;
    scope: Context | undefined;
    /** The number of the hook's handle that render gave. */
    handle: number;
  };
  readonly options: () => HandleOptions<any, any> | undefined;
  readonly keeper: AnswerKeeper;
  readonly flights: Flights;
  /** The list `dependents` gave for each field and path, given again while it says the same. */
  readonly dependents: Map<string, ReadonlyArray<string>>;
  /** What the committed options say that rendering reads, which renders the hooks again when it changes. */
  shape: string;
  /** Counts the changes the hooks of the component render and validate again for: options and forgotten answers. */
  changes: number;
  readonly listeners: Set<() => void>;
  readonly subscribe: (listener: () => void) => () => void;
  notify(): void;
}

function createLasting(
  schemas: Schemas<any, any>,
  key: string,
  options: HandleOptions<any, any> | undefined,
  scope: Context | undefined,
): Lasting {
  const committed = { options, scope, handle: 0 };
  const listeners = new Set<() => void>();
  const lasting: Lasting = {
    schemas,
    key,
    committed,
    options: () => committed.options,
    keeper: createAnswerKeeper(() => lasting.notify()),
    flights: new Map(),
    dependents: new Map(),
    shape: shapeOf(options),
    changes: 0,
    listeners,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    notify() {
      lasting.changes++;
      listeners.forEach((listener) => listener());
    },
  };
  return lasting;
}

/** An object's number, the same while it is the same object, for telling functions and messages apart. */
const objectIds = new WeakMap<object, number>();
let lastObjectId = 0;

function idOf(object: object): number {
  let id = objectIds.get(object);
  if (id === undefined) objectIds.set(object, (id = ++lastObjectId));
  return id;
}

/**
 * What options say that rendering reads: the checks and sources, by what
 * they are and what they read, and the form's messages. A check's own
 * function is read when it runs, so a new one each render changes nothing.
 */
function shapeOf(options: HandleOptions<any, any> | undefined): string {
  if (!options) return "";
  const refine = (options.refine || []).map((each) => [
    each.key,
    each.path,
    each.reads,
    each.message,
  ]);
  const sources = (options.optionSources || []).map((each) => [
    each.key,
    each.path,
    each.reads,
    typeof each.search,
    typeof each.lookup,
  ]);
  try {
    return JSON.stringify([refine, sources, options.messages], (_key, value) =>
      typeof value === "function" ? `\u0000${idOf(value)}` : value,
    );
  } catch {
    return String(++lastObjectId);
  }
}

/** What a hook's render validates with, which its effects use too, never a later render's. */
interface At {
  /** The enclosing scopes' context in that render. */
  readonly scope: Context | undefined;
  /** For a view's kept field, the inner handle of the view that render gave it. */
  readonly inner?: SchemaHandleImpl;
}

/** An option only this package's hooks give, so a handle validates as their render saw it. */
const AT = Symbol("at render");

type AtOptions = { [AT]?: At };

/**
 * What a hook's views share while nothing that describes their fields
 * changes: the rules, the context, and the values the schema's conditions and
 * the checks and sources read. A field's handle is then the same object from
 * view to view while its own value is, and says what it said.
 */
interface Family {
  readonly version: string;
  /** A view's own context, as text. */
  readonly given: string;
  readonly described: string;
  /** Each field's handles by its path, with the value each was made for, and the view that last asked. */
  readonly fields: Map<string, Array<{ value: unknown; handle: HookHandle; seen: number }>>;
  readonly flights: Flights;
  /** Counts the views made in the family, so handles no recent view asked for can go. */
  views: number;
  /** How many field handles it keeps. */
  size: number;
}

/**
 * The most field handles a family keeps before it lets go of those no recent
 * view asked for, which it does as a view is made, never while one is read.
 */
const MAX_FAMILY_FIELDS = 10_000;

/** The most answers of checks a component keeps, past which it lets go of the half asked for longest ago. */
const MAX_ANSWERS = 2_000;

/** The handles a family keeps for one field, one per value, such as a value typed and the value saved. */
const MAX_FIELD_VALUES = 4;

/** The views and families a hook's handle keeps, for a render that shows several views of one form. */
const MAX_VIEWS = 4;

/** The most lists `dependents` keeps, by field and path. */
const MAX_DEPENDENTS = 10_000;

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

/**
 * Sets a context's key to undefined, for a key a view's inner handle holds
 * from a scope that has since dropped it.
 */
function dropKey(context: Context, key: string): void {
  Object.defineProperty(context, key, {
    value: undefined,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

/** Counts the hook handles made, so a handle knows whether a committed render gave it. */
let handlesMade = 0;

/** Where a hook's handle, and every handle from it, came from: its number and its render's scope. */
interface Born {
  readonly number: number;
  readonly scope: Context | undefined;
}

/** In a view: the context given to `withInput`, and the context its inner handle holds, the scope's under it. */
interface ViewContext {
  readonly given: Context | undefined;
  readonly holds: Context | undefined;
}

/**
 * A component's handle: the instance's, with the latest validation winning. A
 * newer validation aborts the older one's checks, and the older one settles
 * with the newer one's result, so a slow answer never lands after a newer one.
 *
 * What it describes reads the scope of the render that made it, which says
 * what the rules read. What it hands to application code, a check, a source or
 * a message, has the scope of the committed render, or of the hook's render
 * that asks.
 */
class HookHandle {
  /** Its fields' wrappers, each kept as long as the handle it wraps, which forgets rows nobody asks for. */
  private readonly handles = new WeakMap<SchemaHandleImpl, HookHandle>();
  private listed?: { keys: ReadonlyArray<string>; fields: HookHandle[] };
  /** The latest views, each kept while its input, its context and the rules are the same. */
  private views?: Array<{ input: unknown; given: string; version: string; view: HookHandle }>;
  /** The latest families, which keep their views' field handles. */
  private families?: Family[];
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
    readonly lasting: Lasting,
    /** The hook's handle this one came from. */
    readonly born: Born,
    /** Outside a view: the enclosing scopes' context of the render that made the hook's handle. */
    private readonly captured: Context | undefined,
    /** In a view, and its fields: the context given to it, and what its inner handle holds. */
    private readonly view?: ViewContext,
    /** In a hook's view: the family that keeps its fields' handles, and the value this handle was made for. */
    private readonly family?: Family,
    private readonly own?: unknown,
    /** Whether this is the hook's own handle, whose views keep their fields' handles. */
    private readonly isRoot = false,
  ) {
    this["~standard"] = standardProps(this);
  }

  /** The hook's own handle, describing with the scope of the render that made it. */
  static root(lasting: Lasting, scope: Context | undefined): HookHandle {
    const inner = getInternals(lasting.schemas).createHandle(
      lasting.key,
      lasting.options,
      lasting.keeper.wrap,
      () => scope,
    );
    const born = { number: ++handlesMade, scope };
    return new HookHandle(inner, lasting, born, scope, undefined, undefined, undefined, true);
  }

  get keeper(): AnswerKeeper {
    return this.lasting.keeper;
  }

  /** A view's own context as text, which its checks and sources read with the scope's. */
  get givenKey(): string {
    return this.view ? valueKey(this.view.given) : "";
  }

  /**
   * The context handed to application code: the scope's, under a view's own,
   * under one given to the call. A key a view's inner handle holds from a
   * scope that has since dropped it is dropped too.
   */
  private contextFor(scope: Context | undefined, given: Context | undefined): Context | undefined {
    const { view } = this;
    if (!view) return withScope(scope, given);
    const context: Context = assignOwn({}, scope, view.given, given);
    if (view.holds)
      for (const key of Object.keys(view.holds))
        if (!Object.prototype.hasOwnProperty.call(context, key)) dropKey(context, key);
    return context;
  }

  /**
   * The scope a call hands on: its hook's render's, or else the committed
   * render's, or for a handle a render made that React has not committed yet,
   * that render's, as what it describes reads.
   */
  private scopeOf(options: AtOptions): Context | undefined {
    const at = options[AT];
    if (at) return at.scope;
    const { committed } = this.lasting;
    return this.born.number > committed.handle ? this.born.scope : committed.scope;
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
        run: (query: string, options: SearchOptions & AtOptions = {}) =>
          inner(query, {
            signal: options.signal,
            context: this.contextFor(this.scopeOf(options), options.context),
          }),
      };
    }
    return this.searcher.run;
  }

  lookup(value: unknown, options: SearchOptions & AtOptions = {}) {
    return this.inner.lookup(value, {
      signal: options.signal,
      context: this.contextFor(this.scopeOf(options), options.context),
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
      context: this.contextFor(this.scopeOf({}), options.context),
    });
  }
  validateRules(value: unknown, options: ValidateOptions & AtOptions = {}) {
    const at = options[AT];
    return ((at && at.inner) || this.inner).validateRules(value, {
      signal: options.signal,
      context: this.contextFor(this.scopeOf(options), options.context),
    });
  }
  hasChecks() {
    return this.inner.hasChecks();
  }

  field(path: string | number): HookHandle {
    // The inner handle refuses a number that is no row's index.
    const inner = this.inner.field(path as string);
    // A row's index is its path as text, `field(1)` the handle `field("1")` gives.
    const text = typeof path === "number" ? String(path) : path;
    if (this.family && typeof text === "string" && PLAIN_PATH.test(text))
      return this.member(inner, text.split(".").reduce(ownValue, this.own));
    return this.wrap(inner);
  }

  get reads() {
    return this.inner.reads;
  }

  /** The same list while it says the same, so a form library's `deps` keeps a memoized field still. */
  dependents(path: string): ReadonlyArray<string> {
    const found = this.inner.dependents(path);
    const key = `${this.inner.path}\u0000${path}`;
    const lists = this.lasting.dependents;
    const kept = lists.get(key);
    if (kept && sameItems(kept, found)) return kept;
    const list = Object.freeze(found);
    if (!kept && lists.size >= MAX_DEPENDENTS) lists.delete(lists.keys().next().value!);
    lists.set(key, list);
    return list;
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
    // Options with another key go on to the inner handle, which refuses them.
    if (!Object.keys(options).every((key) => key === "context"))
      return this.wrap(this.inner.withInput(input, options));
    const version = this.inner.version;
    const given = this.view
      ? this.view.given || options.context
        ? assignOwn({}, this.view.given, options.context)
        : undefined
      : options.context;
    const givenKey = valueKey(given);
    const views = this.views || (this.views = []);
    for (const kept of views)
      if (kept.input === input && kept.version === version && kept.given === givenKey)
        return kept.view;
    const holds = this.view
      ? this.view.holds || options.context
        ? assignOwn({}, this.view.holds, options.context)
        : undefined
      : withScope(this.captured, options.context);
    const inner = this.inner.withInput(input, { context: this.view ? options.context : holds });
    // The hook's own handle keeps its views' field handles while nothing that describes them changes.
    const family = this.isRoot
      ? this.familyFor(version, givenKey, this.describedBy(input))
      : undefined;
    const context = { given, holds };
    const view = new HookHandle(inner, this.lasting, this.born, undefined, context, family, input);
    views.unshift({ input, given: givenKey, version, view });
    if (views.length > MAX_VIEWS) views.pop();
    return view;
  }

  /**
   * The family for what describes a view's fields, the latest first, made
   * when there is none. Making a view is where a family over its size lets go
   * of the handles no view of the last two asked for.
   */
  private familyFor(version: string, given: string, described: string): Family {
    const families = this.families || (this.families = []);
    const at = families.findIndex(
      (each) => each.version === version && each.given === given && each.described === described,
    );
    let family: Family;
    if (at === -1) {
      family = {
        version,
        given,
        described,
        fields: new Map(),
        flights: new WeakMap(),
        views: 0,
        size: 0,
      };
      families.unshift(family);
      if (families.length > MAX_VIEWS) families.pop();
    } else {
      family = families[at];
      if (at > 0) families.unshift(families.splice(at, 1)[0]);
    }
    family.views++;
    if (family.size > MAX_FAMILY_FIELDS) {
      const since = family.views - 2;
      family.fields.forEach((kept, path) => {
        const recent = kept.filter((each) => each.seen >= since);
        family.size -= kept.length - recent.length;
        if (recent.length) family.fields.set(path, recent);
        else family.fields.delete(path);
      });
    }
    return family;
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
    const options = this.lasting.options() || {};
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
      context: this.contextFor(this.scopeOf({}), options.context),
    });
  }

  child(key: string): HookHandle {
    const inner = this.inner.child(key);
    return this.family ? this.member(inner, ownValue(this.own, key)) : this.wrap(inner);
  }

  /** A field of a family: the handle kept for its path and value, else a new one. */
  private member(inner: SchemaHandleImpl, value: unknown): HookHandle {
    const family = this.family!;
    const kept = family.fields.get(inner.path);
    if (kept)
      for (const each of kept)
        if (Object.is(each.value, value)) {
          each.seen = family.views;
          each.handle.inner = inner;
          return each.handle;
        }
    const handle = new HookHandle(
      inner,
      this.lasting,
      this.born,
      undefined,
      this.view,
      family,
      value,
    );
    const made = { value, handle, seen: family.views };
    if (!kept) family.fields.set(inner.path, [made]);
    else if (kept.push(made) > MAX_FIELD_VALUES) {
      kept.shift();
      family.size--;
    }
    family.size++;
    return handle;
  }

  /** One wrapper per inner handle, so a field from `fields` is the one `field` gives. */
  private wrap(inner: SchemaHandleImpl): HookHandle {
    let field = this.handles.get(inner);
    if (!field) {
      field = new HookHandle(inner, this.lasting, this.born, this.captured, this.view);
      this.handles.set(inner, field);
    }
    return field;
  }

  /** The context a hook's render hands to application code, a message included. */
  handedContext(at: At): Context | undefined {
    return this.contextFor(at.scope, undefined);
  }

  validate(value: unknown, options: ValidateOptions & AtOptions = {}) {
    const at = options[AT];
    // A hook keeps its own latest validation, so it neither ends nor joins one the application
    // waits on. Their checks still share each call.
    if (at)
      return (at.inner || this.inner).validate(value, {
        context: this.contextFor(at.scope, options.context),
        signal: options.signal,
      });

    const controller = new AbortController();
    const outer = options.signal;
    const forward = () => controller.abort(outer!.reason);
    if (outer) {
      if (outer.aborted) forward();
      else outer.addEventListener("abort", forward, { once: true });
    }
    const release = () => outer && outer.removeEventListener("abort", forward);

    const inner = this.inner;
    // A kept field's inner handle changes from view to view, so its flight is its own. Every
    // other handle's is its path's, which new rules keep.
    const flights = this.family ? this.family.flights : this.lasting.flights;
    const flight = this.family ? this : inner.path;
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
      result = inner.validate(value, {
        context: this.contextFor(this.scopeOf(options), options.context),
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
          if (flights.get(flight)?.controller === controller) flights.delete(flight);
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

const NO_OPTIONS = () => undefined;

/**
 * The handle for a schema, which renders the component again when the
 * datafile changes the schema. It is a new object when the schema's rules, or
 * the context they read, change, and the same one until then, so it works in
 * dependencies, in `memo` and under the React Compiler, as any value does.
 * Options can be written inline: it validates with those of the last render
 * React committed, and renders again when their checks or messages change.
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
  const scope = useScopeContext();
  // What lasts for the component: its checks' answers, those in flight, and what it committed.
  const lasting = React.useMemo(() => createLasting(schemas, key, options, scope), [schemas, key]);
  // Rendering reads the committed options, so a change in what it reads renders again once committed.
  const shape = shapeOf(options);
  useLayoutEffect(() => {
    if (lasting.shape === shape) return;
    lasting.shape = shape;
    lasting.notify();
  });
  useStore(lasting.subscribe, () => lasting.changes, lasting);

  const version = useSchemaVersion(schemas, key);
  // What the rules read in this render's scope, as a digest, so another scope's context the rules
  // do not read keeps the handle.
  const internals = getInternals(schemas);
  const around =
    scope && internals.followsContext(key)
      ? internals.createHandle(key, NO_OPTIONS, undefined, () => scope).version
      : "";
  const handle = React.useMemo(() => HookHandle.root(lasting, scope), [lasting, version, around]);
  // A form that waits for its schema never validates, so a datafile that lacks it is reported here.
  const isMissing = handle.hash === undefined;
  React.useEffect(
    () => (isMissing ? internals.expectSchema(key) : undefined),
    [internals, key, isMissing],
  );
  useCommitEffect(() => {
    lasting.committed.options = options;
    lasting.committed.scope = scope;
    lasting.committed.handle = handle.born.number;
  });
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
  /** What can change the answer without changing what is checked, when it was checked. */
  readonly refresh: string;
  /** All of it but the value, for knowing which issues still hold for another value. */
  readonly around: string;
  readonly value: unknown;
  /** Unworded where the provider's instance validated, for wording while rendering. */
  readonly issues: Issues;
  /** The provider's words when they were checked, which chose their messages. */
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
 * found nothing, as `validate` does, and the result says when they run. Checks
 * and sources that read the context, the instance's or a scope's, are asked
 * again when it changes, and issues are worded again at once for other words
 * or another context, asking nothing.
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
  const { sdk, version } = useOrigin(handle as unknown as SchemaHandleImpl | HookHandle);
  const scope = useScopeContext();
  const cell = React.useContext(WordsContext);
  // The provider's words as committed, which a hook renders again for only where its issues read otherwise.
  const words = cell && cell.committed;
  const hook = handle instanceof HookHandle ? handle : undefined;
  // A hook's handle renders again once options it reads are committed, or answers are forgotten.
  const changes = useStore(
    hook ? hook.lasting.subscribe : noChanges,
    hook ? () => hook.lasting.changes : none,
    hook,
  );
  // What this render validates with, which its effects use too, never a later render's.
  const at: At | undefined = hook ? { scope, inner: hook.inner } : undefined;
  const given = at ? { [AT]: at } : { context: scopeFor(handle, scope) };
  // The provider's own instance validates unworded, with the messages chosen, and the hook
  // words its issues while rendering, so a new translate words them with no validation.
  const unworded =
    !!words && (typeof keyOrHandle === "string" || (!!hook && hook.lasting.schemas === schemas));
  const validate = (rules: boolean, signal?: AbortSignal) => {
    const run = () =>
      rules ? handle.validateRules(value, given) : handle.validate(value, { ...given, signal });
    return unworded ? speak(cell, { messages: words!.messages }, run) : run();
  };

  // Rules are worked out on every render, so the result holds the value as they read it now.
  const rules = validate(true) as SchemaResult<unknown>;
  /**
   * Issues worded by a translate, with the context validation hands a
   * message, the instance's under this render's scope, as validation words
   * its issues last.
   */
  const word = (raw: Issues, translate = words && words.translate): Issues => {
    if (!unworded || !translate || raw.length === 0) return raw;
    const own = hook ? hook.handedContext(at!) : scopeFor(handle, scope);
    const info = { context: sdk.getContext(own) };
    return raw.map((issue) => {
      const said = translate(issue, info);
      return typeof said === "string" ? { ...issue, message: said } : issue;
    });
  };
  const needsChecks = handle.hasChecks();

  const [checked, setChecked] = React.useState<Checked | undefined>();
  // The validation whose checks are running, where the rules fail elsewhere.
  const [running, setRunning] = React.useState<string | undefined>();
  // Checks run again when the value, the datafile, the field, or a value its checks' `reads` name
  // in the view changes, and never for another field typed in. A handle from `withInput` is a new
  // object on every render, so the handle itself never keys them. A field without checks keys
  // nothing, so a large form's values are not written out per render.
  const around = needsChecks
    ? `${String(version)}\u0000${valueKey(handle.checkDependencies())}`
    : "";
  const forKey = needsChecks ? `${valueKey(value)}\u0000${around}` : "";
  // A context its checks or sources read, as the component's kept answers have seen, asks them
  // again when it changes. A plain handle keeps no answers to tell, and one an instance of the
  // application's own words can only word again by validating, so either follows any context.
  const keeper = hook ? hook.keeper : undefined;
  const readsContext = needsChecks && (!keeper || keeper.readsContext || !unworded);
  // Issues follow the instance's context too, which their words can read.
  const hasIssues = !!rules.issues || (!!checked && checked.issues.length > 0);
  const context = useInstanceContext(sdk, readsContext || hasIssues);
  // What can change an answer, or its wording, without changing what is checked: answers forgotten,
  // options committed and a context checks read. A settled result stays on screen while it is
  // checked again for them.
  const refresh = needsChecks
    ? valueKey([changes, readsContext ? [context, scope, hook ? hook.givenKey : ""] : 0])
    : "";

  // The checks in flight, which a newer validation aborts once it has joined the calls they share,
  // and unmounting does.
  const inFlight = React.useRef<AbortController | undefined>(undefined);
  React.useEffect(() => () => inFlight.current?.abort(), []);

  /** Validates this render's value, and keeps what its checks say, unless `isActive` says it is stale. */
  const check = (isActive: () => boolean, onRunning?: () => void) => {
    const waited = keeper ? keeper.waited : 0;
    const older = inFlight.current;
    const controller = (inFlight.current = new AbortController());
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
      outcome = validate(false, controller.signal);
    } catch (error) {
      fail(error);
      return;
    } finally {
      older?.abort();
    }
    // Running once it waits for a check: one the component's answers wait on, or any later answer.
    if (onRunning && isPromise(outcome) && (!keeper || keeper.waited !== waited)) onRunning();
    Promise.resolve(outcome).then((result) => {
      if (isActive())
        setChecked({ for: forKey, refresh, around, value, issues: checksOf(result, rules), words });
      // A validation a newer one aborted is stale, so its error goes nowhere.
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
  // A settled result is checked again at once for what can change it: other messages choose
  // another message for its issues. Kept answers are not asked again.
  const stale =
    settled &&
    (checked.refresh !== refresh ||
      (checked.issues.length > 0 &&
        (unworded
          ? !checked.words || checked.words.said !== words!.said
          : checked.words !== words)));
  const again = `${forKey}\u0001${refresh}`;
  React.useEffect(() => {
    if (!stale) return;
    let active = true;
    check(
      () => active,
      () => setRunning(again),
    );
    return () => {
      active = false;
    };
  }, [stale, words, again]);

  const checks =
    !needsChecks || !checked
      ? NO_ISSUES
      : settled
        ? checked.issues
        : stillHeld(checked, around, value, rules);
  // The rules' issues come first, then the checks', as `validate` gives them.
  const found = checks.length > 0 ? [...(rules.issues || []), ...checks] : rules.issues;
  // Renders again when the provider's words change what this hook's issues say, and only then:
  // their messages chosen, and their words as the committed translate gives them. A handle of
  // another instance, worded by it, renders again for any new words, and validates again.
  useStore(
    cell ? cell.subscribe : noChanges,
    () => {
      if (!cell) return "";
      const now = cell.committed;
      if (!unworded) return now;
      const worded = word(found || NO_ISSUES, now.translate);
      return `${idOf(now.said)}\u0000${valueKey(worded.map((issue) => issue.message))}`;
    },
    cell,
  );
  const issues = found && word(found);
  // Checking where the rules pass, or once a check is asked: for a new value, or again.
  const validating =
    needsChecks && (settled ? stale && running === again : !rules.issues || running === forKey);
  // The same answer is the same object, so an effect can depend on it or on its issues.
  const ruled = (rules as { value?: unknown }).value;
  return React.useMemo(
    () => (issues ? { issues, validating } : { ...rules, validating }) as ValidationResult<T>,
    [validating, issues ? undefined : ruled, issues ? valueKey(issues) : ""],
  );
}

const noChanges = () => () => {};
const none = () => 0;

export interface SearchHookOptions {
  /** Milliseconds to wait after the query changes before searching. */
  debounce?: number;
  /** The fewest characters a query needs before it searches. A shorter one gives no options. */
  minLength?: number;
}

/** What `useSearch` gives: the latest options, and whether a newer search is on its way. */
export interface SearchState<TOption> {
  /**
   * The latest search's options, kept while the next query waits or runs, so a list never
   * flickers empty. None once the source, what it reads or the context changed, until it answers.
   */
  readonly options: ReadonlyArray<TOption>;
  /** Whether a search is waiting for the pause or running, one for a query typed again included. */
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
 * name in the handle's input, or the context, the instance's or the enclosing
 * scopes', change.
 */
export function useSearch<T>(
  field: SchemaHandle<T, boolean, any>,
  query: string | undefined,
  options: SearchHookOptions = {},
): SearchState<SchemaOption<ChoiceOf<T>, unknown>> {
  // A controlled input's value can start undefined, before anything is typed.
  const text = query ?? "";
  const handle = field as unknown as SearchHandle;
  const scope = useScopeContext();
  // A new datafile can change the field the source answers for, so it searches again.
  const { sdk, version } = useOrigin(field as unknown as SchemaHandleImpl | HookHandle);
  const hook = handle instanceof HookHandle ? handle : undefined;
  // A hook's handle renders again once options it reads are committed.
  useStore(
    hook ? hook.lasting.subscribe : noChanges,
    hook ? () => hook.lasting.changes : none,
    hook,
  );
  const dependencies = handle.searchDependencies();
  const active = dependencies !== undefined && text.length >= (options.minLength || 0);
  // A source can read the context, so a search follows the instance's and the scope's, and a view's own.
  const context = useInstanceContext(sdk, active);
  // What a list answers for beside the query. The options of one query stay while the next runs,
  // and never past a change to anything else, such as another account's.
  const around = valueKey([dependencies, scope, context, hook ? hook.givenKey : ""]);
  const forKey = valueKey([around, text, String(version)]);
  // One search, so a query typed again is another, which is on its way until it answers too.
  const run = React.useMemo(() => ({}), [forKey, active, options.debounce]);

  const [state, setState] = React.useState<{
    run?: object;
    around: string;
    options: ReadonlyArray<SchemaOption>;
    error: unknown;
  }>({ around: "", options: EMPTY_LIST, error: undefined });

  React.useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    // This render's handle and scope, never a later render's.
    const search = handle.search;
    const given = hook ? { [AT]: { scope } } : { context: scopeFor(handle, scope) };
    const timer = setTimeout(() => {
      if (!search) return;
      search(text, { signal: controller.signal, ...given }).then(
        (options) => setState({ run, around, options, error: undefined }),
        (error) => {
          // A newer query aborted it, and settles on its own.
          if (!controller.signal.aborted) setState({ run, around, options: EMPTY_LIST, error });
        },
      );
    }, options.debounce || 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [run]);

  if (!active) return { options: EMPTY_LIST, searching: false, error: undefined };
  const settled = state.run === run;
  return {
    options: (state.around === around ? state.options : EMPTY_LIST) as ReadonlyArray<
      SchemaOption<ChoiceOf<T>, unknown>
    >,
    searching: !settled,
    error: settled ? state.error : undefined,
  };
}
