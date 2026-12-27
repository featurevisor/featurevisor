import { withField } from "../components/assertionParts";
import { getPropertySchema, type Read, type Schema } from "./schemas";
import { changeAt, equal, getAt, has, isObject, type Value } from "./values";

/*
 * A matrix has the same evaluated for several values. In a file each has a name in the matrix, and
 * that name between braces wherever it goes. Here it is made from what an assertion says already,
 * and what stands for a value follows its name.
 */

const PLACEHOLDER = /\$\{\{\s*(.+?)\s*\}\}/g;
const toPlaceholder = (name: string) => `\${{ ${name} }}`;

/** The name a value is filled in by, where that is all of it */
const getName = (value: unknown) =>
  typeof value === "string" ? /^\$\{\{\s*([^{}]+?)\s*\}\}$/.exec(value)?.[1] : undefined;

/** What an assertion is given, each part of it that is one value, with a name that is not taken */
export function listVaried(assertion: Value): Array<{ at: string[]; name: string }> {
  const taken = new Set(isObject(assertion.matrix) ? Object.keys(assertion.matrix) : []);
  const found: Array<{ at: string[]; name: string }> = [];
  const visit = (at: string[]) => {
    const value = getAt(assertion, at);
    if (isObject(value)) return Object.keys(value).forEach((key) => visit([...at, key]));
    if (value === undefined || value === null || typeof value === "object") return;
    if (typeof value === "string" && value.includes("${{")) return;
    const last = at[at.length - 1];
    let name = last;
    for (let count = 2; taken.has(name); count += 1) name = `${last}${count}`;
    taken.add(name);
    found.push({ at, name });
  };
  ["environment", "target", "at", "context", "value"].forEach((part) => visit([part]));
  return found;
}

/** With a part of it filled in from its matrix, which has the value it had as the first */
export function vary(
  assertion: Value,
  { at, name }: { at: string[]; name: string },
  order: string[],
): Value {
  const matrix = {
    ...(isObject(assertion.matrix) ? assertion.matrix : {}),
    [name]: [getAt(assertion, at)],
  };
  const varied = changeAt(assertion, at, () => toPlaceholder(name)) as Value;
  return withField(varied, "matrix", matrix, order);
}

/** With another matrix: what goes by a new name goes on by it, and what lost its own has a value */
export function withMatrix(assertion: Value, matrix: Value, order: string[]): Value {
  const before = isObject(assertion.matrix) ? assertion.matrix : {};
  const [names, next] = [Object.keys(before), Object.keys(matrix)];
  const others: Record<string, { name: string } | { value: unknown }> = {};
  names.forEach((name, index) => {
    if (next.includes(name)) return;
    const renamed = next[index];
    const isRenamed =
      renamed !== undefined && !names.includes(renamed) && equal(before[name], matrix[renamed]);
    if (isRenamed) others[name] = { name: renamed };
    else if (Array.isArray(before[name]) && before[name].length > 0) {
      others[name] = { value: before[name][0] };
    }
  });
  const fill = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(fill);
    if (isObject(value)) {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fill(item)]));
    }
    if (typeof value !== "string") return value;
    const whole = others[getName(value) ?? ""];
    if (whole && "value" in whole) return whole.value;
    return value.replace(PLACEHOLDER, (placeholder, name) => {
      const other = others[name];
      if (!other) return placeholder;
      return "name" in other ? toPlaceholder(other.name) : String(other.value);
    });
  };
  const filled = Object.keys(others).length > 0 ? (fill(assertion) as Value) : assertion;
  return withField(filled, "matrix", next.length > 0 ? matrix : undefined, order);
}

/** What each name of a matrix may be, which is what the place may be that it is filled in at */
export function getMatrixSchema(assertion: Value, properties: Value, read: Read): Schema {
  const own: Record<string, Schema> = {};
  const visit = (value: unknown, at: string[]) => {
    const name = getName(value);
    if (name) own[name] ??= getPropertySchema({ type: "object", properties }, at, read) ?? {};
    else if (isObject(value)) {
      Object.entries(value).forEach(([key, item]) => visit(item, [...at, key]));
    }
  };
  const { matrix, ...rest } = assertion;
  visit(rest, []);
  const names = isObject(matrix) ? Object.keys(matrix) : [];
  return {
    type: "object",
    properties: Object.fromEntries(
      names
        .filter((name) => has(own, name))
        .map((name) => [name, { type: "array", items: own[name] }]),
    ),
    additionalProperties: { type: "array", items: {} },
  };
}
