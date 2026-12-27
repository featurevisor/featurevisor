import type { Schema, VariableMutationOperation } from "@featurevisor/types";
import { getComparisonReads } from "@featurevisor/expressions";
import { applyVariableOperations } from "@featurevisor/sdk";
import { z } from "zod";

import { walkConditionLeaves } from "../datasource/conditions";
import {
  branchesOf,
  canBeBlank,
  forEachSchemaChild,
  hasOwn,
  inlineReferences,
  isSchemaNode,
  resolveSchemaNode,
  schemaEntryLists,
  schemaPathEnd,
  variantsOf,
  withEveryField,
  writtenSchemaNodes,
  type SchemaNode,
} from "../schemaNodes";
import { schemaOperations } from "../schemaReads";

type Path = (string | number)[];

/** `excluded`, `blank` and `trim` on one node and the ones it holds: where each goes, and on what. */
export function refineReadingKeywords(
  node: SchemaNode,
  ctx: z.RefinementCtx,
  root: boolean,
  schemasByKey: Record<string, Schema>,
): void {
  const add = (message: string, path: Path) =>
    ctx.addIssue({ code: z.ZodIssueCode.custom, message, path });
  const misplaced = (child: unknown, path: Path) => {
    if (isSchemaNode(child) && child.excluded !== undefined)
      add(
        "`excluded` goes on a field in `properties`, since only a field can be left out of its object.",
        [...path, "excluded"],
      );
  };
  if (root) misplaced(node, []);
  misplaced(node.items, ["items"]);
  misplaced(node.additionalProperties, ["additionalProperties"]);
  if (Array.isArray(node.oneOf))
    node.oneOf.forEach((branch, index) => misplaced(branch, ["oneOf", index]));

  for (const keyword of ["blank", "trim"])
    if (node[keyword] !== undefined && node.schema !== undefined)
      return add(
        `\`${keyword}\` goes on the schema this one references, which says how its value is read.`,
        [keyword],
      );
  if (node.trim !== undefined && node.type !== "string")
    add("`trim` goes with `type: string`.", ["trim"]);
  if (node.blank === "absent" && !canBeBlank(node, schemasByKey))
    add(
      "`blank: absent` goes on a field that holds one value, and whose `enum`, `const` or `oneOf` lists no `null` or empty text, which would never be read.",
      ["blank"],
    );
}

/** Whether an operation changes how a field's value is read, by its path or in a field it writes whole. */
export function changesReading(operation: VariableMutationOperation, target: unknown): boolean {
  const { path } = operation;
  const last = path[path.length - 1];
  if ((last === "blank" || last === "trim") && schemaPathEnd(path.slice(0, -1)) === "node")
    return true;
  if (!("value" in operation)) return false;
  const at = (from: unknown, parts: ReadonlyArray<unknown>) =>
    parts.reduce<unknown>(
      (current, part) =>
        (isSchemaNode(current) || Array.isArray(current)) && hasOwn(current, part as string)
          ? (current as SchemaNode)[part as string]
          : undefined,
      from,
    );
  const differs = (written: unknown, replaced: unknown): boolean => {
    if (!isSchemaNode(written) || !isSchemaNode(replaced)) return false;
    if (written.blank !== replaced.blank || written.trim !== replaced.trim) return true;
    let found = false;
    forEachSchemaChild(written, (child, parts) => {
      found = found || differs(child, at(replaced, parts));
    });
    return found;
  };
  return writtenSchemaNodes(schemaPathEnd(path), operation.value).some(({ node, path: parts }) =>
    differs(node, at(target, [...path, ...parts])),
  );
}

/** For a field that is there (1), for one that is absent (-1), or for either (0). */
type Sign = -1 | 0 | 1;

/** A field some conditions read, and what of it makes them match. */
interface Read {
  field: string;
  matches: Sign;
}

/** What a match changes about which fields are there, as rules read them. */
interface Change {
  field: string;
  /** Whether it is there for a match (1), or absent (-1). */
  gives: Sign;
  /** Whether a match asks for it, as an object that is then there with nothing in it, or makes it apply. */
  asks: boolean;
}

/** A change to which fields are there, and the fields that decide whether it is made. */
interface Decision extends Change {
  reads: Read[];
  /** Where its mutation is, or undefined for what the schema says whatever matches. */
  path?: Path;
}

const MATCHES_WHAT_IS_THERE = ["exists", "equals", "in"];
const MATCHES_WHAT_IS_ABSENT = ["notExists", "notEquals", "notIn"];

function joined(at: string, path: string): string {
  if (!path || !at) return at || path;
  return path.startsWith("[") ? at + path : `${at}.${path}`;
}

function inputsIn(conditions: unknown): Read[] {
  const inputs: Read[] = [];
  walkConditionLeaves(conditions as never, (leaf, path) => {
    if (!isSchemaNode(leaf)) return;
    const reads = getComparisonReads(leaf);
    const operator = String(leaf.operator);
    // Compared with another field, two that are absent are equal, so either way of one can match.
    let matches = 0;
    if (reads.length === 1 && MATCHES_WHAT_IS_THERE.includes(operator)) matches = 1;
    if (reads.length === 1 && MATCHES_WHAT_IS_ABSENT.includes(operator)) matches = -1;
    for (const part of path) if (part === "not") matches = -matches;
    for (const read of reads)
      if (read.kind === "input") inputs.push({ field: read.key, matches: matches as Sign });
  });
  return inputs;
}

function fieldsIn(node: SchemaNode): SchemaNode {
  return isSchemaNode(node.properties) ? node.properties : {};
}

/** The node that reads a value other than null, through references and past the branch for null. */
function readerOf(from: unknown, schemasByKey: Record<string, unknown>): SchemaNode {
  const node = resolveSchemaNode(from, schemasByKey);
  if (!node || !Array.isArray(node.oneOf) || variantsOf(node, schemasByKey)) return node ?? {};
  const branches = node.oneOf.filter((branch) => !(isSchemaNode(branch) && branch.const === null));
  // Nobody can tell which of several shapes reads a value, so it is read as given.
  return branches.length === 1 ? readerOf(branches[0], schemasByKey) : {};
}

/** How a node reads one of its variants, or a value that is none: as an object, and without the other variants' fields. */
function variantOf(
  node: SchemaNode,
  value: SchemaNode,
  schemasByKey: Record<string, unknown>,
): { object: SchemaNode; strays: string[] } {
  const variants = variantsOf(node, schemasByKey);
  if (!variants) return { object: node, strays: [] };
  const { key, branches } = variants;
  const index = branches.findIndex((branch) => branch.value === value[key]);
  const object = index < 0 ? node : (branchesOf(node, schemasByKey)[index] as SchemaNode);
  const own = fieldsIn(object);
  const strays = branches
    .flatMap((branch) => Object.keys(fieldsIn(branch.node)))
    .filter((name) => name !== key && !hasOwn(own, name));
  return { object, strays };
}

/** What asks an object for one of its fields: `true` for its `required`, and each field that brings it. */
function askersOf(object: SchemaNode, name: string): (string | true)[] {
  const lists = (list: unknown) => Array.isArray(list) && list.includes(name);
  const { required, dependentRequired } = object;
  return [
    ...(lists(required) ? [true as const] : []),
    ...(isSchemaNode(dependentRequired)
      ? Object.keys(dependentRequired).filter((trigger) => lists(dependentRequired[trigger]))
      : []),
  ];
}

/**
 * Calls `found` with each field that is there, or asked for, as one node reads
 * a value and not as another does, and with the field that brings it when one
 * does. A mutation is weighed by the node it is on and that node as it leaves
 * it, so every way of writing the same change counts the same.
 */
function compareReading(
  before: unknown,
  after: unknown,
  schemasByKey: Record<string, unknown>,
  found: (change: Change, trigger?: string) => void,
  at = "",
  seen: string[] = [],
): void {
  const nodes = [before, after].map((node) => readerOf(node, schemasByKey));
  if (nodes[0] === nodes[1]) return;
  // Two schemas that each hold themselves are compared once.
  let inside = seen;
  if (isSchemaNode(before) && isSchemaNode(after) && before.schema && after.schema) {
    const pair = `${before.schema} ${after.schema}`;
    if (seen.includes(pair)) return;
    inside = [...seen, pair];
  }
  const holdsObject = (node: unknown) =>
    withEveryField(readerOf(node, schemasByKey), schemasByKey)?.type === "object";

  // A value of each variant either node has, and one of none.
  const values: SchemaNode[] = [{}];
  for (const node of nodes) {
    const variants = variantsOf(node, schemasByKey);
    variants?.branches.forEach(({ value }) => values.push({ [variants.key]: value }));
  }
  for (const value of values) {
    const sides = nodes.map((node) => variantOf(node, value, schemasByKey));
    const names = sides.flatMap(({ object, strays }) => [
      ...Object.keys(fieldsIn(object)),
      ...strays,
    ]);
    for (const name of new Set(names)) {
      const field = joined(at, name);
      const fields = sides.map(({ object }) =>
        hasOwn(fieldsIn(object), name) ? fieldsIn(object)[name] : undefined,
      );
      const [was, is] = sides.map(
        ({ strays }, side) => !strays.includes(name) && !isExcluded(fields[side]),
      );
      if (was !== is) found({ field, gives: is ? 1 : -1, asks: false });
      if (fields.some(holdsObject)) {
        const [asked, asks] = sides.map(({ object }) => askersOf(object, name));
        for (const by of new Set([...asked, ...asks]))
          if (asked.includes(by) !== asks.includes(by))
            found(
              { field, gives: asks.includes(by) ? 1 : -1, asks: true },
              by === true ? undefined : joined(at, by),
            );
      }
      // Conditions name no field that only a mutation brings.
      if (fields[0] !== undefined && fields[1] !== undefined)
        compareReading(fields[0], fields[1], schemasByKey, found, field, inside);
    }
  }
  for (const [keyword, name] of [
    ["items", "[]"],
    ["additionalProperties", "*"],
  ])
    if (isSchemaNode(nodes[0][keyword]) && isSchemaNode(nodes[1][keyword]))
      compareReading(
        nodes[0][keyword],
        nodes[1][keyword],
        schemasByKey,
        found,
        joined(at, name),
        inside,
      );
}

/** A node as a mutation leaves it, or as it was where an operation cannot apply, which lint reports. */
function mutatedBy(
  mutation: SchemaNode,
  node: unknown,
  schemasByKey: Record<string, unknown>,
): unknown {
  try {
    return schemaOperations(mutation, []).reduce(
      (current, { operation }) =>
        applyVariableOperations(inlineReferences(current, operation.path, schemasByKey) as never, [
          operation,
        ]),
      node,
    );
  } catch {
    return node;
  }
}

/** Every decision of which fields are there, and every field excluded as written, in one environment. */
function collect(
  root: unknown,
  schemasByKey: Record<string, unknown>,
  environment: string | undefined,
): { decisions: Decision[]; excluded: { field: string; path: Path }[]; kept: Set<string> } {
  const decisions: Decision[] = [];
  const excluded: { field: string; path: Path }[] = [];
  // Objects that are there whichever of their fields are: those always asked for, and those
  // that say which variant they are.
  const kept = new Set<string>();

  const visitMutations = (
    list: unknown[],
    node: unknown,
    at: string,
    path: Path,
    own: Path,
    outer: Read[],
  ): void =>
    list.forEach((mutation, index) => {
      if (!isSchemaNode(mutation)) return;
      const place = [...path, index];
      const reads = [
        ...outer,
        ...inputsIn(mutation.conditions).map((read) => ({
          ...read,
          field: joined(at, read.field),
        })),
      ];
      const after = mutatedBy(mutation, node, schemasByKey);
      // Several variants can tell of the same change.
      const told = new Set<string>();
      const add = (change: Change, trigger?: string) => {
        const key = JSON.stringify([change, trigger]);
        if (told.has(key)) return;
        told.add(key);
        decisions.push({
          ...change,
          reads: trigger === undefined ? reads : [...reads, { field: trigger, matches: 1 }],
          path: own.length > 0 ? own : place,
        });
      };
      compareReading(node, after, schemasByKey, add, at);
      if (Array.isArray(mutation.mutations))
        visitMutations(mutation.mutations, after, at, [...place, "mutations"], own, reads);
    });

  /** `own` is where a reference in this file leads to the node, whose own path is another file's. */
  const visit = (node: unknown, at: string, path: Path, own: Path, seen: string[]): void => {
    if (!isSchemaNode(node)) return;
    if (isExcluded(node)) excluded.push({ field: at, path: own.length > 0 ? own : path });
    if (variantsOf(node, schemasByKey)) kept.add(at);
    if (Array.isArray(node.required))
      for (const name of node.required) kept.add(joined(at, String(name)));
    if (isSchemaNode(node.dependentRequired))
      for (const [trigger, names] of Object.entries(node.dependentRequired))
        if (Array.isArray(names))
          for (const name of names)
            decisions.push({
              field: joined(at, String(name)),
              gives: 1,
              asks: true,
              reads: [{ field: joined(at, trigger), matches: 1 }],
            });
    for (const { list, path: parts, environment: listed } of schemaEntryLists(node.mutations))
      if (listed === undefined || listed === environment)
        visitMutations(list, node, at, [...path, "mutations", ...parts], own, []);
    if (typeof node.schema === "string" && !seen.includes(node.schema))
      visit(schemasByKey[node.schema], at, [], own.length > 0 ? own : [...path, "schema"], [
        ...seen,
        node.schema,
      ]);
    forEachSchemaChild(node, (child, parts) => {
      const [keyword, key] = parts;
      const name =
        keyword === "properties"
          ? String(key)
          : keyword === "items"
            ? "[]"
            : keyword === "oneOf"
              ? ""
              : "*";
      visit(child, joined(at, name), [...path, ...parts], own, seen);
    });
  };
  visit(root, "", [], [], []);
  for (const { field, gives, asks } of decisions) if (asks && gives === -1) kept.delete(field);
  return { decisions, excluded, kept };
}

function isExcluded(node: unknown): boolean {
  return isSchemaNode(node) && node.excluded === true;
}

export interface ReadingFinding {
  path: Path;
  message: string;
  code: string;
  warning?: boolean;
}

/**
 * Whether it always settles which of a schema's fields are there. Rules read a
 * field that does not apply as absent, and an object left empty too, unless it
 * is asked for. So a mutation that takes a field away because it is there, by
 * way of any others, or gives it because it is absent, undoes what it matched,
 * which fails lint. One that only confirms it settles. A field excluded as
 * written that nothing includes never applies, which is a warning.
 */
export function getSchemaExclusionFindings(
  root: unknown,
  schemasByKey: Record<string, unknown>,
  environments: ReadonlyArray<string> | undefined,
): ReadingFinding[] {
  const findings = new Map<string, ReadingFinding>();
  const decided = new Set<string>();
  const never = new Map<string, Path>();
  const keyed = isSchemaNode(root) && isSchemaNode(root.mutations) ? environments : undefined;
  for (const environment of keyed && keyed.length > 0 ? keyed : [undefined]) {
    const { decisions, excluded, kept } = collect(root, schemasByKey, environment);
    for (const { field, asks } of decisions) if (!asks) decided.add(field);
    for (const { field, path } of excluded) never.set(field, path);

    /** The fields on the way from a decision back to itself, or undefined when nothing it undoes comes back. */
    const loopOf = (start: Decision): string[] | undefined => {
      const queue = start.reads
        .filter(({ matches }) => matches * start.gives !== 1)
        .map(({ field }) => [field]);
      const seen = new Set<string>();
      for (const way of queue) {
        const read = way[way.length - 1];
        if (changes(start, read, kept)) return way;
        if (seen.has(read)) continue;
        seen.add(read);
        for (const decision of decisions)
          if (changes(decision, read, kept))
            queue.push(...decision.reads.map(({ field }) => [...way, field]));
      }
      return undefined;
    };
    for (const decision of decisions) {
      if (!decision.path || findings.has(JSON.stringify(decision.path))) continue;
      const way = loopOf(decision);
      if (!way) continue;
      const { field, asks, path } = decision;
      const through = way
        .filter((read) => !covers(field, read))
        .map((read) => `\`${read}\``)
        .join(" and ");
      findings.set(JSON.stringify(path), {
        path,
        message: `Whether \`${field}\` ${
          asks ? "is asked for depends on whether it is there" : "applies depends on its own value"
        }${
          through ? `, through ${through}` : ""
        }. Rules read a field that does not apply as absent, and an object left empty too unless it is asked for, so it could never settle. Decide it by a field that does not depend on it.`,
        code: "schema_exclusion_loop",
      });
    }
  }
  for (const [field, path] of never) {
    if (decided.has(field)) continue;
    findings.set(`never ${field}`, {
      path: [...path, "excluded"],
      message: `\`${field}\` is excluded and no mutation includes it, so it never applies. Remove it, or include it with a mutation that sets its \`excluded\` to false.`,
      code: "schema_field_never_applies",
      warning: true,
    });
  }
  return [...findings.values()];
}

/** Whether a decision changes what a condition finds at a path. */
function changes({ field, asks }: Decision, read: string, kept: Set<string>): boolean {
  if (field === read || (!asks && covers(field, read))) return true;
  // An object is there by what it holds, so one left empty can leave what holds it empty too. A
  // list, and a key nobody lists, is there either way.
  if (!covers(read, field) || /[[*]/.test(field.slice(read.length))) return false;
  const names = field.split(".");
  for (let count = names.length - 1; count >= read.split(".").length; count--)
    if (kept.has(names.slice(0, count).join("."))) return false;
  return true;
}

/** Whether a field's path is another's, or one inside it. */
function covers(field: string, path: string): boolean {
  return path === field || path.startsWith(`${field}.`) || path.startsWith(`${field}[`);
}
