import { isDeepStrictEqual } from "node:util";

import type { EntityType } from "@featurevisor/types";
import { fqlReferences, type FqlProject } from "@featurevisor/catalog";
import {
  compile,
  containsExpression,
  expandConditions,
  visitConditionLocations,
} from "@featurevisor/expressions";
import type { ExpressionOptions } from "@featurevisor/expressions";

import { collectReferences, type ReferringEntityType } from "../linter/definitionReferences";
import { conditionsAsExpressions } from "../rewrite/conditions";
import {
  forEachSchemaChild,
  schemaEntryLists,
  schemaPathEnd,
  writtenSchemaNodes,
} from "../schemaNodes";
import { schemaOperations } from "../schemaReads";
import { matchesFeaturePatterns } from "../targeting";
import { clone, isObject, own } from "./values";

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
   * `user.id`, as a property name, such as a sticky feature or an attribute in a context, or
   * inside a condition expression or a query.
   */
  form: "value" | "prefix" | "property" | "expression" | "query";
  /** Whether it may name something of another kind instead, as the key of a query's row does */
  either?: true;
}

/** How a project's expressions and queries are read */
export interface ReferenceOptions extends ExpressionOptions {
  fql: FqlProject;
}

const REFERRING: ReadonlySet<EntityType> = new Set<EntityType>([
  "segment",
  "feature",
  "variable",
  "schema",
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

const schemaReference = (key: string, path: Path): Reference => ({
  type: "schema",
  key,
  path,
  form: "value",
});

/** `${{ target }}`, a value a matrix gives */
const PLACEHOLDER = /^\$\{\{\s*([^{}]+?)\s*\}\}$/;

/**
 * The Targets a scenario, or a spec's assertions, ask for: by key, or from a matrix, when nothing
 * but the description reads the same values, as a context would mean something else by them.
 */
function targetReferences(value: Record<string, unknown>): Reference[] {
  const found: Reference[] = [];
  const add = (key: unknown, path: Path) => {
    if (typeof key === "string" && !key.includes("${{")) {
      found.push({ type: "target", key, path, form: "value" });
    }
  };
  const visit = (asking: unknown, path: Path) => {
    if (!isObject(asking)) return;
    const { target, matrix, ...rest }: Record<string, unknown> = {
      ...asking,
      description: undefined,
    };
    add(target, [...path, "target"]);
    const name = typeof target === "string" ? PLACEHOLDER.exec(target)?.[1] : undefined;
    const values = name !== undefined && isObject(matrix) ? matrix[name] : undefined;
    if (!Array.isArray(values)) return;
    const others = [...JSON.stringify(rest).matchAll(/\$\{\{\s*([^{}]+?)\s*\}\}/g)];
    if (others.some((other) => other[1] === name)) return;
    values.forEach((key, i) => add(key, [...path, "matrix", name!, i]));
  };
  visit(value, []);
  if (Array.isArray(value.assertions)) {
    value.assertions.forEach((assertion, i) => visit(assertion, ["assertions", i]));
  }
  return found;
}

/** Every reusable schema a schema-shaped value names, with where, in what its mutations write too */
function schemaReferences(node: unknown, path: Path, found: Reference[]) {
  if (!isObject(node)) return;
  if (typeof node.schema === "string") {
    found.push(schemaReference(node.schema, [...path, "schema"]));
  }
  // the vocabularies of annotations and options are schemas too
  for (const keyword of ["annotationsSchema", "optionSchema"]) {
    schemaReferences(node[keyword], [...path, keyword], found);
  }
  forEachSchemaChild(node, (child, part) => schemaReferences(child, [...path, ...part], found));
  for (const { list, path: at } of schemaEntryLists(node.mutations)) {
    mutationReferences(list, [...path, "mutations", ...at], found);
  }
}

/** The schemas that mutations name, where they write a node or point a reference elsewhere */
function mutationReferences(mutations: unknown[], path: Path, found: Reference[]) {
  mutations.forEach((mutation, i) => {
    if (!isObject(mutation)) return;
    for (const { operation, path: at } of schemaOperations(mutation, [...path, i])) {
      if (!("value" in operation)) continue;
      const end = schemaPathEnd(operation.path);
      if (end === "reference" && typeof operation.value === "string") {
        found.push(schemaReference(operation.value, at));
      }
      for (const written of writtenSchemaNodes(end, operation.value)) {
        schemaReferences(written.node, [...at, ...written.path], found);
      }
    }
    if (Array.isArray(mutation.mutations)) {
      mutationReferences(mutation.mutations, [...path, i, "mutations"], found);
    }
  });
}

/** The fields that select each kind of definition in a Target, by key or pattern */
const SELECTORS = {
  feature: ["includeFeatures", "excludeFeatures"],
  variable: ["includeVariables", "excludeVariables"],
  schema: ["includeSchemas", "excludeSchemas"],
};

/** The schemas and Targets a definition names, which lint's walker leaves out */
function schemasAndTargets(type: EntityType, value: unknown): Reference[] {
  const found: Reference[] = [];
  if (!isObject(value)) return found;
  if (type === "schema" || type === "attribute" || type === "variable") {
    schemaReferences(value, [], found);
  }
  if (type === "schema" && isObject(value.embed)) {
    for (const [environment, key] of Object.entries(value.embed)) {
      if (typeof key === "string") found.push(schemaReference(key, ["embed", environment]));
    }
  }
  if (type === "feature" && isObject(value.variablesSchema)) {
    for (const [name, variable] of Object.entries(value.variablesSchema)) {
      schemaReferences(variable, ["variablesSchema", name], found);
    }
  }
  if (type === "test" && typeof value.schema === "string") {
    found.push(schemaReference(value.schema, ["schema"]));
  }
  if (type === "test" || type === "scenario") found.push(...targetReferences(value));
  if (type === "target") {
    for (const field of SELECTORS.schema) {
      const keys = value[field];
      if (!Array.isArray(keys)) continue;
      keys.forEach((key, i) => {
        if (typeof key === "string" && !key.includes("*")) {
          found.push(schemaReference(key, [field, i]));
        }
      });
    }
  }
  return found;
}

/** Lint's references in a definition, with how each key is written */
function fromCollected(definitionType: ReferringEntityType, value: unknown): Reference[] {
  return (
    collectReferences(definitionType, value)
      // `{ feature, variable }` also names the feature's variable, at `variable`
      .filter((reference) => reference.featureVariable === undefined)
      .map(({ kind, key, path }) => {
        const parent = path[path.length - 2];
        const sticky =
          (definitionType === "test" || definitionType === "scenario") &&
          (parent === "stickyFeatures" || parent === "stickyVariables");
        const form: Reference["form"] = sticky
          ? "property"
          : kind === "attribute" && String(at(value, path)).includes(".")
            ? "prefix"
            : "value";
        // a path, such as the user.id a feature buckets by, starts with its attribute's key
        return { type: kind, key: kind === "attribute" ? key.split(".")[0] : key, path, form };
      })
  );
}

/**
 * What a spec's expected evaluations name: the definition evaluated, and those in the conditions
 * that decided it. Lint does not read these, so a rename that missed them would only fail the spec.
 */
function evaluationReferences(spec: Record<string, unknown>): Reference[] {
  const found: Reference[] = [];
  const visit = (evaluation: unknown, path: Path) => {
    if (!isObject(evaluation)) return;
    // a variable without its feature is the global one the spec is about
    const [type, field]: ["feature" | "variable", string] =
      "featureKey" in evaluation || !("variable" in spec)
        ? ["feature", "featureKey"]
        : ["variable", "variableKey"];
    const key = evaluation[field];
    if (typeof key === "string") found.push({ type, key, path: [...path, field], form: "value" });
    // its own conditions, and those of the rule or force entry that matched
    for (const part of [[], ["traffic"], ["force"]]) {
      const holder = at(evaluation, part);
      if (!isObject(holder) || holder.conditions === undefined) continue;
      for (const reference of fromCollected("segment", { conditions: holder.conditions })) {
        found.push({ ...reference, path: [...path, ...part, ...reference.path] });
      }
    }
  };
  const visitEach = (evaluations: unknown, path: Path) => {
    if (!isObject(evaluations)) return;
    for (const name of Object.keys(evaluations)) visit(evaluations[name], [...path, name]);
  };
  const visitAssertions = (assertions: unknown, path: Path) => {
    if (!Array.isArray(assertions)) return;
    assertions.forEach((assertion, i) => {
      if (!isObject(assertion)) return;
      const here = [...path, i];
      const { expectedEvaluation, expectedEvaluations: several } = assertion;
      visit(expectedEvaluation, [...here, "expectedEvaluation"]);
      if (isObject(several)) {
        visit(several.flag, [...here, "expectedEvaluations", "flag"]);
        visit(several.variation, [...here, "expectedEvaluations", "variation"]);
        visitEach(several.variables, [...here, "expectedEvaluations", "variables"]);
      }
      visitAssertions(assertion.children, [...here, "children"]);
    });
  };
  visitAssertions(spec.assertions, ["assertions"]);
  return found;
}

interface ExpressionAt {
  path: Path;
  source: string;
  root: boolean;
}

/** Every condition expression in a definition, where it is written */
function expressionsIn(type: EntityType, value: unknown, options: ExpressionOptions) {
  const found: ExpressionAt[] = [];
  if (type !== "segment" && type !== "feature" && type !== "variable" && type !== "schema") {
    return found;
  }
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

/** A saved query's FQL */
const queryOf = (value: unknown) =>
  isObject(value) && typeof value.query === "string" ? value.query : "";

/**
 * The attributes named as properties in the contexts of a test, scenario or Target: its own, its
 * assertions' and their children's. Values beside them, such as the one a schema spec validates,
 * may hold a `context` that is no context.
 */
function contextReferences(value: unknown, path: Path = []): Reference[] {
  if (!isObject(value)) return [];
  const own = Object.keys(isObject(value.context) ? value.context : {}).map(
    (key): Reference => ({
      type: "attribute",
      key,
      path: [...path, "context", key],
      form: "property",
    }),
  );
  const inside = ["assertions", "children"].flatMap((field) => {
    const list = value[field];
    return Array.isArray(list)
      ? list.flatMap((item, i) => contextReferences(item, [...path, field, i]))
      : [];
  });
  return [...own, ...inside];
}

/** Every reference a definition makes, with its authored path */
export function referencesIn(
  type: EntityType,
  value: unknown,
  options: ReferenceOptions,
): Reference[] {
  if (type === "query") {
    return fqlReferences(queryOf(value), options.fql).map((reference) => ({
      type: reference.type,
      key: reference.key,
      path: ["query"],
      form: "query",
      ...(reference.either && { either: true }),
    }));
  }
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
  found.push(...schemasAndTargets(type, value));
  if (type === "test" && isObject(value)) found.push(...evaluationReferences(value));
  if (type === "test" || type === "scenario" || type === "target") {
    found.push(...contextReferences(value));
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
  const starts: number[] = [];
  /** Finds the key where it is read, on either side of a comparison, or as a segment alone */
  const find = (start: number, end: number, bare: "segment" | "attribute") => {
    // a version compared with a read wraps it, as in semver(appVersion)
    const wrapper = /^semver\(\s*/.exec(source.slice(start, end))?.[0].length ?? 0;
    const text = source.slice(start + wrapper, end);
    const read = READ.exec(text);
    if (read) {
      if (read[1] === renamed.type && read[2] === from) {
        starts.push(start + wrapper + read[0].length - 1 - from.length);
      }
      return;
    }
    const name = /^[^\s()]*/.exec(text)![0];
    // an attribute's path, such as account.plan, starts with its key
    if (renamed.type === bare && (bare === "segment" ? name : name.split(".")[0]) === from) {
      starts.push(start + wrapper);
    }
  };
  for (const { subject, operator, value } of compile(source, { ...options, root }).spans) {
    find(subject.start.offset, subject.end.offset, operator ? "attribute" : "segment");
    if (value) find(value.start.offset, value.end.offset, "attribute");
  }
  // from the last back, so each edit leaves the offsets before it in place
  const text = starts
    .sort((a, b) => b - a)
    .reduce((edited, at) => edited.slice(0, at) + to + edited.slice(at + from.length), source);
  const built = compile(text, { ...options, root });
  return !built.errors.length && isDeepStrictEqual(built.conditions, expected) ? text : undefined;
}

/**
 * A query with a renamed key changed where it names it, or undefined unless the edited text names
 * the same definitions in the same places. It would not when FQL reads the new key as a word of
 * its own or a property of its rows.
 */
function renamedQuery(
  source: string,
  renamed: { type: EntityType; from: string; to: string },
  options: ReferenceOptions,
): string | undefined {
  const { from, to } = renamed;
  const names = fqlReferences(source, options.fql);
  const matches = (name: { type: EntityType; key: string }) =>
    name.type === renamed.type && name.key === from;
  const text = names
    .filter(matches)
    .reduceRight(
      (edited, { start, end }) => edited.slice(0, start) + to + edited.slice(end),
      source,
    );
  const expected = names.map((name) => [name.type, matches(name) ? to : name.key]);
  const named = fqlReferences(text, options.fql).map((name) => [name.type, name.key]);
  return text !== source && isDeepStrictEqual(named, expected) ? text : undefined;
}

/**
 * The definition with every reference to one renamed definition rewritten, or undefined when it
 * has none, or for a query, when FQL cannot write the new key. An expression keeps its own text
 * with only the key changed. Where that cannot build the renamed tree, the expression is written
 * again from its tree, as `convert --to=expressions --exact` writes it.
 */
export function renameReferences(
  type: EntityType,
  value: unknown,
  renamed: { type: EntityType; from: string; to: string },
  options: ReferenceOptions,
): unknown {
  const { from, to } = renamed;
  if (type === "query") {
    const query = renamedQuery(queryOf(value), renamed, options);
    return query === undefined ? undefined : { ...(value as object), query };
  }
  const matching = referencesIn(type, value, options).filter(
    (reference) => reference.type === renamed.type && reference.key === from,
  );
  if (!matching.length) return undefined;
  const result = clone(value);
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
  return result;
}

/** Where the new key of a renamed definition already stands beside the old one, as in a context */
export function takenPlace(
  type: EntityType,
  value: unknown,
  { type: renamed, from, to }: { type: EntityType; from: string; to: string },
  options: ReferenceOptions,
): Path | undefined {
  return referencesIn(type, value, options)
    .filter(
      ({ form, ...each }) => form === "property" && each.type === renamed && each.key === from,
    )
    .map(({ path }) => path.slice(0, -1))
    .find((path) => own(at(value, path) as object, to));
}

/** Target patterns such as `checkout.*` that match a key and not the new one it gets */
export function patternsLeft(
  value: unknown,
  { type, from, to }: { type: EntityType; from: string; to: string },
): Path[] {
  if (!isObject(value) || !(type in SELECTORS)) return [];
  const fields = SELECTORS[type as keyof typeof SELECTORS];
  const found: Path[] = [];
  for (const field of fields) {
    const patterns = value[field];
    if (!Array.isArray(patterns)) continue;
    patterns.forEach((pattern, i) => {
      if (
        typeof pattern === "string" &&
        pattern.includes("*") &&
        matchesFeaturePatterns(from, [pattern]) &&
        !matchesFeaturePatterns(to, [pattern])
      ) {
        found.push([field, i]);
      }
    });
  }
  return found;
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
