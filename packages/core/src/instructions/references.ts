import { isDeepStrictEqual } from "node:util";

import type { EntityType } from "@featurevisor/types";
import { compile, containsExpression, expandConditions } from "@featurevisor/expressions";
import type { ExpressionOptions } from "@featurevisor/expressions";

import { visitConditionLocations } from "../datasource/conditionLocations";
import { collectReferences, type ReferringEntityType } from "../linter/definitionReferences";
import { conditionsAsExpressions } from "../rewrite/conditions";
import { isObject } from "./pointer";

/**
 * Where a definition refers to others, as authored, and how to rewrite those places when one of
 * them is renamed. Built on lint's own reference walker, so both agree on what a reference is.
 */

type Path = (string | number)[];

export interface Reference {
  type: EntityType;
  key: string;
  path: Path;
  /**
   * How the key is written there: as the whole string, as the start of an attribute path such as
   * `user.id`, as a property name, such as a sticky feature, or inside a condition expression.
   */
  form: "value" | "prefix" | "property" | "expression";
}

const REFERRING: ReadonlySet<EntityType> = new Set<EntityType>([
  "segment",
  "feature",
  "variable",
  "test",
  "scenario",
  "target",
]);

const same = (a: Path, b: Path) => a.length === b.length && a.every((part, i) => part === b[i]);

function at(root: unknown, path: Path): unknown {
  let current = root;
  for (const part of path) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string | number, unknown>)[part];
  }
  return current;
}

/** Every reusable schema a schema-shaped value names, with where */
function schemaReferences(node: unknown, path: Path, found: Reference[]) {
  if (!isObject(node)) return;
  if (typeof node.schema === "string") {
    found.push({ type: "schema", key: node.schema, path: [...path, "schema"], form: "value" });
  }
  if (isObject(node.items)) schemaReferences(node.items, [...path, "items"], found);
  if (isObject(node.additionalProperties)) {
    schemaReferences(node.additionalProperties, [...path, "additionalProperties"], found);
  }
  if (isObject(node.properties)) {
    for (const [name, property] of Object.entries(node.properties)) {
      schemaReferences(property, [...path, "properties", name], found);
    }
  }
  if (Array.isArray(node.oneOf)) {
    node.oneOf.forEach((branch, i) => schemaReferences(branch, [...path, "oneOf", i], found));
  }
}

/** Lint's references in a definition, with how each key is written */
function fromCollected(definitionType: ReferringEntityType, value: unknown): Reference[] {
  return (
    collectReferences(definitionType, value)
      // `{ feature, variable }` also names the feature's variable, at `variable`
      .filter((reference) => reference.featureVariable === undefined)
      .map(({ kind, key, path }) => {
        const parent = path[path.length - 2];
        const form: Reference["form"] =
          parent === "stickyFeatures" || parent === "stickyVariables"
            ? "property"
            : kind === "attribute" && at(value, path) !== key
              ? "prefix"
              : "value";
        return { type: kind, key, path, form };
      })
  );
}

interface ExpressionAt {
  path: Path;
  source: string;
  root: boolean;
}

/** Every condition expression in a definition, where it is written */
function expressionsIn(type: EntityType, value: unknown, options: ExpressionOptions) {
  const found: ExpressionAt[] = [];
  if (type !== "segment" && type !== "feature" && type !== "variable") return found;
  visitConditionLocations(type, value, (_location, conditions, path) => {
    if (conditions === undefined || !containsExpression(conditions, options)) return;
    for (const expression of expandConditions(conditions as never, options).expressions) {
      found.push({
        path: [...path, ...expression.path],
        source: expression.source,
        root: expression.path.length === 0,
      });
    }
  });
  return found;
}

/** The tree an expression stands for, or undefined when it does not compile */
function treeOf(expression: ExpressionAt, options: ExpressionOptions): unknown {
  const result = compile(expression.source, { ...options, root: expression.root });
  return result.errors.length ? undefined : result.conditions;
}

/** Every reference a definition makes, with its authored path */
export function referencesIn(
  type: EntityType,
  value: unknown,
  options: ExpressionOptions,
): Reference[] {
  const found: Reference[] = [];
  const expressions = expressionsIn(type, value, options);
  if (REFERRING.has(type)) {
    for (const reference of fromCollected(type as ReferringEntityType, value)) {
      // an expression is a string where a segment key could be, so it is not one
      if (!expressions.some((expression) => same(expression.path, reference.path))) {
        found.push(reference);
      }
    }
  }
  for (const expression of expressions) {
    const tree = treeOf(expression, options);
    if (tree === undefined) continue;
    for (const reference of fromCollected("segment", { conditions: tree })) {
      found.push({ ...reference, path: expression.path, form: "expression" });
    }
  }
  if (type === "schema" || type === "attribute" || type === "variable") {
    schemaReferences(value, [], found);
  }
  if (type === "feature" && isObject(value) && isObject(value.variablesSchema)) {
    for (const [name, variable] of Object.entries(value.variablesSchema)) {
      schemaReferences(variable, ["variablesSchema", name], found);
    }
  }
  return found;
}

function setAt(root: unknown, path: Path, value: unknown) {
  const parent = at(root, path.slice(0, -1)) as Record<string | number, unknown>;
  parent[path[path.length - 1]] = value;
}

/** Renames a property in place, keeping its place among the others */
function renameKey(object: Record<string, unknown>, from: string, to: string) {
  const entries = Object.entries(object);
  for (const key of Object.keys(object)) delete object[key];
  for (const [key, item] of entries) object[key === from ? to : key] = item;
}

function rewrite(root: unknown, reference: Reference, to: string) {
  const { path } = reference;
  if (reference.form === "property") {
    return renameKey(
      at(root, path.slice(0, -1)) as Record<string, unknown>,
      String(path[path.length - 1]),
      to,
    );
  }
  const current = at(root, reference.path);
  if (typeof current !== "string") return;
  if (current === reference.key) setAt(root, reference.path, to);
  else if (reference.form === "prefix" && current.startsWith(`${reference.key}.`)) {
    setAt(root, reference.path, `${to}${current.slice(reference.key.length)}`);
  }
}

/**
 * Test spec and Target contexts name attributes as properties, which no reference walker sees.
 * Keys are renamed in place, keeping their order, and anything that is not a plain object or a
 * list, such as a date a parser made, is left as it is. Undefined when no context names it.
 */
function renameContextKeys(value: unknown, from: string, to: string): unknown {
  const result = structuredClone(value);
  let changed = false;
  // plain in any realm, where a date, which some parsers make, is not
  const plain = (node: unknown): node is Record<string, unknown> =>
    Object.prototype.toString.call(node) === "[object Object]";
  const visit = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!plain(node)) return;
    const context = node.context;
    if (plain(context) && Object.prototype.hasOwnProperty.call(context, from)) {
      renameKey(context, from, to);
      changed = true;
    }
    Object.values(node).forEach(visit);
  };
  visit(result);
  return changed ? result : undefined;
}

/** The key a `feature('…')` or `variable('…')` read starts with */
const READ = /^(feature|variable)\(\s*'([^'\\]*)'/;

/**
 * An expression with a renamed key changed in its own text, so its comments, blank lines and
 * layout stay as written. Undefined unless the edited text builds exactly `expected`, the tree
 * the rename gives, as it cannot when the new key is not a name an expression writes bare.
 */
function renamedSource(
  expression: ExpressionAt,
  renamed: { type: EntityType; from: string; to: string },
  expected: unknown,
  options: ExpressionOptions,
): string | undefined {
  const { from, to } = renamed;
  const { source, root } = expression;
  let text = source;
  const { spans } = compile(source, { ...options, root });
  // from the last subject back, so each edit leaves the offsets before it in place
  for (const span of [...spans].reverse()) {
    const start = span.subject.start.offset;
    const subject = source.slice(start, span.subject.end.offset);
    const read = READ.exec(subject);
    let at: number | undefined;
    if (read) {
      if (read[1] === renamed.type && read[2] === from)
        at = start + read[0].length - 1 - from.length;
    } else if (!span.operator) {
      if (renamed.type === "segment" && subject === from) at = start;
    } else if (
      renamed.type === "attribute" &&
      (subject === from || subject.startsWith(`${from}.`))
    ) {
      at = start;
    }
    if (at !== undefined) text = text.slice(0, at) + to + text.slice(at + from.length);
  }
  const built = compile(text, { ...options, root });
  return !built.errors.length && isDeepStrictEqual(built.conditions, expected) ? text : undefined;
}

/**
 * The definition with every reference to one renamed definition rewritten, or undefined when it
 * has none. An expression keeps its own text with only the key changed. Where that cannot build
 * the renamed tree, the expression is written again from its tree, as
 * `convert --to=expressions --exact` writes it. A renamed attribute is renamed in the contexts
 * of tests, scenarios and Targets too.
 */
export function renameReferences(
  type: EntityType,
  value: unknown,
  renamed: { type: EntityType; from: string; to: string },
  options: ExpressionOptions,
): unknown {
  const { from, to } = renamed;
  const matching = referencesIn(type, value, options).filter(
    (reference) => reference.type === renamed.type && reference.key === from,
  );
  let result: unknown;
  if (matching.length) {
    result = structuredClone(value);
    for (const expression of expressionsIn(type, result, options)) {
      if (
        !matching.some((found) => found.form === "expression" && same(found.path, expression.path))
      ) {
        continue;
      }
      const tree = { conditions: treeOf(expression, options) };
      for (const reference of fromCollected("segment", tree)) {
        if (reference.type === renamed.type && reference.key === from) rewrite(tree, reference, to);
      }
      setAt(
        result,
        expression.path,
        renamedSource(expression, renamed, tree.conditions, options) ??
          conditionsAsExpressions(tree.conditions, options, expression.root),
      );
    }
    // property renames last, since they move the keys other paths go through
    matching
      .filter((reference) => reference.form !== "expression")
      .sort(
        (a, b) =>
          Number(a.form === "property") - Number(b.form === "property") ||
          b.path.length - a.path.length,
      )
      .forEach((reference) => rewrite(result, reference, to));
  }
  if (
    renamed.type === "attribute" &&
    (type === "test" || type === "scenario" || type === "target")
  ) {
    result = renameContextKeys(result ?? value, from, to) ?? result;
  }
  return result;
}

/** Target patterns such as `checkout.*` that matched a key, which a rename cannot rewrite */
export function patternsMatching(value: unknown, type: EntityType, key: string): Path[] {
  if (!isObject(value) || (type !== "feature" && type !== "variable")) return [];
  const fields =
    type === "feature"
      ? ["includeFeatures", "excludeFeatures"]
      : ["includeVariables", "excludeVariables"];
  const found: Path[] = [];
  for (const field of fields) {
    const patterns = value[field];
    if (!Array.isArray(patterns)) continue;
    patterns.forEach((pattern, i) => {
      if (typeof pattern === "string" && pattern.includes("*") && glob(pattern).test(key)) {
        found.push([field, i]);
      }
    });
  }
  return found;
}

/** A glob, where `*` matches any characters and `?` one, as an expression matching whole keys */
export function glob(pattern: string): RegExp {
  const source = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${source}$`);
}

/** Whether a test's matrices hold a key, which a rename cannot safely rewrite */
export function matrixMentions(value: unknown, key: string): boolean {
  const mentions = (node: unknown): boolean =>
    node === key ||
    (Array.isArray(node) && node.some(mentions)) ||
    (isObject(node) && Object.values(node).some(mentions));
  const visit = (node: unknown): boolean => {
    if (Array.isArray(node)) return node.some(visit);
    if (!isObject(node)) return false;
    if (isObject(node.matrix) && mentions(node.matrix)) return true;
    return Object.values(node).some(visit);
  };
  return visit(value);
}
