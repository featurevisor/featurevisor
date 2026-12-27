import type {
  Attribute,
  DescribeResult,
  EntityType,
  EvaluationDetails,
  Instruction,
  InstructionIssue,
  InstructionOp,
  InstructionResult,
  ReferenceLocation,
  Schema,
} from "@featurevisor/types";
import type { CustomParser } from "@featurevisor/parsers";
import type { Evaluation, FeaturevisorDiagnostic } from "@featurevisor/sdk";

import type { ProjectConfig } from "../config";
import { getContextWarnings } from "../linter/contextWarnings";
import { lintProject } from "../linter/lintProject";
import { buildRuntimeDatafiles } from "../builder/buildRuntimeDatafiles";
import { suggestKey } from "../linter/diagnostics";
import { InstructionError, describe, notFound, reference } from "./errors";
import { hashText } from "./files";
import { PatchError, applyPatch, jsonEqual } from "./patch";
import { PointerError, formatPointer, getPointer, keyedPointer, readPointer } from "./pointer";
import {
  glob,
  matrixMentions,
  patternsMatching,
  referencesIn,
  renameReferences,
  type ReferenceOptions,
} from "./references";
import { ENTITY_TYPES, OPS, entityOf } from "./request";
import type { Stage } from "./stage";
import { lintIssues } from "./validate";

export interface OperationContext {
  stage: Stage;
  /** The instruction's position in the request */
  index: number;
  warnings: InstructionIssue[];
  /** The Set the request works in */
  set?: string;
  /** The project's Sets, when it has them */
  sets: string[] | false;
}

/** An instruction with the kind and key of the definition it names, when it names one */
type Named<K extends InstructionOp> = Extract<Instruction, { op: K }> & {
  type: EntityType;
  key: string;
};

/**
 * How the project's expressions and queries are read. A name in a query is an attribute when the
 * project has it, so `renamed` counts for one this request has just renamed.
 */
async function referenceOptions(stage: Stage, renamed: string[] = []): Promise<ReferenceOptions> {
  return {
    ...stage.datasource.getExpressionOptions(),
    fql: {
      environments: stage.config.environments || [],
      attributes: [...(await stage.keys("attribute")), ...renamed],
    },
  };
}

/** The project's hash, combining every definition's kind, key and hash */
export async function projectHash(stage: Stage): Promise<string> {
  const lines: string[] = [];
  for (const type of ENTITY_TYPES) {
    for (const key of await stage.keys(type)) {
      lines.push(`${type}\t${key}\t${(await stage.hash(type, key)) ?? "unreadable"}`);
    }
  }
  return hashText(lines.join("\n"));
}

/**
 * Context values that do not fit their attributes, as `featurevisor evaluate` warns of them, read
 * from the staged project so an attribute the request created or changed counts
 */
async function contextWarnings(stage: Stage, context: Record<string, unknown> | undefined) {
  const attributes: Record<string, Attribute> = Object.create(null);
  for (const key of Object.keys(context ?? {})) {
    try {
      if (await stage.exists("attribute", key)) {
        attributes[key] = (await stage.read("attribute", key)) as Attribute;
      }
    } catch {
      // an unreadable attribute is lint's to report
    }
  }
  if (!Object.keys(attributes).length) return [];
  const schemas: Record<string, Schema> = Object.create(null);
  for (const key of await stage.keys("schema")) {
    try {
      schemas[key] = (await stage.read("schema", key)) as Schema;
    } catch {
      // as above
    }
  }
  return getContextWarnings(context, attributes, schemas);
}

/** An SDK warning or error, naming the definition it is about rather than the one evaluated */
function sdkWarning(
  { code, message, details = {} }: FeaturevisorDiagnostic,
  type: EntityType,
  key: string,
): InstructionIssue {
  const feature = typeof details.featureKey === "string" ? details.featureKey : undefined;
  const variable = typeof details.variableKey === "string" ? details.variableKey : undefined;
  const named = feature ? describe("feature", feature, true) : undefined;
  const worded =
    code === "deprecated_feature" && named
      ? `${named} is deprecated.`
      : code === "feature_not_found" && named
        ? `${named}, which this evaluation reads, is not in the datafile built for it.`
        : code === "deprecated_variable" && variable
          ? `${feature ? `Variable "${variable}" of feature "${feature}"` : describe("variable", variable, true)} is deprecated.`
          : message;
  return {
    code,
    message: worded,
    ...(feature
      ? reference("feature", feature)
      : variable
        ? reference("variable", variable)
        : reference(type, key)),
  };
}

async function existing(stage: Stage, type: EntityType, key: string, ifMatch?: string) {
  if (!(await stage.exists(type, key))) {
    throw notFound(type, key, suggestKey(key, await stage.keys(type)));
  }
  if (ifMatch === undefined) return;
  // guards compare with the definition as it was read, before this request
  const before = (await stage.source(type, key)).hash;
  if (before !== ifMatch) {
    throw new InstructionError(
      "conflict",
      `${describe(type, key, true)} changed since it was read. Read it again, then retry with its new hash.`,
      { ...reference(type, key), details: { expected: ifMatch, actual: before } },
    );
  }
}

async function free(stage: Stage, type: EntityType, key: string) {
  stage.checkKey(type, key);
  if (await stage.exists(type, key)) {
    throw new InstructionError(
      "already_exists",
      `${describe(type, key, true)} already exists.`,
      reference(type, key),
    );
  }
}

/** What a project is, and with a Set or none needed, its hash and counts */
export function describeProject(
  config: ProjectConfig,
  sets: string[] | false,
  atomic: boolean,
  details?: { hash: string; set?: string; counts: Partial<Record<EntityType, number>> },
): DescribeResult {
  return {
    version: 1,
    ops: OPS,
    ...(details ? { hash: details.hash } : {}),
    ...(details?.set ? { set: details.set } : {}),
    sets,
    environments: Array.isArray(config.environments) ? config.environments : false,
    tags: config.tags,
    namespaceCharacter: config.namespaceCharacter,
    extension: (config.parser as CustomParser).extension,
    conditionExpressions: config.conditionExpressions === true,
    atomic,
    ...(details ? { counts: details.counts } : {}),
  };
}

function matchesWhere(value: unknown, where: Record<string, unknown>) {
  return Object.entries(where).every(([pointer, expected]) => {
    const found = readPointer(value, pointer);
    if (!found.found) return false;
    if (jsonEqual(found.value, expected)) return true;
    return Array.isArray(found.value) && found.value.some((item) => jsonEqual(item, expected));
  });
}

/** Each location once, in the order found */
function unique(locations: ReferenceLocation[]): ReferenceLocation[] {
  return [...new Map(locations.map((location) => [JSON.stringify(location), location])).values()];
}

/** A place in a definition's value, with list items named by key where they can be */
const at = (named: ReturnType<typeof reference>, value: unknown, path: (string | number)[]) =>
  ({ ...named, path: keyedPointer(value, path) }) as ReferenceLocation;

async function written(stage: Stage, type: EntityType, key: string, extra = {}) {
  return { ...reference(type, key), ...extra, hash: (await stage.hash(type, key))! };
}

/** Each operation, given its instruction with the kind and key it names */
const OPERATIONS: {
  [K in InstructionOp]: (instruction: Named<K>, context: OperationContext) => Promise<unknown>;
} = {
  async describe(_instruction, { stage, set, sets }) {
    const counts: Partial<Record<EntityType, number>> = {};
    for (const type of ENTITY_TYPES) counts[type] = (await stage.keys(type)).length;
    return describeProject(stage.config, sets, stage.fileBacked, {
      hash: await projectHash(stage),
      set,
      counts,
    });
  },

  async list(instruction, { stage, warnings }) {
    const kinds =
      instruction.type === undefined ? undefined : ([] as string[]).concat(instruction.type);
    const globs =
      instruction.keys === undefined
        ? undefined
        : ([] as string[]).concat(instruction.keys).map(glob);
    const items = [];
    for (const type of ENTITY_TYPES) {
      if (kinds && !kinds.includes(type)) continue;
      for (const key of await stage.keys(type)) {
        if (globs && !globs.some((pattern) => pattern.test(key))) continue;
        const hash = (await stage.hash(type, key)) ?? "";
        if (!instruction.where && !instruction.values) {
          items.push({ ...reference(type, key), hash });
          continue;
        }
        let value: unknown;
        try {
          value = await stage.read(type, key);
        } catch (error) {
          if (!(error instanceof InstructionError) || error.code !== "read_failed") throw error;
          warnings.push({ code: error.code, message: error.message, ...error.extra });
          continue;
        }
        if (instruction.where && !matchesWhere(value, instruction.where)) continue;
        items.push({ ...reference(type, key), hash, ...(instruction.values ? { value } : {}) });
      }
    }
    return { items };
  },

  async read({ type, key, path }, { stage }) {
    await existing(stage, type, key);
    let value = await stage.read(type, key);
    if (path !== undefined) {
      try {
        value = getPointer(value, path);
      } catch (error) {
        if (!(error instanceof PointerError)) throw error;
        throw new InstructionError("not_found", error.message, {
          ...reference(type, key),
          path: error.path,
        });
      }
    }
    return {
      ...reference(type, key),
      hash: (await stage.hash(type, key))!,
      ...(stage.fileBacked ? { file: await stage.file(type, key) } : {}),
      ...(path !== undefined ? { path } : {}),
      value,
    };
  },

  async references({ type, key }, { stage }) {
    // a misspelt key would otherwise answer that nothing uses it
    await existing(stage, type, key);
    const options = await referenceOptions(stage);
    const value = await stage.read(type, key);
    const uses = unique(
      referencesIn(type, value, options).map((found) =>
        at(reference(found.type, found.key), value, found.path),
      ),
    );
    const usedBy: ReferenceLocation[] = [];
    for (const referrer of ENTITY_TYPES) {
      for (const referrerKey of await stage.keys(referrer)) {
        if (referrer === type && referrerKey === key) continue;
        let referrerValue: unknown;
        try {
          referrerValue = await stage.read(referrer, referrerKey);
        } catch {
          continue; // an unreadable definition is lint's to report
        }
        const found = referencesIn(referrer, referrerValue, options).filter(
          (reference) => reference.type === type && reference.key === key,
        );
        usedBy.push(
          ...unique(
            found.map((each) => at(reference(referrer, referrerKey), referrerValue, each.path)),
          ),
        );
      }
    }
    return { ...reference(type, key), uses, usedBy };
  },

  async lint(instruction, { stage }) {
    const entity = entityOf(instruction);
    if (entity) await existing(stage, entity.type, entity.key);
    const result = await lintProject(
      {
        rootDirectoryPath: stage.deps.rootDirectoryPath,
        projectConfig: stage.config,
        datasource: stage.datasource,
        options: {},
      },
      {
        json: true,
        ...(entity
          ? {
              entityType: entity.type,
              keyPattern: `^${entity.key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`,
            }
          : {}),
      },
    );
    return {
      valid: !result.hasError,
      errors: await lintIssues(result.errors, stage),
      warnings: await lintIssues(result.warnings || [], stage),
    };
  },

  async evaluate({ type, key, environment, target, context }, { stage, index, warnings }) {
    await existing(stage, type, key);
    const config = stage.config;
    const environments = Array.isArray(config.environments) ? config.environments : [];
    if (environments.length && environment === undefined) {
      throw new InstructionError(
        "invalid_request",
        `This project has environments, so "evaluate" needs one of ${environments.map((name) => `"${name}"`).join(", ")}.`,
      );
    }
    if (environment !== undefined && !environments.includes(environment)) {
      throw new InstructionError(
        "invalid_request",
        environments.length
          ? `Unknown environment "${environment}".${suggestKey(environment, environments) || ` The environments are ${environments.join(", ")}.`}`
          : `This project has no environments, so "evaluate" takes none.`,
      );
    }
    if (target !== undefined) await existing(stage, "target", target);

    let datafile;
    try {
      [{ datafile }] = await buildRuntimeDatafiles(
        {
          rootDirectoryPath: stage.deps.rootDirectoryPath,
          projectConfig: config,
          datasource: stage.datasource,
          options: {},
        },
        { environment: environment ?? false, target, revision: "instructions" },
      );
    } catch (error) {
      throw new InstructionError(
        "evaluate_failed",
        `The project could not be built to evaluate: ${error instanceof Error ? error.message : String(error)} Lint it to see why.`,
      );
    }

    for (const warning of await contextWarnings(stage, context)) {
      warnings.push({
        code: "context_value_mismatch",
        message: warning.message,
        path: formatPointer(["instructions", index, "context", ...warning.path]),
        instruction: index,
      });
    }

    // the SDK is the authority on evaluation, as `featurevisor evaluate` uses it
    const { createFeaturevisor } =
      require("@featurevisor/sdk") as typeof import("@featurevisor/sdk");
    const reported = new Set<string>();
    const f = createFeaturevisor({
      datafile,
      logLevel: "warn",
      onDiagnostic: (diagnostic) => {
        // the result's reasons already say when the feature has no variations or is not built
        if (diagnostic.code === "no_variations") return;
        if (
          diagnostic.code === "feature_not_found" &&
          type === "feature" &&
          diagnostic.details?.featureKey === key
        )
          return;
        // every getter, and every evaluation asking why, evaluates afresh and warns again
        const warning = { ...sdkWarning(diagnostic, type, key), instruction: index };
        const id = JSON.stringify(warning);
        if (reported.has(id)) return;
        reported.add(id);
        warnings.push(warning);
      },
    });
    const evaluationContext = (context ?? {}) as Parameters<typeof f.isEnabled>[1];
    /**
     * Values come from the getters an app calls, and why from evaluating again. Only what names
     * the authored definition is kept: a variable override's index counts the compiled overrides,
     * not the file's. Where evaluating throws, the getters have reported it and given their
     * default, so the reason is "error".
     */
    const why = (evaluate: () => Evaluation): EvaluationDetails => {
      try {
        const { reason, ruleKey, forceIndex, bucketValue } = evaluate();
        return {
          reason,
          ...(ruleKey !== undefined ? { ruleKey } : {}),
          ...(forceIndex !== undefined ? { forceIndex } : {}),
          ...(bucketValue !== undefined ? { bucketValue } : {}),
        };
      } catch {
        return { reason: "error" };
      }
    };
    if (type === "variable") {
      return {
        variable: key,
        value: f.getVariable(key, evaluationContext),
        evaluation: why(() => f.evaluateVariable(key, evaluationContext)),
      };
    }
    const variables: Record<string, unknown> = {};
    const variableDetails: Record<string, EvaluationDetails> = {};
    for (const variable of f.getVariableKeys(key)) {
      variables[variable] = f.getVariable(key, variable, evaluationContext);
      variableDetails[variable] = why(() => f.evaluateVariable(key, variable, evaluationContext));
    }
    return {
      feature: key,
      enabled: f.isEnabled(key, evaluationContext),
      variation: f.getVariation(key, evaluationContext),
      variables,
      evaluations: {
        flag: why(() => f.evaluateFlag(key, evaluationContext)),
        variation: why(() => f.evaluateVariation(key, evaluationContext)),
        variables: variableDetails,
      },
    };
  },

  async create({ type, key, value }, { stage, index }) {
    await free(stage, type, key);
    await stage.write(type, key, value, index);
    return written(stage, type, key);
  },

  async replace({ type, key, value, ifMatch }, { stage, index }) {
    await existing(stage, type, key, ifMatch);
    await stage.write(type, key, value, index);
    return written(stage, type, key);
  },

  async update({ type, key, patch, ifMatch }, { stage, index }) {
    await existing(stage, type, key, ifMatch);
    let value: unknown;
    try {
      value = applyPatch(await stage.read(type, key), patch);
    } catch (error) {
      if (!(error instanceof PatchError)) throw error;
      throw new InstructionError(error.code, error.message, {
        ...reference(type, key),
        path: error.path,
        details: { operation: error.operation },
      });
    }
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new InstructionError(
        "invalid_value",
        `A definition's value is an object, so the patch cannot replace it with ${JSON.stringify(value)}.`,
        reference(type, key),
      );
    }
    await stage.write(type, key, value, index);
    return written(stage, type, key);
  },

  async delete({ type, key, ifMatch }, { stage, index }) {
    await existing(stage, type, key, ifMatch);
    await stage.delete(type, key, index);
    return reference(type, key);
  },

  async rename({ type, key, to, ifMatch, updateReferences }, { stage, index, warnings }) {
    await existing(stage, type, key, ifMatch);
    await free(stage, type, to);
    await stage.write(type, to, await stage.read(type, key), index, { template: { type, key } });
    await stage.delete(type, key, index);
    stage.renamed(type, key, to);

    const updated: ReturnType<typeof reference>[] = [];
    if (updateReferences !== false) {
      const options = await referenceOptions(stage, type === "attribute" ? [key] : []);
      for (const referrer of ENTITY_TYPES) {
        for (const referrerKey of await stage.keys(referrer)) {
          let current: unknown;
          try {
            current = await stage.read(referrer, referrerKey);
          } catch {
            continue;
          }
          const next = renameReferences(referrer, current, { type, from: key, to }, options);
          if (next !== undefined) {
            await stage.write(referrer, referrerKey, next, index);
            updated.push(reference(referrer, referrerKey));
          }
          const named = reference(referrer, referrerKey);
          const refersTo = (value: unknown) =>
            referencesIn(referrer, value, options).some(
              (found) => found.type === type && found.key === key,
            );
          if (referrer === "query" && next === undefined && refersTo(current)) {
            warnings.push({
              code: "query_reference",
              message: `Query "${referrerKey}" names "${key}", and FQL would not read "${to}" as the same ${type} there. Change the query by hand.`,
              ...named,
              path: "/query",
              instruction: index,
            });
          }
          for (const found of referrer === "target" ? patternsMatching(current, type, key) : []) {
            const path = keyedPointer(current, found);
            warnings.push({
              code: "pattern_reference",
              message: `Target "${referrerKey}" selects "${key}" with the pattern at ${path}, which a rename cannot rewrite. Check it still selects "${to}".`,
              ...named,
              path,
              instruction: index,
            });
          }
          if (
            (referrer === "test" || referrer === "scenario") &&
            matrixMentions(next ?? current, key)
          ) {
            warnings.push({
              code: "matrix_reference",
              message: `A matrix in ${describe(referrer, referrerKey)} mentions "${key}", which a rename does not rewrite. Update it if it names the renamed ${type}.`,
              ...named,
              instruction: index,
            });
          }
        }
      }
    }
    if (type === "feature") {
      warnings.push({
        code: "rename_rebuckets",
        message: `Users are bucketed by feature key, so "${to}" allocates users afresh: they may see a different variation, and a partial rollout reaches different users.`,
        feature: to,
        instruction: index,
      });
    }
    return { ...(await written(stage, type, to, { from: key })), updated };
  },

  async copy({ type, key, to, ifMatch }, { stage, index }) {
    await existing(stage, type, key, ifMatch);
    await free(stage, type, to);
    await stage.write(type, to, await stage.read(type, key), index, { template: { type, key } });
    return written(stage, type, to, { from: key });
  },
};

/** Runs one instruction against the stage, and returns its result */
export function runOperation(
  instruction: Instruction,
  context: OperationContext,
): Promise<InstructionResult> {
  const run = OPERATIONS[instruction.op] as (
    named: object,
    context: OperationContext,
  ) => Promise<unknown>;
  return run(
    { ...(instruction as object), ...entityOf(instruction) },
    context,
  ) as Promise<InstructionResult>;
}
