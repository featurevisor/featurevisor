import type {
  Attribute,
  EntityType,
  EvaluationDetails,
  InstructionIssue,
  InstructionResult,
  Schema,
} from "@featurevisor/types";
import type { Evaluation, FeaturevisorDiagnostic } from "@featurevisor/sdk";

import { getContextWarnings } from "../linter/contextWarnings";
import { buildStaged } from "./datafile";
import { describe, reference } from "./errors";
import type { Named, OperationContext } from "./operations";
import { formatPointer } from "./pointer";
import type { Stage } from "./stage";

/**
 * Evaluating a feature or global variable from the staged project, with the SDK an app would use,
 * so an answer and its reasons are the SDK's own.
 */

/**
 * Context values that do not fit their attributes, as `featurevisor evaluate` warns of them, read
 * from the staged project so an attribute the request created or changed counts
 */
async function contextWarnings(stage: Stage, context: Record<string, unknown>) {
  const { attributes, schemas } = await stage.derive("attributes and schemas", async () => {
    const attributes: Record<string, Attribute> = Object.create(null);
    const schemas: Record<string, Schema> = Object.create(null);
    for await (const { type, key, value } of stage.definitions(["attribute", "schema"])) {
      if (type === "attribute") attributes[key] = value as Attribute;
      else schemas[key] = value as Schema;
    }
    return { attributes, schemas };
  });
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

/**
 * Why the SDK gave a value. Only what names the authored definition is kept: a variable override's
 * index counts the compiled overrides, not the file's. Where evaluating throws, the getters have
 * reported it and given their default, so the reason is "error".
 */
function why(evaluate: () => Evaluation): EvaluationDetails {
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
}

export async function evaluate(
  { type, key, environment, target, context = {} }: Named<"evaluate">,
  { stage, index, warnings }: OperationContext,
): Promise<InstructionResult<"evaluate">> {
  await stage.expect(type, key);
  const datafile = await buildStaged(stage, "evaluate", { environment, target });

  for (const { message, path } of await contextWarnings(stage, context)) {
    warnings.push({
      code: "context_value_mismatch",
      message,
      path: formatPointer(["instructions", index, "context", ...path]),
      instruction: index,
    });
  }

  const { createFeaturevisor } = require("@featurevisor/sdk") as typeof import("@featurevisor/sdk");
  const reported = new Set<string>();
  const f = createFeaturevisor({
    datafile,
    logLevel: "warn",
    onDiagnostic: (diagnostic) => {
      // the result's reasons already say when the feature has no variations or is not built
      const { code, details } = diagnostic;
      if (code === "no_variations") return;
      if (code === "feature_not_found" && type === "feature" && details?.featureKey === key) return;
      // every getter, and every evaluation asking why, evaluates afresh and warns again
      const warning = { ...sdkWarning(diagnostic, type, key), instruction: index };
      const id = JSON.stringify(warning);
      if (reported.has(id)) return;
      reported.add(id);
      warnings.push(warning);
    },
  });

  // values come from the getters an app calls, and why from evaluating again
  const user = context as Parameters<typeof f.isEnabled>[1];
  if (type === "variable") {
    return {
      variable: key,
      value: f.getVariable(key, user),
      evaluation: why(() => f.evaluateVariable(key, user)),
    };
  }
  const variables: Record<string, unknown> = {};
  const variableDetails: Record<string, EvaluationDetails> = {};
  for (const variable of f.getVariableKeys(key)) {
    variables[variable] = f.getVariable(key, variable, user);
    variableDetails[variable] = why(() => f.evaluateVariable(key, variable, user));
  }
  return {
    feature: key,
    enabled: f.isEnabled(key, user),
    variation: f.getVariation(key, user),
    variables,
    evaluations: {
      flag: why(() => f.evaluateFlag(key, user)),
      variation: why(() => f.evaluateVariation(key, user)),
      variables: variableDetails,
    },
  };
}
