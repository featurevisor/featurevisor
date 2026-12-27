/**
 * Every code lint reports as a warning. `lint --fail-on` takes these, and makes the warnings with
 * them errors. A new warning code joins this list. `warningCodes.spec.ts` checks the list against
 * the places lint warns from, both ways.
 */
export const LINT_WARNING_CODES = [
  "composition_experiment_override",
  "composition_nullable_mutation",
  "context_value_mismatch",
  "deadline_due_today",
  "deadline_overdue",
  "dependency_depth",
  "dependency_expansion_cost",
  "dependent_required_boolean",
  "deprecated_reference",
  "expression_mixed_logic",
  "expression_negation_intent",
  "expression_semver_text",
  "message_never_shown",
  "message_without_title",
  "message_worded_twice",
  "mixed_list",
  "mutation_order_changed",
  "option_without_title",
  "pattern_without_unicode",
  "rule_without_effect",
  "schema_embed_order",
  "schema_embed_varies",
  "schema_field_never_applies",
  "self_comparison",
  "untyped_condition",
  "value_from_enum",
] as const;

export type LintWarningCode = (typeof LINT_WARNING_CODES)[number];

export function isLintWarningCode(value: unknown): value is LintWarningCode {
  return typeof value === "string" && (LINT_WARNING_CODES as readonly string[]).includes(value);
}
