import {
  forEachSchemaChild,
  isSchemaNode,
  schemaEntryLists,
  variantsOf,
  type SchemaNode,
} from "./schemaNodes";
import { schemaOperations } from "./schemaReads";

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

/** One title written in a schema, of a field or of one of its choices, and where. */
export interface SchemaTitle {
  /** The field it names, as a message's `field` is written. */
  field: string;
  /** The value of the choice it names, as text, for a choice's title. */
  choice?: string;
  /** The mutation that sets it, by key. */
  mutation?: string;
  /** The environment whose list of mutations holds it, where the schema has a list for each. */
  environment?: string;
  title: string;
  /** Where the file holds it, as lint writes a path. */
  path: Path;
}

type Origin = Pick<SchemaMessage, "mutation" | "environment">;

const join = (field: string, key: string) =>
  key === "[]" ? `${field}[]` : field ? `${field}.${key}` : key;

/** The value a `oneOf` branch stands for as a choice: its `const`, or the constant of the variant it is. */
function branchChoices(
  node: SchemaNode,
  schemasByKey: Record<string, unknown>,
): (string | undefined)[] {
  const branches = Array.isArray(node.oneOf) ? node.oneOf : [];
  const variants = variantsOf(node, schemasByKey);
  return branches.map((branch, index) => {
    if (isSchemaNode(branch) && "const" in branch) return choiceText(branch.const);
    return variants ? choiceText(variants.branches[index].value) : undefined;
  });
}

const choiceText = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));

/**
 * Every message a schema file holds: in each node's `messages`, in `issues` and
 * the entries nested under them, and in what its mutations write. A schema it
 * references or embeds has messages of its own, under its own key.
 */
export function getSchemaMessages(root: unknown): SchemaMessage[] {
  return getSchemaText(root).messages;
}

/**
 * Every title a schema file holds, which a project writes as text or as keys
 * like its messages: each node's `title` annotation, each choice's in its
 * `options`, and a `oneOf` branch's, which titles the choice it stands for, in
 * what its mutations write too.
 */
export function getSchemaTitles(
  root: unknown,
  schemasByKey: Record<string, unknown> = {},
): SchemaTitle[] {
  return getSchemaText(root, schemasByKey).titles;
}

function getSchemaText(
  root: unknown,
  schemasByKey: Record<string, unknown> = {},
): { messages: SchemaMessage[]; titles: SchemaTitle[] } {
  const found: SchemaMessage[] = [];
  const titles: SchemaTitle[] = [];

  const addTitle = (
    title: unknown,
    field: string,
    choice: string | undefined,
    path: Path,
    origin: Origin,
  ) => {
    if (typeof title !== "string") return;
    titles.push({ field, ...(choice === undefined ? {} : { choice }), ...origin, title, path });
  };

  /** A choice's annotations in `options`, keyed by the choice's value. */
  const visitOptions = (options: unknown, field: string, path: Path, origin: Origin) => {
    if (!isSchemaNode(options)) return;
    for (const [choice, option] of Object.entries(options)) {
      if (isSchemaNode(option))
        addTitle(option.title, field, choice, [...path, choice, "title"], origin);
    }
  };

  const visitAnnotations = (
    annotations: unknown,
    field: string,
    choice: string | undefined,
    path: Path,
    origin: Origin,
  ) => {
    if (!isSchemaNode(annotations)) return;
    addTitle(annotations.title, field, choice, [...path, "title"], origin);
    visitOptions(annotations.options, field, [...path, "options"], origin);
  };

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
      for (const { operation, path: here } of schemaOperations(mutation, at)) {
        if ("value" in operation)
          visitWritten(operation.path, operation.value, field, here, origin);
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
    if (keyword === "annotations") {
      const [, , choice, last] = keys;
      if (key === undefined) return visitAnnotations(value, field, undefined, path, origin);
      if (key === "title" && rest.length === 0)
        return addTitle(value, field, undefined, path, origin);
      if (key !== "options") return;
      if (choice === undefined) return visitOptions(value, field, path, origin);
      if (last === undefined && isSchemaNode(value))
        return addTitle(value.title, field, String(choice), [...path, "title"], origin);
      if (last === "title" && keys.length === 4)
        return addTitle(value, field, String(choice), path, origin);
      return;
    }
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
        visitNode(
          branch,
          field,
          Array.isArray(value) ? [...path, index] : path,
          origin,
          isSchemaNode(branch) && "const" in branch ? choiceText(branch.const) : undefined,
        ),
      );
    }
  };

  const visitNode = (node: unknown, field: string, path: Path, origin: Origin, choice?: string) => {
    if (!isSchemaNode(node)) return;
    visitAnnotations(node.annotations, field, choice, [...path, "annotations"], origin);
    visitMessages(node.messages, field, [...path, "messages"], origin);
    const choices = branchChoices(node as SchemaNode, schemasByKey);
    forEachSchemaChild(node as SchemaNode, (child, part) => {
      const [keyword, key] = part;
      const inside =
        keyword === "oneOf"
          ? field
          : join(field, keyword === "properties" ? String(key) : keyword === "items" ? "[]" : "*");
      const branch = keyword === "oneOf" ? choices[key as number] : undefined;
      visitNode(child, inside, [...path, ...part], origin, branch);
    });
    for (const { list, path: at, environment } of schemaEntryLists(node.mutations)) {
      visitMutations(list, field, [...path, "mutations", ...at], environment);
    }
    for (const { list, path: at, environment } of schemaEntryLists(node.issues)) {
      const from = environment === undefined ? origin : { ...origin, environment };
      visitIssues(list, field, [...path, "issues", ...at], from);
    }
  };

  visitNode(root, "", [], {});
  return { messages: found, titles };
}
