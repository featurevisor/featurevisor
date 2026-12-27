import { parse, stringify } from "yaml";

import { getSettings } from "../components/changes";
import { readKey } from "../components/mutationPath";
import type { Listed } from "../editable";
import { getSetting, withSetting } from "./ownSettings";
import { getFreeName, getNames, NAMED_BY } from "./names";
import { has, isObject, omit, type Value } from "./values";

/*
 * What is copied and pasted: a piece of a file, as text in the file's own format. So whatever is
 * copied here can be pasted in a file, a message or another feature, and what was copied from any
 * of those can be pasted here.
 */

export const writePiece = (value: unknown, format: "yml" | "json" = "yml") =>
  format === "json"
    ? `${JSON.stringify(value, null, 2)}\n`
    : stringify(value, { lineWidth: 0, minContentWidth: 0, flowCollectionPadding: false });

const readStructure = (text: string) => {
  try {
    const value = parse(text) as unknown;
    return isObject(value) || Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
};

/** What a text says, where that is more than some words */
export function readPiece(text: string): unknown {
  const value = readStructure(text);
  if (value) return value;
  // Selected from the first letter on, only its first line is without the space before it
  const [first, ...rest] = text.split("\n");
  const steps = new Set(rest.filter((line) => line.trim()).map((line) => line.search(/\S/)));
  for (const step of [...steps].sort((a, b) => a - b)) {
    for (const room of [step - 2, step]) {
      const padded = room > 0 && readStructure([" ".repeat(room) + first, ...rest].join("\n"));
      if (padded) return padded;
    }
  }
  return undefined;
}

/** With anything at all, under any name that says what it is */
const says = (item: Value, ...names: string[]) => names.some((name) => item[name] !== undefined);
const isForSome = (item: Value) => says(item, "conditions", "segments");
const isOverride = (item: Value) =>
  isForSome(item) && says(item, "value", "mutate", "overrides") && !says(item, "percentage");

const isSituation = (item: Value) =>
  !isForSome(item) && Object.keys(item).some((name) => /^(context$|expected)/.test(name));

/** What each of a list is told from the others by */
const FITS: Record<Exclude<Listed, "variable">, (item: Value) => boolean> = {
  rule: (item) => isForSome(item) && says(item, "percentage"),
  force: (item) =>
    isForSome(item) && says(item, "enabled", "variation", "variables") && !says(item, "percentage"),
  override: isOverride,
  variableOverride: isOverride,
  mutation: (item) => says(item, "conditions") && says(item, "mutate"),
  issue: (item) => says(item, "conditions") && says(item, "message"),
  variation: (item) => says(item, "value") && says(item, "weight"),
  assertion: isSituation,
  child: isSituation,
  check: (item) =>
    !isForSome(item) &&
    (Object.keys(item).some((name) => ["and", "or", "not"].includes(name)) ||
      (says(item, "segment") && says(item, "matches")) ||
      (says(item, "variable", "path") && says(item, "operator")) ||
      (says(item, "feature") &&
        Object.keys(item).some((name) => /^(enabled|variation)$/.test(name)))),
};

const isDefinition = (value: unknown): value is Value =>
  isObject(value) && says(value, "type", "schema", "oneOf");

/** Whatever is wanted, there or under headings that have nothing else, as it was in its file */
function findUnder<Found>(value: unknown, find: (value: unknown) => Found | undefined) {
  let inner = value;
  for (;;) {
    const found = find(inner);
    if (found !== undefined) return found;
    const names = isObject(inner) ? Object.keys(inner) : [];
    if (names.length !== 1) return undefined;
    inner = (inner as Value)[names[0]];
  }
}

/** The rules, overrides or whatever else a list has, of what was copied */
export const findRows = (value: unknown, what: Exclude<Listed, "variable">): Value[] | undefined =>
  findUnder(value, (inner) => {
    const rows = Array.isArray(inner) ? inner : [inner];
    return rows.length > 0 && rows.every((row) => isObject(row) && FITS[what](row))
      ? (rows as Value[])
      : undefined;
  });

/** Variables as a feature defines them, by name */
export const findVariables = (value: unknown): Value | undefined =>
  findUnder(value, (inner) =>
    isObject(inner) && Object.keys(inner).length > 0 && Object.values(inner).every(isDefinition)
      ? inner
      : undefined,
  );

const SETTINGS = ["variables", "variableOverrides"];

/** What a rule, a force entry or a variation says of variables, with or without its headings */
export const findSettings = (feature: unknown, value: unknown): Value | undefined => {
  if (!isObject(value)) return undefined;
  const names = Object.keys(value);
  if (names.length === 0) return undefined;
  if (names.every((name) => SETTINGS.includes(name) && isObject(value[name]))) return value;
  // A variable that was copied from where it is defined says what it is, not what it gets here
  if (Object.values(value).every((each) => isDefinition(each) && says(each, "defaultValue"))) {
    return undefined;
  }
  return names.every((name) => readKey(feature, name)) ? { variables: value } : undefined;
};

/** Without what a feature does not have, and what that is */
function leaveUnknown(feature: Value, row: Value): { row: Value; missing: string[] } {
  const schemas = isObject(feature.variablesSchema) ? feature.variablesSchema : {};
  const missing = getSettings(feature, row)
    .map(({ name }) => name)
    .filter((name) => !has(schemas, name));
  let kept = missing.reduce((rest, name) => withSetting(feature, rest, name), row);

  const variations = getNames(feature.variations, "value");
  const isUnknown = (name: string) => !variations.includes(name);
  const { variation, variationWeights } = row;
  if (variation !== undefined && isUnknown(String(variation))) {
    missing.push(String(variation));
    kept = omit(kept, "variation");
  }
  if (isObject(variationWeights)) {
    const others = Object.keys(variationWeights).filter(isUnknown);
    missing.push(...others);
    // Weights add up only with all of them
    if (others.length > 0) kept = omit(kept, "variationWeights");
  }
  return { row: kept, missing };
}

/** A row as its list has them: with a name of its own, and with nothing that has no place there */
function adapt(what: Listed, row: Value): Value {
  const { key, ...rest } = row;
  if (what === "variableOverride") return omit(omit(rest, "overrides"), "continue");
  if (["force", "assertion", "check", "child", "variation"].includes(what) || key) return row;
  const { conditions } = row;
  const isName = typeof conditions === "string" && /^[\w./-]+$/.test(conditions);
  return { key: isName ? conditions.split(/[./]/).pop()! : what, ...rest };
}

const isForEveryone = (row: unknown) =>
  isObject(row) && (row.conditions === "*" || row.segments === "*");

/** The list with others in it, after one of them or at its end, and never where none is reached */
export function withRows(
  feature: Value,
  what: Exclude<Listed, "variable">,
  list: unknown[],
  rows: Value[],
  after = list.length - 1,
) {
  const property = NAMED_BY[what] ?? "key";
  const taken = getNames(list, property);
  const isOfFeature = what === "rule" || what === "force";
  const missing: string[] = [];
  const added = rows.map((row) => {
    let next = adapt(what, row);
    if (isOfFeature) {
      const known = leaveUnknown(feature, next);
      next = known.row;
      missing.push(...known.missing);
    }
    if (typeof next[property] === "string") {
      next = { ...next, [property]: getFreeName(next[property] as string, taken) };
      taken.push(next[property] as string);
    }
    // The others would no longer add up to what they do
    return what === "variation" && list.length > 0 ? { ...next, weight: 0 } : next;
  });
  const isLast = ["rule", "force", "override", "variableOverride"].includes(what);
  const index = isLast && isForEveryone(list[after]) ? after : after + 1;
  return {
    list: [...list.slice(0, index), ...added, ...list.slice(index)],
    index,
    missing: [...new Set(missing)],
  };
}

/** A row that says of some variables what another one does, and which those are */
export function withSettings(feature: Value, row: Value, piece: Value, canHaveOverrides: boolean) {
  const known = leaveUnknown(feature, piece);
  const settings = getSettings(feature, known.row)
    .map((setting) => (canHaveOverrides ? setting : { ...setting, overrides: [] }))
    .filter(({ entries, overrides }) => entries.length + overrides.length > 0);
  return {
    row: settings.reduce((next, setting) => withSetting(feature, next, setting.name, setting), row),
    names: settings.map(({ name }) => name),
    missing: known.missing,
  };
}

/** What a row says of one variable, as a piece that another row can have */
export function getSettingPiece(feature: unknown, row: unknown, name: string): Value {
  return withSetting(feature, {}, name, getSetting(feature, row, name));
}

const PLURALS: Partial<Record<Listed, string>> = { force: "entries" };
const NOUNS: Partial<Record<Listed, string>> = { force: "entry", variableOverride: "override" };

/** What some rows are called in a sentence */
export function nameRows(what: Listed, rows: unknown[]): string {
  const noun = NOUNS[what] ?? what;
  if (rows.length !== 1) return `${rows.length} ${PLURALS[what] ?? `${noun}s`}`;
  const name = (rows[0] as Value)[NAMED_BY[what] ?? "key"];
  return typeof name === "string" ? `${noun} ${name}` : noun;
}

/** A few names in a sentence, and how many more there are */
export const joinNames = (names: string[], word = "and") =>
  names.length < 3
    ? names.join(` ${word} `)
    : `${names.slice(0, 2).join(", ")} ${word} ${names.length - 2} more`;

/** Where something goes that has no place where it was pasted, or nothing for what no page has */
export function tellWhere(value: unknown): string | undefined {
  if (findRows(value, "rule")) return "A rule goes on a feature’s Rules tab";
  if (findRows(value, "issue")) return "An issue goes on a schema’s Issues tab";
  if (findRows(value, "override")) return "An override goes on an Overrides tab, or on a variable";
  if (findRows(value, "force")) return "An entry goes on a feature’s Force tab";
  if (findRows(value, "variation")) return "A variation goes on a feature’s Variations tab";
  if (findRows(value, "assertion")) return "An assertion goes on a Tests tab";
  if (findRows(value, "check")) return "A check goes with the checks of a scenario or a variable";
  if (findVariables(value)) return "A variable goes on a feature’s Variables tab";
  const names = isObject(value) ? Object.keys(value) : [];
  return names.length > 0 && names.every((name) => SETTINGS.includes(name))
    ? "Point at the rule or the variation that is to have it"
    : undefined;
}
