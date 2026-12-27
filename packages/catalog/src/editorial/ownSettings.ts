import { getGiven, getSettings, type Change, type Setting } from "../components/changes";
import { readKey } from "../components/mutationPath";
import type { Path } from "../editable";
import { asChanges } from "./asChanges";
import { getRoot } from "./references";
import { isObject, omit, type Value } from "./values";

/*
 * What a rule, a force entry or a variation says of one variable, which its file keeps in two
 * places and under several keys, taken out and put back as the one thing that it is.
 */

type Said = Pick<Setting, "entries" | "overrides">;

/** What a change of a variable goes by in `variables` */
export const toKey = (name: string, path: string) =>
  name + (path && !/^[[:]/.test(path) ? "." : "") + path;

const toEntries = (name: string, changes: Change[]): Setting["entries"] =>
  changes.map(([path, value]) => ({ key: toKey(name, path), path, value }));

const NOTHING: Said = { entries: [], overrides: [] };

/** Everyone a force entry matches gets the same, so none of them can have another value */
export const canHaveOverrides = ([list]: Path) => list !== "force";

/** All that a row says of a variable, which may be nothing */
export const getSetting = (feature: unknown, row: unknown, name: string): Setting =>
  getSettings(feature, row).find((setting) => setting.name === name) ?? { name, ...NOTHING };

/** A row that says something else of a variable, or nothing, where it had it or else at its end */
export function withSetting(feature: unknown, row: Value, name: string, next: Said = NOTHING) {
  const all = Object.entries(isObject(row.variables) ? row.variables : {});
  const isOwn = ([key]: [string, unknown]) => (readKey(feature, key)?.[0] ?? getRoot(key)) === name;
  const first = all.findIndex(isOwn);
  const others = all.filter((each) => !isOwn(each));
  const place = first === -1 ? others.length : first;
  const variables = Object.fromEntries([
    ...others.slice(0, place),
    ...next.entries.map(({ path, value }) => [toKey(name, path), value]),
    ...others.slice(place),
  ]);
  const overrides = isObject(row.variableOverrides) ? row.variableOverrides : {};
  const variableOverrides =
    next.overrides.length > 0 ? { ...overrides, [name]: next.overrides } : omit(overrides, name);

  let changed = row;
  for (const [field, value] of Object.entries({ variables, variableOverrides })) {
    if (Object.keys(value).length > 0) changed = { ...changed, [field]: value };
    else if (field in changed) changed = omit(changed, field);
  }
  return changed;
}

/** The changes of a variable's value, without the whole one that they may be made to */
export const getOwnChanges = ({ entries }: Said): Change[] =>
  entries.filter(({ path }) => path !== "").map(({ path, value }) => [path, value]);

export function withOwnChanges(setting: Setting, changes: Change[]): Setting {
  const whole = setting.entries.filter(({ path }) => path === "");
  return { ...setting, entries: [...whole, ...toEntries(setting.name, changes)] };
}

/** A value of its own in place of all that is said so far */
export const withWhole = (setting: Setting, value: unknown): Setting => ({
  ...setting,
  entries: toEntries(setting.name, [["", value]]),
});

/** What it changes of the default in place of all that is said so far */
export const withDifference = (setting: Setting, changes: Change[]): Setting => ({
  ...setting,
  entries: toEntries(setting.name, changes),
});

/** An override that gives a value, or changes one, in the place of what it says so far */
export function withSaid(override: Value, field: "value" | "mutate", said: unknown): Value {
  const other = field === "value" ? "mutate" : "value";
  return other in override
    ? Object.fromEntries(
        Object.entries(override).map(([key, own]) => (key === other ? [field, said] : [key, own])),
      )
    : { ...override, [field]: said };
}

/** The same said by what it changes of the default, for one that has a value of its own */
export function toDifference(setting: Setting, defaultValue: unknown): Setting | undefined {
  if (!setting.entries.some(({ path }) => path === "")) return undefined;
  // A key can only be there once, so what goes to one place twice is told by all of that place
  const changes = asChanges(getGiven(setting, defaultValue), defaultValue, true);
  return changes && withDifference(setting, changes);
}

/** The same as a value of its own, for one that is told by its changes */
export function toWhole(setting: Setting, defaultValue: unknown): Setting | undefined {
  if (defaultValue === undefined || getOwnChanges(setting).length === 0) return undefined;
  return withWhole(setting, getGiven(setting, defaultValue));
}
