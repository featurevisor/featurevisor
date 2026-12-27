import type { PatchOperation } from "@featurevisor/types";

import { messageOf } from "./errors";
import {
  PointerError,
  byIndex,
  formatPointer,
  getPointer,
  parsePointer,
  resolveIndex,
} from "./pointer";
import { brief, clone, describeValue, isObject, jsonEqual, own } from "./values";

/**
 * JSON Patch, RFC 6902, over pointers that may name list items by identity. Every valid JSON Patch
 * means what the RFC says it means. The input is never changed.
 */

export class PatchError extends Error {
  constructor(
    message: string,
    /** The patch operation that failed, from zero */
    readonly operation: number,
    readonly path: string,
    readonly code: "patch_failed" | "patch_test_failed" = "patch_failed",
    /** What a test found instead of the value it expected */
    readonly found?: { actual: unknown },
  ) {
    super(message);
    this.name = "PatchError";
  }
}

/**
 * Adds, replaces or removes the value at a pointer, in place, as RFC 6902 defines each. Returns the
 * root, which is new when the pointer is the root, and the value removed or replaced.
 */
function edit(
  root: unknown,
  path: string,
  kind: "add" | "replace" | "remove",
  value?: unknown,
): { root: unknown; removed?: unknown } {
  if (path === "") {
    if (kind === "remove") {
      throw new PointerError(`The whole definition cannot be removed. Use "delete".`, path);
    }
    return { root: value, removed: root };
  }
  const tokens = parsePointer(path);
  const parentPath = formatPointer(tokens.slice(0, -1));
  const container = getPointer(root, parentPath);
  const token = tokens[tokens.length - 1];

  if (Array.isArray(container)) {
    const index = resolveIndex(container, token, path, {
      parent: tokens[tokens.length - 2],
      end: kind === "add",
    });
    const removed = container.splice(
      index,
      kind === "add" ? 0 : 1,
      ...(kind === "remove" ? [] : [value]),
    );
    return { root, removed: removed[0] };
  }
  if (!isObject(container)) {
    throw new PointerError(
      `"${path}" cannot be changed, since "${parentPath || "/"}" is ${describeValue(container)}.`,
      path,
    );
  }
  // only add may name a property that is not there yet, and getPointer says what is there instead
  if (kind !== "add" && !own(container, token)) getPointer(root, path);
  const removed = container[token];
  if (kind === "remove") delete container[token];
  else container[token] = value;
  return { root, removed };
}

/**
 * A move to another name in the same object, which only calls it something else. It keeps its place,
 * as a file is read in its order and changes in one line that way.
 */
function rename(root: unknown, from: string, to: string): boolean {
  // the whole definition has no name
  if (from === "" || to === "") return false;
  const [old, name] = [from, to].map((pointer) => parsePointer(pointer));
  const parent = formatPointer(old.slice(0, -1));
  if (parent !== formatPointer(name.slice(0, -1))) return false;
  const container = getPointer(root, parent);
  if (!isObject(container)) return false;
  const [last, next] = [old, name].map((tokens) => tokens[tokens.length - 1]);
  const entries = Object.entries(container).filter(([key]) => key !== next);
  for (const key of Object.keys(container)) delete container[key];
  for (const [key, value] of entries) container[key === last ? next : key] = value;
  return true;
}

/** The most text the copies of one patch may add, far past what any definition holds */
const MOST_COPIED = 10_000_000;

/** The value with every operation applied in order. Throws PatchError at the first that fails. */
export function applyPatch(value: unknown, operations: PatchOperation[]): unknown {
  let root = clone(value);
  let copied = 0;
  operations.forEach((operation, index) => {
    try {
      switch (operation.op) {
        case "add":
        case "replace":
          root = edit(root, operation.path, operation.op, clone(operation.value)).root;
          break;
        case "remove":
          root = edit(root, operation.path, "remove").root;
          break;
        case "move": {
          const [from, to] = [operation.from, operation.path].map((at) => byIndex(root, at));
          if (to.startsWith(`${from}/`)) {
            throw new PointerError(
              `"${operation.from}" cannot move into itself, at "${operation.path}".`,
              operation.path,
            );
          }
          getPointer(root, operation.from);
          if (from === to || rename(root, from, to)) break;
          const moved = edit(root, operation.from, "remove");
          root = edit(moved.root, operation.path, "add", moved.removed).root;
          break;
        }
        case "copy": {
          const copy = clone(getPointer(root, operation.from));
          // a copy of what holds earlier copies doubles it, so a few dozen could fill any memory
          copied += JSON.stringify(copy).length;
          if (copied > MOST_COPIED) {
            throw new PointerError(`The patch copies too much to hold.`, operation.path);
          }
          root = edit(root, operation.path, "add", copy).root;
          break;
        }
        case "test": {
          const actual = getPointer(root, operation.path);
          if (!jsonEqual(actual, operation.value)) {
            throw new PatchError(
              `"${operation.path || "/"}" is ${brief(actual)}, not ${brief(operation.value)}.`,
              index,
              operation.path,
              "patch_test_failed",
              { actual },
            );
          }
          break;
        }
      }
    } catch (error) {
      if (error instanceof PatchError) throw error;
      const at = error instanceof PointerError ? error.path : operation.path;
      throw new PatchError(messageOf(error), index, at);
    }
  });
  return root;
}
