import type { VariableMutations } from "@featurevisor/types";

import { mutationEntries, mutationEntryPath } from "./builder/mutationEntries";
import { compileVariableMutation } from "./builder/variableOverrideProgram";
import { forEachSchemaChild, isSchemaNode, type SchemaNode } from "./schemaNodes";

type Path = (string | number)[];

/** One message written in a schema, and where. */
export interface SchemaMessage {
  /** The field it words, such as `guests[].email`, with `*` for an open object's values, or "" for the whole value. */
  field: string;
  /** The code of the issue it words, `refine` for an entry of `issues`. */
  code: string;
  /** The key of the `issues` entry it belongs to. */
  entry?: string;
  /** The mutation that sets it, by key. */
  mutation?: string;
  /** The environment whose list of mutations or issues holds it, where the schema has a list for each. */
  environment?: string;
  message: string;
  /** The names of the entry's own `params`. */
  params?: string[];
  /** Where the file holds it, as lint writes a path. */
  path: Path;
}

type Origin = Pick<SchemaMessage, "mutation" | "environment">;

/** A list, or at a schema's root a list for each environment, with the path parts to each. */
function lists(value: unknown): { list: unknown[]; path: Path; environment?: string }[] {
  if (Array.isArray(value)) return [{ list: value, path: [] }];
  if (!isSchemaNode(value)) return [];
  return Object.entries(value)
    .filter((entry): entry is [string, unknown[]] => Array.isArray(entry[1]))
    .map(([environment, list]) => ({ list, path: [environment], environment }));
}

const join = (field: string, key: string) =>
  key === "[]" ? `${field}[]` : field ? `${field}.${key}` : key;

/**
 * Every message a schema file holds: in each node's `messages`, in `issues` and
 * the entries nested under them, and in what its mutations write. A schema it
 * references or embeds has messages of its own, under its own key.
 */
export function getSchemaMessages(root: unknown): SchemaMessage[] {
  const found: SchemaMessage[] = [];

  /** A `messages` map: text is keyed by a code, and a map by a field. */
  const visitMessages = (messages: unknown, field: string, path: Path, origin: Origin) => {
    if (!isSchemaNode(messages)) return;
    for (const [key, value] of Object.entries(messages)) {
      if (typeof value === "string") {
        found.push({ field, code: key, ...origin, message: value, path: [...path, key] });
      } else visitMessages(value, join(field, key), [...path, key], origin);
    }
  };

  const visitIssues = (entries: unknown[], field: string, path: Path, origin: Origin) => {
    entries.forEach((entry, index) => {
      if (!isSchemaNode(entry)) return;
      const at = [...path, index];
      if (typeof entry.message === "string") {
        const paths = Array.isArray(entry.path) ? entry.path : [entry.path];
        for (const part of paths) {
          found.push({
            field: typeof part === "string" ? join(field, part) : field,
            code: "refine",
            entry: String(entry.key),
            ...origin,
            message: entry.message,
            ...(isSchemaNode(entry.params) ? { params: Object.keys(entry.params) } : {}),
            path: [...at, "message"],
          });
        }
      }
      if (Array.isArray(entry.issues)) {
        visitIssues(entry.issues, field, [...at, "issues"], origin);
      }
    });
  };

  const visitMutations = (
    mutations: unknown[],
    field: string,
    path: Path,
    environment: string | undefined,
  ) => {
    mutations.forEach((mutation, index) => {
      if (!isSchemaNode(mutation)) return;
      const at = [...path, index];
      const origin: Origin = {
        mutation: String(mutation.key),
        ...(environment === undefined ? {} : { environment }),
      };
      const { mutate } = mutation;
      if (isSchemaNode(mutate) || Array.isArray(mutate)) {
        mutationEntries(mutate as VariableMutations).forEach(([notation, value], entryIndex) => {
          const operation = compileVariableMutation(notation, value);
          if (!("value" in operation)) return;
          visitWritten(
            operation.path,
            operation.value,
            field,
            [
              ...at,
              "mutate",
              ...mutationEntryPath(mutate as VariableMutations, entryIndex, notation),
            ],
            origin,
          );
        });
      }
      if (Array.isArray(mutation.mutations)) {
        visitMutations(mutation.mutations, field, [...at, "mutations"], environment);
      }
    });
  };

  /** What a mutation writes at a path inside a node: a message, a map of them, or nodes that hold some. */
  const visitWritten = (
    keys: ReadonlyArray<unknown>,
    value: unknown,
    field: string,
    path: Path,
    origin: Origin,
  ) => {
    const [keyword, key, ...rest] = keys;
    if (keyword === undefined) return visitNode(value, field, path, origin);
    if (keyword === "messages") {
      const names = keys.slice(1).map(String);
      if (typeof value !== "string") {
        return visitMessages(value, names.reduce(join, field), path, origin);
      }
      const code = names.pop();
      if (code)
        found.push({ field: names.reduce(join, field), code, ...origin, message: value, path });
      return;
    }
    if (keyword === "items")
      return visitWritten(keys.slice(1), value, join(field, "[]"), path, origin);
    if (keyword === "additionalProperties") {
      return visitWritten(keys.slice(1), value, join(field, "*"), path, origin);
    }
    if (keyword === "properties") {
      if (key !== undefined)
        return visitWritten(rest, value, join(field, String(key)), path, origin);
      if (!isSchemaNode(value)) return;
      for (const [name, child] of Object.entries(value)) {
        visitNode(child, join(field, name), [...path, name], origin);
      }
      return;
    }
    if (keyword === "oneOf") {
      if (key !== undefined) return visitWritten(rest, value, field, path, origin);
      const branches = Array.isArray(value) ? value : [value];
      branches.forEach((branch, index) =>
        visitNode(branch, field, Array.isArray(value) ? [...path, index] : path, origin),
      );
    }
  };

  const visitNode = (node: unknown, field: string, path: Path, origin: Origin) => {
    if (!isSchemaNode(node)) return;
    visitMessages(node.messages, field, [...path, "messages"], origin);
    forEachSchemaChild(node as SchemaNode, (child, part) => {
      const [keyword, key] = part;
      const inside =
        keyword === "oneOf"
          ? field
          : join(field, keyword === "properties" ? String(key) : keyword === "items" ? "[]" : "*");
      visitNode(child, inside, [...path, ...part], origin);
    });
    for (const { list, path: at, environment } of lists(node.mutations)) {
      visitMutations(list, field, [...path, "mutations", ...at], environment);
    }
    for (const { list, path: at, environment } of lists(node.issues)) {
      const from = environment === undefined ? origin : { ...origin, environment };
      visitIssues(list, field, [...path, "issues", ...at], from);
    }
  };

  visitNode(root, "", [], {});
  return found;
}
