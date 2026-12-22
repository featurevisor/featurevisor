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
import {
  checkNamed,
  createScopes,
  FIELD_BUILT_INS,
  FIELD_FLAGS,
  OPTION_BUILT_INS,
  readVocabulary,
  requiredOf,
  type AnnotationCheck,
  type AnnotationFinding,
  type Scope,
  type WrittenReference,
} from "./schemaVocabulary";

export type { AnnotationFinding, WrittenReference };

type Node = SchemaNode;
type Path = (string | number)[];

export interface AnnotationFindings {
  errors: AnnotationFinding[];
  /** Choices of one field where some have a `title` and others do not, `option_without_title`. */
  warnings: AnnotationFinding[];
}

/** How a value is shown in a message, and how a choice's value is written as a key of `options`: itself for text, its JSON text otherwise. */
/** A choice as `options` names it: text as it is, and any other value as JSON. */
export function showChoice(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** What the checks of one file's annotations share. */
interface FileCheck extends AnnotationCheck {
  warnings: AnnotationFinding[];
}

function checkTitle(value: unknown, path: Path, { errors }: AnnotationCheck) {
  if (typeof value !== "string" || value.trim() === "") {
    errors.push({ path, message: "`title` must be text." });
  }
}

/** A choice's own annotations: its `title` and what the `optionSchema` of its list declares. */
function checkChoice(
  entry: Node,
  path: Path,
  optionVocabulary: Node | undefined,
  check: AnnotationCheck,
) {
  for (const [name, value] of Object.entries(entry)) {
    if (name === "title") checkTitle(value, [...path, name], check);
    else if (name === "value") {
      check.errors.push({
        path: [...path, name],
        message: "`value` is the choice's own value, so a choice cannot set it.",
      });
    } else checkNamed(optionVocabulary, "optionSchema", name, value, [...path, name], check);
  }
}

/** Warns when some choices have a `title` and others do not. */
function checkTitles(
  choices: { value: unknown; entry: unknown }[],
  path: Path,
  { warnings }: FileCheck,
) {
  const untitled = choices.filter(
    (choice) => !(isSchemaNode(choice.entry) && typeof choice.entry.title === "string"),
  );
  if (untitled.length === 0 || untitled.length === choices.length) return;
  warnings.push({
    path,
    message: `Some choices have a \`title\` and ${untitled.map((choice) => showChoice(choice.value)).join(", ")} ${untitled.length === 1 ? "has" : "have"} none, so a list would show titles beside raw values. Give every choice a title, or none.`,
  });
}

function checkOrder(
  node: Node,
  value: unknown,
  at: Path,
  shared: Node,
  { schemas, errors }: AnnotationCheck,
) {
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
}

function checkOptions(
  node: Node,
  value: unknown,
  at: Path,
  optionVocabulary: Node | undefined,
  check: FileCheck,
) {
  const { errors } = check;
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
      if (isSchemaNode(entry)) checkChoice(entry, [...at, key], optionVocabulary, check);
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
    checkChoice(entry, [...at, key], optionVocabulary, check);
  }
  checkTitles(
    values.map((choice) => ({
      value: choice,
      entry: hasOwn(value, showChoice(choice)) ? value[showChoice(choice)] : undefined,
    })),
    at,
    check,
  );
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
  const check: FileCheck = { schemas, errors, warnings };
  const scopeAt = createScopes(
    readVocabulary(root, [], "annotationsSchema", FIELD_BUILT_INS, check),
    written,
    schemas,
  );

  /** Whether a vocabulary has rules of its own for a name. */
  const declares = (vocab: Node | undefined, name: string) =>
    isSchemaNode(vocab?.properties) && hasOwn(vocab.properties, name);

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
      if (name === "title") checkTitle(value, at, check);
      else if (name === "default") checkDefault(node, value, at);
      else if (name === "examples") checkExamples(node, value, at);
      else if (FIELD_FLAGS.includes(name)) {
        if (typeof value !== "boolean") {
          errors.push({ path: at, message: `\`${name}\` must be true or false.` });
        } else if (declares(scope.vocabulary, name)) {
          checkNamed(scope.vocabulary, "annotationsSchema", name, value, at, check, scope.owner);
        }
      } else if (name === "order") checkOrder(node, value, at, shared, check);
      else if (name === "options") checkOptions(node, value, at, optionVocabulary, check);
      else checkNamed(scope.vocabulary, "annotationsSchema", name, value, at, check, scope.owner);
    }
  };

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
        optionVocabulary = readVocabulary(node, path, "optionSchema", OPTION_BUILT_INS, check);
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
      } else if (choice) checkChoice(node.annotations, at, list, check);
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
        checkTitles(choices, [...path, "oneOf"], check);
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
