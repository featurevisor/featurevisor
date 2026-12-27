import type { AttributeKey } from "./attribute";

export type Operator =
  | "equals"
  | "notEquals"
  | "exists"
  | "notExists"
  | "isNull"
  | "notNull"
  | "empty"
  | "notEmpty"

  // numeric
  | "greaterThan"
  | "greaterThanOrEquals"
  | "lessThan"
  | "lessThanOrEquals"

  // string
  | "contains"
  | "notContains"
  | "startsWith"
  | "endsWith"

  // semver (string)
  | "semverEquals"
  | "semverNotEquals"
  | "semverGreaterThan"
  | "semverGreaterThanOrEquals"
  | "semverLessThan"
  | "semverLessThanOrEquals"

  // date comparisons
  | "before"
  | "after"

  // array membership
  | "includes"
  | "notIncludes"
  | "includesAny"
  | "notIncludesAny"

  // regex
  | "matches"
  | "notMatches"

  // array of strings
  | "in"
  | "notIn";

export type ConditionValue =
  | string
  | number
  | boolean
  | Date
  | null
  | undefined
  | Array<string | number | boolean | null>;

/**
 * What a comparison can read, on its left side or in `valueFrom`. A feature's flag, variation
 * and variables are all `feature` reads, as `allowedConditions` counts them.
 */
export type ReadKind = "attribute" | "variable" | "feature" | "input";

/** A path into a structured variable, dotted or as a list of parts. */
export type ReadPath = string | (string | number)[];

/** The other side of a comparison, read from somewhere instead of written as a literal `value`. */
export type ValueFrom =
  | { attribute: AttributeKey }
  | { variable: string; path?: ReadPath }
  | { feature: string; variable: string; path?: ReadPath }
  | { input: string };

/** One read a comparison makes, on its left side or on its other side. */
export interface ComparisonRead {
  kind: ReadKind;
  /** `left` for what the comparison reads first, `other` for what `valueFrom` reads. */
  side: "left" | "other";
  /** The attribute's path, the global variable's key, the feature's key or the input's path. */
  key: string;
  /** The variable a `feature` read reads. Absent when it reads the flag or the variation. */
  variable?: string;
  path?: ReadPath;
}

export interface AttributeCondition {
  attribute: AttributeKey;
  operator: Operator;
  value?: ConditionValue; // omitted for presence, null and emptiness operators
  /** The other side read from somewhere, in place of `value`. */
  valueFrom?: ValueFrom;
  regexFlags?: string; // for regex operators only (matches, notMatches)
}

/** @deprecated Use AttributeCondition. */
export type PlainCondition = AttributeCondition;

export interface FeatureCondition {
  feature: string;
  /** Expected result from isEnabled(). Defaults to true. */
  enabled?: boolean;
  /** Expected result from getVariation(), also when disabled. */
  variation?: string;
}

/** Variable keys are literal. Only path selects inside the evaluated value. */
export interface VariableCondition {
  variable: string;
  feature?: string;
  path?: string | (string | number)[];
  operator: Operator;
  value?: ConditionValue;
  /** The other side read from somewhere, in place of `value`. */
  valueFrom?: ValueFrom;
  regexFlags?: string;
}

export interface AndCondition {
  and: Condition[];
}

export interface OrCondition {
  or: Condition[];
}

export interface NotCondition {
  not: Condition[];
}

export type AndOrNotCondition = AndCondition | OrCondition | NotCondition;

export type ConditionLeaf = AttributeCondition | FeatureCondition | VariableCondition | string;
export type Condition = ConditionLeaf | AndOrNotCondition;
/** Arrays mean AND. The wildcard is valid only as the entire expression. */
export type Conditions = Condition | Condition[] | "*";
