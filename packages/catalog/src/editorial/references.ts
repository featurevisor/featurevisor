import type { Listed } from "../editable";
import { isObject, omit, type Value } from "./values";

/** Every list of rules or force entries, wherever environments put them */
function mapEntries(
  value: Value,
  field: "rules" | "force",
  change: (entry: Value) => Value,
): Value {
  const lists = value[field];
  const map = (list: unknown) =>
    Array.isArray(list) ? list.map((entry) => (isObject(entry) ? change(entry) : entry)) : list;
  if (Array.isArray(lists)) return { ...value, [field]: map(lists) };
  if (!isObject(lists)) return value;
  return {
    ...value,
    [field]: Object.fromEntries(Object.entries(lists).map(([key, list]) => [key, map(list)])),
  };
}

/** The same object where the keys of one, and of its parts, start with another name or are gone */
export function renameRoot(value: unknown, from: string, to: string | undefined): unknown {
  if (!isObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, item]) => {
      const root = getRoot(key);
      if (root !== from) return [[key, item]];
      return to === undefined ? [] : [[to + key.slice(root.length), item]];
    }),
  );
}

/** The variable that a key of a mutation starts at, such as `methods` of `methods[0].label` */
export const getRoot = (key: string) => key.split(/[.:[]/)[0];

/** What a feature sets its variables in: its variations, its rules and its force entries */
export function mapSets(
  value: Value,
  set: (field: "variables" | "variableOverrides", sets: Value) => Value,
): Value {
  const change = (entry: Value) => {
    let next = entry;
    for (const field of ["variables", "variableOverrides"] as const) {
      if (!isObject(entry[field])) continue;
      const changed = set(field, entry[field]);
      next = Object.keys(changed).length > 0 ? { ...next, [field]: changed } : omit(next, field);
    }
    return next;
  };
  let next = value;
  if (Array.isArray(value.variations)) {
    next = {
      ...next,
      variations: value.variations.map((each) => (isObject(each) ? change(each) : each)),
    };
  }
  return mapEntries(mapEntries(next, "rules", change), "force", change);
}

const mapVariables = (value: Value, from: string, to: string | undefined) =>
  mapSets(value, (_, sets) => renameRoot(sets, from, to) as Value);

/** What a feature gives a variation in, by its value */
function mapVariation(value: Value, from: string, to: string | undefined): Value {
  const change = (entry: Value) => {
    const next = { ...entry };
    if (next.variation === from) {
      if (to === undefined) delete next.variation;
      else next.variation = to;
    }
    if (isObject(next.variationWeights) && from in next.variationWeights) {
      const weights = renameRoot(next.variationWeights, from, to) as Value;
      if (to === undefined || Object.keys(weights).length === 0) delete next.variationWeights;
      else next.variationWeights = weights;
    }
    return next;
  };
  const next = mapEntries(mapEntries(value, "rules", change), "force", change);
  if (next.disabledVariationValue !== from) return next;
  return to === undefined
    ? omit(next, "disabledVariationValue")
    : { ...next, disabledVariationValue: to };
}

/** Calls a variation or a variable something else, everywhere in its feature */
export function renameNamed(value: Value, what: Listed, from: string, to: string): Value {
  if (what === "variation") {
    const variations = (value.variations as Value[]).map((variation) =>
      variation.value === from ? { ...variation, value: to } : variation,
    );
    return mapVariation({ ...value, variations }, from, to);
  }
  const variablesSchema = Object.fromEntries(
    Object.entries((value.variablesSchema as Value) || {}).map(([key, schema]) => [
      key === from ? to : key,
      schema,
    ]),
  );
  return mapVariables({ ...value, variablesSchema }, from, to);
}

/** Takes a variation or a variable out, along with what its feature gives or sets of it */
export function removeNamed(value: Value, what: Listed, name: string): Value {
  if (what === "variable") {
    const variablesSchema = omit((value.variablesSchema as Value) || {}, name);
    return mapVariables(
      Object.keys(variablesSchema).length > 0
        ? { ...value, variablesSchema }
        : omit(value, "variablesSchema"),
      name,
      undefined,
    );
  }
  const variations = ((value.variations as Value[]) || []).filter((each) => each.value !== name);
  return mapVariation(
    variations.length > 0 ? { ...value, variations } : omit(value, "variations"),
    name,
    undefined,
  );
}
