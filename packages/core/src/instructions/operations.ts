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
import { InstructionError, describe, reference } from "./errors";
import { hashText } from "./hash";
import { PatchError, applyPatch } from "./patch";
import { PointerError, getPointer, keyedPointer, readPointer } from "./pointer";
import { ENTITY_TYPES, OPS, entityOf } from "./request";
import type { Stage } from "./stage";
import { brief, clone, isObject, jsonEqual, notJson } from "./values";

/**
 * What only some operations need, loaded by the first that does: lint, the builder, the test runner
 * and the reader of queries each take longer to load than most reads take to run.
 */
const modules = {
  datafile: () => require("./datafile") as typeof import("./datafile"),
  evaluate: () => require("./evaluate") as typeof import("./evaluate"),
  references: () => require("./references") as typeof import("./references"),
  specs: () => require("./specs") as typeof import("./specs"),
  targeting: () => require("../targeting") as typeof import("../targeting"),
  usages: () => require("./usages") as typeof import("./usages"),
  validate: () => require("./validate") as typeof import("./validate"),
};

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
    ops: [...OPS],
    sets,
    extension: parser.extension,
    atomic: fileBacked,
    config: Object.fromEntries(
      settings.map((name) => [name, clone(config[name])]),
    ) as unknown as DescribedConfig,
  };
}

/** One hash for all that decides what a request does: every definition, and the settings they follow */
export async function projectHash(stage: Stage): Promise<string> {
  const { config } = describeProject(stage, false);
  return hashText(JSON.stringify([config, await stage.hashOf(ENTITY_TYPES)]));
}

/** What the pointers of a `where` found in all that was looked at, as one that is misspelt finds nothing */
class Lookups {
  private readonly found = new Set<string>();
  private readonly closest = new Map<string, string>();

  matches(value: unknown, where: Record<string, unknown>) {
    return Object.entries(where).every(([pointer, expected]) => {
      const found = readPointer(value, pointer);
      if (found.found === false) {
        if (/ Did you mean "/.test(found.reason)) this.closest.set(pointer, found.reason);
        return expected === null;
      }
      this.found.add(pointer);
      if (jsonEqual(found.value, expected)) return true;
      return Array.isArray(found.value) && found.value.some((item) => jsonEqual(item, expected));
    });
  }

  /** Why nothing, or for `null` everything, matched a pointer that no definition has */
  misspelt() {
    return [...this.closest].filter(([pointer]) => !this.found.has(pointer));
  }
}

/** What each pointer finds in a value, without those that find nothing */
function pick(value: unknown, pointers: string[]) {
  return Object.fromEntries(
    pointers.flatMap((pointer) => {
      const found = readPointer(value, pointer);
      return found.found ? [[pointer, found.value]] : [];
    }),
  );
}

async function written(stage: Stage, type: EntityType, key: string) {
  return { ...reference(type, key), hash: (await stage.hash(type, key))! };
}

/** Writes a definition whole, by what it says or by the text of its file */
async function put(
  { type, key, value, source }: Named<"create"> | Named<"replace">,
  { stage, index }: OperationContext,
) {
  if (source === undefined) await stage.write(type, key, value, index);
  else await stage.writeSource(type, key, source, index);
  return written(stage, type, key);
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

  async list({ type: kinds, keys, where, values, references }, { stage, index, warnings }) {
    const { matchesFeaturePatterns } = modules.targeting();
    const graph = references ? await modules.usages().allReferences(stage) : undefined;
    const items: InstructionResult<"list">["items"] = [];
    const lookups = new Lookups();
    for (const type of ENTITY_TYPES) {
      if (kinds !== undefined && ![kinds].flat().includes(type)) continue;
      for (const key of await stage.keys(type)) {
        if (keys && !matchesFeaturePatterns(key, keys)) continue;
        if (!(await stage.exists(type, key))) continue;
        let value: unknown;
        try {
          if (where || values || references) value = await stage.read(type, key);
        } catch (error) {
          stage.passOver(error);
          continue;
        }
        if (where && !lookups.matches(value, where)) continue;
        items.push({
          ...reference(type, key),
          hash: (await stage.hash(type, key)) ?? "",
          ...(values === true ? { value } : {}),
          ...(Array.isArray(values) ? { values: pick(value, values) } : {}),
          ...graph?.(type, key),
        });
      }
    }
    for (const [path, message] of lookups.misspelt()) {
      warnings.push({ code: "unknown_path", message, path, instruction: index });
    }
    return { items };
  },

  async read({ type, key, path, source }, { stage }) {
    await stage.expect(type, key);
    let value: unknown;
    try {
      value = await stage.read(type, key);
      if (path !== undefined) value = getPointer(value, path);
    } catch (error) {
      if (error instanceof PointerError) {
        throw new InstructionError("not_found", error.message, {
          ...reference(type, key),
          path: error.path,
        });
      }
      // its text can be read all the same, to be corrected and given back, unless nothing can open it
      if (!source || !(await stage.hash(type, key))) throw error;
      stage.passOver(error);
    }
    return {
      ...reference(type, key),
      hash: (await stage.hash(type, key))!,
      ...(stage.fileBacked ? { file: await stage.file(type, key) } : {}),
      ...(path !== undefined ? { path } : {}),
      ...(value !== undefined ? { value } : {}),
      ...(source ? { source: await stage.sourceOf(type, key) } : {}),
    };
  },

  async references({ type, key }, { stage }) {
    // a misspelt key would otherwise answer that nothing uses it
    await stage.expect(type, key);
    const { usedBy, usesOf } = modules.usages();
    return {
      ...reference(type, key),
      uses: await usesOf(stage, type, key),
      usedBy: await usedBy(stage, type, key),
    };
  },

  async lint({ type, key }, { stage }) {
    if (type) await stage.expect(type, key);
    const { lintIssues, lintStaged } = modules.validate();
    const { hasError, errors, warnings = [] } = await lintStaged(stage, type, key);
    return {
      valid: !hasError,
      errors: await lintIssues(errors, stage),
      warnings: await lintIssues(warnings, stage),
    };
  },

  test: (instruction, context) => modules.specs().test(instruction, context),

  evaluate: (instruction, context) => modules.evaluate().evaluate(instruction, context),

  datafile: (instruction, context) => modules.datafile().datafile(instruction, context),

  async create(instruction, context) {
    await context.stage.expectFree(instruction.type, instruction.key);
    return put(instruction, context);
  },

  async replace(instruction, context) {
    await context.stage.expect(instruction.type, instruction.key, instruction.ifMatch);
    return put(instruction, context);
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
        details: { operation: error.operation, ...error.found },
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
      const { matrixMentions, patternsLeft, renameReferences, takenPlace } = modules.references();
      const { referenceOptions } = modules.usages();
      const options = await referenceOptions(stage, type === "attribute" ? [key] : []);
      const renamed = { type, from: key, to };
      for await (const { type: kind, key: name, value } of stage.definitions(ENTITY_TYPES, key)) {
        const referrer = reference(kind, name);
        const taken = takenPlace(kind, value, renamed, options);
        if (taken) {
          const path = keyedPointer(value, taken);
          throw new InstructionError(
            "already_exists",
            `${describe(kind, name, true)} has both "${key}" and "${to}" at ${path}, so renaming one would lose the other. Remove one of them first.`,
            { ...referrer, path },
          );
        }
        const next = renameReferences(kind, value, renamed, options);
        if (next !== undefined) {
          await stage.write(kind, name, next, index);
          updated.push(referrer);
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
        for (const found of patternsLeft(value, renamed)) {
          const path = keyedPointer(value, found);
          warn(
            "pattern_reference",
            reference("target", target),
            `The pattern at ${path} of target "${target}" matches "${key}" and not "${to}", so what the target has changes. Change the pattern if that is not meant.`,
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
