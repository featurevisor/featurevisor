import type { AttributeCondition, Conditions, Context, DatafileContent } from "@featurevisor/types";
import {
  allConditionsAreMatched,
  createFeaturevisor,
  getRequiredVariableValueAtPath,
} from "@featurevisor/sdk";
import { getConditionReferences, parseConditions } from "../datasource/conditions";
import { prepareSegmentEvaluations } from "../tester/segments";
const own = (value: object, key: PropertyKey) => Object.prototype.hasOwnProperty.call(value, key);

export interface ConditionProbeNode {
  kind: "and" | "or" | "not" | "leaf";
  leafKind?: "attribute" | "segment" | "feature" | "variable" | "wildcard";
  passed: boolean;
  reliable: boolean;
  children?: ConditionProbeNode[];
  attribute?: string;
  segment?: string;
  feature?: string;
  variable?: string;
  path?: (string | number)[];
  operandPresent?: boolean;
  operand?: unknown;
  operator?: string;
  expectedPresent?: boolean;
  expected?: unknown;
  /** Where the expected value was read, for a comparison with `valueFrom`, such as `variable plans`. */
  expectedFrom?: string;
  regexFlags?: string;
  error?: string;
}

export interface ConditionsProbe {
  scope: "root" | "rule" | "force";
  key?: string;
  index?: number;
  passed: boolean;
  expression: ConditionProbeNode;
  reliable: boolean;
}

/** What a `valueFrom` reads, in words, such as `variable freeShipping.threshold at pro`. */
export function describeRead(from: unknown): string {
  if (!from || typeof from !== "object") return String(from);
  const read = from as Record<string, unknown>;
  if (typeof read.attribute === "string") return `attribute ${read.attribute}`;
  if (typeof read.input === "string") return `input ${read.input}`;
  const path = Array.isArray(read.path) ? read.path.map(String).join(".") : read.path;
  const feature = typeof read.feature === "string" ? `${read.feature}.` : "";
  return `variable ${feature}${String(read.variable)}${path ? ` at ${path}` : ""}`;
}

/** The value at an attribute's dotted path in a context, or undefined. */
function valueAt(context: Context, attribute: string): unknown {
  let value: unknown = context;
  for (const part of attribute.split(".")) {
    value =
      value !== null && typeof value === "object" && own(value, part)
        ? (value as Record<string, unknown>)[part]
        : undefined;
  }
  return value;
}

/** What a leaf compares with: its literal value, or what its `valueFrom` read and where. */
function expectedOf(
  item: object,
  other: { value: unknown; from: string } | undefined,
): Pick<ConditionProbeNode, "expectedPresent" | "expected" | "expectedFrom"> {
  if (other)
    return {
      expectedPresent: other.value !== undefined,
      ...(other.value !== undefined && { expected: other.value }),
      expectedFrom: other.from,
    };
  return {
    expectedPresent: own(item, "value"),
    ...(own(item, "value") && { expected: (item as { value?: unknown }).value }),
  };
}

/** Supplementary checks of every leaf, not an SDK execution trace. */
export function probeConditions(
  datafile: DatafileContent,
  context: Context,
  conditions: Conditions,
): ConditionsProbe {
  const errors: string[] = [];
  const segmentKeys = getConditionReferences(conditions).segments;
  const pending = Array.from(segmentKeys);
  for (let index = 0; index < pending.length; index++) {
    const segment = datafile.segments[pending[index]];
    if (!segment) continue;
    for (const key of getConditionReferences(segment.conditions).segments) {
      if (!segmentKeys.has(key)) {
        segmentKeys.add(key);
        pending.push(key);
      }
    }
  }
  const prepared = prepareSegmentEvaluations(
    datafile,
    Object.fromEntries(
      pending
        .filter((key) => Object.prototype.hasOwnProperty.call(datafile.segments, key))
        .map((key) => [key, datafile.segments[key]]),
    ),
  );
  const sdk = createFeaturevisor({
    datafile: prepared.datafile,
    onDiagnostic: (entry) => {
      if (entry.level === "error") errors.push(entry.message);
    },
  });
  const active = new Set<string>();
  /**
   * What a `valueFrom` reads in this context, and where it came from in words. A variable with
   * no value is missing, as the SDK reads it, and a json variable's text is read as its value.
   */
  const readOther = (from: Record<string, unknown>): { value: unknown; from: string } => {
    if (typeof from.attribute === "string")
      return { value: valueAt(context, from.attribute), from: describeRead(from) };
    const variable = String(from.variable);
    const feature = typeof from.feature === "string" ? from.feature : undefined;
    const evaluation = feature
      ? sdk.evaluateVariable(feature, variable, context)
      : sdk.evaluateVariable(variable, context);
    let value: unknown = evaluation.variableValue;
    const json =
      evaluation.variableSchema?.type === "json" ||
      (evaluation.variable as { type?: string } | undefined)?.type === "json";
    if (typeof value === "string" && json)
      try {
        value = JSON.parse(value);
      } catch {
        value = null;
      }
    if (from.path !== undefined)
      value = getRequiredVariableValueAtPath(value, from.path as (string | number)[]);
    const override = evaluation.variableOverrideKey;
    return {
      value,
      from: `${describeRead(from)}${override !== undefined ? `, override ${override}` : ""}`,
    };
  };
  /** Both reads compared as the SDK compares them, with its rule for a missing side. */
  const compareReads = (operator: string, operand: unknown, other: unknown) =>
    allConditionsAreMatched(
      { attribute: "operand", operator, valueFrom: { attribute: "other" } } as never,
      { operand, other } as Context,
      undefined,
      // A missing side is an answer, which the SDK says only at debug, not an error.
      (entry) => entry.level !== "debug" && errors.push(entry.message),
    );
  const compare = (condition: AttributeCondition, operand: unknown) =>
    allConditionsAreMatched(
      { ...condition, attribute: "operand" },
      { operand } as Context,
      undefined,
      (entry) => errors.push(entry.message),
    );
  const visit = (raw: Conditions): ConditionProbeNode => {
    const item = parseConditions(raw);
    if (
      Array.isArray(item) ||
      (typeof item === "object" && ("and" in item || "or" in item || "not" in item))
    ) {
      const kind = Array.isArray(item) || "and" in item ? "and" : "or" in item ? "or" : "not";
      const group = Array.isArray(item)
        ? item
        : "and" in item
          ? item.and
          : "or" in item
            ? item.or
            : item.not;
      const children = group.map(visit);
      return {
        kind,
        children,
        passed:
          children.length > 0 &&
          (kind === "and"
            ? children.every((child) => child.passed)
            : kind === "or"
              ? children.some((child) => child.passed)
              : !children.every((child) => child.passed)),
        reliable: children.every((child) => child.reliable),
      };
    }
    const before = errors.length;
    let details: Partial<ConditionProbeNode> = {};
    let passed = false;
    try {
      if (typeof item === "string") {
        if (item === "*") {
          details = { leafKind: "wildcard" };
          passed = true;
        } else {
          details = { leafKind: "segment", segment: item };
          const key = prepared.featureKeys.get(item);
          passed = key ? sdk.isEnabled(key, context) : false;
          const definition = datafile.segments[item];
          if (active.has(item)) errors.push("Circular segment dependency");
          else if (definition) {
            active.add(item);
            try {
              details.children = [visit(definition.conditions)];
            } finally {
              active.delete(item);
            }
          }
        }
      } else if ("variable" in item) {
        let operand: unknown = item.feature
          ? sdk.getVariable(item.feature, item.variable, context)
          : sdk.getVariable(item.variable, context);
        if (item.path !== undefined) operand = getRequiredVariableValueAtPath(operand, item.path);
        const other = item.valueFrom
          ? readOther(item.valueFrom as Record<string, unknown>)
          : undefined;
        passed = other
          ? compareReads(item.operator, operand, other.value)
          : compare({ ...item, attribute: "operand" }, operand);
        details = {
          leafKind: "variable",
          variable: item.variable,
          ...(item.feature !== undefined && { feature: item.feature }),
          ...(Array.isArray(item.path) && { path: item.path }),
          operandPresent: operand !== undefined,
          ...(operand !== undefined && { operand }),
          operator: item.operator,
          ...expectedOf(item, other),
          ...(item.regexFlags !== undefined && { regexFlags: item.regexFlags }),
        };
      } else if ("attribute" in item) {
        const operand = valueAt(context, item.attribute);
        const other = item.valueFrom
          ? readOther(item.valueFrom as Record<string, unknown>)
          : undefined;
        passed = other
          ? compareReads(item.operator, operand, other.value)
          : allConditionsAreMatched(item, context, undefined, (entry) =>
              errors.push(entry.message),
            );
        details = {
          leafKind: "attribute",
          attribute: item.attribute,
          operator: item.operator,
          operandPresent: operand !== undefined,
          ...(operand !== undefined && { operand }),
          ...expectedOf(item, other),
        };
      } else if ("feature" in item) {
        const enabled = sdk.isEnabled(item.feature, context);
        const variation =
          item.variation !== undefined ? sdk.getVariation(item.feature, context) : undefined;
        passed =
          enabled === (item.enabled ?? true) &&
          (item.variation === undefined || variation === item.variation);
        details = {
          leafKind: "feature",
          feature: item.feature,
          operandPresent: true,
          operand: { enabled, ...(variation !== undefined && { variation }) },
          expectedPresent: true,
          expected: {
            enabled: item.enabled ?? true,
            ...(item.variation !== undefined && { variation: item.variation }),
          },
        };
      }
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
    return {
      kind: "leaf",
      passed,
      reliable: errors.length === before,
      ...details,
      ...(errors.length > before && { error: errors.slice(before).join("; ") }),
    };
  };
  try {
    const expression = visit(conditions);
    return { scope: "root", passed: expression.passed, expression, reliable: expression.reliable };
  } finally {
    sdk.close();
  }
}
