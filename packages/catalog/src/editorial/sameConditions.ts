import { toExpression } from "../components/trees";
import { equal, expandTree, isObject, type ExpressionSettings } from "./values";

/** The name that conditions are and nothing else, such as that of a segment */
export const getOnlyName = (conditions: unknown): string | undefined => {
  if (Array.isArray(conditions)) {
    return conditions.length === 1 ? getOnlyName(conditions[0]) : undefined;
  }
  return typeof conditions === "string" && /^[\w./-]+$/.test(conditions.trim())
    ? conditions.trim()
    : undefined;
};

/** What may well have something in it that is called the same, and is no condition */
const VALUES = ["value", "defaultValue", "disabledValue", "mutate", "variables", "metadata"];

const tidy = (conditions: unknown) =>
  typeof conditions === "string" ? conditions.trim() : conditions;

/** A file with others in place of all the conditions in it that are the same as these */
export function replaceSame(file: unknown, conditions: unknown, others: unknown): unknown {
  if (Array.isArray(file)) return file.map((item) => replaceSame(item, conditions, others));
  if (!isObject(file)) return file;
  return Object.fromEntries(
    Object.entries(file).map(([name, item]) => {
      if (VALUES.includes(name)) return [name, item];
      if (name !== "conditions") return [name, replaceSame(item, conditions, others)];
      return [name, equal(tidy(item), tidy(conditions)) ? others : item];
    }),
  );
}

/** Conditions as one text, whichever way they are written */
export const toComparable = (conditions: unknown, settings: ExpressionSettings) =>
  toExpression(expandTree(conditions, settings), settings.namespaceCharacter);
