import type { Featurevisor, FeaturevisorModule, FeaturevisorModuleApi } from "@featurevisor/sdk";
import type { Schema } from "@featurevisor/types";
import { createSchemas, type Schemas } from "@featurevisor/schemas";
import { getInternals, isRead, READ_KEYWORDS } from "@featurevisor/schemas/internal";

import { AUTHORING_ONLY_FIELDS } from "../builder/schemas";
import { compiledMutations, hasOwn, isSchemaNode, mapSchemaChildren } from "../schemaNodes";
import { toUnicodePattern } from "./schemaPatterns";

/** The key the node being checked goes under, which no schema file can have. */
const NODE = "\u0000node";

interface Engine {
  entries: Record<string, unknown>;
  /** Counts the nodes checked, each of which goes under the same key. */
  generation: number;
  s: Schemas;
}

const engines = new WeakMap<object, Engine>();
const noSchemas: Record<string, Schema> = {};

/**
 * A node as the package reads it in lint. Variables can be `json`, a string
 * holding JSON, which schema files cannot. A pattern that compiles only
 * without the u flag reads as its rewrite, which lint warns about, and one
 * that does not compile is left out, since it has an error of its own and
 * values are not blamed for it. Keys no datafile delivers, such as
 * `description`, are left out, as the build leaves them out, since the
 * package fails closed on any key it does not read, and so is a keyword whose
 * value is read, which only an application's context answers. Mutations are
 * compiled, as a datafile carries them, since the package applies operations.
 */
function forEngine(node: unknown): unknown {
  if (!isSchemaNode(node)) return node;
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(mapSchemaChildren(node, (child) => forEngine(child)))) {
    if (AUTHORING_ONLY_FIELDS.includes(key)) continue;
    // Whether a field applies is a form's, so a file's value gives every field its schema requires.
    if (key === "excluded") continue;
    // A limit read when validating is none lint can hold a value to.
    if (READ_KEYWORDS.includes(key) && isRead(value)) continue;
    if (key === "mutations") copy[key] = compiledMutations(value);
    else if (key === "type" && value === "json") copy[key] = "string";
    else if (key === "pattern" && typeof value === "string") {
      const unicode = toUnicodePattern(value);
      if (unicode !== undefined) copy[key] = unicode;
    } else copy[key] = value;
  }
  return copy;
}

/**
 * The validator applications use, over a project's schemas as lint reads them.
 * It stands in for an SDK instance with only what the package reads: entries,
 * and conditions, which never match, so values meet a schema's base rules.
 */
function engineFor(schemasByKey: Record<string, Schema>): Engine {
  const existing = engines.get(schemasByKey);
  if (existing) return existing;
  const entries: Record<string, unknown> = {};
  const engine = { entries, generation: 0 } as Engine;
  for (const key of Object.keys(schemasByKey)) entries[key] = forEngine(schemasByKey[key]);
  const getEntry = (section: string, key: string) =>
    section === "schemas" && hasOwn(entries, key) ? entries[key] : undefined;
  // Lint checks a schema's base rules, so no condition matches and no module runs.
  const scopeFor = (request: { context?: Record<string, unknown> }) => ({
    context: request.context || {},
    matchConditions: () => false,
    read: () => undefined,
  });
  const api = {
    getEntry,
    // The package asks for the keys to see what changed since it last looked, which here is the node
    // alone: the schemas are copied once, for each object that holds them. Naming them all would
    // make every value checked cost as much as the project has schemas.
    getEntryKeys: (section: string) => (section === "schemas" ? [NODE] : []),
    matchConditions: () => false,
    evaluate: (
      request: { type: string; key: string; context?: Record<string, unknown> },
      callback: (scope: unknown) => object,
    ) => ({ type: request.type, key: request.key, ...callback(scopeFor(request)) }),
    read: (request: { context?: Record<string, unknown> }, callback: (scope: unknown) => unknown) =>
      callback(scopeFor(request)),
    getRevision: () => "lint",
    getGeneration: () => engine.generation,
    findUnsupportedCondition: () => undefined,
    registerExtension: () => () => {},
    reportDiagnostic: () => {},
  } as unknown as FeaturevisorModuleApi;
  const f = {
    addModule: (module: FeaturevisorModule) => module.setup?.(api),
    on: () => () => {},
    getContext: () => ({}),
  } as unknown as Featurevisor;
  engine.s = createSchemas(f);
  // Lint holds what a file writes to the rules, as it is written. How input is read is a form's.
  getInternals(engine.s).readAsWritten();
  engines.set(schemasByKey, engine);
  return engine;
}

/**
 * Whether a value meets a schema node's rules, by `@featurevisor/schemas`'s own
 * engine, so lint and applications never answer otherwise. Mutations and issue
 * entries do not apply, since lint checks a schema's base rules.
 */
export function validatesWithEngine(
  node: unknown,
  value: unknown,
  schemasByKey: Record<string, Schema> = noSchemas,
): boolean {
  const engine = engineFor(schemasByKey);
  engine.entries[NODE] = forEngine(node);
  engine.generation++;
  try {
    return engine.s.isValid(NODE, value) === true;
  } finally {
    delete engine.entries[NODE];
  }
}
