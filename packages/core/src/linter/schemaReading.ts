import type { Schema } from "@featurevisor/types";
import { getComparisonReads } from "@featurevisor/expressions";
import { z } from "zod";

import { walkConditionLeaves } from "../datasource/conditions";
import type { SchemaMutationOperation } from "../builder/schemaMutation";
import {
  canBeBlank,
  forEachSchemaChild,
  hasOwn,
  isSchemaNode,
  resolveSchemaNode,
  schemaEntryLists,
  schemaPathEnd,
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
export function changesReading(operation: SchemaMutationOperation, target: unknown): boolean {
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

/** What decides whether a field applies: the fields a mutation's conditions read, and where it is written. */
interface Decision {
  field: string;
  reads: string[];
  path: Path;
}

function joined(at: string, path: string): string {
  if (!path || !at) return at || path;
  return path.startsWith("[") ? at + path : `${at}.${path}`;
}

function inputsIn(conditions: unknown): string[] {
  const inputs: string[] = [];
  walkConditionLeaves(conditions as never, (leaf) => {
    if (isSchemaNode(leaf))
      for (const read of getComparisonReads(leaf)) if (read.kind === "input") inputs.push(read.key);
  });
  return inputs;
}

/** The field an operation's path leads to, relative to the mutation's node, and the rest of the path. */
function fieldOf(path: ReadonlyArray<unknown>): { field: string; rest: unknown[]; owner: Path } {
  let field = "";
  let index = 0;
  while (index < path.length) {
    if (path[index] === "properties" && typeof path[index + 1] === "string") {
      field = joined(field, path[index + 1] as string);
      index += 2;
    } else if (path[index] === "items") {
      field = joined(field, "[]");
      index += 1;
    } else break;
  }
  return { field, rest: path.slice(index), owner: path.slice(0, index) as Path };
}

/** Every decision of whether a field applies, and every field excluded as written, in one environment. */
function collect(
  root: unknown,
  schemasByKey: Record<string, unknown>,
  environment: string | undefined,
): { decisions: Decision[]; excluded: { field: string; path: Path }[] } {
  const decisions: Decision[] = [];
  const excluded: { field: string; path: Path }[] = [];

  const visitMutations = (list: unknown[], node: SchemaNode, at: string, path: Path, own: Path) => {
    const visit = (entries: unknown[], here: Path, outer: string[]) =>
      entries.forEach((mutation, index) => {
        if (!isSchemaNode(mutation)) return;
        const reads = [...outer, ...inputsIn(mutation.conditions).map((read) => joined(at, read))];
        const place = [...here, index];
        for (const { operation } of schemaOperations(mutation, place)) {
          const { field, rest } = fieldOf(operation.path);
          const written: { field: string; node: unknown }[] =
            rest[0] === "excluded"
              ? [{ field, node: undefined }]
              : "value" in operation
                ? writtenSchemaNodes(schemaPathEnd(operation.path), operation.value).map(
                    ({ node: value, path: parts }) => ({
                      field: parts.reduce<string>((to, part) => joined(to, String(part)), field),
                      node: value,
                    }),
                  )
                : [];
          for (const each of written) {
            if (!each.field) continue;
            const was = fieldNode(node, each.field, schemasByKey);
            // Writing a field whole decides this only when it changes it.
            if (each.node !== undefined && isExcluded(each.node) === isExcluded(was)) continue;
            decisions.push({
              field: joined(at, each.field),
              reads,
              path: own.length > 0 ? own : place,
            });
          }
        }
        if (Array.isArray(mutation.mutations))
          visit(mutation.mutations, [...place, "mutations"], reads);
      });
    visit(list, path, []);
  };

  /** `own` is where a reference in this file leads to the node, whose own path is another file's. */
  const visit = (node: unknown, at: string, path: Path, own: Path, seen: string[]): void => {
    if (!isSchemaNode(node)) return;
    if (isExcluded(node)) excluded.push({ field: at, path: own.length > 0 ? own : path });
    for (const { list, path: parts, environment: listed } of schemaEntryLists(node.mutations))
      if (listed === undefined || listed === environment)
        visitMutations(list, node, at, [...path, "mutations", ...parts], own);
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
  return { decisions, excluded };
}

function isExcluded(node: unknown): boolean {
  return isSchemaNode(node) && node.excluded === true;
}

/** The node a field's path leads to inside a node, through references. */
function fieldNode(node: unknown, field: string, schemasByKey: Record<string, unknown>): unknown {
  let current = node;
  for (const part of field.replace(/\[\]/g, ".[]").split(".").filter(Boolean)) {
    current = resolveSchemaNode(current, schemasByKey);
    if (!isSchemaNode(current)) return undefined;
    if (part === "[]") current = current.items;
    else {
      const { properties } = current;
      current = isSchemaNode(properties) && hasOwn(properties, part) ? properties[part] : undefined;
    }
  }
  return current;
}

export interface ReadingFinding {
  path: Path;
  message: string;
  code: string;
  warning?: boolean;
}

/**
 * Whether a schema's fields can always tell whether they apply. Rules read an
 * excluded field as absent, so one whose exclusion depends on its own value,
 * by way of any others, has no answer, which fails lint. A field excluded as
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
    const { decisions, excluded } = collect(root, schemasByKey, environment);
    for (const { field } of decisions) decided.add(field);
    for (const { field, path } of excluded) never.set(field, path);

    /** The fields on the way from a decision back to its own field, or undefined when it never comes back. */
    const loopOf = (start: Decision): string[] | undefined => {
      const queue = start.reads.map((read) => [read]);
      const seen = new Set<string>();
      for (const way of queue) {
        const read = way[way.length - 1];
        if (covers(start.field, read)) return way;
        if (seen.has(read)) continue;
        seen.add(read);
        for (const decision of decisions)
          if (covers(decision.field, read))
            queue.push(...decision.reads.map((next) => [...way, next]));
      }
      return undefined;
    };
    for (const decision of decisions) {
      const way = loopOf(decision);
      if (!way) continue;
      const through = way.slice(0, -1).map((field) => `\`${field}\``);
      const message = `Whether \`${decision.field}\` applies depends on its own value${
        through.length > 0 ? `, through ${through.join(" and ")}` : ""
      }. Rules read an excluded field as absent, so it could never settle. Decide it by a field that does not depend on it.`;
      findings.set(JSON.stringify([decision.path, message]), {
        path: decision.path,
        message,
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

/** Whether a field's path is another's, or one inside it. */
function covers(field: string, path: string): boolean {
  return path === field || path.startsWith(`${field}.`) || path.startsWith(`${field}[`);
}
