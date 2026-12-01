import type { Schema } from "@featurevisor/types";

import type { ProjectConfig } from "../config";
import {
  EMBEDDING_ROOT_FIELDS,
  getEmbeddedSchemaKey,
  hasEntriesByEnvironment,
  resolveSchemaEnvironment,
  ROOT_ENTRY_LISTS,
} from "../builder/schemas";
import { forEachSchemaChild, hasEmbed, isSchemaNode } from "../schemaNodes";
import { getDeliveredSchemaReferences, getSchemaClosure } from "../targeting";
import { describeReferenceLoop, findReferenceLoop } from "./schemaReferences";

type Path = (string | number)[];

/** A schema embedded by environments that are not one unbroken run of the configuration's order. */
const ORDER_WARNING = { warning: true, code: "schema_embed_order" } as const;
/** A schema embedded by environments whose own lists of mutations or issues differ. */
const VARIES_WARNING = { warning: true, code: "schema_embed_varies" } as const;

export interface EmbedFinding {
  path: Path;
  message: string;
  code?: string;
  warning?: boolean;
}

/** Joins names as a sentence lists them: "a", "a and b", "a, b and c". */
export function listed(names: string[]): string {
  return names.length < 2
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** The schemas a schema file's checks read through its references, in some environments. */
export interface SchemaLintView {
  /** The environments that read them so, or none when every environment does. */
  environments?: string[];
  /** For each schema that embeds and is reached, the schema those environments embed. */
  embeds: Record<string, string>;
  schemasByKey: Record<string, Schema>;
}

/** Whether any of a project's schemas embeds, worked out once for each set of schemas. */
const projectsThatEmbed = new WeakMap<object, boolean>();
function anySchemaEmbeds(schemasByKey: Record<string, Schema>): boolean {
  let found = projectsThatEmbed.get(schemasByKey);
  if (found === undefined) {
    found = Object.values(schemasByKey).some(hasEmbed);
    projectsThatEmbed.set(schemasByKey, found);
  }
  return found;
}

/**
 * How a schema file's checks read the schemas its references reach. A reference to a schema that
 * embeds reads the schema an environment embeds, as that environment's datafiles hold it, so a
 * schema reaching one is checked once for each different set of schemas the environments embed.
 * Any other schema is checked once, with the schemas as written.
 */
export function getSchemaLintViews(
  key: string,
  schemasByKey: Record<string, Schema>,
  projectConfig: Pick<ProjectConfig, "environments" | "inheritEnvironments">,
): SchemaLintView[] {
  const written = [{ embeds: {}, schemasByKey }];
  const environments = Array.isArray(projectConfig.environments) ? projectConfig.environments : [];
  // A schema that embeds reads nothing through references, and its own entries lint on their own.
  if (environments.length === 0 || !anySchemaEmbeds(schemasByKey) || hasEmbed(schemasByKey[key]))
    return written;
  const roots = [
    ...getSchemaClosure(
      [key],
      (reached) => schemasByKey[reached],
      (reached) => getDeliveredSchemaReferences(schemasByKey[reached], schemasByKey),
    ),
  ].filter((reached) => hasEmbed(schemasByKey[reached]));
  if (roots.length === 0) return written;

  const views = new Map<string, SchemaLintView & { environments: string[] }>();
  for (const environment of environments) {
    const embeds: Record<string, string> = {};
    for (const root of roots) {
      const { key: embedded } = getEmbeddedSchemaKey(
        schemasByKey[root],
        environment,
        projectConfig,
      );
      // An entry that names nothing usable is reported on the schema that embeds.
      if (embedded !== undefined && schemasByKey[embedded] && !hasEmbed(schemasByKey[embedded]))
        embeds[root] = embedded;
    }
    const id = JSON.stringify(embeds);
    const view = views.get(id);
    if (view) {
      view.environments.push(environment);
      continue;
    }
    const read = { ...schemasByKey };
    for (const [root, embedded] of Object.entries(embeds)) read[root] = schemasByKey[embedded];
    views.set(id, { environments: [environment], embeds, schemasByKey: read });
  }
  const all = [...views.values()];
  return all.length === 1 ? [{ embeds: all[0].embeds, schemasByKey: all[0].schemasByKey }] : all;
}

/**
 * Each view's findings, once each. One that only some environments have ends by saying which,
 * and what they embed.
 */
export function mergeViewFindings<
  T extends { path: readonly PropertyKey[]; message: string; code?: unknown },
>(views: SchemaLintView[], findings: T[][]): T[] {
  if (views.length < 2) return findings[0] || [];
  const merged = new Map<string, { finding: T; seen: Set<number> }>();
  findings.forEach((list, index) => {
    for (const finding of list) {
      const id = JSON.stringify([finding.path.map(String), finding.message, finding.code ?? null]);
      const found = merged.get(id);
      if (found) found.seen.add(index);
      else merged.set(id, { finding, seen: new Set([index]) });
    }
  });
  return [...merged.values()].map(({ finding, seen }) => {
    if (seen.size === views.length) return finding;
    const where = [...seen]
      .sort((a, b) => a - b)
      .map((index) => {
        const { environments = [], embeds } = views[index];
        const reads = Object.entries(embeds).map(
          ([root, embedded]) => `"${root}" embeds "${embedded}"`,
        );
        return `${listed(environments)}${reads.length > 0 ? `, where ${listed(reads)}` : ""}`;
      });
    return { ...finding, message: `${finding.message} Only in ${where.join(", and in ")}.` };
  });
}

/** Whether a node holds `embed`, itself or at any depth. */
export function containsEmbed(node: unknown): boolean {
  if (!isSchemaNode(node)) return false;
  if (node.embed !== undefined) return true;
  let inside = false;
  forEachSchemaChild(node, (child) => {
    inside = inside || containsEmbed(child);
  });
  return inside;
}

/**
 * What lint says about a schema file's `embed`: where it can be, what it
 * names, that every environment ends with a schema, that nothing else beside
 * it holds rules, that no environment's result loops back to the schema, and
 * a warning when a schema it names is embedded in environments that are not
 * one unbroken run of the configuration's order.
 */
export function getSchemaEmbedFindings(
  key: string,
  schema: unknown,
  options: {
    projectConfig: Pick<ProjectConfig, "environments" | "inheritEnvironments">;
    schemaKeys: string[];
    schemasByKey: Record<string, Schema>;
  },
): EmbedFinding[] {
  const { projectConfig, schemaKeys, schemasByKey } = options;
  const findings: EmbedFinding[] = [];
  if (!hasEmbed(schema)) return findings;
  const environments = Array.isArray(projectConfig.environments)
    ? projectConfig.environments
    : undefined;
  const reference = (name: unknown) =>
    `\`schema: ${typeof name === "string" && name ? name : "<key>"}\``;

  if (!environments) {
    const named = isSchemaNode(schema.embed) ? Object.values(schema.embed)[0] : schema.embed;
    findings.push({
      path: ["embed"],
      message: `\`embed\` picks a schema for each environment, and this project has no environments. Reference the schema with ${reference(named)}, or write its rules here.`,
    });
    return findings;
  }
  if (!isSchemaNode(schema.embed)) {
    findings.push({
      path: ["embed"],
      message: `\`embed\` maps each environment to the schema it embeds, such as \`${environments[environments.length - 1]}: ${typeof schema.embed === "string" ? schema.embed : "<key>"}\`. For one schema in every environment, reference it with ${reference(schema.embed)}.`,
    });
    return findings;
  }

  // Rules beside `embed`: everything an environment accepts comes from the schema it embeds.
  for (const field of Object.keys(schema)) {
    if (field === "embed" || (EMBEDDING_ROOT_FIELDS as readonly string[]).includes(field)) continue;
    findings.push({
      path: [field],
      message: `A schema that embeds takes its rules from the schema it embeds, so \`${field}\` cannot sit beside \`embed\`. Write it in the schemas \`embed\` names, or remove \`embed\`.`,
    });
  }

  let entriesValid = true;
  for (const [environment, named] of Object.entries(schema.embed)) {
    const at = ["embed", environment];
    if (!environments.includes(environment)) {
      findings.push({
        path: at,
        message: `Unknown environment "${environment}". Environments: ${environments.join(", ")}.`,
      });
      entriesValid = false;
      continue;
    }
    if (typeof named !== "string" || named.length === 0) {
      findings.push({ path: at, message: "Name the schema to embed by its key." });
      entriesValid = false;
      continue;
    }
    if (named === key) {
      findings.push({ path: at, message: "A schema cannot embed itself." });
      entriesValid = false;
      continue;
    }
    if (!schemaKeys.includes(named)) {
      findings.push({ path: at, message: `Unknown schema "${named}".`, code: "unknown_schema" });
      entriesValid = false;
      continue;
    }
    const embedded = schemasByKey[named];
    if (hasEmbed(embedded)) {
      findings.push({
        path: at,
        message: `Schema "${named}" embeds schemas of its own, and embedding goes one step. Name the schema it embeds for ${environment} here instead.`,
      });
      entriesValid = false;
    }
  }

  // Every environment ends with a schema, its own entry or an inherited one.
  const used = new Map<string, string>();
  for (const environment of environments) {
    const { key: named } = getEmbeddedSchemaKey(schema, environment, projectConfig);
    if (named === undefined) {
      findings.push({
        path: ["embed"],
        message: `No schema to embed in ${environment}. Name one under \`embed.${environment}\`, or make ${environment} inherit from an environment that has one.`,
      });
      entriesValid = false;
    } else used.set(environment, named);
  }
  if (!entriesValid) return findings;

  // A loop of references in an environment's result fails every value closed in applications.
  const loops = new Map<string, { path: Path; environments: string[] }>();
  for (const environment of environments) {
    let resolved: Schema;
    try {
      resolved = resolveSchemaEnvironment(
        schema as Schema,
        environment,
        projectConfig,
        schemasByKey,
      );
    } catch {
      continue;
    }
    const loop = findReferenceLoop(key, { ...schemasByKey, [key]: resolved });
    if (!loop) continue;
    const { inheritedFrom } = getEmbeddedSchemaKey(schema, environment, projectConfig);
    const message = describeReferenceLoop(key, loop);
    const found = loops.get(message);
    if (found) found.environments.push(environment);
    else
      loops.set(message, {
        path: ["embed", inheritedFrom ?? environment],
        environments: [environment],
      });
  }
  for (const [message, { path, environments: where }] of loops) {
    findings.push({
      path,
      message: `${message} It does in ${listed(where)}, where it embeds "${used.get(where[0])}".`,
      code: "schema_reference_loop",
    });
  }

  // Changes reach environments in the configuration's order, so a schema serves one unbroken run.
  const reported = new Set<string>();
  for (const [index, environment] of environments.entries()) {
    const named = used.get(environment)!;
    if (reported.has(named)) continue;
    const previous = environments.slice(0, index).filter((other) => used.get(other) === named);
    if (previous.length === 0 || used.get(environments[index - 1]) === named) continue;
    const last = environments.indexOf(previous[previous.length - 1]);
    const between = environments.slice(last + 1, index);
    reported.add(named);
    const { inheritedFrom } = getEmbeddedSchemaKey(schema, environment, projectConfig);
    findings.push({
      path: Object.prototype.hasOwnProperty.call(schema.embed, environment)
        ? ["embed", environment]
        : ["embed", inheritedFrom ?? environment],
      message: `"${named}" is embedded in ${listed([...previous, environment])}, but not in ${listed(between)} between them. Changes reach environments in the order the configuration lists them: ${environments.join(", ")}.`,
      ...ORDER_WARNING,
    });
  }
  return findings;
}

/**
 * What lint says about a schema others embed: a warning for each of its root's
 * `mutations` and `issues` that it keys by environment and that differs between
 * the environments a schema embeds it in. Pointing an environment at a version
 * should bring the rules another environment tried, so a version lists them
 * once for every environment.
 */
export function getEmbeddedVersionFindings(
  key: string,
  schema: unknown,
  options: {
    projectConfig: Pick<ProjectConfig, "environments" | "inheritEnvironments">;
    schemasByKey: Record<string, Schema>;
  },
): EmbedFinding[] {
  const { projectConfig, schemasByKey } = options;
  const environments = Array.isArray(projectConfig.environments) ? projectConfig.environments : [];
  const findings: EmbedFinding[] = [];
  if (environments.length < 2 || hasEmbed(schema) || !hasEntriesByEnvironment(schema))
    return findings;
  for (const [rootKey, root] of Object.entries(schemasByKey)) {
    if (!hasEmbed(root)) continue;
    const where = environments.filter(
      (environment) => getEmbeddedSchemaKey(root, environment, projectConfig).key === key,
    );
    if (where.length < 2) continue;
    const resolved = where.map((environment) =>
      resolveSchemaEnvironment(schema as Schema, environment, projectConfig),
    );
    for (const field of ROOT_ENTRY_LISTS) {
      if (!isSchemaNode((schema as Record<string, unknown>)[field])) continue;
      const lists = new Set(resolved.map((one) => JSON.stringify(one[field] ?? [])));
      if (lists.size < 2) continue;
      findings.push({
        path: [field],
        message: `"${rootKey}" embeds this schema in ${listed(where)}, and its \`${field}\` differ between them, so an environment pointed at it does not get what another one tried. Write one list for every environment, or embed a different version where they should differ.`,
        ...VARIES_WARNING,
      });
    }
  }
  return findings;
}
