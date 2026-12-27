// The handle `useSchema` gives, and what lasts for the component behind it.

import type { Context } from "@featurevisor/types";
import {
  assignOwn,
  getInternals,
  isPromise,
  parseResult,
  readValues,
  standardProps,
  validity,
  type SchemaHandleImpl,
} from "@featurevisor/schemas/internal";
import type {
  HandleOptions,
  SchemaResult,
  Schemas,
  SearchOptions,
  ValidateOptions,
} from "@featurevisor/schemas";

import { valueKey, shapeOf } from "./keys.js";
import { type AnswerKeeper, createAnswerKeeper } from "./answers.js";

/**
 * A hook's context: the one given merged over the enclosing scopes', as the
 * flag hooks merge theirs. Keys are defined, so `__proto__` stays a key.
 */
function withScope(scope: Context | undefined, context: Context | undefined): Context | undefined {
  return scope ? assignOwn({}, scope, context) : context;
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

export function createLasting(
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

/** What a hook's render validates with, which its effects use too, never a later render's. */
export interface At {
  /** The enclosing scopes' context in that render. */
  readonly scope: Context | undefined;
  /** For a view's kept field, the inner handle of the view that render gave it. */
  readonly inner?: SchemaHandleImpl;
}

/** An option only this package's hooks give, so a handle validates as their render saw it. */
export const AT = Symbol("at render");

type AtOptions = { [AT]?: At };

/**
 * What a hook's views share while nothing that describes their fields
 * changes: the rules, the context, and the values the schema's conditions and
 * the checks and sources read, all of them once a check reads the input
 * without `reads`. A field's handle is then the same object from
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
 * That holds through the hook's handle and its `field(path)`, not across the
 * views `withInput` gives.
 *
 * What it describes reads the scope of the render that made it, which says
 * what the rules read. What it hands to application code, a check, a source or
 * a message, has the scope of the committed render, or of the hook's render
 * that asks.
 */
export class HookHandle {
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

  get progress(): SchemaHandleImpl["progress"] {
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
   * so a memoized field component renders again only when what it shows can. A
   * check seen to read the input without `reads` makes every value one it reads.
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
    // A check seen to read the input without saying what of it makes every value count.
    const all = this.lasting.keeper.readsInput ? input : 0;
    return valueKey(
      [all].concat(
        owners.map((owner) => {
          if (!owner.reads || !owner.reads.length) return 0;
          // A path without `[]` or `*` reads one place, whose value alone says where it is.
          if (!owner.reads.some((read) => MANY_PLACES.test(read)))
            return readValues(owner as never, input);
          if (!placed) placed = { input: withPlaces(input, "") };
          return readValues(owner as never, placed.input);
        }),
      ),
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
    // The latest wins among validations through this handle and its `field(path)`, whose flight
    // is their path's, which new rules keep. A view, and its fields, are their own: one made
    // for another input neither ends nor settles another's.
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

/**
 * The enclosing scopes' context for a handle that has none of its own: a plain
 * handle, such as `s.get(key)` gives. A hook's handle adds its own, and a view
 * holds the context it was given.
 */
export function scopeFor(handle: unknown, scope: Context | undefined): Context | undefined {
  return handle instanceof HookHandle || (handle as SchemaHandleImpl).viewValues() !== undefined
    ? undefined
    : scope;
}
