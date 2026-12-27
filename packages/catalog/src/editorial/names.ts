import type { Places } from "../editable";
import { getAt, isObject } from "./values";

/** The property an item of a list is named by, where it is not named by where it is */
export const NAMED_BY: Partial<Record<Places["name"]["what"], string>> = {
  rule: "key",
  override: "key",
  variableOverride: "key",
  variation: "value",
  mutation: "key",
  issue: "key",
};

/** What each of a list goes by, or the names there are in an object */
export function getNames(list: unknown, property?: string): string[] {
  if (Array.isArray(list)) {
    return list.map((item) => String(getAt(item, [property ?? "key"]) ?? ""));
  }
  return isObject(list) ? Object.keys(list) : [];
}

/** A name like the one wanted that none of the others has */
export function getFreeName(wanted: string, taken: string[]) {
  if (!taken.includes(wanted)) return wanted;
  const stem = wanted.replace(/-?\d+$/, "");
  if (!stem) {
    // Rules that are only numbered go on being so
    let next = Number(wanted);
    while (taken.includes(String(next))) next++;
    return String(next);
  }
  let count = 2;
  while (taken.includes(`${stem}-${count}`)) count++;
  return `${stem}-${count}`;
}

/**
 * A name is one word, and a space typed in it is most likely meant as a dash. Which item a path is
 * about is said in brackets by any words there are: `sections[title=For you].limit`.
 */
export const toName = (text: string) =>
  text.replace(/\s+/g, (space, at: number) =>
    text.lastIndexOf("[", at) > text.lastIndexOf("]", at) ? space : "-",
  );
