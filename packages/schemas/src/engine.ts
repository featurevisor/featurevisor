import { applyVariableOperations, type ConditionReaders } from "@featurevisor/sdk";
import type {
  DatafileSchema,
  DatafileSchemaIssueEntry,
  DatafileSchemaMutation,
  SchemaMessages,
} from "@featurevisor/types";

import { FORMAT_NAMES, matchesFormat } from "./formats.js";
import {
  readInput,
  readKeywords,
  readSource,
  resolveKeywords,
  unsupportedRead,
  type Reader,
} from "./keywords.js";
import {
  chooseMessage,
  type MessageLookup,
  type MessageScope,
  type MessageSources,
} from "./messages.js";
import { assignOwn, compareNames, hasOwn, isAtOrInside, ownValue, type PathTree } from "./paths.js";
import type { IssueCode, PathKey, SchemaIssue, SchemasOptions } from "./types.js";
import { variantFor, variantsOf } from "./variants.js";

/** Where validation is in a value: its path, its message path and the schema messages around it. */
export interface Position extends MessageLookup {
  readonly path: ReadonlyArray<PathKey>;
  /** The object the field sits in, whose fields a lookup's key can read. */
  readonly around?: unknown;
  /** For a value of an open object, its key, which every issue about the value carries in its params. */
  readonly valueKey?: string;
}

/**
 * A field's or an item's place below another, whose paths are made only when
 * an issue asks for them, so a value that passes allocates none for each of
 * its fields. `mkey` is what the message path adds: the key, `"[]"` for an
 * item, `"*"` for an open object's value, or nothing for a key the object
 * words itself.
 *
 * An object or a list walks its fields or items with one place, moved from
 * one to the next, and a node with messages or a title sets them on the place
 * while its rules run. That is safe because nothing keeps a place once the
 * walk below it returns: an issue takes its path and its words as it is
 * reported.
 */
class Place implements Position {
  private madePath?: PathKey[];
  private madeMpath?: ReadonlyArray<string>;
  readonly depth: number;
  readonly mdepth: number;

  constructor(
    private readonly parent: Position,
    private key: PathKey,
    private mkey: string | undefined,
    public scopes: ReadonlyArray<MessageScope>,
    readonly around?: unknown,
    public title?: string,
    readonly listTitle?: string,
  ) {
    this.depth = depthOf(parent) + 1;
    this.mdepth = mdepthOf(parent) + (mkey === undefined ? 0 : 1);
  }

  /** The sibling at `key`, whose message path adds `mkey`, which is never absent here. */
  move(key: PathKey, mkey: string): this {
    if (key !== this.key) {
      this.key = key;
      this.madePath = undefined;
    }
    if (mkey !== this.mkey) {
      this.mkey = mkey;
      this.madeMpath = undefined;
    }
    return this;
  }

  get path(): ReadonlyArray<PathKey> {
    return this.madePath || (this.madePath = [...this.parent.path, this.key]);
  }

  /** An open object's value's key, which its issues carry, so a message can name it. */
  get valueKey(): string | undefined {
    return this.mkey === "*" ? String(this.key) : undefined;
  }

  get mpath(): ReadonlyArray<string> {
    if (!this.madeMpath)
      this.madeMpath =
        this.mkey === undefined ? this.parent.mpath : [...this.parent.mpath, this.mkey];
    return this.madeMpath;
  }
}

/** How deep in the value a place is, without making its path. */
function depthOf(at: Position): number {
  return at instanceof Place ? at.depth : at.path.length;
}

/** How long a place's message path is, without making it. */
function mdepthOf(at: Position): number {
  return at instanceof Place ? at.mdepth : at.mpath.length;
}

/** One validation: where issues go and how they are worded. */
export interface Run {
  readonly schema: string;
  readonly issues: SchemaIssue[];
  readonly sources: MessageSources;
  readonly translate?: NonNullable<SchemasOptions["translate"]>;
  /** Counting `oneOf` branches only notes whether a branch failed, without wording anything. */
  readonly trial?: boolean;
  /** What each branch tried said of a value, by the branch and the value. */
  trials?: Map<unknown, Map<unknown, Trial[]>>;
  failed: boolean;
  /** The paths of the issues of shape found so far, which hold back the `issues` entries that read them. */
  shapes?: Array<ReadonlyArray<PathKey>>;
  /** With it, a validation only notes where an issue entry reports, without wording anything. */
  readonly entries?: PathTree;
  /** How many references the walk follows at this point, which only a value nested as deep can need. */
  depth?: number;
  /**
   * The references being followed, each key beside how deep in the value it was
   * followed, so one that comes back to its schema at the same value fails at
   * once, rather than after as many steps as its branches multiply to.
   */
  following?: Array<string | number>;
  /** Answers a mutation's or an issue entry's conditions, in the schema's package evaluation. */
  readonly match: Matcher;
  /** Reads what a keyword or an entry's param names, in the same evaluation, where the SDK can. */
  readonly read?: Reader;
  /** How the value is read, for a schema that does not read every value as given. */
  reading?: Reading;
  /**
   * The mutations that matched each node and value this validation has asked
   * about, as node, value and id in turn, so reading a value and judging it ask
   * the SDK once.
   */
  matched?: unknown[];
  /** The first construct in conditions the SDK does not know, where the SDK can say, which fails a node closed. */
  readonly unsupported?: (conditions: unknown) => string | undefined;
  /**
   * Reports only the issue entries of the objects above this depth, for a
   * field of a view, which judges the entries around it on the whole input
   * and its own below it.
   */
  entriesAbove?: number;
}

export type Validate = (value: unknown, run: Run, at: Position) => void;

/** Whether a branch of a `oneOf` took a value, and what beside the value its answer can depend on. */
interface Trial {
  readonly around: unknown;
  readonly level: number;
  readonly depth: number;
  readonly followed: string;
  readonly failed: boolean;
  /** The value as the branch read it. */
  readonly read: unknown;
}

/** How a schema whose fields can be excluded, blank or trimmed reads a value, before its rules see it. */
export interface Reading {
  /** The value as a node's rules see it, sharing what it leaves unchanged. */
  read(node: unknown, value: unknown): unknown;
  /** Whether the field at a path from a node, or one it sits in, is excluded, for a value already read. */
  excludes(node: unknown, path: ReadonlyArray<string>, value: unknown): boolean;
  /** Notes the branch that took a value under a `oneOf` its kind could not choose from, and the value as that branch read it. */
  took(node: unknown, value: unknown, branch: unknown, read: unknown): void;
  /** What validating answers with: a value already read and judged, with each branch noted reading its part. */
  settled(node: unknown, value: unknown): unknown;
}

/**
 * Answers conditions with the SDK's engine, in the schema's package
 * evaluation, so a module's context reaches them as it reaches a flag's.
 */
export type Matcher = (conditions: unknown, readers: ConditionReaders) => boolean;

/** Why a schema fails values closed, reported once per datafile by the store as an error diagnostic. */
export type Failure =
  | { code: "schema_pattern_unsupported"; pattern: string }
  | { code: "schema_mutation_error"; schema: string; error: unknown }
  | { code: "schema_reference_depth"; schema: string }
  /** A check in code or an option source's lookup that throws or rejects, by its key and its path. */
  | { code: "schema_check_error"; schema: string; check: string; path: string; error: unknown }
  /**
   * A key or a `format` this release does not read, from a newer release, by its name, or
   * conditions holding a construct the SDK does not know, under `keyword: "conditions"`.
   */
  | {
      code: "schema_keyword_unsupported";
      schema: string;
      keyword: string;
      format?: string;
      construct?: string;
    }
  /** A keyword's value that has none, or one the keyword cannot use, by what it reads. */
  | {
      code: "schema_read_missing" | "schema_read_invalid" | "schema_read_skipped";
      schema: string;
      keyword: string;
      read: string;
    };

/**
 * A compiled schema by key in the current datafile, for references, or
 * undefined when it has none. `node` reads a schema without compiling it, for
 * what reads a node while compiling, so a schema that references itself
 * compiles, and `compile` compiles any other node, when validating. `fail`
 * reports why a schema fails values closed. `pattern` gives a pattern compiled
 * once per datafile, or null when it does not compile.
 */
export type Resolve = ((
  key: string,
) => { node: DatafileSchema; validate: Validate } | undefined) & {
  node: (key: string) => DatafileSchema | undefined;
  /** A number that changes when any schema does, so what references led to stands while it stays. */
  edition: () => number;
  /** A node's validator, compiled once for the node. */
  compile: (node: unknown) => Validate;
  fail: (failure: Failure) => void;
  pattern: (source: string) => RegExp | null;
};

/**
 * The most references a validation follows inside one another, which limits
 * how deep a value can nest through them: a tree whose nodes each reference
 * the tree's schema can be 128 levels deep. A loop of references at one
 * value, which lint rejects, reaches the limit too. Past it, the walk fails
 * closed.
 */
export const MAX_REFERENCE_DEPTH = 128;

type Node = DatafileSchema & Record<string, unknown>;

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  // This realm's `Object.prototype` first, then any realm's, as `structuredClone`,
  // a frame or a worker can hand over.
  return (
    prototype === Object.prototype ||
    prototype === null ||
    Object.getPrototypeOf(prototype) === null
  );
}

/**
 * Whether a schema node, or a part of one such as `properties`, is an object.
 * Nodes come from a datafile, which is JSON, so they need no prototype check:
 * only values given to validate do.
 */
export function isNode(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A plain object's own value for a key, or undefined for anything else. */
export function childOf(value: unknown, key: string): unknown {
  return isPlainObject(value) ? ownValue(value, key) : undefined;
}

/** A string's length in code points, as JSON Schema counts it, so an emoji counts one. */
function codePointLength(value: string): number {
  let length = value.length;
  for (let index = 0; index < value.length - 1; index++) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        length--;
        index++;
      }
    }
  }
  return length;
}

/** Deep equality of JSON values: arrays item by item, objects key by key in any order, numbers by value, so `-0` is `0`. */
export function sameJson(first: unknown, second: unknown): boolean {
  if (first === second) return true;
  if (typeof first !== "object" || typeof second !== "object" || !first || !second) return false;
  if (Array.isArray(first) !== Array.isArray(second)) return false;
  if (Array.isArray(first)) {
    const other = second as unknown[];
    if (first.length !== other.length) return false;
    return first.every((item, index) => sameJson(item, other[index]));
  }
  const firstKeys = Object.keys(first);
  const secondKeys = Object.keys(second);
  if (firstKeys.length !== secondKeys.length) return false;
  return firstKeys.every(
    (key) =>
      hasOwn(second, key) &&
      sameJson((first as Record<string, unknown>)[key], (second as Record<string, unknown>)[key]),
  );
}

/**
 * A value as text that two values share when `sameJson` calls them the same,
 * so a repeat in a long list is found in one pass over it.
 */
export function textOf(value: unknown, depth = 0): string {
  // Deeper than any schema reads, two values are the same, so a hostile one cannot run the stack out.
  if (depth > MAX_TEXT_DEPTH) return "…";
  if (Array.isArray(value)) return `[${value.map((item) => textOf(item, depth + 1)).join()}]`;
  if (typeof value !== "object" || value === null)
    return typeof value === "string" ? JSON.stringify(value) : String(value);
  const entries = Object.keys(value).sort();
  return `{${entries.map((key) => `${JSON.stringify(key)}:${textOf((value as Record<string, unknown>)[key], depth + 1)}`).join()}}`;
}

/** How deep `textOf` reads a value. */
const MAX_TEXT_DEPTH = 1024;

/** The index of the first item that repeats an earlier one, or -1. */
function repeatedAt(list: ReadonlyArray<unknown>): number {
  const seen = new Set<string>();
  // Each item adds one entry, unless an earlier one added it.
  return list.findIndex((item, index) => seen.add(textOf(item)).size === index);
}

/** The kind of a value, as an issue names what it received. */
function kindOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isFinite(value) ? "number" : String(value);
  if (typeof value === "object" && !isPlainObject(value)) {
    // A Date, a File or a class instance is not an object as JSON has them.
    const name = (value as { constructor?: { name?: unknown } }).constructor?.name;
    return typeof name === "string" && name ? name.toLowerCase() : "object";
  }
  return typeof value;
}

/** Issues after which an object's `issues` could not trust the values they compare. */
const SHAPE_CODES: ReadonlyArray<string> = [
  "type",
  "required",
  "enum",
  "const",
  "additionalProperties",
  "oneOf",
  "schemaNotFound",
  // The operators that read timestamps and versions cannot compare a value that is neither.
  "format",
];

export function report(
  run: Run,
  at: Position,
  code: IssueCode,
  params: Record<string, unknown>,
  ownMessage?: string,
): void {
  run.failed = true;
  if (SHAPE_CODES.indexOf(code) !== -1) (run.shapes || (run.shapes = [])).push(at.path);
  if (run.trial) return;
  if (run.entries) {
    if (code === "refine") run.entries.add(at.path);
    return;
  }
  // The field's title, so a message can say `{title} is required`, or for an item without one its list's.
  const title = at.title ?? at.listTitle;
  if (title !== undefined) params = { ...params, title };
  // An open object's value's key, so a message can name which, never over a key of the issue's own.
  const { valueKey } = at;
  if (valueKey !== undefined && !hasOwn(params, "key")) params = { ...params, key: valueKey };
  const message = chooseMessage(code, params, at, run.sources, ownMessage);
  run.issues.push({ message, path: at.path, code, params, schema: run.schema });
}

/**
 * Hands each issue from an index on to the instance's `message`, the last
 * step of its wording, once mutations have named theirs, so a translator sees
 * `mutation` too.
 */
export function translate(run: Run, from = 0): void {
  const { translate } = run;
  if (!translate) return;
  for (let index = from; index < run.issues.length; index++) {
    const issue = run.issues[index];
    const message = translate(issue, run.sources.info);
    if (typeof message === "string") run.issues[index] = { ...issue, message };
  }
}

/** Where a missing field's issue sits: at the field, worded by the messages for that field, with its title. */
export function missingField(
  path: ReadonlyArray<PathKey>,
  mpath: ReadonlyArray<string>,
  scopes: ReadonlyArray<MessageScope>,
  field: unknown,
  resolve: Resolve,
): Position {
  return {
    path,
    mpath,
    scopes: [...scopes, ...ownScopes(field, mpath.length, resolve)],
    title: titleOf(field, resolve),
  };
}

/**
 * Where a reference keeps what mutations of the nodes around it change for this
 * use of the schema. A mutated node alone has it, never a datafile.
 */
const OVERRIDES = "\u0000overrides";

/** Each reference's schema with its overrides, kept until the reference leads to another schema. */
const uses = new WeakMap<object, { target: DatafileSchema; node: Node }>();

/**
 * The schema a reference leads to, as this use of it has it: after the
 * schema's own mutations come the changes that mutations around the reference
 * make, so the use has the last word, and every other use stays as it is.
 */
export function referenceOf(
  node: Record<string, unknown>,
  resolve: Resolve,
): DatafileSchema | undefined {
  const target = resolve.node(node.schema as string);
  const overrides = node[OVERRIDES];
  if (!target || !Array.isArray(overrides)) return target;
  let use = uses.get(node);
  if (!use || use.target !== target) {
    const mutations = [...(target.mutations || []), ...overrides];
    use = { target, node: assignOwn({}, target, { mutations }) as Node };
    uses.set(node, use);
  }
  return use.node;
}

/** What sits beside a reference and belongs to the use, so a path to it stays there. */
export const BESIDE_REFERENCE: ReadonlyArray<unknown> = [
  "schema",
  "messages",
  "annotations",
  "excluded",
];

/** How much of an operation's path leads to a reference that the rest goes on past, or undefined. */
export function pastReference(
  rules: unknown,
  path: ReadonlyArray<unknown>,
): ReadonlyArray<unknown> | undefined {
  let node = rules;
  let index = 0;
  while (index < path.length) {
    const part = path[index];
    if (isNode(node) && typeof node.schema === "string" && BESIDE_REFERENCE.indexOf(part) === -1)
      return path.slice(0, index);
    if (part === "properties") node = childOf(childOf(node, part), path[index + 1] as string);
    else if (part === "items" || part === "additionalProperties") node = childOf(node, part);
    else if (part === "oneOf") {
      const branches = childOf(node, part);
      node = Array.isArray(branches) ? branches[path[index + 1] as number] : undefined;
    } else return undefined;
    index += part === "properties" || part === "oneOf" ? 2 : 1;
  }
  return undefined;
}

/** A node's annotations, over those of the schema it references, so the reference's own win. */
export function annotationsOf(
  node: unknown,
  resolve: Resolve,
  seen = new Set<string>(),
): Record<string, unknown> | undefined {
  if (!isNode(node)) return undefined;
  const own = isNode(node.annotations) ? node.annotations : undefined;
  if (typeof node.schema !== "string" || seen.has(node.schema)) return own;
  seen.add(node.schema);
  const referenced = annotationsOf(referenceOf(node, resolve), resolve, seen);
  return referenced && own ? assignOwn({}, referenced, own) : own || referenced;
}

/** A node's `title` annotation, through the schema it references. */
export function titleOf(node: unknown, resolve: Resolve): string | undefined {
  return ownTitle(annotationsOf(node, resolve));
}

/** A title, which text that is empty or all white space is not. */
function ownTitle(annotations: unknown): string | undefined {
  const title = childOf(annotations, "title");
  return typeof title === "string" && title.trim() !== "" ? title : undefined;
}

/** What an `enum`'s `options` annotation says about one value, keyed by the value, or a value's JSON text. */
export function optionEntry(node: Node, value: unknown): Record<string, unknown> | undefined {
  const options = isNode(node.annotations) ? node.annotations.options : undefined;
  const key = typeof value === "string" ? value : JSON.stringify(value);
  const entry = childOf(options, key);
  return isPlainObject(entry) ? entry : undefined;
}

/** Each choice's title, when every choice has one, for an `enum` issue's `titles`. */
function titlesOf(entries: unknown[]): { titles?: string[] } {
  const titles = entries.map((entry) => (isPlainObject(entry) ? entry.title : undefined));
  return titles.length > 0 && titles.every((title) => typeof title === "string")
    ? { titles: titles as string[] }
    : {};
}

/** Schema messages around a field: its own node's, and a referenced schema's root's. */
function ownScopes(
  node: unknown,
  base: number,
  resolve: Resolve,
  scopes: MessageScope[] = [],
  seen = new Set<string>(),
): MessageScope[] {
  if (!isNode(node)) return scopes;
  if (isNode(node.messages)) scopes.push({ messages: node.messages as SchemaMessages, base });
  if (typeof node.schema === "string" && !seen.has(node.schema)) {
    seen.add(node.schema);
    ownScopes(referenceOf(node, resolve), base, resolve, scopes, seen);
  }
  return scopes;
}

/**
 * What a node says of a value: the node a reference leads to, and for one with
 * variants, its shared fields with those of the variant the value says it is.
 * Without a value, the shared fields alone.
 */
export function resolveNode(node: unknown, resolve: Resolve, value?: unknown): Node | undefined {
  let resolved = followNode(node, resolve);
  // A variant can have variants of its own, though never more than a value can nest.
  for (
    let variant = resolved, depth = 0;
    variant && depth < MAX_REFERENCE_DEPTH;
    variant = resolved && (variantFor(resolved, value, resolve) as Node | undefined), depth++
  )
    resolved = variant;
  return resolved;
}

/** The node a reference leads to, through any chain of references. */
export function followNode(node: unknown, resolve: Resolve, seen?: Set<string>): Node | undefined {
  if (!isNode(node)) return undefined;
  const key = node.schema;
  if (typeof key !== "string") return node as Node;
  // The set of references followed, made only for a node that is one.
  if (!seen) seen = new Set();
  else if (seen.has(key)) return undefined;
  seen.add(key);
  return followNode(referenceOf(node, resolve), resolve, seen);
}

/** The kinds of value a branch takes, or undefined when the branch alone cannot say. */
function branchKinds(node: unknown, resolve: Resolve): Set<string> | undefined {
  const resolved = resolveNode(node, resolve);
  if (!resolved) return undefined;
  if (Array.isArray(resolved.oneOf)) return undefined;
  if (resolved.type) {
    const type = resolved.type === "integer" ? "number" : String(resolved.type);
    return new Set([type]);
  }
  if ("const" in resolved) return new Set([kindOf(resolved.const)]);
  if (Array.isArray(resolved.enum)) return new Set(resolved.enum.map(kindOf));
  return undefined;
}

/** Whether a node is a `oneOf` whose every branch is a `const`, a list of choices like an `enum`. */
export function isConstList(node: Node, resolve: Resolve): boolean {
  const branches = node.oneOf;
  return (
    Array.isArray(branches) &&
    branches.length > 0 &&
    branches.every((branch) => {
      const resolved = resolveNode(branch, resolve);
      return Boolean(resolved && "const" in resolved);
    })
  );
}

interface OneOfKinds {
  /** The edition of the schemas they were worked out in, since a branch or a field of it can reference one. */
  edition: number;
  /** The branch that takes each kind of value, when no two branches take the same kind. */
  select?: Map<string, number>;
}

/** A `oneOf` of consts, which reports `enum` with its values, as an `enum` does. */
function compileConstList(node: Node, resolve: Resolve): Validate {
  const branchNodes = node.oneOf as unknown[];
  return (value, run, at) => {
    // The list of choices is made only for an issue that names it.
    for (const branch of branchNodes)
      if (sameJson(value, resolveNode(branch, resolve)?.const)) return;
    const options = branchNodes.map((branch) => resolveNode(branch, resolve)?.const);
    const titles = titlesOf(branchNodes.map((branch) => annotationsOf(branch, resolve)));
    report(run, at, "enum", { options, ...titles });
  };
}

/**
 * The one branch of a `oneOf` that takes a value's kind, or undefined when
 * several do, none does, or a branch cannot say what it takes.
 */
export function soleBranch(node: Record<string, unknown>, value: unknown, resolve: Resolve) {
  const kind = kindOf(value);
  let sole: unknown;
  for (const branch of node.oneOf as unknown[]) {
    const kinds = branchKinds(branch, resolve);
    if (!kinds) return undefined;
    if (!kinds.has(kind)) continue;
    if (sole !== undefined) return undefined;
    sole = branch;
  }
  return sole;
}

function compileOneOf(node: Node, resolve: Resolve): Validate {
  const branchNodes = node.oneOf as unknown[];
  // A validator is kept by its node, which a later datafile can share while a schema
  // it references changes, so nothing read through a reference is decided here.
  const fixed = branchNodes.every((branch) => childOf(branch, "schema") === undefined);
  if (fixed && isConstList(node, resolve)) return compileConstList(node, resolve);
  const constList = fixed ? undefined : compileConstList(node, resolve);
  const branches = branchNodes.map((branch) => resolve.compile(branch));
  let cached: OneOfKinds | undefined;

  // The kinds each branch takes, kept until a schema changes.
  const kindsNow = (): OneOfKinds => {
    const edition = resolve.edition();
    if (cached && cached.edition === edition) return cached;
    // Disjoint when every branch can say what it takes and no kind repeats across them.
    const select = new Map<string, number>();
    let disjoint = true;
    for (let index = 0; disjoint && index < branchNodes.length; index++) {
      const kinds = branchKinds(branchNodes[index], resolve);
      if (!kinds) disjoint = false;
      else
        kinds.forEach((kind) => (select.has(kind) ? (disjoint = false) : select.set(kind, index)));
    }
    cached = { edition, select: disjoint ? select : undefined };
    return cached;
  };

  return (value, run, at) => {
    if (constList && isConstList(node, resolve)) {
      constList(value, run, at);
      return;
    }
    // Objects told apart by a field: the one the value names judges it, with the shared fields.
    const variant = variantFor(node, value, resolve);
    if (variant) {
      resolve.compile(variant)(value, run, at);
      return;
    }

    const { select } = kindsNow();

    if (select) {
      // The value's type selects a branch, whose own issues are the ones reported.
      const selected = select.get(kindOf(value));
      if (selected === undefined) report(run, at, "oneOf", { matches: 0 });
      else branches[selected](value, run, at);
      return;
    }

    let matches = 0;
    let taken: { branch: unknown; read: unknown } | undefined;
    for (let index = 0; index < branches.length; index++) {
      const { failed, read } = tryBranch(node, index, branches[index], value, run, at, resolve);
      if (failed) continue;
      matches++;
      taken = { branch: branchNodes[index], read };
    }
    if (matches !== 1) report(run, at, "oneOf", { matches });
    else if (run.reading) run.reading.took(node, value, taken!.branch, taken!.read);
  };
}

/** Whether a branch can read what is beside its value, as a limit looked up by a field there does. */
function looksBeside(branch: unknown, resolve: Resolve): boolean {
  let node = resolveNode(branch, resolve);
  // What is beside a list is beside its items too, however many lists are in one another.
  for (let depth = 0; node; depth++) {
    if (node.oneOf || node.mutations || readKeywords(node).length > 0) return true;
    if (depth === MAX_REFERENCE_DEPTH) return true;
    node = resolveNode(node.items, resolve);
  }
  return false;
}

/**
 * Whether a branch takes a value. Branches that lead to the same schema again,
 * as a filter's or a tree's do, try what is inside the value once for each
 * branch around it, twice as often with every level, so an object or a list is
 * tried once by each branch, and answers the same from then on.
 */
function tryBranch(
  node: Node,
  index: number,
  validate: Validate,
  value: unknown,
  run: Run,
  at: Position,
  resolve: Resolve,
): Pick<Trial, "failed" | "read"> {
  const branch = (node.oneOf as unknown[])[index];
  // Text, a number or a boolean holds nothing to come back to.
  if (typeof value !== "object" || value === null) return judge(branch, validate, value, run, at);
  const around = looksBeside(branch, resolve) ? at.around : undefined;
  const depth = run.depth || 0;
  const level = depthOf(at);
  // A reference followed at this very value is one the branch cannot come back to.
  const { following = [] } = run;
  let followed = "";
  for (let last = following.length - 2; last >= 0 && following[last + 1] === level; last -= 2)
    followed += `${JSON.stringify(following[last])},`;
  const trials = run.trials || (run.trials = new Map());
  let byValue = trials.get(branch);
  if (!byValue) trials.set(branch, (byValue = new Map()));
  let kept = byValue.get(value);
  if (!kept) byValue.set(value, (kept = []));
  for (const trial of kept)
    if (
      trial.around === around &&
      trial.level === level &&
      trial.depth === depth &&
      trial.followed === followed
    )
      return trial;
  const { failed, read } = judge(branch, validate, value, run, at);
  const trial = { around, level, depth, followed, failed, read };
  kept.push(trial);
  return trial;
}

function judge(branch: unknown, validate: Validate, value: unknown, run: Run, at: Position) {
  // Each branch can exclude, trim or leave blank other fields than the next.
  const read = run.reading ? run.reading.read(branch, value) : value;
  const own: Run = { ...run, issues: [], trial: true, failed: false, shapes: [] };
  validate(read, own, at);
  return { failed: own.failed, read };
}

/**
 * A schema pattern compiled with `u`, so `.` and negated classes read code
 * points as every SDK's engine does, or null when it does not compile.
 */
export function compilePattern(source: string): RegExp | null {
  try {
    return new RegExp(source, "u");
  } catch {
    return null;
  }
}

/**
 * A type's rules. `rules` is the node itself, or a copy whose keywords hold what
 * they read, for a node that reads any.
 */
type ValidateTyped = (value: unknown, run: Run, at: Position, rules: Node) => void;

/** A keyword that holds a number, or undefined without one. */
function numberIn(node: Record<string, unknown>, keyword: string): number | undefined {
  return typeof node[keyword] === "number" ? (node[keyword] as number) : undefined;
}

/** What a type's rules take from a node, worked out once for the node itself and again for a copy that holds what it read. */
function ofRules<T>(node: Node, take: (rules: Node) => T): (rules: Node) => T {
  const own = take(node);
  return (rules) => (rules === node ? own : take(rules));
}

function compileString(node: Node, resolve: Resolve): ValidateTyped | undefined {
  // Without a keyword of its own, read or written, text takes no rule beyond its type.
  if (
    node.minLength === undefined &&
    node.maxLength === undefined &&
    node.format === undefined &&
    node.pattern === undefined
  )
    return undefined;
  const lengths = ofRules(node, (rules) => ({
    minLength: numberIn(rules, "minLength"),
    maxLength: numberIn(rules, "maxLength"),
  }));
  const format = node.format;
  const source = typeof node.pattern === "string" ? node.pattern : undefined;
  const pattern = source !== undefined ? resolve.pattern(source) : undefined;

  return (value, run, at, rules) => {
    const text = value as string;
    const { minLength, maxLength } = lengths(rules);
    if (format !== undefined && !matchesFormat(format, text)) report(run, at, "format", { format });
    // Text holds between half its UTF-16 length, rounded up, and all of it in code points,
    // so it is counted only when those bounds do not settle both limits.
    if (
      (minLength !== undefined && (text.length + 1) >> 1 < minLength) ||
      (maxLength !== undefined && text.length > maxLength)
    ) {
      const length = codePointLength(text);
      if (minLength !== undefined && length < minLength) {
        report(run, at, "minLength", { minLength, length });
      }
      if (maxLength !== undefined && length > maxLength) {
        report(run, at, "maxLength", { maxLength, length });
      }
    }
    if (source === undefined) return;
    // A pattern that does not compile fails closed, since no value can be shown to match it.
    if (!pattern) resolve.fail({ code: "schema_pattern_unsupported", pattern: source });
    if (!pattern || !pattern.test(text)) report(run, at, "pattern", { pattern: source });
  };
}

/** The keywords a number's rules hold, each only when it is a number. */
export function numbersOf(node: Record<string, unknown>) {
  return {
    minimum: numberIn(node, "minimum"),
    maximum: numberIn(node, "maximum"),
    exclusiveMinimum: numberIn(node, "exclusiveMinimum"),
    exclusiveMaximum: numberIn(node, "exclusiveMaximum"),
    multipleOf: numberIn(node, "multipleOf"),
  };
}

function compileNumber(node: Node): ValidateTyped | undefined {
  // Without a keyword of its own, read or written, a number takes no rule beyond its type.
  if (
    node.minimum === undefined &&
    node.maximum === undefined &&
    node.exclusiveMinimum === undefined &&
    node.exclusiveMaximum === undefined &&
    node.multipleOf === undefined
  )
    return undefined;
  const numbers = ofRules(node, numbersOf);
  return (value, run, at, rules) => {
    const { minimum, maximum, exclusiveMinimum, exclusiveMaximum, multipleOf } = numbers(rules);
    const number = value as number;
    if (minimum !== undefined && number < minimum)
      report(run, at, "minimum", { minimum, value: number });
    if (maximum !== undefined && number > maximum)
      report(run, at, "maximum", { maximum, value: number });
    if (exclusiveMinimum !== undefined && number <= exclusiveMinimum)
      report(run, at, "exclusiveMinimum", { exclusiveMinimum, value: number });
    if (exclusiveMaximum !== undefined && number >= exclusiveMaximum)
      report(run, at, "exclusiveMaximum", { exclusiveMaximum, value: number });
    if (multipleOf !== undefined && number % multipleOf !== 0)
      report(run, at, "multipleOf", { multipleOf, value: number });
  };
}

function compileArray(node: Node, resolve: Resolve): ValidateTyped {
  const counts = ofRules(node, (rules) => ({
    minItems: numberIn(rules, "minItems"),
    maxItems: numberIn(rules, "maxItems"),
  }));
  const unique = node.uniqueItems === true;
  const items = node.items !== undefined ? resolve.compile(node.items) : undefined;
  return (value, run, at, rules) => {
    const list = value as unknown[];
    const { minItems, maxItems } = counts(rules);
    if (minItems !== undefined && list.length < minItems) {
      report(run, at, "minItems", { minItems, count: list.length });
    }
    if (maxItems !== undefined && list.length > maxItems) {
      report(run, at, "maxItems", { maxItems, count: list.length });
    }
    const repeated = unique ? repeatedAt(list) : -1;
    if (repeated !== -1) report(run, at, "uniqueItems", { index: repeated });
    // An item without a title of its own is about the list, so it takes the list's.
    const item =
      list.length > 0
        ? new Place(at, 0, "[]", at.scopes, at.around, undefined, at.title ?? at.listTitle)
        : undefined;
    for (let index = 0; index < list.length; index++) {
      item!.move(index, "[]");
      if (items) items(list[index], run, item!);
      else if (typeof list[index] !== "string") {
        // An array without `items` holds strings only.
        report(run, item!, "type", { type: "string", received: kindOf(list[index]) });
      }
    }
  };
}

/** Where a key an object has no field for sits, worded by the object's messages, without a title of its own. */
function untitled(at: Position, key: string): Position {
  return new Place(at, key, undefined, at.scopes);
}

function isPrimitive(value: unknown): boolean {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

/**
 * The keys an object requires for a value, in order, each with the key that
 * asks for it, or undefined for one `required` lists: those, then for each key
 * of `dependentRequired` the value has, the ones it brings. Each comes once,
 * and a key whose value is `undefined` is not there.
 */
export function requiredKeys(
  node: Record<string, unknown>,
  value: unknown,
): Map<string, string | undefined> {
  const keys = new Map<string, string | undefined>();
  if (Array.isArray(node.required)) for (const key of node.required) keys.set(key, undefined);
  const dependent = node.dependentRequired;
  if (isPlainObject(dependent)) {
    // In name order, so a key two others bring names the same one in every SDK.
    for (const trigger of Object.keys(dependent).sort(compareNames)) {
      const brings = dependent[trigger];
      if (!Array.isArray(brings) || childOf(value, trigger) === undefined) continue;
      for (const key of brings) if (!keys.has(key)) keys.set(key, trigger);
    }
  }
  return keys;
}

/** The params of a missing key's issue, naming the key that asks for it when another does. */
export function missingParams(key: string, dependentOn?: string): Record<string, unknown> {
  return dependentOn === undefined ? { key } : { key, dependentOn };
}

function compileObject(node: Node, resolve: Resolve): Validate {
  const properties = isPlainObject(node.properties) ? node.properties : undefined;
  const compiledProperties = new Map<string, Validate>();
  if (properties) {
    for (const key of Object.keys(properties))
      compiledProperties.set(key, resolve.compile(properties[key]));
  }
  // Without `dependentRequired`, what an object requires is the same for every value, and
  // what does not apply is never asked for.
  const required = isPlainObject(node.dependentRequired)
    ? undefined
    : Array.from(requiredKeys(node, {}).keys()).filter(
        (key) => childOf(childOf(properties, key), "excluded") !== true,
      );
  // A plain object inherits only `Object.prototype`'s names, so any other key it lacks reads undefined.
  const inherited = required && required.map((key) => key in Object.prototype);
  const additional = node.additionalProperties;
  const compiledAdditional = isPlainObject(additional) ? resolve.compile(additional) : undefined;

  const missing = (key: string, dependentOn: string | undefined, run: Run, at: Position) =>
    report(
      run,
      missingField(
        [...at.path, key],
        [...at.mpath, key],
        at.scopes,
        childOf(properties, key),
        resolve,
      ),
      "required",
      missingParams(key, dependentOn),
    );

  return (value, run, at) => {
    const object = value as Record<string, unknown>;

    // Each key the object requires must be there, whatever `properties` holds.
    if (required) {
      for (let index = 0; index < required.length; index++) {
        const key = required[index];
        if (object[key] === undefined || (inherited![index] && !hasOwn(object, key)))
          missing(key, undefined, run, at);
      }
    } else {
      for (const [key, dependentOn] of requiredKeys(node, object)) {
        if (hasOwn(object, key) && object[key] !== undefined) continue;
        if (childOf(childOf(properties, key), "excluded") === true) continue;
        missing(key, dependentOn, run, at);
      }
    }

    let field: Place | undefined;
    const keys = Object.keys(object);
    for (let index = 0; index < keys.length; index++) {
      const key = keys[index];
      const child = object[key];
      // A key whose value is `undefined` counts as absent, as form state often holds.
      if (child === undefined) continue;
      const property = compiledProperties.get(key);
      if (property) {
        field = field ? field.move(key, key) : new Place(at, key, key, at.scopes, object);
        property(child, run, field);
      } else if (additional === true) {
        continue;
      } else if (compiledAdditional) {
        field = field ? field.move(key, "*") : new Place(at, key, "*", at.scopes, object);
        compiledAdditional(child, run, field);
      } else if (properties || additional !== undefined) {
        // Anything but `true` or a schema, `false` included, takes no key beyond `properties`.
        // An extra key has no field of its own, so the object that rejects it words its issue, without a title.
        report(run, untitled(at, key), "additionalProperties", { key });
      } else if (!isPrimitive(child)) {
        // Without `properties` or `additionalProperties`, an object is flat.
        report(run, untitled(at, key), "type", { type: "primitive", received: kindOf(child) });
      }
    }
  };
}

const TYPE_CHECKS: Record<string, (value: unknown) => boolean> = {
  string: (value) => typeof value === "string",
  integer: (value) => typeof value === "number" && Number.isInteger(value),
  number: (value) => typeof value === "number" && Number.isFinite(value),
  boolean: (value) => typeof value === "boolean",
  array: (value) => Array.isArray(value),
  object: isPlainObject,
};

function compileRules(node: Node, resolve: Resolve): Validate {
  if (typeof node.schema === "string") {
    const key = node.schema;
    return (value, run, at) => {
      const depth = run.depth || 0;
      const following = run.following || (run.following = []);
      const level = depthOf(at);
      let loops = depth >= MAX_REFERENCE_DEPTH;
      // A walk only goes deeper into the value, so the same key at the same depth is the same value.
      for (let index = following.length - 2; !loops && index >= 0; index -= 2)
        loops = following[index] === key && following[index + 1] === level;
      if (loops) {
        resolve.fail({ code: "schema_reference_depth", schema: run.schema });
        report(run, at, "refineError", {});
        return;
      }
      const target = referenceOf(node, resolve);
      if (!target) {
        report(run, at, "schemaNotFound", { schema: key });
        return;
      }
      run.depth = depth + 1;
      following.push(key, level);
      try {
        resolve.compile(target)(value, run, at);
      } finally {
        run.depth = depth;
        following.length -= 2;
      }
    };
  }

  if (Array.isArray(node.oneOf)) return compileOneOf(node, resolve);

  const ofType = compileTyped(node, resolve);
  const own: Validate = (value, run, at) => ofType(value, run, at, node);
  // A listed date, timestamp or version must still be one, so its typed rules run after the value matches.
  const typed = node.format !== undefined ? own : undefined;

  if ("const" in node) {
    return (value, run, at) => {
      if (!sameJson(value, node.const)) report(run, at, "const", { const: node.const });
      else typed?.(value, run, at);
    };
  }

  const listed = (options: unknown[], value: unknown, run: Run, at: Position) => {
    if (!options.some((option) => sameJson(value, option))) {
      const titles = titlesOf(options.map((option) => optionEntry(node, option)));
      // A copy, so code that changes an issue never changes the datafile's list.
      report(run, at, "enum", { options: options.slice(), ...titles });
    } else typed?.(value, run, at);
  };

  const names = readKeywords(node);
  if (names.length > 0) {
    return (value, run, at) => {
      // An SDK whose evaluations read nothing for a package cannot say what a source holds,
      // while a table written in place, with a key from a field beside it, needs none of it.
      let unread = false;
      const read = run.read || (() => void (unread = true));
      const found = resolveKeywords(node, names, read, at.around);
      if (unread || found.problem) {
        resolve.fail(
          found.problem && !unread
            ? { ...found.problem, schema: run.schema }
            : { code: "schema_keyword_unsupported", schema: run.schema, keyword: names[0] },
        );
        report(run, at, "refineError", {});
        return;
      }
      for (const skipped of found.skipped || [])
        resolve.fail({ ...skipped, code: "schema_read_skipped", schema: run.schema });
      const { rules } = found;
      if (Array.isArray(rules.enum)) listed(rules.enum, value, run, at);
      else ofType(value, run, at, rules as Node);
    };
  }

  if (Array.isArray(node.enum)) {
    const options = node.enum as unknown[];
    // Plain values compare as they are, `-0` with `0` too, as `sameJson` has them.
    if (options.every((option) => option === null || typeof option !== "object")) {
      const known = new Set(options);
      return (value, run, at) => {
        if (known.has(value)) typed?.(value, run, at);
        else listed(options, value, run, at);
      };
    }
    return (value, run, at) => listed(options, value, run, at);
  }

  return own;
}

/** A node's rules by its type: the type itself, then the keywords that type takes. */
function compileTyped(node: Node, resolve: Resolve): ValidateTyped {
  const type = node.type as string | undefined;
  // A type it does not know, such as `null` or an inherited name like `constructor`, fails every value.
  const check: ((value: unknown) => boolean) | undefined =
    type === undefined
      ? undefined
      : (typeof type === "string" && (ownValue(TYPE_CHECKS, type) as never)) || (() => false);
  // With a type, only its own keywords can apply, so only they are compiled.
  const string = !type || type === "string" ? compileString(node, resolve) : undefined;
  const number = !type || type === "integer" || type === "number" ? compileNumber(node) : undefined;
  const array = !type || type === "array" ? compileArray(node, resolve) : undefined;
  const object = !type || type === "object" ? compileObject(node, resolve) : undefined;
  const wrong = (value: unknown, run: Run, at: Position) =>
    report(run, at, "type", { type, received: kindOf(value) });

  // A known type checks its kind once, then runs its own keywords alone.
  switch (type) {
    case "string":
      return string
        ? (value, run, at, rules) =>
            typeof value === "string" ? string(value, run, at, rules) : wrong(value, run, at)
        : (value, run, at) => {
            if (typeof value !== "string") wrong(value, run, at);
          };
    case "integer":
    case "number":
      return number
        ? (value, run, at, rules) =>
            check!(value) ? number(value, run, at, rules) : wrong(value, run, at)
        : (value, run, at) => {
            if (!check!(value)) wrong(value, run, at);
          };
    case "boolean":
      return (value, run, at) => {
        if (typeof value !== "boolean") wrong(value, run, at);
      };
    case "array":
      return (value, run, at, rules) =>
        Array.isArray(value) ? array!(value, run, at, rules) : wrong(value, run, at);
    case "object":
      return (value, run, at) =>
        isPlainObject(value) ? object!(value, run, at) : wrong(value, run, at);
  }

  return (value, run, at, rules) => {
    if (check && !check(value)) {
      report(run, at, "type", { type, received: kindOf(value) });
      return;
    }
    if (typeof value === "string") string?.(value, run, at, rules);
    else if (typeof value === "number") number?.(value, run, at, rules);
    else if (Array.isArray(value)) array?.(value, run, at, rules);
    else if (isPlainObject(value)) object?.(value, run, at);
  };
}

/** Stands for a branch of a `oneOf` in a rule's path, since a value says which one it is, and a path does not. */
const ANY_BRANCH = -1;

/** The first branch of a node's `oneOf` written in place that passes a test. */
function branchWith(
  node: Record<string, unknown>,
  test: (branch: unknown) => boolean,
): Record<string, unknown> | undefined {
  return Array.isArray(node.oneOf) ? node.oneOf.filter(test)[0] : undefined;
}

/**
 * Where the rule an issue reports sits in a node's rules, such as
 * `properties.taxId.pattern`, and whether the walk reached it, which it does
 * not through a reference or a `oneOf`.
 */
function ruleOf(
  rules: unknown,
  path: ReadonlyArray<PathKey>,
  { code, params }: Pick<SchemaIssue, "code" | "params">,
  resolve: Resolve,
): [PathKey[], boolean] {
  // A missing or an extra key is a rule of the object around it.
  const parent = code === "required" || code === "additionalProperties";
  const steps = parent ? path.slice(0, -1) : path;
  const at: PathKey[] = [];
  let current = rules;
  for (const step of steps) {
    const node = current as Record<string, unknown>;
    const properties = node.properties;
    if (typeof step === "string" && isNode(properties) && hasOwn(properties, step)) {
      at.push("properties", step);
      current = properties[step];
    } else if (typeof step === "number" && isNode(node.items)) {
      at.push("items");
      current = node.items;
    } else if (isNode(node.additionalProperties)) {
      at.push("additionalProperties");
      current = node.additionalProperties;
    } else {
      const branch = branchWith(
        node,
        (each) => childOf(childOf(each, "properties"), String(step)) !== undefined,
      );
      if (!branch) return [at, false];
      at.push("oneOf", ANY_BRANCH, "properties", step);
      current = (branch.properties as Node)[step];
    }
  }
  // A reference's rules are the schema's it leads to, where a change to this use names itself.
  if (isNode(current) && typeof current.schema === "string") return [at, false];
  if (code === "required") {
    const key = params.key as string;
    const trigger = params.dependentOn as string | undefined;
    const list = trigger === undefined ? ["required"] : ["dependentRequired", trigger];
    const asks = (node: unknown) => {
      const keys = list.reduce(childOf, node);
      return Array.isArray(keys) && keys.indexOf(key) !== -1;
    };
    const node = isNode(current) ? current : {};
    // Which variant it is, is always asked for while there are variants, so only a change to
    // which branches there are is about it, never one inside a branch. A variant can ask for
    // its own fields.
    if (variantsOf(node, resolve)?.key === key) return [[...at, "oneOf", ANY_BRANCH], false];
    if (!asks(node) && branchWith(node, asks)) at.push("oneOf", ANY_BRANCH, ...list);
    else at.push(...list);
  } else if (code === "additionalProperties") at.push("properties", path[path.length - 1]);
  // A list of consts reports `enum` for itself, so its rule is its `oneOf`, branches and all.
  else if (code === "enum" && isNode(current) && isConstList(current, resolve)) at.push("oneOf");
  else at.push(code);
  return [at, true];
}

/**
 * Whether an operation that reaches what an object requires has to do with the
 * key an issue is about: one that adds a key to the list, or takes one out, is
 * about that key alone, while one that sets the list is about all of it.
 */
function asksFor(
  { op, path, value, own }: SchemaOperation,
  rule: ReadonlyArray<PathKey>,
  { code, params }: Pick<SchemaIssue, "code" | "params">,
): boolean {
  if (code !== "required") return true;
  // A change to which branches there are is about the field that tells them apart, whatever it does.
  if (rule[rule.length - 1] === ANY_BRANCH) return true;
  if (own) return own.indexOf(params.dependentOn ?? params.key) !== -1;
  return path.length < rule.length || op === "set" || value === params.key;
}

/** Whether an operation's path reaches a rule, as a prefix of it or, when the rule was reached, beyond it. */
function reaches(operation: ReadonlyArray<unknown>, rule: ReadonlyArray<PathKey>, whole: boolean) {
  for (let index = 0; index < Math.min(operation.length, rule.length); index++) {
    const part = operation[index];
    // A selector picks an item by its fields, as any item can.
    if (typeof part !== "object" && rule[index] !== ANY_BRANCH && part !== rule[index])
      return false;
  }
  return operation.length <= rule.length || whole;
}

const mutated = new WeakMap<object, Map<string, Node>>();

/**
 * How many combinations of matching mutations a node keeps, since values
 * choose them and their number doubles with each mutation. Another one starts
 * again, and shares the validators of every field its mutations leave alone.
 */
const MAX_COMBINATIONS = 256;

/** The indexes of the mutations an id such as `0,2,` names, in order. */
function matchedOf(id: string): number[] {
  return id.split(",").filter(Boolean).map(Number);
}

/** Readers for `input` leaves, which read the value at the node whose conditions they answer. */
function inputReaders(value: unknown): ConditionReaders {
  return { input: (path) => readInput(value, path) };
}

/** How many nodes and values a validation remembers the matching mutations of. */
const MAX_MATCHED = 32;

/**
 * Which of a node's mutations match the value at it, as an id such as `0,2,`.
 * With `matched`, a node and value asked about before in the same evaluation
 * answer as they did, since its context and session are the same.
 */
export function matchingMutations(
  node: Node,
  value: unknown,
  match: Matcher,
  matched?: unknown[],
): string {
  if (matched)
    for (let index = 0; index < matched.length; index += 3)
      if (matched[index] === node && matched[index + 1] === value)
        return matched[index + 2] as string;
  const mutations = node.mutations as unknown as DatafileSchemaMutation[];
  // `input` reads the value at this node, so a mutation in `address` reads the address's own fields.
  const readers = inputReaders(value);
  let id = "";
  for (let index = 0; index < mutations.length; index++) {
    if (match(mutations[index].conditions, readers)) id += `${index},`;
  }
  if (matched && matched.length < MAX_MATCHED * 3) matched.push(node, value, id);
  return id;
}

/** An operation as a datafile holds it. */
interface SchemaOperation {
  op: string;
  path: ReadonlyArray<string | number | object>;
  value?: unknown;
  /** For a variant's `required` or `dependentRequired` set beside the shared one: the keys the mutation itself lists. */
  own?: ReadonlyArray<unknown>;
}

/** The value a path of keys and indexes leads to in a node's rules, or undefined. */
function valueAt(rules: unknown, path: SchemaOperation["path"]): unknown {
  let current = rules;
  for (const part of path) {
    if (Array.isArray(current) && typeof part === "number") current = current[part];
    else if (typeof part === "string") current = childOf(current, part);
    else return undefined;
  }
  return current;
}

/** The operations the SDK knows, whose paths must reach what they change. The SDK refuses any other. */
const OPERATIONS: ReadonlyArray<string> = [
  "set",
  "append",
  "appendUnique",
  "removeValue",
  "prepend",
  "before",
  "after",
  "remove",
];

/** What one part of an operation's path reaches in a node's rules, or undefined when it reaches nothing. */
function reachedBy(current: unknown, part: unknown): unknown {
  if (Array.isArray(current)) {
    if (typeof part === "number") return current[part];
    if (!isNode(part) || !isNode(part.select)) return undefined;
    const { property, values } = part.select;
    if (typeof property !== "string" || !Array.isArray(values)) return undefined;
    // An item a selector picks, as the SDK picks it.
    for (const item of current)
      if (isNode(item) && hasOwn(item, property) && values.indexOf(item[property]) !== -1)
        return item;
    return undefined;
  }
  return isNode(current) && typeof part === "string" ? ownValue(current, part) : undefined;
}

/**
 * Whether an operation's path reaches what it changes, as lint requires: every
 * part must be there, but for a `set` that adds a key to an object, or an item
 * at a list's end. The SDK applies variables' operations that reach nothing as
 * if they did, and a schema's mutation that does is from a datafile lint never
 * checked, which fails closed.
 */
function operationReaches(rules: unknown, { op, path }: SchemaOperation): boolean {
  let current = rules;
  for (let index = 0; index < path.length; index++) {
    const part = path[index];
    const next = reachedBy(current, part);
    if (next === undefined) {
      if (index !== path.length - 1 || op !== "set") return false;
      return Array.isArray(current)
        ? part === current.length
        : isNode(current) && typeof part === "string";
    }
    current = next;
  }
  return true;
}

/**
 * Applies one mutation's operations in order, as the SDK does, each of which
 * must reach what it changes. A change past a reference stays with the
 * reference instead, since the schema it leads to belongs to every other use
 * too, and can change on its own. There it must reach what it changes too.
 */
function applyMutation(rules: Node, mutation: DatafileSchemaMutation): Node {
  const operations = mutation.operations as unknown as SchemaOperation[];
  for (const operation of operations) {
    let applied = operation;
    const owner = pastReference(rules, operation.path) as SchemaOperation["path"] | undefined;
    // An operation the SDK refuses, or one with no list for a path, says why when the SDK applies it.
    const checked = OPERATIONS.indexOf(operation.op) !== -1 && Array.isArray(operation.path);
    if (!owner && checked && !operationReaches(rules, operation))
      throw new Error(
        `Mutation "${mutation.key}" cannot apply ${operation.op} at ${JSON.stringify(operation.path)}, which reaches nothing`,
      );
    if (owner) {
      const reference = valueAt(rules, owner) as Node;
      const change = { ...operation, path: operation.path.slice(owner.length) };
      const before = reference[OVERRIDES];
      const value = assignOwn({}, reference, {
        [OVERRIDES]: [
          ...(Array.isArray(before) ? before : []),
          { key: mutation.key, conditions: "*", operations: [change] },
        ],
      });
      if (owner.length === 0) {
        rules = value as Node;
        continue;
      }
      applied = { op: "set", path: owner, value };
    }
    rules = applyVariableOperations(rules as never, [applied as never]) as Node;
  }
  return rules;
}

/** A node's rules with the mutations an id names applied in order, without `mutations`, the same object for the same id. */
export function mutatedRules(node: Node, id: string): Node {
  let byId = mutated.get(node);
  if (!byId) mutated.set(node, (byId = new Map()));
  let rules = byId.get(id);
  if (!rules) {
    const mutations = node.mutations as unknown as DatafileSchemaMutation[];
    rules = assignOwn({}, node) as Node;
    delete rules.mutations;
    for (const index of matchedOf(id)) rules = applyMutation(rules, mutations[index]);
    if (byId.size >= MAX_COMBINATIONS) byId.clear();
    byId.set(id, rules);
  }
  return rules;
}

/**
 * A node whose rules change under conditions: each value is validated against
 * the node with every mutation whose conditions match applied, in order. Each
 * combination of matches compiles once while the node keeps it. An issue
 * whose rule a matching mutation set or changed names the last such mutation.
 */
function compileMutations(node: Node, resolve: Resolve): Validate {
  const mutations = node.mutations as unknown as DatafileSchemaMutation[];
  const variants = new Map<string, [Validate, Node, number[]] | { error: unknown }>();
  return (value, run, at) => {
    const id = matchingMutations(node, value, run.match, run.matched);
    let variant = variants.get(id);
    if (!variant) {
      try {
        const rules = mutatedRules(node, id);
        const matched = matchedOf(id);
        variant = [resolve.compile(rules), rules, matched];
      } catch (error) {
        variant = { error };
      }
      if (variants.size >= MAX_COMBINATIONS) variants.clear();
      variants.set(id, variant);
    }
    if (!Array.isArray(variant)) {
      // Operations the SDK refuses fail closed: no value can be shown to meet rules nobody can read.
      resolve.fail({ code: "schema_mutation_error", schema: run.schema, error: variant.error });
      report(run, at, "refineError", {});
      return;
    }
    const [validate, rules, matched] = variant;
    const start = run.issues.length;
    validate(value, run, at);
    // Without a matching mutation, no issue names one.
    if (matched.length === 0) return;
    for (let position = start; position < run.issues.length; position++) {
      const issue = run.issues[position] as { mutation?: string } & SchemaIssue;
      // A mutation inside the node applies last, so its claim stands.
      if (issue.mutation !== undefined) continue;
      const [rule, whole] = ruleOf(rules, issue.path.slice(depthOf(at)), issue, resolve);
      // An issue entry's issue sits at its own path, so the mutation is one that changed `issues`.
      const sets =
        issue.code === "refine"
          ? (path: ReadonlyArray<unknown>) => path.indexOf("issues") !== -1
          : (path: ReadonlyArray<unknown>) => reaches(path, rule, whole);
      for (let index = matched.length - 1; index >= 0; index--) {
        const mutation = mutations[matched[index]];
        if (
          mutation.operations.some(
            (operation) =>
              sets(operation.path) && asksFor(operation as unknown as SchemaOperation, rule, issue),
          )
        ) {
          issue.mutation = mutation.key;
          break;
        }
      }
    }
  };
}

/** Conditions as a tree, since datafiles can carry them as JSON text, as features' are. */
function conditionTree(conditions: unknown): unknown {
  // As the SDK reads it, white space may come first.
  if (typeof conditions !== "string" || !/^\s*[{["]/.test(conditions)) return conditions;
  try {
    return JSON.parse(conditions);
  } catch {
    return undefined;
  }
}

/** Whether conditions read anything but the value validated: a segment, an attribute, a variable or a feature. */
export function readsOutside(conditions: unknown): boolean {
  const tree = conditionTree(conditions);
  if (Array.isArray(tree)) return tree.some(readsOutside);
  if (!isPlainObject(tree)) return typeof tree === "string" && tree !== "*";
  const groups = ["and", "or", "not"].filter((group) => hasOwn(tree, group));
  if (groups.length > 0) return groups.some((group) => readsOutside(tree[group]));
  const { input, valueFrom } = tree;
  return input === undefined || (isPlainObject(valueFrom) && valueFrom.input === undefined);
}

/** Calls back with the input paths conditions read, in `input` and `valueFrom`, through every group. */
export function inputsOf(conditions: unknown, found: (path: string) => void): void {
  conditions = conditionTree(conditions);
  if (Array.isArray(conditions)) conditions.forEach((item) => inputsOf(item, found));
  if (!isPlainObject(conditions)) return;
  const { input, valueFrom } = conditions;
  if (typeof input === "string") found(input);
  if (isPlainObject(valueFrom) && typeof valueFrom.input === "string") found(valueFrom.input);
  for (const group of ["and", "or", "not"]) inputsOf(conditions[group], found);
}

/**
 * An entry's `params` for its message: each literal as written, and each read
 * answered, an `{ input }` from the value at the entry's node. One with no
 * value is left out, so the message fills it with nothing.
 */
function entryParams(
  params: NonNullable<DatafileSchemaIssueEntry["params"]>,
  value: unknown,
  read: Reader = () => undefined,
): Record<string, unknown> {
  const resolved: Record<string, unknown> = {};
  for (const name of Object.keys(params)) {
    if (name === "refine" || name === "title") continue;
    const param = params[name];
    const found = isPlainObject(param) ? readSource(param, read, value) : param;
    if (found !== undefined) resolved[name] = found;
  }
  return resolved;
}

/**
 * An object's `issues`: after its own rules, each entry whose conditions match
 * reports its issue at its path, with that field's title and the messages
 * around it. An entry waits while an issue of shape sits at or inside its path,
 * or anywhere in the object for an entry without one, as a check in code does,
 * or at or inside a field its conditions read, whose value it could not trust.
 */
function compileIssues(node: Node, rules: Validate, resolve: Resolve): Validate {
  const entries = node.issues as unknown as DatafileSchemaIssueEntry[];
  const waits = entries.map((entry) => {
    const own: string[][] = [entry.path ? entry.path.split(".") : []];
    inputsOf(entry.conditions, (path) => own.push(path.split(".")));
    return own;
  });
  return (value, run, at) => {
    const before = run.shapes ? run.shapes.length : 0;
    rules(value, run, at);
    if (!isPlainObject(value)) return;
    if (run.entriesAbove !== undefined && depthOf(at) >= run.entriesAbove) return;
    const found = (run.shapes || []).slice(before).map((path) => path.slice(depthOf(at)));
    // `input` reads the value at this node, as a mutation's conditions do.
    const readers = inputReaders(value);
    for (const [index, entry] of entries.entries()) {
      if (found.some((path) => waits[index].some((wait) => isAtOrInside(path, wait)))) continue;
      if (!run.match(entry.conditions, readers)) continue;
      // The entry's own path, read once with the fields it waits for.
      const parts = waits[index][0];
      if (run.reading && run.reading.excludes(node, parts, value)) continue;
      const scopes = [...at.scopes];
      let field: unknown = node;
      let held: unknown = value;
      parts.forEach((part, depth) => {
        field = childOf(resolveNode(field, resolve, held)?.properties, part);
        held = childOf(held, part);
        ownScopes(field, mdepthOf(at) + depth + 1, resolve, scopes);
      });
      const target: Position = {
        path: [...at.path, ...parts],
        mpath: [...at.mpath, ...parts],
        scopes,
        // An entry about the node itself is titled, and names its key, as the node's rules are.
        ...(parts.length > 0
          ? { title: titleOf(field, resolve) }
          : { title: at.title, listTitle: at.listTitle, valueKey: at.valueKey }),
        own: entry.message,
      };
      // The entry's own params, read only now that it reports, never over `refine` or `title`.
      const params = entry.params ? entryParams(entry.params, value, run.read) : undefined;
      report(
        run,
        target,
        "refine",
        params ? { ...params, refine: entry.key } : { refine: entry.key },
      );
    }
  };
}

/**
 * The keys a delivered node may hold in this release: the keywords this
 * package reads, and what sits beside them. Datafiles carry no authoring
 * keys, so any other key is a keyword from a newer release.
 */
const KNOWN_KEYS: ReadonlyArray<string> = [
  "type",
  "schema",
  "oneOf",
  "format",
  "enum",
  "const",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "pattern",
  "items",
  "minItems",
  "maxItems",
  "uniqueItems",
  "properties",
  "required",
  "dependentRequired",
  "additionalProperties",
  "excluded",
  "blank",
  "trim",
  "messages",
  "annotations",
  "mutations",
  "issues",
  "hash",
  OVERRIDES,
];

/** The keywords that hold a list, so anything else in one is from a newer release, such as a read. */
const LIST_KEYWORDS: ReadonlyArray<string> = ["required", "oneOf", "mutations", "issues"];

/** The values each keyword that says how a field is read can hold. */
const READING_KEYWORDS: Readonly<Record<string, ReadonlyArray<unknown>>> = {
  excluded: [true, false],
  trim: [true, false],
  blank: ["absent", "value"],
};

/**
 * A keyword that holds a list, `dependentRequired`, whose fields each do, or one
 * that says how a field is read, when it holds anything else.
 */
function unknownShape(node: Record<string, unknown>): string | undefined {
  for (const keyword of LIST_KEYWORDS)
    if (node[keyword] !== undefined && !Array.isArray(node[keyword])) return keyword;
  for (const keyword of Object.keys(READING_KEYWORDS))
    if (node[keyword] !== undefined && READING_KEYWORDS[keyword].indexOf(node[keyword]) === -1)
      return keyword;
  const dependent = node.dependentRequired;
  if (dependent === undefined) return undefined;
  if (!isPlainObject(dependent)) return "dependentRequired";
  const other = Object.keys(dependent).filter((key) => !Array.isArray(dependent[key]));
  return other.length > 0 ? `dependentRequired.${other[0]}` : undefined;
}

/**
 * What a node holds that this release cannot read, a key or a `format`, or
 * undefined. Keys under `annotations` and `messages` are not keywords, so
 * a newer annotation never fails a schema.
 */
function unsupportedKeyword(
  node: Record<string, unknown>,
): Extract<Failure, { code: "schema_keyword_unsupported" }> | undefined {
  for (const key of Object.keys(node)) {
    if (KNOWN_KEYS.indexOf(key) === -1) {
      return { code: "schema_keyword_unsupported", schema: "", keyword: key };
    }
  }
  const read = unknownShape(node) || unsupportedRead(node);
  if (read !== undefined) return { code: "schema_keyword_unsupported", schema: "", keyword: read };
  if (hasOwn(node, "format") && FORMAT_NAMES.indexOf(node.format) === -1) {
    return {
      code: "schema_keyword_unsupported",
      schema: "",
      keyword: "format",
      format: String(node.format),
    };
  }
  return undefined;
}

/** What each node's mutations and issue entries hold that the SDK does not know, once asked. */
const unknownConditions = new WeakMap<object, string | null>();

/**
 * The first construct in a node's mutations' and issue entries' conditions
 * that the SDK does not know, or undefined. Such conditions would not match,
 * so a rule that tightens what the node accepts would let through what it
 * refuses: the node fails closed instead.
 */
function unsupportedConditions(node: Node, run: Run): string | undefined {
  const { unsupported } = run;
  if (!unsupported) return undefined;
  let found = unknownConditions.get(node);
  if (found === undefined) {
    found = null;
    for (const list of [node.mutations, node.issues]) {
      if (!Array.isArray(list)) continue;
      for (const entry of list) {
        const construct = isPlainObject(entry) ? unsupported(entry.conditions) : undefined;
        if (construct !== undefined) {
          found = construct;
          break;
        }
      }
      if (found !== null) break;
    }
    unknownConditions.set(node, found);
  }
  return found === null ? undefined : found;
}

/** Compiles a schema node into a function that validates a value, with its messages and title in scope. */
export function compileNode(node: unknown, resolve: Resolve): Validate {
  const validate = compileKnownNode(node, resolve);
  if (
    !isPlainObject(node) ||
    !(
      (Array.isArray(node.mutations) && node.mutations.length > 0) ||
      (Array.isArray(node.issues) && node.issues.length > 0)
    )
  )
    return validate;
  return (value, run, at) => {
    const construct = unsupportedConditions(node as Node, run);
    if (construct === undefined) return validate(value, run, at);
    resolve.fail({
      code: "schema_keyword_unsupported",
      schema: run.schema,
      keyword: "conditions",
      construct,
    });
    report(run, at, "refineError", {});
  };
}

function compileKnownNode(node: unknown, resolve: Resolve): Validate {
  if (!isPlainObject(node)) return () => {};
  // A keyword from a newer release fails the node closed, rather than letting
  // through what its rule would refuse.
  const unsupported = unsupportedKeyword(node);
  if (unsupported) {
    return (_value, run, at) => {
      resolve.fail({ ...unsupported, schema: run.schema });
      report(run, at, "refineError", {});
    };
  }
  if (Array.isArray(node.mutations) && node.mutations.length > 0) {
    return compileMutations(node as Node, resolve);
  }
  const own = compileRules(node as Node, resolve);
  const rules =
    Array.isArray(node.issues) && node.issues.length > 0
      ? compileIssues(node as Node, own, resolve)
      : own;
  const messages = isPlainObject(node.messages) ? (node.messages as SchemaMessages) : undefined;
  const title = ownTitle(node.annotations);
  if (!messages && title === undefined) return rules;
  // The scopes below the same scopes at the same depth, kept from the call before.
  let above: ReadonlyArray<MessageScope> | undefined;
  let aboveDepth = -1;
  let within: ReadonlyArray<MessageScope> = [];
  return (value, run, at) => {
    let scopes = at.scopes;
    if (messages) {
      const base = mdepthOf(at);
      if (scopes !== above || base !== aboveDepth) {
        above = scopes;
        aboveDepth = base;
        within = [...scopes, { messages, base }];
      }
      scopes = within;
    }
    // A reference's own title wins over the title of the schema it references.
    const titled = at.title ?? title;
    if (!(at instanceof Place)) {
      rules(value, run, { ...at, scopes, title: titled });
      return;
    }
    const ownScopes = at.scopes;
    const ownTitle = at.title;
    at.scopes = scopes;
    at.title = titled;
    try {
      rules(value, run, at);
    } finally {
      at.scopes = ownScopes;
      at.title = ownTitle;
    }
  };
}
