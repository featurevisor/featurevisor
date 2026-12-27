import { formatFieldPath, readFieldPath } from "./valueFormat";
import { isEntries } from "./valueShape";

type Value = Record<string, unknown>;

/**
 * What a part of an assertion is of: one of its fields, or several that belong together, each by
 * the shorter name that it has among them.
 */
export type PartOf = string | Record<string, string>;

/** What is expected, whatever the spec is for, as each kind has names of its own */
export const EXPECTED = {
  enabled: "expectedToBeEnabled",
  matches: "expectedToMatch",
  valid: "expectedToBeValid",
  variation: "expectedVariation",
  variables: "expectedVariables",
  value: "expectedValue",
  evaluation: "expectedEvaluation",
  evaluations: "expectedEvaluations",
  issues: "expectedIssues",
  constraints: "expectedConstraints",
  excluded: "expectedExcluded",
};
/** What is asked for in case there is nothing */
export const DEFAULTS = {
  variation: "defaultVariationValue",
  variables: "defaultVariableValues",
  value: "defaultVariableValue",
};

/** What an issue is about that is of no field alone */
export const WHOLE = "(the value)";
/** What a spec has as names one after another is read as one, such as `address.city` */
const joinPath = (path: unknown) => (Array.isArray(path) ? formatFieldPath(path) || WHOLE : path);
const splitPath = (path: unknown) => {
  if (path === WHOLE) return [];
  return typeof path === "string" && !path.includes("${{") ? readFieldPath(path) : path;
};

type Turn = (path: unknown) => unknown;
/** With the paths in it turned from one way to say them into the other */
const turnPaths = (field: string, value: unknown, turn: Turn): unknown => {
  if (!Array.isArray(value)) return value;
  if (field === "expectedExcluded") return value.map(turn);
  if (field !== "expectedIssues" && field !== "expectedConstraints") return value;
  return value.map((item) =>
    isEntries(item) && "path" in item ? { ...item, path: turn(item.path) } : item,
  );
};

/** A part as it is read: one field as it is, or what there is of several */
export function takePart(assertion: Value, of: PartOf): unknown {
  if (typeof of === "string") return assertion[of];
  const said = Object.entries(of).filter(([, field]) => assertion[field] !== undefined);
  return Object.fromEntries(
    said.map(([name, field]) => [name, turnPaths(field, assertion[field], joinPath)]),
  );
}

/** With a field after those that are written before it, unless it has its place already */
export function withField(value: Value, field: string, next: unknown, order: string[]): Value {
  const entries = Object.entries(value);
  if (next === undefined) return Object.fromEntries(entries.filter(([name]) => name !== field));
  if (field in value) return { ...value, [field]: next };
  const before = order.slice(0, order.indexOf(field));
  const index = entries.reduce((last, [name], at) => (before.includes(name) ? at + 1 : last), 0);
  return Object.fromEntries([...entries.slice(0, index), [field, next], ...entries.slice(index)]);
}

/** An assertion with a part as it is to be. What the part no longer says is left out. */
export function withPart(assertion: Value, of: PartOf, next: unknown, order: string[]): Value {
  if (typeof of === "string") return withField(assertion, of, next, order);
  const said = isEntries(next) ? next : {};
  const before = takePart(assertion, of) as Value;
  return Object.entries(of)
    .filter(([name]) => JSON.stringify(said[name]) !== JSON.stringify(before[name]))
    .reduce(
      (value, [name, field]) =>
        withField(value, field, turnPaths(field, said[name], splitPath), order),
      assertion,
    );
}
