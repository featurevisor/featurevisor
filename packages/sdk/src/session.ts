import type { EvaluationOptions, EvaluateDependencies, EvaluationType } from "./evaluate.js";
import type { StickyFeatures, StickyVariables } from "@featurevisor/types";

export interface StickyState {
  stickyFeatures?: StickyFeatures;
  stickyVariables?: StickyVariables;
  generation?: number;
}

interface StateSource {
  initial: StickyState;
  read: () => StickyState;
  aliases: object[];
}

/**
 * Something kept about an object the SDK passes around, such as an evaluation's options, for
 * as long as that evaluation runs. Evaluations nest strictly, one inside another, so the
 * objects in play are few and the newest is almost always the one asked for: a short list
 * searched from its newest end finds it at once. Nothing is added to the objects themselves,
 * which modules see, and the SDK uses no WeakMap, Map or Set, so it runs wherever plain
 * objects do. An object whose evaluation never ended would stay listed, so the list is bounded.
 */
function association<T>() {
  const targets: object[] = [];
  const values: T[] = [];
  const find = (target: object) => {
    for (let index = targets.length - 1; index >= 0; index--)
      if (targets[index] === target) return index;
    return -1;
  };
  return {
    get(target: object): T | undefined {
      const index = find(target);
      return index === -1 ? undefined : values[index];
    },
    set(target: object, value: T): void {
      const index = find(target);
      if (index !== -1) {
        values[index] = value;
        return;
      }
      if (targets.length >= 1024) {
        targets.splice(0, 512);
        values.splice(0, 512);
      }
      targets.push(target);
      values.push(value);
    },
    delete(target: object): void {
      const index = find(target);
      if (index === -1) return;
      // Usually the newest, so nothing moves.
      if (index === targets.length - 1) {
        targets.pop();
        values.pop();
        return;
      }
      targets.splice(index, 1);
      values.splice(index, 1);
    },
    size: () => targets.length,
  };
}

const stateSources = association<StateSource>();

export function trackEvaluationState<T extends EvaluateDependencies>(
  options: T,
  read: () => StickyState,
): T {
  stateSources.set(options, {
    initial: { stickyFeatures: options.stickyFeatures, stickyVariables: options.stickyVariables },
    read,
    aliases: [options],
  });
  return options;
}

export function refreshEvaluationState(options: EvaluateDependencies): void {
  const source = stateSources.get(options);
  if (!source) return;
  const current = source.read();
  if (options.stickyFeatures === source.initial.stickyFeatures) {
    options.stickyFeatures = current.stickyFeatures;
    source.initial.stickyFeatures = current.stickyFeatures;
  }
  if (options.stickyVariables === source.initial.stickyVariables) {
    options.stickyVariables = current.stickyVariables;
    source.initial.stickyVariables = current.stickyVariables;
  }
}

export interface DependencyOf {
  /** A getter's type, or an extension's own, such as `schema`, for conditions an extension answers. */
  type: EvaluationType | (string & {});
  featureKey?: string;
  variableKey?: string;
  /** The extension's entry, such as a schema's key, when `type` is an extension's. */
  key?: string;
}

interface Frame {
  identity: DependencyOf;
  current: DependencyOf;
  parent?: Frame;
  memo?: MemoTree;
  inputSnapshot?: Input;
  aliases: object[];
  /** The segments being evaluated in this session, and how many. */
  segments?: Record<string, 1 | 0>;
  segmentCount?: number;
}

interface Input {
  context: EvaluateDependencies["context"];
  stickyFeatures?: StickyFeatures;
  stickyVariables?: StickyVariables;
}

interface MemoEntry {
  input: Input;
  generation: number;
  ownerGeneration?: number;
  value: unknown;
}

// Associations kept apart keep request plumbing out of public module options.
const frames = association<Frame>();

/** The session frame an object is associated with, for tests that it was let go of. */
export function sessionFrameOf(target: object): unknown {
  return frames.get(target) || stateSources.get(target);
}

/** How many objects sessions hold now, for tests that every evaluation lets go of its own. */
export function sessionAssociations(): number {
  return frames.size() + stateSources.size();
}

export class DependencyError extends Error {}

/** Segment references share the dependency session, including across getter handoffs. */
export function evaluateSegment<T>(
  options: EvaluateDependencies,
  key: string,
  evaluate: () => T,
): T {
  beginEvaluation(options as EvaluationOptions);
  let root = frames.get(options)!;
  let depth = 0;
  while (root.parent) {
    depth++;
    root = root.parent;
  }
  const active = root.segments || (root.segments = Object.create(null) as Record<string, 1 | 0>);
  if (active[key]) throw new DependencyError("Circular dependency");
  const count = root.segmentCount || 0;
  if (count + depth >= 256) throw new DependencyError("Evaluation dependency depth exceeded");
  active[key] = 1;
  root.segmentCount = count + 1;
  try {
    return evaluate();
  } finally {
    active[key] = 0;
    root.segmentCount!--;
  }
}

export function identity(options: DependencyOf): DependencyOf {
  const result: DependencyOf = { type: options.type };
  if (options.featureKey !== undefined) result.featureKey = options.featureKey;
  if (options.variableKey !== undefined) result.variableKey = options.variableKey;
  if (options.key !== undefined) result.key = options.key;
  return result;
}

function sameIdentity(a: DependencyOf, b: DependencyOf): boolean {
  return (
    a.type === b.type &&
    a.featureKey === b.featureKey &&
    a.variableKey === b.variableKey &&
    a.key === b.key
  );
}

/**
 * Memoised dependency values, by purpose, then the dependency's type, feature and variable,
 * then the requester's type, feature, variable and extension entry key. Each level is a plain
 * object keyed by text the SDK already holds, which looks up faster than one key built from
 * them on every call, and needs no Map.
 */
type MemoTree = { [part: string]: MemoTree | MemoEntry[] | undefined };

const MISSING = "\u0000";

function memoPath(borrowed: boolean, options: DependencyOf, requester: DependencyOf) {
  // An extension's entry key only when there is one, so getters keep their own entries.
  return [
    borrowed ? "composition" : "condition",
    options.type,
    options.featureKey,
    options.variableKey,
    requester.type,
    requester.featureKey,
    requester.variableKey,
    requester.key,
  ];
}

function memoEntries(
  memo: MemoTree | undefined,
  path: Array<string | undefined>,
  create: boolean,
): MemoEntry[] | undefined {
  let node: MemoTree | undefined = memo;
  for (let index = 0; node && index < path.length - 1; index++) {
    const part = path[index] === undefined ? MISSING : (path[index] as string);
    let next = node[part] as MemoTree | undefined;
    if (!next && create) node[part] = next = Object.create(null) as MemoTree;
    node = next;
  }
  if (!node) return undefined;
  const last = path[path.length - 1];
  const part = last === undefined ? MISSING : last;
  let entries = node[part] as MemoEntry[] | undefined;
  if (!entries && create) node[part] = entries = [];
  return entries;
}

export function beginEvaluation(options: EvaluationOptions): void {
  if (frames.get(options) === undefined) {
    const ownIdentity = identity(options);
    frames.set(options, { identity: ownIdentity, current: ownIdentity, aliases: [options] });
  }
}

export function inheritEvaluation<T extends object>(from: object, to: T): T {
  const frame = frames.get(from);
  if (frame && frames.get(to) !== frame) {
    frames.set(to, frame);
    frame.aliases.push(to);
  }
  const source = stateSources.get(from);
  if (source && stateSources.get(to) !== source) {
    stateSources.set(to, source);
    source.aliases.push(to);
  }
  return to;
}

export function updateEvaluation(from: EvaluationOptions, to: EvaluationOptions): void {
  inheritEvaluation(from, to);
  const frame = frames.get(to);
  if (frame && !sameIdentity(frame.current, to)) frame.current = identity(to);
}

export function endEvaluation(options: EvaluationOptions): void {
  const frame = frames.get(options);
  const source = stateSources.get(options);
  if (frame) {
    frame.memo = undefined;
    frame.inputSnapshot = undefined;
    frame.parent = undefined;
    for (const alias of frame.aliases) frames.delete(alias);
    frame.aliases.length = 0;
  }
  if (source) {
    for (const alias of source.aliases) stateSources.delete(alias);
    source.aliases.length = 0;
  }
}

// Copy once, then compare contents without serialising or sorting the input.
// No mutable caller object becomes the stored snapshot.
function copy<T>(value: T, ancestors: object[] = []): T {
  if (
    value === undefined ||
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  )
    return value;
  // Every number, NaN and the infinities included, so such a context keeps its memo.
  if (typeof value === "number") return value;
  if (typeof value !== "object" || value === null) throw new Error("Not a JSON value");
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (ancestors.indexOf(value) !== -1) throw new Error("Circular input");
  const prototype = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null)
    throw new Error("Not a JSON object");
  ancestors.push(value);
  try {
    if (Array.isArray(value)) return value.map((item) => copy(item, ancestors)) as T;
    const result = Object.create(null);
    for (const key of Object.keys(value))
      result[key] = copy((value as Record<string, unknown>)[key], ancestors);
    return result;
  } finally {
    ancestors.pop();
  }
}

export function sameValue(snapshot: unknown, value: unknown): boolean {
  if (snapshot === value) return snapshot !== 0 || Object.is(snapshot, value);
  // NaN is the one value not equal to itself.
  if (typeof snapshot === "number") return snapshot !== snapshot && value !== value;
  if (
    snapshot === null ||
    typeof snapshot !== "object" ||
    value === null ||
    typeof value !== "object"
  )
    return false;
  if (snapshot instanceof Date)
    return value instanceof Date && sameValue(snapshot.getTime(), value.getTime());
  if (Array.isArray(snapshot)) {
    if (!Array.isArray(value) || snapshot.length !== value.length) return false;
    for (let index = 0; index < snapshot.length; index++) {
      if (
        Object.prototype.hasOwnProperty.call(snapshot, index) !==
        Object.prototype.hasOwnProperty.call(value, index)
      )
        return false;
      if (!sameValue(snapshot[index], value[index])) return false;
    }
    return true;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  const keys = Object.keys(snapshot);
  if (keys.length !== Object.keys(value).length) return false;
  for (const key of keys) {
    if (
      !Object.prototype.hasOwnProperty.call(value, key) ||
      !sameValue(
        (snapshot as Record<string, unknown>)[key],
        (value as Record<string, unknown>)[key],
      )
    )
      return false;
  }
  return true;
}

function sameInput(snapshot: Input, input: Input): boolean {
  try {
    return (
      snapshot.stickyFeatures === input.stickyFeatures &&
      snapshot.stickyVariables === input.stickyVariables &&
      sameValue(snapshot.context, input.context)
    );
  } catch {
    return false;
  }
}

export function evaluateDependency<T>(
  requester: EvaluateDependencies,
  options: EvaluationOptions & EvaluateDependencies,
  generation: () => number,
  evaluate: () => T,
  borrowed = false,
): T {
  beginEvaluation(requester as EvaluationOptions);
  const parent = frames.get(requester)!;
  const source = stateSources.get(requester);
  const current = source?.read();
  const featuresInherited = requester.stickyFeatures === source?.initial.stickyFeatures;
  const variablesInherited = requester.stickyVariables === source?.initial.stickyVariables;
  if (current) {
    if (featuresInherited) options.stickyFeatures = current.stickyFeatures;
    if (variablesInherited) options.stickyVariables = current.stickyVariables;
  }
  const dependencyIdentity = identity(options);
  let root = parent;
  let depth = 0;
  for (let active: Frame | undefined = parent; active; active = active.parent) {
    if (++depth > 256) throw new DependencyError("Evaluation dependency depth exceeded");
    if (
      sameIdentity(active.identity, dependencyIdentity) ||
      sameIdentity(active.current, dependencyIdentity)
    )
      throw new DependencyError("Circular dependency");
    root = active;
  }
  if (depth + (root.segmentCount || 0) > 256)
    throw new DependencyError("Evaluation dependency depth exceeded");
  // Composition consumes ordinary getter values. Conditions keep their owned
  // comparison snapshots. Never share memo entries between these two purposes.
  const path = memoPath(borrowed, dependencyIdentity, parent.current);
  const stateGeneration = generation();
  const ownerGeneration = current?.generation;
  const input: Input = {
    context: options.context,
    stickyFeatures: options.stickyFeatures,
    stickyVariables: options.stickyVariables,
  };
  const entries = memoEntries(root.memo, path, false);
  if (entries) {
    for (const entry of entries) {
      if (
        entry.generation === stateGeneration &&
        entry.ownerGeneration === ownerGeneration &&
        sameInput(entry.input, input)
      )
        // Composition borrows values, just like normal object getters.
        return entry.value as T;
    }
  }
  let snapshot: Input | undefined;
  try {
    // Sticky maps are read only inputs. Setters replace their references and
    // advance generations; walking every sticky entry makes handoffs expensive.
    snapshot =
      root.inputSnapshot && sameInput(root.inputSnapshot, input)
        ? root.inputSnapshot
        : {
            context: copy(input.context),
            stickyFeatures: input.stickyFeatures,
            stickyVariables: input.stickyVariables,
          };
    root.inputSnapshot = snapshot;
  } catch {
    // Unsupported host objects are deliberately not memoised.
  }
  if (source) {
    trackEvaluationState(options, () => {
      const state = source.read();
      return {
        generation: state.generation,
        stickyFeatures: featuresInherited ? state.stickyFeatures : requester.stickyFeatures,
        stickyVariables: variablesInherited ? state.stickyVariables : requester.stickyVariables,
      };
    });
  }
  options.dependencyOf = identity(parent.current);
  options.dependencyPurpose = borrowed ? "composition" : "condition";
  frames.set(options, {
    identity: dependencyIdentity,
    current: dependencyIdentity,
    parent,
    aliases: [options],
  });
  let result: T;
  try {
    result = evaluate();
  } finally {
    // The dependency's own session ends with its value, whatever its getter did.
    endEvaluation(options);
  }
  if (
    snapshot &&
    stateGeneration === generation() &&
    ownerGeneration === source?.read().generation &&
    sameInput(snapshot, input)
  ) {
    try {
      const entry: MemoEntry = {
        input: snapshot,
        generation: stateGeneration,
        ownerGeneration,
        value: borrowed ? result : copy(result),
      };
      memoEntries(root.memo || (root.memo = Object.create(null) as MemoTree), path, true)!.push(
        entry,
      );
    } catch {
      // Keep normal getter behaviour for values outside the JSON data model.
    }
  }
  return result;
}
