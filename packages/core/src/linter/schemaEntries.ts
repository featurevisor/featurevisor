import type { Schema } from "@featurevisor/types";
import { getComparisonReads } from "@featurevisor/expressions";
import type { z } from "zod";

import {
  compiledMutations,
  forEachSchemaChild,
  forEachSchemaMutation,
  hasOwn,
  isSchemaNode,
  resolveSchemaNode,
  withEveryField,
  type SchemaNode,
} from "../schemaNodes";
import { getInputLeafIssues } from "./conditionSchema";
import { getReadComparisonIssues } from "./readTypes";
import type { ReadOther } from "./requiredVariablesSchema";

// What the entries of a node's `mutations` and `issues` have in common: a key,
// and conditions that read the node's fields.

type Node = SchemaNode;
type Path = (string | number)[];

export interface MutationFinding {
  path: Path;
  message: string;
  /** A stable code for machine readable output, such as `regex_backtracking`. */
  code?: string;
  /** Lint reports it as a warning, which does not fail it. */
  warning?: boolean;
}

/** What checking an entry's conditions needs, and where it reports to. */
export interface EntryContext {
  schemasByKey: Record<string, Schema>;
  /** Conditions as features take them, with `input` leaves too. */
  conditionsZodSchema: z.ZodTypeAny;
  /** What a comparison's `valueFrom` reads, when it is not another field. */
  readOther?: ReadOther;
  /** Whether any mutation of the file writes what the field at a path takes. */
  isWritten: (field: Path) => boolean;
  findings: MutationFinding[];
}

/** What of a field decides which values it takes. */
const TAKING = [
  "enum",
  "const",
  "minimum",
  "maximum",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "pattern",
  "format",
  "items",
  "schema",
];

/** A path to a schema without its `oneOf` steps, since a variant's fields are its node's. */
function withoutBranches(path: ReadonlyArray<unknown>): string[] {
  const parts: string[] = [];
  for (let index = 0; index < path.length; index++) {
    if (path[index] === "oneOf") index++;
    else parts.push(String(path[index]));
  }
  return parts;
}

/**
 * Whether a mutation anywhere in a schema file writes what the field at a path
 * takes: the field, something it is in, or one of the keywords that decide its
 * values. The paths mutations write are collected on the first question.
 */
export function createIsWritten(
  root: SchemaNode,
  schemasByKey: Record<string, Schema>,
): (field: Path) => boolean {
  let written: string[][] | undefined;
  const collect = (node: unknown, at: Path, above: ReadonlySet<Node>) => {
    const resolved = resolveSchemaNode(node, schemasByKey);
    if (!resolved || above.has(resolved)) return;
    forEachSchemaMutation(resolved.mutations, (mutation) => {
      const [{ operations }] = compiledMutations([mutation]) as { operations?: { path: Path }[] }[];
      for (const { path } of operations || []) written!.push(withoutBranches([...at, ...path]));
    });
    const inside = new Set(above).add(resolved);
    forEachSchemaChild(resolved, (child, part) => collect(child, [...at, ...part], inside));
  };
  return (field) => {
    if (!written) {
      written = [];
      collect(root, [], new Set());
    }
    const target = withoutBranches(field);
    return written.some((path) => {
      for (let index = 0; index < Math.min(path.length, target.length); index++)
        if (path[index] !== target[index]) return false;
      return path.length <= target.length || TAKING.includes(path[target.length]);
    });
  };
}

/** A field's schema with nothing but the types of its values left. */
function onlyTypes(node: unknown, schemasByKey: Record<string, Schema>): Node {
  const resolved = resolveSchemaNode(node, schemasByKey) ?? {};
  const rules: Node = { ...resolved };
  for (const keyword of TAKING)
    if (keyword !== "items" && keyword !== "format") delete rules[keyword];
  if (resolved.const === null) rules.const = null;
  else if (resolved.const !== undefined) rules.type = resolved.type ?? typeof resolved.const;
  if (resolved.items !== undefined) rules.items = onlyTypes(resolved.items, schemasByKey);
  if (Array.isArray(resolved.oneOf)) {
    // Branches that are now alike are one, or a value of their type would match several.
    const branches = resolved.oneOf.map((branch) => onlyTypes(branch, schemasByKey));
    rules.oneOf = [...new Map(branches.map((each) => [JSON.stringify(each), each])).values()];
  }
  return rules;
}

/** Whether conditions read the value validated, on either side of a comparison, through any group. */
export function readsInput(conditions: unknown): boolean {
  if (Array.isArray(conditions)) return conditions.some(readsInput);
  if (!isSchemaNode(conditions)) return false;
  if (getComparisonReads(conditions).some((read) => read.kind === "input")) return true;
  return ["and", "or", "not"].some((group) => readsInput(conditions[group]));
}

/** The field a dot path names in a node, through references, or undefined when there is none. */
export function fieldAt(
  node: Node,
  fieldPath: string,
  schemasByKey: Record<string, Schema>,
): Node | undefined {
  let current: Node | undefined = withEveryField(node, schemasByKey);
  let field: Node | undefined;
  for (const part of fieldPath.split(".")) {
    const properties = current && isSchemaNode(current.properties) ? current.properties : undefined;
    if (!properties || !hasOwn(properties, part) || !isSchemaNode(properties[part]))
      return undefined;
    field = properties[part] as Node;
    current = withEveryField(field, schemasByKey);
  }
  return field;
}

export function namesField(
  node: Node,
  fieldPath: string,
  schemasByKey: Record<string, Schema>,
): boolean {
  return !!fieldAt(node, fieldPath, schemasByKey);
}

export function fieldNames(node: Node, schemasByKey: Record<string, Schema>): string {
  const own = withEveryField(node, schemasByKey);
  return (
    (own && isSchemaNode(own.properties) ? Object.keys(own.properties) : []).join(", ") || "none"
  );
}

/** Calls `visit` with each entry of a list of issues or mutations that is a map, and its path. */
export function forEachEntry(list: unknown, at: Path, visit: (entry: Node, here: Path) => void) {
  if (!Array.isArray(list)) return;
  list.forEach((entry, index) => {
    if (isSchemaNode(entry)) visit(entry, [...at, index]);
  });
}

/** Reports a key an issue or a mutation shares with an earlier one in its node, then records it. */
export function checkKey(
  keys: Set<string>,
  entry: Node,
  here: Path,
  noun: "Issue" | "Mutation",
  findings: MutationFinding[],
) {
  if (keys.has(entry.key as string)) {
    findings.push({
      path: [...here, "key"],
      message: `${noun} key "${entry.key}" is used twice in this node.`,
    });
  }
  keys.add(entry.key as string);
}

/** Checks the `input` leaves of a mutation's or an issue's conditions against the fields of its node. */
function checkInputs(
  conditions: unknown,
  node: Node,
  nodePath: Path,
  path: Path,
  context: EntryContext,
) {
  const { schemasByKey, readOther, isWritten, findings } = context;
  const visit = (value: unknown, at: Path) => {
    if (Array.isArray(value)) return value.forEach((child, i) => visit(child, [...at, i]));
    if (!isSchemaNode(value)) return;
    for (const group of ["and", "or", "not"])
      if (Array.isArray(value[group])) visit(value[group], [...at, group]);
    for (const [field, read] of [
      [["input"], value.input],
      [["valueFrom", "input"], isSchemaNode(value.valueFrom) ? value.valueFrom.input : undefined],
    ] as const) {
      if (typeof read === "string" && !namesField(node, read, schemasByKey)) {
        findings.push({
          path: [...at, ...field],
          message: `\`input('${read}')\` names no field of this node, whose fields are ${fieldNames(node, schemasByKey)}. Paths are relative to the node a mutation or an issue sits on.`,
        });
      }
    }
    if (typeof value.operator !== "string") return;
    const from = isSchemaNode(value.valueFrom) ? value.valueFrom.input : undefined;
    // An attribute or a variable compared with a field: both reads suit each other.
    if (typeof value.input !== "string") {
      const field = typeof from === "string" ? fieldAt(node, from, schemasByKey) : undefined;
      // The left side, in the shape `valueFrom` names a read.
      const shape = Object.fromEntries(
        ["attribute", "feature", "variable", "path"]
          .filter((key) => value[key] !== undefined)
          .map((key) => [key, value[key]]),
      );
      const left = field ? readOther?.(shape) : undefined;
      if (!left || !("read" in left)) return;
      for (const issue of getReadComparisonIssues(
        value.operator,
        left.read,
        { label: `field "${from}"`, schema: field as Schema },
        schemasByKey,
      ))
        findings.push({ path: [...at, ...issue.path], message: issue.message });
      return;
    }
    // The operator and value must suit the field compared, as an attribute's must.
    const own = fieldAt(node, value.input, schemasByKey);
    const other = typeof from === "string" ? fieldAt(node, from, schemasByKey) : undefined;
    if (!own || (typeof from === "string" && !other)) return;
    // Which mutations match cannot be told here, so a value one of them brings is as good as
    // one the file lists: a field that mutations write is compared by its type alone.
    const field = value.input.split(".").flatMap((name) => ["properties", name]);
    const compared = isWritten([...nodePath, ...field]) ? onlyTypes(own, schemasByKey) : own;
    // A field compared with an attribute or a variable: the operator suits the field, and
    // both reads suit each other.
    if (value.valueFrom !== undefined && typeof from !== "string") {
      const read = readOther?.(value.valueFrom);
      if (!read || !("read" in read)) return;
      // A version with a numeric operator is left to the reads, which may both be versions.
      const version =
        ["greaterThan", "greaterThanOrEquals", "lessThan", "lessThanOrEquals"].includes(
          value.operator,
        ) && (own as { format?: unknown }).format === "semver";
      const issues = version
        ? []
        : getInputLeafIssues(value as never, compared as never, undefined, schemasByKey);
      if (!issues.length)
        issues.push(
          ...getReadComparisonIssues(
            value.operator,
            { label: `field "${value.input}"`, schema: own as Schema },
            read.read,
            schemasByKey,
          ),
        );
      for (const issue of issues)
        findings.push({ path: [...at, ...issue.path], message: issue.message });
      return;
    }
    for (const issue of getInputLeafIssues(
      value as never,
      compared as never,
      other as never,
      schemasByKey,
    ))
      findings.push({ path: [...at, ...issue.path], message: issue.message });
  };
  visit(conditions, path);
}

/** Checks conditions as conditions, and their `input` leaves against the node's fields. */
export function checkConditions(
  conditions: unknown,
  node: Node,
  nodePath: Path,
  at: Path,
  context: EntryContext,
): boolean {
  const { conditionsZodSchema, findings } = context;
  const parsed = conditionsZodSchema.safeParse(conditions);
  let valid = true;
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const { code, warning } =
        (issue as { params?: { code?: string; warning?: boolean } }).params || {};
      if (!warning) valid = false;
      findings.push({
        path: [...at, ...(issue.path as Path)],
        message: issue.message,
        ...(code ? { code } : {}),
        ...(warning ? { warning } : {}),
      });
    }
  }
  if (valid) checkInputs(conditions, node, nodePath, at, context);
  return valid;
}
