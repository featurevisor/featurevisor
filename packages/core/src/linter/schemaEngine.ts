import type { Featurevisor, FeaturevisorModule, FeaturevisorModuleApi } from "@featurevisor/sdk";
import type { Schema } from "@featurevisor/types";
import { createSchemas, type Schemas } from "@featurevisor/schemas";

import { toUnicodePattern } from "./schemaPatterns";

/** The key the node being checked goes under, which no schema file can have. */
const NODE = "\u0000node";

interface Engine {
  entries: Record<string, unknown>;
  s: Schemas;
}

const engines = new WeakMap<object, Engine>();
const noSchemas: Record<string, Schema> = {};

/**
 * A node as the package reads it in lint. Variables can be `json`, a string
 * holding JSON, which schema files cannot. A pattern that compiles only
 * without the u flag reads as its rewrite, which lint warns about, and one
 * that does not compile is left out, since it has an error of its own and
 * values are not blamed for it.
 */
function forEngine(node: unknown): unknown {
  if (!node || typeof node !== "object" || Array.isArray(node)) return node;
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === "type" && value === "json") copy[key] = "string";
    else if (key === "pattern" && typeof value === "string") {
      const unicode = toUnicodePattern(value);
      if (unicode !== undefined) copy[key] = unicode;
    } else if (key === "items" || key === "additionalProperties") copy[key] = forEngine(value);
    else if (key === "oneOf" && Array.isArray(value)) copy[key] = value.map(forEngine);
    else if (key === "properties" && value && typeof value === "object" && !Array.isArray(value)) {
      const properties: Record<string, unknown> = {};
      for (const [name, property] of Object.entries(value)) properties[name] = forEngine(property);
      copy[key] = properties;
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
  for (const key of Object.keys(schemasByKey)) entries[key] = forEngine(schemasByKey[key]);
  const api = {
    getEntry: (section: string, key: string) =>
      section === "schemas" && Object.prototype.hasOwnProperty.call(entries, key)
        ? entries[key]
        : undefined,
    getEntryKeys: (section: string) => (section === "schemas" ? Object.keys(entries) : []),
    matchConditions: () => false,
    // Lint checks a schema's base rules, so no condition matches and no module runs.
    evaluate: (
      request: { context?: Record<string, unknown> },
      callback: (scope: unknown) => unknown,
    ) => callback({ context: request.context || {}, matchConditions: () => false }),
    getRevision: () => "lint",
    reportDiagnostic: () => {},
  } as unknown as FeaturevisorModuleApi;
  const f = {
    addModule: (module: FeaturevisorModule) => module.setup?.(api),
    on: () => () => {},
    getContext: () => ({}),
  } as unknown as Featurevisor;
  const engine = { entries, s: createSchemas(f) };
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
  try {
    return engine.s.isValid(NODE, value) === true;
  } finally {
    delete engine.entries[NODE];
  }
}
