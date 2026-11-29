import type { Schema } from "@featurevisor/types";

import { valueMatchesSchema } from "./featureSchema";

type Node = Record<string, unknown>;
type Path = (string | number)[];

export interface AnnotationFinding {
  path: Path;
  message: string;
}

export interface AnnotationFindings {
  errors: AnnotationFinding[];
  /** Choices of one field where some have a `title` and others do not, `option_without_title`. */
  warnings: AnnotationFinding[];
}

/** Annotations Featurevisor uses itself, which no vocabulary can declare. */
const FIELD_BUILT_INS = ["title", "default", "examples", "order", "options"];
/** What every choice can carry, `title`, and the name `options` gives the choice's own value. */
const OPTION_BUILT_INS = ["title", "value"];

function isNode(value: unknown): value is Node {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOwn(object: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

/** The node a `schema` reference leads to, through any chain of them. */
function resolve(node: unknown, schemas: Record<string, Schema>, seen = new Set<string>()) {
  if (!isNode(node)) return undefined;
  if (typeof node.schema === "string") {
    if (seen.has(node.schema)) return undefined;
    seen.add(node.schema);
    return resolve(schemas[node.schema], schemas, seen);
  }
  return node;
}

/** Whether a node is a `oneOf` whose every branch is a `const`, a list of choices like an `enum`. */
export function isChoiceList(node: unknown, schemas: Record<string, Schema>): boolean {
  return (
    isNode(node) &&
    Array.isArray(node.oneOf) &&
    node.oneOf.length > 0 &&
    node.oneOf.every((branch) => {
      const resolved = resolve(branch, schemas);
      return Boolean(resolved && "const" in resolved);
    })
  );
}

/** How a choice's value is written as a key of `options`: itself for text, its JSON text otherwise. */
function optionKey(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

function show(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

/**
 * Checks a schema file's annotations against its vocabularies and the built in
 * annotations: `annotationsSchema` for fields and objects, `optionSchema` for
 * choices, `default` and `examples` against the field's own rules, `order` against its
 * fields, and the keys of `options` against its `enum`. It warns when some of
 * a field's choices have a `title` and others do not. Referenced schemas are
 * checked in their own files, with their own vocabularies.
 */
export function getSchemaAnnotationFindings(
  root: unknown,
  schemas: Record<string, Schema>,
): AnnotationFindings {
  const errors: AnnotationFinding[] = [];
  const warnings: AnnotationFinding[] = [];
  if (!isNode(root)) return { errors, warnings };

  const vocabulary = (
    owner: Node,
    at: Path,
    field: "annotationsSchema" | "optionSchema",
    reserved: string[],
  ) => {
    const given = owner[field];
    if (given === undefined) return undefined;
    const resolved = resolve(given, schemas);
    if (!resolved || resolved.type !== "object") {
      errors.push({
        path: [...at, field],
        message: `\`${field}\` must be an object schema, whose properties are the names ${field === "annotationsSchema" ? "annotations" : "a choice"} can have.`,
      });
      return undefined;
    }
    const properties = isNode(resolved.properties) ? resolved.properties : {};
    for (const name of reserved) {
      if (!hasOwn(properties, name)) continue;
      errors.push({
        // A vocabulary written inline is reported where the name is, and a referenced one at the reference.
        path:
          isNode(given) && given.schema === undefined
            ? [...at, field, "properties", name]
            : [...at, field],
        message:
          name === "value"
            ? "`value` holds each choice's own value, so `optionSchema` cannot declare it."
            : `\`${name}\` is built in, so \`${field}\` cannot declare it.`,
      });
    }
    return resolved;
  };
  const fieldVocabulary = vocabulary(root, [], "annotationsSchema", FIELD_BUILT_INS);

  /** One name a vocabulary declares, checked against its rules. */
  const checkNamed = (
    vocab: Node | undefined,
    field: "annotationsSchema" | "optionSchema",
    name: string,
    value: unknown,
    path: Path,
  ) => {
    const what = field === "annotationsSchema" ? "annotation" : "choice field";
    if (!vocab) {
      errors.push({
        path,
        message: `\`${name}\` is not a built in ${what}, and ${field === "optionSchema" ? "its list" : "this schema"} has no \`${field}\` to declare it.`,
      });
      return;
    }
    const properties = isNode(vocab.properties) ? vocab.properties : {};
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
      (choice) => !(isNode(choice.entry) && typeof choice.entry.title === "string"),
    );
    if (untitled.length === 0 || untitled.length === choices.length) return;
    warnings.push({
      path,
      message: `Some choices have a \`title\` and ${untitled.map((choice) => show(choice.value)).join(", ")} ${untitled.length === 1 ? "has" : "have"} none, so a list would show titles beside raw values. Give every choice a title, or none.`,
    });
  };

  /** A field's or an object's own annotations, with the `optionSchema` its `options` follow. */
  const checkField = (
    node: Node,
    annotations: Node,
    path: Path,
    optionVocabulary: Node | undefined,
  ) => {
    for (const [name, value] of Object.entries(annotations)) {
      const at = [...path, name];
      if (name === "title") checkTitle(value, at);
      else if (name === "default") {
        if (!valueMatchesSchema(node, value, schemas)) {
          errors.push({
            path: at,
            message: `Default ${show(value)} does not pass the field's own rules.`,
          });
        }
      } else if (name === "examples") {
        if (!Array.isArray(value)) {
          errors.push({ path: at, message: "`examples` must be a list of values." });
          continue;
        }
        value.forEach((example, index) => {
          if (!valueMatchesSchema(node, example, schemas)) {
            errors.push({
              path: [...at, index],
              message: `Example ${show(example)} does not pass the field's own rules.`,
            });
          }
        });
      } else if (name === "order") {
        const object = resolve(node, schemas);
        const properties = object && isNode(object.properties) ? object.properties : undefined;
        if (!properties) {
          errors.push({
            path: at,
            message: "`order` lists an object's fields, and this node has no `properties`.",
          });
          continue;
        }
        if (!Array.isArray(value)) {
          errors.push({ path: at, message: "`order` must be a list of field names." });
          continue;
        }
        const seen = new Set<unknown>();
        value.forEach((field, index) => {
          if (typeof field !== "string" || !hasOwn(properties, field)) {
            errors.push({
              path: [...at, index],
              message: `\`order\` names ${show(field)}, which is not a field here. Fields: ${Object.keys(properties).join(", ")}.`,
            });
          } else if (seen.has(field)) {
            errors.push({ path: [...at, index], message: `\`order\` names ${field} twice.` });
          }
          seen.add(field);
        });
      } else if (name === "options") {
        if (!Array.isArray(node.enum)) {
          errors.push({
            path: at,
            message:
              "`options` goes beside an `enum`, keyed by its values. A `oneOf` of consts gives each choice its annotations in its own branch.",
          });
          continue;
        }
        if (!isNode(value)) {
          errors.push({
            path: at,
            message: "`options` must be a map from each choice's value to what it carries.",
          });
          continue;
        }
        const values = node.enum as unknown[];
        const named = new Map<string, unknown[]>();
        for (const choice of values) {
          const key = optionKey(choice);
          named.set(key, [...(named.get(key) || []), choice]);
        }
        for (const [key, entry] of Object.entries(value)) {
          const choices = named.get(key);
          if (!choices) {
            errors.push({
              path: [...at, key],
              message: `${key} is not one of the \`enum\`'s values: ${values.map(show).join(", ")}.`,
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
          if (!isNode(entry)) {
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
            entry: hasOwn(value, optionKey(choice)) ? value[optionKey(choice)] : undefined,
          })),
          at,
        );
      } else checkNamed(fieldVocabulary, "annotationsSchema", name, value, at);
    }
  };

  /** The names a vocabulary lists in `required`, which every node or choice it covers must carry. */
  const requiredOf = (vocab: Node | undefined): string[] =>
    vocab && Array.isArray(vocab.required)
      ? vocab.required.filter((name): name is string => typeof name === "string")
      : [];
  const requiredAnnotations = requiredOf(fieldVocabulary);

  /** The annotation names a node carries, its own and, beside a reference, the referenced schema's. */
  const carried = (node: Node, seen = new Set<string>()): Set<string> => {
    const names = new Set(isNode(node.annotations) ? Object.keys(node.annotations) : []);
    if (typeof node.schema === "string" && !seen.has(node.schema)) {
      seen.add(node.schema);
      const referenced = schemas[node.schema] as unknown;
      if (isNode(referenced)) for (const name of carried(referenced, seen)) names.add(name);
    }
    return names;
  };

  const requires = (field: string, missing: string[]) =>
    `\`${field}\` requires ${missing.map((name) => `\`${name}\``).join(" and ")}`;

  /**
   * Walks the file. `reachable` is whether a handle can reach the node, as
   * `at` and `fields` do, which a required annotation covers: the schema, and
   * every field, item and value below it, never inside a `oneOf`. `list` is
   * the `optionSchema` of the list of choices a `const` branch belongs to.
   */
  const visit = (
    node: unknown,
    path: Path,
    choice: boolean,
    reachable: boolean,
    list: Node | undefined,
  ) => {
    if (!isNode(node)) return;
    // An `optionSchema` sits beside the choices it describes, where `options` goes, and nothing inherits it.
    const choiceList = Array.isArray(node.oneOf) && isChoiceList(node, schemas);
    let optionVocabulary: Node | undefined;
    if (node.optionSchema !== undefined) {
      if (Array.isArray(node.enum) || choiceList) {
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
    if (reachable && requiredAnnotations.length > 0) {
      const names = carried(node);
      const missing = requiredAnnotations.filter((name) => !names.has(name));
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
        isNode(node.annotations) && isNode(node.annotations.options)
          ? node.annotations.options
          : undefined;
      node.enum.forEach((value, index) => {
        const key = optionKey(value);
        const entry = options && hasOwn(options, key) ? options[key] : undefined;
        if (!isNode(entry)) {
          errors.push({
            path: [...path, "enum", index],
            message: `${requires("optionSchema", requiredOptionFields)}, and the choice ${show(value)} has no entry in \`options\`.`,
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
      if (!isNode(node.annotations)) {
        errors.push({ path: at, message: "`annotations` must be a map of names to values." });
      } else if (choice) checkChoice(node.annotations, at, list);
      else checkField(node, node.annotations, at, optionVocabulary);
    }

    if (isNode(node.properties)) {
      for (const [key, property] of Object.entries(node.properties))
        visit(property, [...path, "properties", key], false, reachable, undefined);
    }
    if (isNode(node.items)) visit(node.items, [...path, "items"], false, reachable, undefined);
    if (isNode(node.additionalProperties))
      visit(
        node.additionalProperties,
        [...path, "additionalProperties"],
        false,
        reachable,
        undefined,
      );
    if (Array.isArray(node.oneOf)) {
      // The branches of a list of choices carry what a choice carries, and any other branch a field's annotations.
      if (choiceList) {
        const choices = node.oneOf.map((branch) => ({
          value: resolve(branch, schemas)?.const,
          entry: isNode(branch) ? branch.annotations : undefined,
        }));
        choices.forEach((current, index) => {
          const earlier = choices.findIndex(
            (other) => JSON.stringify(other.value) === JSON.stringify(current.value),
          );
          if (earlier < index) {
            errors.push({
              path: [...path, "oneOf", index],
              message: `${show(current.value)} is a choice already, at \`oneOf[${earlier}]\`.`,
            });
          }
        });
        checkTitles(choices, [...path, "oneOf"]);
        if (requiredOptionFields.length > 0) {
          node.oneOf.forEach((branch, index) => {
            if (!isNode(branch)) return;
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
      // `at` stops at a `oneOf`, so nothing inside one is a node a handle reaches.
      node.oneOf.forEach((branch, index) =>
        visit(
          branch,
          [...path, "oneOf", index],
          choiceList,
          false,
          choiceList ? optionVocabulary : undefined,
        ),
      );
    }
  };

  visit(root, [], false, true, undefined);
  return { errors, warnings };
}
