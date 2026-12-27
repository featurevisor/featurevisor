import { readChange } from "../components/changes";
import { getPlace, joinPath, splitPath } from "../components/mutationPath";
import { getIdentity, isPlain } from "../components/valueShape";
import type { Option } from "./parts";
import {
  getFirstItem,
  getFirstValue,
  getPropertySchema,
  getValueKind,
  resolveSchema,
  type Read,
  type Schema,
} from "./schemas";
import { isObject } from "./values";

/** How deep places are offered, and in how many items of a list. Any other can be typed. */
const DEPTH = 4;
const MOST_ITEMS = 50;

/** Short enough to be read beside its place */
const LONGEST = 40;

export function tellNow(value: unknown, schema: Schema | undefined): string | undefined {
  if (isPlain(value) && value !== undefined) {
    const text = String(value);
    return `now ${text === "" ? "empty" : text.length > LONGEST ? `${text.slice(0, LONGEST)}…` : text}`;
  }
  if (Array.isArray(value) && value.length > 0 && value.every(isPlain)) {
    return tellNow(value.join(", "), schema);
  }
  return tellType(schema);
}

/** What kind of value it is. Of one with parts, that it is all of them. */
export function tellType(schema: Schema | undefined): string | undefined {
  const { type } = schema || {};
  if (typeof type !== "string") return undefined;
  return type === "array" || type === "object" ? `the whole ${type}` : type;
}

/**
 * Where a value can be changed, by its schema and by what its default has so far: its properties,
 * what can be done to a list, and the items of one by what they go by
 */
export function listPlaces(
  schema: Schema | undefined,
  value: unknown,
  read: Read,
  way: string[] = [],
): Option[] {
  const resolved = resolveSchema(schema, read);
  if (!resolved || way.length > DEPTH) return [];
  if (getValueKind(resolved) === "array") return listItemPlaces(resolved, value, read, way);

  const properties = isObject(resolved.properties) ? resolved.properties : {};
  const has = isObject(value) ? value : {};
  // Objects by names of their own have places by what is there
  const names = [...new Set([...Object.keys(properties), ...Object.keys(has)])];
  return names.flatMap((name) => {
    const property = getPropertySchema(resolved, [name], read);
    if (property === undefined) return [];
    const next = [...way, name];
    const places = listPlaces(property, has[name], read, next);
    // One that has parts is changed by those, and as a whole only for as long as there is none
    return isObject(has[name]) && places.length > 0
      ? places
      : [{ value: joinPath(next), detail: tellNow(has[name], property) }, ...places];
  });
}

/**
 * The same to choose from, each called what it is on the page once it is chosen, with its variable
 * before it where there are those of others
 */
export function offerPlaces(schema: Schema | undefined, read: Read, variable = ""): Option[] {
  return listPlaces(schema, schema?.defaultValue, read).map(({ value, detail }) => {
    const { place } = readChange(value);
    const label = joinPath([variable, place].filter(Boolean));
    // Of a list as a whole there is only what can be done to it to say
    return label ? { value, label, detail } : { value, label: detail };
  });
}

/** Any property that every item has, and each another value of */
function getUnique(items: unknown[]): string | undefined {
  if (items.length === 0 || !items.every(isObject)) return undefined;
  return Object.keys(items[0]).find((name) => {
    const values = items.map((item) => item[name]);
    return (
      values.every((value) => value !== undefined && isPlain(value)) &&
      new Set(values).size === values.length
    );
  });
}

function listItemPlaces(schema: Schema, value: unknown, read: Read, way: string[]): Option[] {
  const items = Array.isArray(value) ? value : [];
  const itemSchema = resolveSchema(schema.items as Schema | undefined, read);
  const at = (part: string) => joinPath([...way, part]);
  const isObjects = getValueKind(itemSchema) === "object" || items.some(isObject);
  const added = [
    { value: at(":append"), detail: "one more at the end" },
    { value: at(":prepend"), detail: "one more at the start" },
  ];
  if (!isObjects) {
    return [
      ...added,
      { value: at(":appendUnique"), detail: "one more, unless it is there" },
      { value: at(":removeValue"), detail: "without one of them" },
    ];
  }
  const identity = getIdentity(items) ?? getUnique(items);
  return [
    ...added,
    ...items.slice(0, MOST_ITEMS).flatMap((item, index) => {
      const name = identity && String(item[identity]);
      // A bracket has no way to be written in one
      const selector = name && !name.includes("]") ? `[${identity}=${name}]` : `[${index}]`;
      return [
        ...listPlaces(itemSchema, item, read, [...way, selector]).filter(
          // What it goes by here is not what is likely to change
          (option) => option.value !== joinPath([...way, selector, identity ?? ""]),
        ),
        { value: joinPath([...way, selector, ":remove"]), detail: "without it" },
      ];
    }),
  ];
}

/** Where a mutation goes in a value: `a.b[0].c:append` changes the `c` of an item in `b` of `a` */
export function getMutatedSchema(
  schema: Schema | undefined,
  path: string,
  read: Read,
): Schema | undefined {
  const [parts, operation] = readPlace(path);
  const place = parts.reduce<Schema | undefined>(
    (current, part) =>
      part.startsWith("[")
        ? resolveSchema(current?.items as Schema | undefined, read)
        : getPropertySchema(current, [part], read),
    resolveSchema(schema, read),
  );
  // One item more or less is what these take
  return operation && operation !== ":remove" && place?.items
    ? resolveSchema(place.items as Schema, read)
    : place;
}

function readPlace(path: string): [parts: string[], operation: string | undefined] {
  const parts = splitPath(path);
  return [parts, /^:/.test(parts[parts.length - 1] ?? "") ? parts.pop() : undefined];
}

/** What a change starts from: what is there now, or an item like those there are */
export function getFirstChange(schema: Schema | undefined, path: string, read: Read): unknown {
  const [parts, operation] = readPlace(path);
  if (operation === ":remove") return true;
  const target = getMutatedSchema(schema, path, read);
  const isBeside = operation === ":before" || operation === ":after";
  const now = getPlace(schema?.defaultValue, joinPath(isBeside ? parts.slice(0, -1) : parts));
  if (operation === undefined) return now ?? getFirstValue(target, read);
  const items = Array.isArray(now) ? now : [];
  return operation === ":removeValue" && items.length > 0
    ? items[0]
    : getFirstItem(target, items, read);
}
