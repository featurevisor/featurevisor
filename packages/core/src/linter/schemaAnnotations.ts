import type { Schema } from "@featurevisor/types";
import { isDefaultRead, isRead } from "@featurevisor/schemas/internal";

import {
  forEachSchemaChild,
  hasOwn,
  isChoiceList,
  isSchemaNode,
  resolveSchemaNode,
  type SchemaNode,
  withEveryField,
} from "../schemaNodes";
import { valueMatchesSchema } from "./featureSchema";

type Node = SchemaNode;
type Path = (string | number)[];

export interface AnnotationFinding {
  path: Path;
  message: string;
  /** A `default` its field's own rules reject, which mutation lint words its own way. */
  failingDefault?: true;
  /** The choice an `options` entry names that the `enum` beside it does not list. */
  unlistedChoice?: string;
}

export interface AnnotationFindings {
  errors: AnnotationFinding[];
  /** Choices of one field where some have a `title` and others do not, `option_without_title`. */
  warnings: AnnotationFinding[];
}

/**
 * JSON Schema's own words for a field that is shown and not changed, and one on
 * its way out, each true or false. Projects named them in vocabularies before
 * they were built in, so one that declares them as booleans still may.
 */
const FIELD_FLAGS: readonly string[] = ["readOnly", "deprecated"];
/** Annotations Featurevisor uses itself, which no vocabulary can declare, apart from the flags. */
export const FIELD_BUILT_INS: readonly string[] = [
  "title",
  "default",
  "examples",
  ...FIELD_FLAGS,
  "order",
  "options",
];
/** What every choice can carry, `title`, and the name `options` gives the choice's own value. */
export const OPTION_BUILT_INS: readonly string[] = ["title", "value"];

/**
 * The built in names each schema that files reference as a vocabulary may
 * require without listing them, by key: those of annotations for an
 * `annotationsSchema`, those of a choice for an `optionSchema`, through any
 * chain of references. A vocabulary written inline is read where it sits.
 */
export function getVocabularyBuiltIns(
  schemasByKey: Record<string, Schema>,
): Record<string, readonly string[]> {
  const found: Record<string, Set<string>> = {};
  const add = (vocabulary: unknown, names: readonly string[]) => {
    const seen = new Set<string>();
    let current = vocabulary;
    while (isSchemaNode(current) && typeof current.schema === "string") {
      const key = current.schema;
      if (seen.has(key)) break;
      seen.add(key);
      found[key] = found[key] || new Set();
      names.forEach((name) => found[key].add(name));
      current = hasOwn(schemasByKey, key) ? schemasByKey[key] : undefined;
    }
  };
  const visit = (node: unknown) => {
    if (!isSchemaNode(node)) return;
    add(node.optionSchema, OPTION_BUILT_INS);
    forEachSchemaChild(node, visit);
  };
  for (const schema of Object.values(schemasByKey)) {
    if (!isSchemaNode(schema)) continue;
    add(schema.annotationsSchema, FIELD_BUILT_INS);
    visit(schema);
  }
  return Object.fromEntries(Object.entries(found).map(([key, names]) => [key, [...names]]));
}

/** How a value is shown in a message, and how a choice's value is written as a key of `options`: itself for text, its JSON text otherwise. */
/** A choice as `options` names it: text as it is, and any other value as JSON. */
export function showChoice(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

/**
 * A place in a schema where a reference was written out, so what sits strictly
 * inside it came from the schema `schema` and is judged by its vocabulary, the
 * innermost one when references nest.
 */
export interface WrittenReference {
  path: ReadonlyArray<unknown>;
  schema: string;
}

/**
 * Checks a schema file's annotations against its vocabularies and the built in
 * annotations: `annotationsSchema` for fields and objects, `optionSchema` for
 * choices, `default` and `examples` against the field's own rules, `order` against its
 * fields, and the keys of `options` against its `enum`. It warns when some of
 * a field's choices have a `title` and others do not. Referenced schemas are
 * checked in their own files, with their own vocabularies. Where a mutation
 * writes a reference out, `written` says where and which schema, so what sits
 * inside it is judged as that schema's own file would.
 */
export function getSchemaAnnotationFindings(
  root: unknown,
  schemas: Record<string, Schema>,
  written: ReadonlyArray<WrittenReference> = [],
): AnnotationFindings {
  const errors: AnnotationFinding[] = [];
  const warnings: AnnotationFinding[] = [];
  if (!isSchemaNode(root)) return { errors, warnings };

  const vocabulary = (
    owner: Node,
    at: Path,
    field: "annotationsSchema" | "optionSchema",
    reserved: readonly string[],
  ) => {
    const given = owner[field];
    if (given === undefined) return undefined;
    const resolved = resolveSchemaNode(given, schemas);
    if (!resolved || resolved.type !== "object") {
      errors.push({
        path: [...at, field],
        message: `\`${field}\` must be an object schema, whose properties are the names ${field === "annotationsSchema" ? "annotations" : "a choice"} can have.`,
      });
      return undefined;
    }
    const properties = isSchemaNode(resolved.properties) ? resolved.properties : {};
    for (const name of reserved) {
      if (!hasOwn(properties, name)) continue;
      const flag = field === "annotationsSchema" && FIELD_FLAGS.includes(name);
      if (flag && resolveSchemaNode(properties[name], schemas)?.type === "boolean") continue;
      errors.push({
        // A vocabulary written inline is reported where the name is, and a referenced one at the reference.
        path:
          isSchemaNode(given) && given.schema === undefined
            ? [...at, field, "properties", name]
            : [...at, field],
        message:
          name === "value"
            ? "`value` holds each choice's own value, so `optionSchema` cannot declare it."
            : flag
              ? `\`${name}\` is built in as true or false, so \`${field}\` can declare it as a boolean only. Give anything else another name.`
              : `\`${name}\` is built in, so \`${field}\` cannot declare it.`,
      });
    }
    return resolved;
  };
  const fieldVocabulary = vocabulary(root, [], "annotationsSchema", FIELD_BUILT_INS);

  /** The vocabulary and requirements that judge a node: the file's, or those of the schema a written out reference came from. */
  interface Scope {
    owner?: string;
    vocabulary: Node | undefined;
    required: string[];
  }
  const scopes: Record<string, Scope> = {};
  const scopeAt = (path: Path): Scope => {
    let nearest: WrittenReference | undefined;
    for (const place of written) {
      if (path.length <= place.path.length || !place.path.every((part, at) => part === path[at]))
        continue;
      if (!nearest || place.path.length > nearest.path.length) nearest = place;
    }
    if (!nearest) return rootScope;
    const key = nearest.schema;
    if (!hasOwn(scopes, key)) {
      // Its own file reports a vocabulary that is not an object schema.
      const owner = schemas[key] as unknown;
      const resolved =
        isSchemaNode(owner) && owner.annotationsSchema !== undefined
          ? resolveSchemaNode(owner.annotationsSchema, schemas)
          : undefined;
      const vocabulary = resolved && resolved.type === "object" ? resolved : undefined;
      scopes[key] = { owner: key, vocabulary, required: requiredOf(vocabulary) };
    }
    return scopes[key];
  };

  /** One name a vocabulary declares, checked against its rules. */
  const checkNamed = (
    vocab: Node | undefined,
    field: "annotationsSchema" | "optionSchema",
    name: string,
    value: unknown,
    path: Path,
    owner?: string,
  ) => {
    const what = field === "annotationsSchema" ? "annotation" : "choice field";
    if (!vocab) {
      const whose =
        field === "optionSchema"
          ? "its list"
          : owner === undefined
            ? "this schema"
            : `schema \`${owner}\``;
      errors.push({
        path,
        message: `\`${name}\` is not a built in ${what}, and ${whose} has no \`${field}\` to declare it.`,
      });
      return;
    }
    const properties = isSchemaNode(vocab.properties) ? vocab.properties : {};
    const rule = hasOwn(properties, name) ? properties[name] : vocab.additionalProperties;
    if (rule === undefined) {
      const known = Object.keys(properties);
      errors.push({
        path,
        message: `Unknown ${what} \`${name}\`. \`${field}\` declares ${known.length > 0 ? known.map((key) => `\`${key}\``).join(", ") : "none"}.`,
      });
      return;
    }
    if (rule !== true && !valueMatchesSchema(rule as Node, value, schemas)) {
      errors.push({
        path,
        message: `\`${name}\` does not match what \`${field}\` declares for it.`,
      });
    }
  };

  /** Whether a vocabulary has rules of its own for a name. */
  const declares = (vocab: Node | undefined, name: string) =>
    isSchemaNode(vocab?.properties) && hasOwn(vocab.properties, name);

  const checkTitle = (value: unknown, path: Path) => {
    if (typeof value !== "string" || value.trim() === "") {
      errors.push({ path, message: "`title` must be text." });
    }
  };

  /** A choice's own annotations: its `title` and what the `optionSchema` of its list declares. */
  const checkChoice = (entry: Node, path: Path, optionVocabulary: Node | undefined) => {
    for (const [name, value] of Object.entries(entry)) {
      if (name === "title") checkTitle(value, [...path, name]);
      else if (name === "value") {
        errors.push({
          path: [...path, name],
          message: "`value` is the choice's own value, so a choice cannot set it.",
        });
      } else checkNamed(optionVocabulary, "optionSchema", name, value, [...path, name]);
    }
  };

  /** Warns when some choices have a `title` and others do not. */
  const checkTitles = (choices: { value: unknown; entry: unknown }[], path: Path) => {
    const untitled = choices.filter(
      (choice) => !(isSchemaNode(choice.entry) && typeof choice.entry.title === "string"),
    );
    if (untitled.length === 0 || untitled.length === choices.length) return;
    warnings.push({
      path,
      message: `Some choices have a \`title\` and ${untitled.map((choice) => showChoice(choice.value)).join(", ")} ${untitled.length === 1 ? "has" : "have"} none, so a list would show titles beside raw values. Give every choice a title, or none.`,
    });
  };

  const checkDefault = (node: Node, value: unknown, at: Path) => {
    // One that is read is checked with the keywords that are (schemaReads.ts).
    if (isDefaultRead(node)) return;
    if (!valueMatchesSchema(node, value, schemas)) {
      errors.push({
        path: at,
        message: `Default ${showChoice(value)} does not pass the field's own rules.`,
        failingDefault: true,
      });
    }
  };

  const checkExamples = (node: Node, value: unknown, at: Path) => {
    if (!Array.isArray(value)) {
      errors.push({ path: at, message: "`examples` must be a list of values." });
      return;
    }
    value.forEach((example, index) => {
      if (!valueMatchesSchema(node, example, schemas)) {
        errors.push({
          path: [...at, index],
          message: `Example ${showChoice(example)} does not pass the field's own rules.`,
        });
      }
    });
  };

  const checkOrder = (node: Node, value: unknown, at: Path, shared: Node) => {
    const object = withEveryField(node, schemas);
    const own = object && isSchemaNode(object.properties) ? object.properties : undefined;
    const properties: Node | undefined = own && { ...own, ...shared };
    if (!properties) {
      errors.push({
        path: at,
        message: "`order` lists an object's fields, and this node has no `properties`.",
      });
      return;
    }
    if (!Array.isArray(value)) {
      errors.push({ path: at, message: "`order` must be a list of field names." });
      return;
    }
    const seen = new Set<unknown>();
    value.forEach((field, index) => {
      if (typeof field !== "string" || !hasOwn(properties, field)) {
        errors.push({
          path: [...at, index],
          message: `\`order\` names ${showChoice(field)}, which is not a field here. Fields: ${Object.keys(properties).join(", ")}.`,
        });
      } else if (seen.has(field)) {
        errors.push({ path: [...at, index], message: `\`order\` names ${field} twice.` });
      }
      seen.add(field);
    });
  };

  const checkOptions = (
    node: Node,
    value: unknown,
    at: Path,
    optionVocabulary: Node | undefined,
  ) => {
    // A list that is read when validating can hold any value, so nothing says an entry names none.
    const read = isRead(node.enum);
    if (!Array.isArray(node.enum) && !read) {
      errors.push({
        path: at,
        message:
          "`options` goes beside an `enum`, keyed by its values. A `oneOf` of consts gives each choice its annotations in its own branch.",
      });
      return;
    }
    if (!isSchemaNode(value)) {
      errors.push({
        path: at,
        message: "`options` must be a map from each choice's value to what it carries.",
      });
      return;
    }
    if (read) {
      for (const [key, entry] of Object.entries(value)) {
        if (isSchemaNode(entry)) checkChoice(entry, [...at, key], optionVocabulary);
        else
          errors.push({
            path: [...at, key],
            message: "A choice's entry must be a map, such as `{ title: ... }`.",
          });
      }
      return;
    }
    const values = node.enum as unknown[];
    const named = new Map<string, unknown[]>();
    for (const choice of values) {
      const key = showChoice(choice);
      named.set(key, [...(named.get(key) || []), choice]);
    }
    for (const [key, entry] of Object.entries(value)) {
      const choices = named.get(key);
      if (!choices) {
        errors.push({
          path: [...at, key],
          message: `${key} is not one of the \`enum\`'s values: ${values.map(showChoice).join(", ")}.`,
          unlistedChoice: key,
        });
        continue;
      }
      if (choices.length > 1) {
        errors.push({
          path: [...at, key],
          message: `${key} names ${choices.map((choice) => JSON.stringify(choice)).join(" and ")} at once, so it cannot say which.`,
        });
        continue;
      }
      if (!isSchemaNode(entry)) {
        errors.push({
          path: [...at, key],
          message: "A choice's entry must be a map, such as `{ title: ... }`.",
        });
        continue;
      }
      checkChoice(entry, [...at, key], optionVocabulary);
    }
    checkTitles(
      values.map((choice) => ({
        value: choice,
        entry: hasOwn(value, showChoice(choice)) ? value[showChoice(choice)] : undefined,
      })),
      at,
    );
  };

  /** A field's or an object's own annotations, with the `optionSchema` its `options` follow. */
  const checkField = (
    node: Node,
    annotations: Node,
    path: Path,
    optionVocabulary: Node | undefined,
    scope: Scope,
    shared: Node,
  ) => {
    for (const [name, value] of Object.entries(annotations)) {
      const at = [...path, name];
      if (name === "title") checkTitle(value, at);
      else if (name === "default") checkDefault(node, value, at);
      else if (name === "examples") checkExamples(node, value, at);
      else if (FIELD_FLAGS.includes(name)) {
        if (typeof value !== "boolean") {
          errors.push({ path: at, message: `\`${name}\` must be true or false.` });
        } else if (declares(scope.vocabulary, name)) {
          checkNamed(scope.vocabulary, "annotationsSchema", name, value, at, scope.owner);
        }
      } else if (name === "order") checkOrder(node, value, at, shared);
      else if (name === "options") checkOptions(node, value, at, optionVocabulary);
      else checkNamed(scope.vocabulary, "annotationsSchema", name, value, at, scope.owner);
    }
  };

  /** The names a vocabulary lists in `required`, which every node or choice it covers must carry. */
  const requiredOf = (vocab: Node | undefined): string[] =>
    vocab && Array.isArray(vocab.required)
      ? vocab.required.filter((name): name is string => typeof name === "string")
      : [];
  const rootScope: Scope = { vocabulary: fieldVocabulary, required: requiredOf(fieldVocabulary) };

  /** The annotation names a node carries, its own and, beside a reference, the referenced schema's. */
  const carried = (node: Node, seen = new Set<string>()): Set<string> => {
    const names = new Set(isSchemaNode(node.annotations) ? Object.keys(node.annotations) : []);
    if (typeof node.schema === "string" && !seen.has(node.schema)) {
      seen.add(node.schema);
      const referenced = schemas[node.schema] as unknown;
      if (isSchemaNode(referenced)) for (const name of carried(referenced, seen)) names.add(name);
    }
    return names;
  };

  const requires = (field: string, missing: string[]) =>
    `\`${field}\` requires ${missing.map((name) => `\`${name}\``).join(" and ")}`;

  /**
   * Walks the file. `reachable` is whether a handle can reach the node, as
   * `field` and `fields` do, which a required annotation covers: the schema, and
   * every field, item and value below it, never inside a `oneOf`. `list` is
   * the `optionSchema` of the list of choices a `const` branch belongs to.
   */
  const visit = (
    node: unknown,
    path: Path,
    choice: boolean,
    reachable: boolean,
    list: Node | undefined,
    // For a variant, the fields beside every `oneOf` it sits in, which its value has too.
    shared: Node = {},
  ) => {
    if (!isSchemaNode(node)) return;
    // An `optionSchema` sits beside the choices it describes, where `options` goes, and nothing inherits it.
    const choiceList = isChoiceList(node, schemas);
    let optionVocabulary: Node | undefined;
    if (node.optionSchema !== undefined) {
      if (Array.isArray(node.enum) || isRead(node.enum) || choiceList) {
        optionVocabulary = vocabulary(node, path, "optionSchema", OPTION_BUILT_INS);
      } else {
        errors.push({
          path: [...path, "optionSchema"],
          message:
            "`optionSchema` goes beside the choices it describes, an `enum` or a `oneOf` of consts, and this node has neither." +
            (typeof node.schema === "string"
              ? " A referenced schema's choices follow its own."
              : ""),
        });
      }
    }
    const requiredOptionFields = requiredOf(optionVocabulary);
    const scope = scopeAt(path);
    if (reachable && scope.required.length > 0) {
      const names = carried(node);
      const missing = scope.required.filter((name) => !names.has(name));
      if (missing.length > 0) {
        errors.push({
          path: node.annotations === undefined ? path : [...path, "annotations"],
          message: `${requires("annotationsSchema", missing)}, which this node does not have.`,
        });
      }
    }
    // Every value of an enum is a choice, which carries what `optionSchema` requires through its entry.
    if (Array.isArray(node.enum) && requiredOptionFields.length > 0) {
      const options =
        isSchemaNode(node.annotations) && isSchemaNode(node.annotations.options)
          ? node.annotations.options
          : undefined;
      node.enum.forEach((value, index) => {
        const key = showChoice(value);
        const entry = options && hasOwn(options, key) ? options[key] : undefined;
        if (!isSchemaNode(entry)) {
          errors.push({
            path: [...path, "enum", index],
            message: `${requires("optionSchema", requiredOptionFields)}, and the choice ${showChoice(value)} has no entry in \`options\`.`,
          });
          return;
        }
        const missing = requiredOptionFields.filter((name) => !hasOwn(entry, name));
        if (missing.length > 0) {
          errors.push({
            path: [...path, "annotations", "options", key],
            message: `${requires("optionSchema", missing)}, which this choice does not have.`,
          });
        }
      });
    }
    if (node.annotations !== undefined) {
      const at = [...path, "annotations"];
      if (!isSchemaNode(node.annotations)) {
        errors.push({ path: at, message: "`annotations` must be a map of names to values." });
      } else if (choice) checkChoice(node.annotations, at, list);
      else checkField(node, node.annotations, at, optionVocabulary, scope, shared);
    }

    forEachSchemaChild(node, (child, part) => {
      if (part[0] === "oneOf") return;
      visit(child, [...path, ...part], false, reachable, undefined);
    });
    if (Array.isArray(node.oneOf)) {
      // The branches of a list of choices carry what a choice carries, and any other branch a field's annotations.
      if (choiceList) {
        const choices = node.oneOf.map((branch) => ({
          value: resolveSchemaNode(branch, schemas)?.const,
          entry: isSchemaNode(branch) ? branch.annotations : undefined,
        }));
        choices.forEach((current, index) => {
          const earlier = choices.findIndex(
            (other) => JSON.stringify(other.value) === JSON.stringify(current.value),
          );
          if (earlier < index) {
            errors.push({
              path: [...path, "oneOf", index],
              message: `${showChoice(current.value)} is a choice already, at \`oneOf[${earlier}]\`.`,
            });
          }
        });
        checkTitles(choices, [...path, "oneOf"]);
        if (requiredOptionFields.length > 0) {
          node.oneOf.forEach((branch, index) => {
            if (!isSchemaNode(branch)) return;
            const names = carried(branch);
            const missing = requiredOptionFields.filter((name) => !names.has(name));
            if (missing.length > 0) {
              errors.push({
                path: [...path, "oneOf", index],
                message: `${requires("optionSchema", missing)}, which this choice does not have.`,
              });
            }
          });
        }
      }
      // `field` stops at a `oneOf`, so nothing inside one is a node a handle reaches.
      const beside = { ...shared, ...(node.properties as Node | undefined) };
      node.oneOf.forEach((branch, index) =>
        visit(
          branch,
          [...path, "oneOf", index],
          choiceList,
          false,
          choiceList ? optionVocabulary : undefined,
          beside,
        ),
      );
    }
  };

  visit(root, [], false, true, undefined);
  return { errors, warnings };
}
