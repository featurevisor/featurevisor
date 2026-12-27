import type { PatchOperation } from "@featurevisor/types";

import {
  PointerError,
  describeValue,
  formatPointer,
  getPointer,
  isObject,
  own,
  parsePointer,
  resolveIndex,
} from "./pointer";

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
  ) {
    super(message);
    this.name = "PatchError";
  }
}

/** Equal as JSON values, where objects are equal whatever the order of their keys, as RFC 6902 says */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  // dates, as some parsers make them, in any realm
  const isDate = (value: unknown): value is Date =>
    Object.prototype.toString.call(value) === "[object Date]";
  if (isDate(a) || isDate(b)) {
    return isDate(a) && isDate(b) && a.getTime() === b.getTime();
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => jsonEqual(item, b[index]))
    );
  }
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => own(b, key) && jsonEqual(a[key], b[key]))
    );
  }
  return false;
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

/** The value with every operation applied in order. Throws PatchError at the first that fails. */
export function applyPatch(value: unknown, operations: PatchOperation[]): unknown {
  let root = structuredClone(value);
  operations.forEach((operation, index) => {
    try {
      switch (operation.op) {
        case "add":
        case "replace":
          root = edit(root, operation.path, operation.op, structuredClone(operation.value)).root;
          break;
        case "remove":
          root = edit(root, operation.path, "remove").root;
          break;
        case "move": {
          if (operation.from === operation.path) break;
          if (operation.path.startsWith(`${operation.from}/`)) {
            throw new PointerError(
              `"${operation.from}" cannot move into itself, at "${operation.path}".`,
              operation.path,
            );
          }
          const moved = edit(root, operation.from, "remove");
          root = edit(moved.root, operation.path, "add", moved.removed).root;
          break;
        }
        case "copy":
          root = edit(
            root,
            operation.path,
            "add",
            structuredClone(getPointer(root, operation.from)),
          ).root;
          break;
        case "test": {
          const actual = getPointer(root, operation.path);
          if (!jsonEqual(actual, operation.value)) {
            throw new PatchError(
              `"${operation.path || "/"}" is ${JSON.stringify(actual)}, not ${JSON.stringify(operation.value)}.`,
              index,
              operation.path,
              "patch_test_failed",
            );
          }
          break;
        }
      }
    } catch (error) {
      if (error instanceof PatchError) throw error;
      throw new PatchError(
        error instanceof Error ? error.message : String(error),
        index,
        operation.path,
      );
    }
  });
  return root;
}
