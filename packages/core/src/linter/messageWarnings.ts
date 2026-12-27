import type { Schema } from "@featurevisor/types";

import { getMessagePlaceholders } from "./messagePlaceholders";
import { SCHEMA_ISSUE_PARAMS } from "./schema";
import {
  forEachSchemaChild,
  hasOwn,
  isChoiceList,
  isSchemaNode,
  resolveSchemaNode,
  type SchemaNode,
} from "../schemaNodes";

type Node = SchemaNode;
type Path = (string | number)[];

export interface MessageWarning {
  path: Path;
  code: "message_never_shown" | "message_worded_twice" | "message_without_title";
  message: string;
}

/** What lint says of a message with `{title}` where no title can fill it. */
export const UNTITLED_MESSAGE =
  "`{title}` is the field's `title` annotation, and this field has none, so the message leaves it empty. Give the field a title, or word the message without it.";

/** Whether a node has a `title` annotation, its own or, through a reference, the schema's. */
export function hasTitle(
  node: unknown,
  schemas: Record<string, Schema>,
  seen: string[] = [],
): boolean {
  if (!isSchemaNode(node)) return false;
  const annotations = isSchemaNode(node.annotations) ? node.annotations : undefined;
  if (annotations && typeof annotations.title === "string" && annotations.title.trim() !== "")
    return true;
  const key = node.schema;
  if (typeof key !== "string" || seen.includes(key)) return false;
  return hasTitle(schemas[key], schemas, [...seen, key]);
}

/** What issues at a node take from around it when it does not say itself. */
export interface Around {
  /** Whether a title does: that of the list an item is in, or of the node a `oneOf` branch is of. */
  titled: boolean;
  /** Whether the node is an open object's value, whose issues carry its key as `{key}`. */
  keyed: boolean;
}

export const NOTHING_AROUND: Around = { titled: false, keyed: false };

/** What issues at a node's child, under one of the node's keywords, take from around it. */
export function aroundChild(
  node: unknown,
  keyword: string | number,
  around: Around,
  schemas: Record<string, Schema>,
): Around {
  if (keyword !== "items" && keyword !== "oneOf")
    return { titled: false, keyed: keyword === "additionalProperties" };
  const titled = around.titled || hasTitle(node, schemas);
  return { titled, keyed: around.keyed && keyword === "oneOf" };
}

/** Codes that need a value of one type, so a message for them on a field of another never shows. */
const CODE_TYPES: Record<string, string[]> = {
  minLength: ["string"],
  maxLength: ["string"],
  pattern: ["string"],
  format: ["string"],
  minimum: ["integer", "number"],
  maximum: ["integer", "number"],
  exclusiveMinimum: ["integer", "number"],
  exclusiveMaximum: ["integer", "number"],
  multipleOf: ["integer"],
  minItems: ["array"],
  maxItems: ["array"],
  uniqueItems: ["array"],
  additionalProperties: ["object"],
};

function kindOfValue(value: unknown): string {
  return value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
}

/**
 * The kinds of value a `oneOf` branch takes, or undefined when the branch alone
 * cannot say, as `@featurevisor/schemas` works them out: by its `type`, its
 * `const` or its `enum`, and never through a `oneOf` of its own.
 */
function kindsOf(node: Node | undefined): string[] | undefined {
  if (!node || Array.isArray(node.oneOf)) return undefined;
  if (typeof node.type === "string") return [node.type === "integer" ? "number" : node.type];
  if ("const" in node) return [kindOfValue(node.const)];
  if (Array.isArray(node.enum)) return Array.from(new Set(node.enum.map(kindOfValue)));
  return undefined;
}

/** Whether each branch of a `oneOf` takes a type no other branch does, so the value's type selects one. */
function typeSelectsBranch(node: Node, schemas: Record<string, Schema>): boolean {
  const kinds = (node.oneOf as unknown[]).map((branch) =>
    kindsOf(resolveSchemaNode(branch, schemas)),
  );
  if (kinds.some((set) => !set)) return false;
  const all = kinds.flat() as string[];
  return new Set(all).size === all.length;
}

/** The types a node's issues can come from: its own, or a type selected branch's. */
function nodeTypes(node: Node | undefined, schemas: Record<string, Schema>): string[] | undefined {
  if (!node) return undefined;
  if (typeof node.type === "string") return [node.type];
  if (Array.isArray(node.oneOf)) {
    if (!typeSelectsBranch(node, schemas)) return [];
    const types: string[] = [];
    for (const branch of node.oneOf) {
      const resolved = resolveSchemaNode(branch, schemas);
      if (resolved && typeof resolved.type === "string") types.push(resolved.type);
    }
    return types;
  }
  return undefined;
}

/** The node a field of `node` is as written, its own annotations included, through `oneOf` branches. */
function writtenField(
  node: Node | undefined,
  key: string,
  schemas: Record<string, Schema>,
): unknown {
  if (!node) return undefined;
  const branches = Array.isArray(node.oneOf)
    ? node.oneOf.map((branch) => resolveSchemaNode(branch, schemas))
    : [node];
  for (const branch of branches) {
    if (!branch) continue;
    if (key === "[]" && branch.type === "array") return branch.items;
    if (key === "*" && isSchemaNode(branch.additionalProperties))
      return branch.additionalProperties;
    if (isSchemaNode(branch.properties) && hasOwn(branch.properties, key)) {
      return branch.properties[key];
    }
  }
  return undefined;
}

/** The node a field of `node` is, through references and type selected `oneOf` branches. */
function field(
  node: Node | undefined,
  key: string,
  schemas: Record<string, Schema>,
): Node | undefined {
  return resolveSchemaNode(writtenField(node, key, schemas), schemas);
}

function neverShown(
  code: string,
  node: Node | undefined,
  schemas: Record<string, Schema>,
): string | undefined {
  if (isChoiceList(node, schemas)) {
    if (code === "enum" || code === "required" || code === "refine" || code === "refineError")
      return undefined;
    return "a oneOf whose every branch is a const reports enum for itself, as an enum does, so word it with the enum code";
  }
  const types = nodeTypes(node, schemas);
  if (!types) return undefined;
  if (node && Array.isArray(node.oneOf) && types.length === 0) {
    if (code === "oneOf" || code === "required" || code === "refine" || code === "refineError")
      return undefined;
    return "a oneOf whose branches do not each take a different type reports one oneOf issue for itself, so its branches' issues never show. Word it with the oneOf code on this node";
  }
  const needs = CODE_TYPES[code];
  if (!needs || types.some((type) => needs.includes(type))) return undefined;
  return `"${code}" is raised only for a value of type ${needs.join(" or ")}, and this field is ${types.join(" or ")}`;
}

/**
 * Messages in one schema file that can never show: one for a code its field
 * cannot raise, such as `maxLength` on a number, one beside the rules of a
 * `oneOf` branch that the value's type cannot select, and one that an
 * enclosing object's `messages` already word for the same field and code,
 * since the outermost wins.
 */
export function getMessageWarnings(
  root: unknown,
  schemas: Record<string, Schema>,
): MessageWarning[] {
  const warnings: MessageWarning[] = [];
  type Enclosing = { messages: Node; fieldPath: string[] };

  /** `written` is the node as written, whose own title an issue at it carries, beside the schema it references. */
  const checkMap = (
    owner: Node | undefined,
    written: unknown,
    messages: Node,
    path: Path,
    around: Around,
  ) => {
    for (const [key, value] of Object.entries(messages)) {
      if (typeof value === "string") {
        const reason = neverShown(key, owner, schemas);
        if (reason) {
          warnings.push({
            path: [...path, key],
            code: "message_never_shown",
            message: `This message never shows: ${reason}.`,
          });
        } else if (
          owner &&
          SCHEMA_ISSUE_PARAMS[key]?.includes("title") &&
          getMessagePlaceholders(value).includes("title") &&
          !around.titled &&
          !hasTitle(written, schemas)
        ) {
          warnings.push({
            path: [...path, key],
            code: "message_without_title",
            message: UNTITLED_MESSAGE,
          });
        }
      } else if (isSchemaNode(value)) {
        checkMap(
          field(owner, key, schemas),
          writtenField(owner, key, schemas),
          value,
          [...path, key],
          aroundChild(written, key === "[]" ? "items" : "properties", around, schemas),
        );
      }
    }
  };

  const visit = (
    node: unknown,
    path: Path,
    fieldPath: string[],
    enclosing: Enclosing[],
    inUnselectableBranch: boolean,
    around: Around,
  ) => {
    if (!isSchemaNode(node)) return;
    const messages = isSchemaNode(node.messages) ? node.messages : undefined;

    if (messages) {
      checkMap(resolveSchemaNode(node, schemas), node, messages, [...path, "messages"], around);
      for (const [code, value] of Object.entries(messages)) {
        if (typeof value !== "string") continue;
        if (inUnselectableBranch) {
          warnings.push({
            path: [...path, "messages", code],
            code: "message_never_shown",
            message:
              "This message never shows: it sits in a branch of a oneOf whose branches do not each take a different type, which reports one oneOf issue for itself.",
          });
          continue;
        }
        // The outermost object that words a field wins, so wording it again here is dead.
        for (const outer of enclosing) {
          if (outer.fieldPath.length >= fieldPath.length) continue;
          let worded: unknown = outer.messages;
          for (const key of fieldPath.slice(outer.fieldPath.length)) {
            worded = isSchemaNode(worded) ? worded[key] : undefined;
          }
          if (isSchemaNode(worded) && typeof worded[code] === "string") {
            warnings.push({
              path: [...path, "messages", code],
              code: "message_worded_twice",
              message: `An enclosing object's messages already word "${code}" for this field, and the outermost wins, so this one never shows.`,
            });
            break;
          }
        }
      }
    }

    const inner = messages ? [...enclosing, { messages, fieldPath }] : enclosing;
    // A list of choices validates as one node, so its branches' messages never show either.
    const selects =
      Array.isArray(node.oneOf) && !isChoiceList(node, schemas) && typeSelectsBranch(node, schemas);
    forEachSchemaChild(node, (child, part) => {
      const [keyword, key] = part;
      const inside = aroundChild(node, keyword, around, schemas);
      if (keyword === "oneOf") {
        visit(
          child,
          [...path, ...part],
          fieldPath,
          inner,
          inUnselectableBranch || !selects,
          inside,
        );
        return;
      }
      const name = keyword === "properties" ? String(key) : keyword === "items" ? "[]" : "*";
      visit(child, [...path, ...part], [...fieldPath, name], inner, false, inside);
    });
  };

  visit(root, [], [], [], false, NOTHING_AROUND);
  return warnings;
}
