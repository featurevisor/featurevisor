import type {
  DescribeResult,
  DescribedConfig,
  EntityReference,
  EntityType,
  Instruction,
  InstructionIssue,
  InstructionOp,
  InstructionResult,
} from "@featurevisor/types";

import type { ProjectConfig } from "../config";
import { matchesFeaturePatterns, normalizeOptionValues } from "../targeting";
import { InstructionError, describe, reference } from "./errors";
import { evaluate } from "./evaluate";
import { hashText } from "./files";
import { PatchError, applyPatch } from "./patch";
import { PointerError, getPointer, keyedPointer, readPointer } from "./pointer";
import { matrixMentions, patternsMatching, referencesIn, renameReferences } from "./references";
import { ENTITY_TYPES, OPS, entityOf } from "./request";
import { test } from "./specs";
import type { Stage } from "./stage";
import { referenceOptions, usedBy, usesOf } from "./usages";
import { brief, isObject, jsonEqual, notJson } from "./values";
import { lintIssues, lintStaged } from "./validate";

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
export type Named<K extends InstructionOp> = Extract<Instruction, { op: K }> & {
  type: EntityType;
  key: string;
};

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

/** The settings that decide what a valid definition is and how it is written, without paths or code */
const AUTHORING_SETTINGS: readonly (keyof ProjectConfig & keyof DescribedConfig)[] = [
  "environments",
  "inheritEnvironments",
  "requireRulesIn",
  "requireOverridesIn",
  "tags",
  "namespaceCharacter",
  "reservedKeys",
  "defaultBucketBy",
  "metadataSchema",
  "requireMetadataIn",
  "conditionExpressions",
  "simplifyConditions",
  "allowedConditions",
  "disallowOperators",
  "schemaMessagePattern",
  "schemaInput",
  "allowFeatureAndVariableKeyCollisions",
  "requireOverrideKeysInFeatures",
  "enforceCatchAllRule",
  "maxVariableStringLength",
  "maxVariableArrayStringifiedLength",
  "maxVariableObjectStringifiedLength",
  "maxVariableJSONStringifiedLength",
  "promotionFlows",
];

/** What a project is, which a project with Sets says without choosing one */
export function describeProject(
  { config, parser, fileBacked }: Stage,
  sets: string[] | false,
): DescribeResult {
  const settings = AUTHORING_SETTINGS.filter((name) => config[name] !== undefined);
  return {
    version: 1,
    ops: OPS,
    sets,
    extension: parser.extension,
    atomic: fileBacked,
    config: Object.fromEntries(
      settings.map((name) => [name, config[name]]),
    ) as unknown as DescribedConfig,
  };
}

function matchesWhere(value: unknown, where: Record<string, unknown>) {
  return Object.entries(where).every(([pointer, expected]) => {
    const found = readPointer(value, pointer);
    if (!found.found) return expected === null;
    if (jsonEqual(found.value, expected)) return true;
    return Array.isArray(found.value) && found.value.some((item) => jsonEqual(item, expected));
  });
}

async function written(stage: Stage, type: EntityType, key: string) {
  return { ...reference(type, key), hash: (await stage.hash(type, key))! };
}

/** Each operation, given its instruction with the kind and key it names */
const OPERATIONS: {
  [K in InstructionOp]: (
    instruction: Named<K>,
    context: OperationContext,
  ) => Promise<InstructionResult<K>>;
} = {
  async describe(_instruction, { stage, set, sets }) {
    const counts: Partial<Record<EntityType, number>> = {};
    for (const type of ENTITY_TYPES) counts[type] = (await stage.keys(type)).length;
    return {
      ...describeProject(stage, sets),
      hash: await projectHash(stage),
      ...(set !== undefined ? { set } : {}),
      counts,
    };
  },

  async list(instruction, { stage, warnings }) {
    const kinds: readonly string[] =
      instruction.type === undefined ? ENTITY_TYPES : normalizeOptionValues(instruction.type);
    const items: InstructionResult<"list">["items"] = [];
    for (const type of ENTITY_TYPES) {
      if (!kinds.includes(type)) continue;
      for (const key of await stage.keys(type)) {
        if (instruction.keys && !matchesFeaturePatterns(key, instruction.keys)) continue;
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
    await stage.expect(type, key);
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
    await stage.expect(type, key);
    return {
      ...reference(type, key),
      uses: await usesOf(stage, type, key),
      usedBy: await usedBy(stage, type, key),
    };
  },

  async lint({ type, key }, { stage }) {
    if (type) await stage.expect(type, key);
    const { hasError, errors, warnings = [] } = await lintStaged(stage, type, key);
    return {
      valid: !hasError,
      errors: await lintIssues(errors, stage),
      warnings: await lintIssues(warnings, stage),
    };
  },

  test,

  evaluate,

  async create({ type, key, value }, { stage, index }) {
    await stage.expectFree(type, key);
    await stage.write(type, key, value, index);
    return written(stage, type, key);
  },

  async replace({ type, key, value, ifMatch }, { stage, index }) {
    await stage.expect(type, key, ifMatch);
    await stage.write(type, key, value, index);
    return written(stage, type, key);
  },

  async update({ type, key, patch, ifMatch }, { stage, index }) {
    await stage.expect(type, key, ifMatch);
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
    if (!isObject(value)) {
      throw new InstructionError(
        "invalid_value",
        `A definition's value is an object, so the patch cannot replace it with ${brief(value)}.`,
        reference(type, key),
      );
    }
    // each value in the patch is JSON, but together they may go deeper than a request's may
    const unfit = notJson(value);
    if (unfit) {
      throw new InstructionError(
        "invalid_value",
        `The patch makes a value that ${unfit.why}.`,
        reference(type, key),
      );
    }
    await stage.write(type, key, value, index);
    return written(stage, type, key);
  },

  async delete({ type, key, ifMatch }, { stage, index }) {
    await stage.expect(type, key, ifMatch);
    await stage.delete(type, key, index);
    return reference(type, key);
  },

  async rename({ type, key, to, ifMatch, updateReferences }, { stage, index, warnings }) {
    await stage.expect(type, key, ifMatch);
    await stage.expectFree(type, to, key);
    await stage.write(type, to, await stage.read(type, key), index, { template: { type, key } });
    await stage.renamed(type, key, to, index);

    const warn = (code: string, about: EntityReference, message: string, path?: string) =>
      warnings.push({ code, message, ...about, ...(path ? { path } : {}), instruction: index });
    const updated: EntityReference[] = [];
    if (updateReferences !== false) {
      const options = await referenceOptions(stage, type === "attribute" ? [key] : []);
      const renamed = { type, from: key, to };
      for await (const { type: kind, key: name, value } of stage.definitions(ENTITY_TYPES, key)) {
        const referrer = reference(kind, name);
        const next = renameReferences(kind, value, renamed, options);
        if (next !== undefined) {
          await stage.write(kind, name, next, index);
          updated.push(referrer);
        } else if (
          kind === "query" &&
          referencesIn(kind, value, options).some((each) => each.type === type && each.key === key)
        ) {
          warn(
            "query_reference",
            referrer,
            `Query "${name}" names "${key}", and FQL would not read "${to}" as the same ${type} there. Change the query by hand.`,
            "/query",
          );
        }
        if ((kind === "test" || kind === "scenario") && matrixMentions(next ?? value, key)) {
          warn(
            "matrix_reference",
            referrer,
            `A matrix in ${describe(kind, name)} mentions "${key}", which a rename does not rewrite. Update it if it names the renamed ${type}.`,
          );
        }
      }
      // a pattern selects a key without naming it
      for await (const { key: target, value } of stage.definitions(["target"])) {
        for (const found of patternsMatching(value, type, key)) {
          const path = keyedPointer(value, found);
          warn(
            "pattern_reference",
            reference("target", target),
            `Target "${target}" selects "${key}" with the pattern at ${path}, which a rename cannot rewrite. Check it still selects "${to}".`,
            path,
          );
        }
      }
    }
    if (type === "feature") {
      warn(
        "rename_rebuckets",
        reference(type, to),
        `Users are bucketed by feature key, so "${to}" allocates users afresh: they may see a different variation, and a partial rollout reaches different users.`,
      );
    }
    return { ...(await written(stage, type, to)), from: key, updated };
  },

  async copy({ type, key, to, ifMatch }, { stage, index }) {
    await stage.expect(type, key, ifMatch);
    await stage.expectFree(type, to);
    await stage.write(type, to, await stage.read(type, key), index, { template: { type, key } });
    return { ...(await written(stage, type, to)), from: key };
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
  ) => Promise<InstructionResult>;
  return run({ ...instruction, ...entityOf(instruction) }, context);
}
