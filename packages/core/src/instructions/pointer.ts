import { suggestKey } from "../linter/suggestKey";
import { describeValue, isObject, own } from "./values";

/**
 * JSON Pointers, RFC 6901, with one extension for lists: a token starting with "@" names an item
 * by its identity. An object by its `key`, a variation by its `value`, and a string by itself, so
 * `/rules/production/@everyone` is the rule with key "everyone". Only the first "@" is the
 * marker, so a key that starts with one, such as "@beta", is written `@@beta`. Standard pointers
 * read such tokens as errors, so every valid pointer keeps its meaning.
 */

export class PointerError extends Error {
  constructor(
    message: string,
    readonly path: string,
  ) {
    super(message);
    this.name = "PointerError";
  }
}

const INDEX = /^(0|[1-9][0-9]*)$/;

/** The tokens of a pointer, unescaped */
export function parsePointer(pointer: string): string[] {
  if (pointer === "") return [];
  if (typeof pointer !== "string" || !pointer.startsWith("/")) {
    throw new PointerError(`"${pointer}" is not a JSON Pointer. Pointers start with "/".`, pointer);
  }
  return pointer
    .slice(1)
    .split("/")
    .map((token) => {
      if (/~(?![01])/.test(token)) {
        throw new PointerError(
          `"${pointer}" has an invalid escape. Write "~0" for "~" and "~1" for "/".`,
          pointer,
        );
      }
      const decoded = token.replace(/~1/g, "/").replace(/~0/g, "~");
      // the one token that could change an object's prototype instead of its contents
      if (decoded === "__proto__") {
        throw new PointerError(`"${pointer}" names "__proto__", which no definition has.`, pointer);
      }
      return decoded;
    });
}

const escape = (token: string | number) => String(token).replace(/~/g, "~0").replace(/\//g, "~1");

/** A pointer from tokens, escaped */
export function formatPointer(tokens: (string | number)[]): string {
  return tokens.map((token) => `/${escape(token)}`).join("");
}

/** The names there are, for messages, or the first of them when they are many */
export function listed(names: string[]): string {
  const shown = names.slice(0, 12).map((name) => `"${name}"`);
  if (names.length > shown.length) shown.push(`and ${names.length - shown.length} more`);
  return shown.join(", ");
}

/** What names an item in a list */
function identityOf(item: unknown, inVariations: boolean): string | undefined {
  if (typeof item === "string") return item;
  if (!isObject(item)) return undefined;
  if (typeof item.key === "string") return item.key;
  if (inVariations && typeof item.value === "string") return item.value;
  return undefined;
}

/**
 * The index a token names in a list. `parent` is the property holding the list, since variations
 * are named by their value. `end` allows "-", the position after the last item.
 */
export function resolveIndex(
  list: unknown[],
  token: string,
  pointer: string,
  { parent, end = false }: { parent?: string; end?: boolean } = {},
): number {
  if (token === "-") {
    if (end) return list.length;
    throw new PointerError(`"${pointer}" uses "-", which only adds to the end of a list.`, pointer);
  }
  if (INDEX.test(token)) {
    const index = Number(token);
    if (index < list.length || (end && index === list.length)) return index;
    throw new PointerError(
      `"${pointer}" names index ${index}, but the list has ${list.length} item${list.length === 1 ? "" : "s"}.${list.some((item) => identityOf(item, parent === "variations") === token) ? ` To name the item "${token}", write "@${token}".` : ""}`,
      pointer,
    );
  }
  const inVariations = parent === "variations";
  if (!token.startsWith("@")) {
    throw new PointerError(
      `"${pointer}" names "${token}" in a list, which takes an index. To name an item by its ${inVariations ? "value" : "key"}, write "@${token}".`,
      pointer,
    );
  }
  const identity = token.slice(1);
  const matches: number[] = [];
  list.forEach((item, index) => {
    if (identityOf(item, inVariations) === identity) matches.push(index);
  });
  if (matches.length === 1) return matches[0];
  const identities = list
    .map((item) => identityOf(item, inVariations))
    .filter((identity): identity is string => identity !== undefined);
  if (matches.length > 1) {
    throw new PointerError(
      `"${pointer}" names "${identity}", which ${matches.length} items in the list share. Name it by index instead.`,
      pointer,
    );
  }
  const named = inVariations ? "variation" : "item";
  const tokens = identities.map((each) => escape(`@${each}`));
  const available = identities.includes(token)
    ? ` To name the ${named} "${token}", write "@${token}".`
    : identities.length
      ? suggestKey(token, tokens) || ` The list has ${listed(tokens)}.`
      : list.length
        ? " Its items have no keys, so name them by index."
        : " The list is empty.";
  throw new PointerError(`"${pointer}" names no ${named} "${identity}".${available}`, pointer);
}

/** The value a pointer names. Throws a PointerError that says what is there instead. */
export function getPointer(root: unknown, pointer: string): unknown {
  const tokens = parsePointer(pointer);
  // messages name the pointer up to the token that failed, built only when one does
  const upTo = (i: number) => formatPointer(tokens.slice(0, i));
  let current = root;
  tokens.forEach((token, i) => {
    if (Array.isArray(current)) {
      current = current[resolveIndex(current, token, upTo(i + 1), { parent: tokens[i - 1] })];
    } else if (isObject(current) && own(current, token)) {
      current = current[token];
    } else if (isObject(current)) {
      const keys = Object.keys(current).map(escape);
      const there = keys.length ? ` ${i ? `"${upTo(i)}"` : "The root"} has ${listed(keys)}.` : "";
      throw new PointerError(
        `"${upTo(i + 1)}" does not exist.${suggestKey(escape(token), keys) || there}`,
        upTo(i + 1),
      );
    } else {
      throw new PointerError(
        `"${upTo(i + 1)}" does not exist, since "${upTo(i) || "/"}" is ${describeValue(current)}.`,
        upTo(i + 1),
      );
    }
  });
  return current;
}

/** A pointer with the items it names by identity named by index, as far as there is what it names */
export function byIndex(root: unknown, pointer: string): string {
  const tokens = parsePointer(pointer);
  let current = root;
  tokens.forEach((token, i) => {
    if (Array.isArray(current) && token.startsWith("@")) {
      const inVariations = tokens[i - 1] === "variations";
      const index = current.findIndex((item) => identityOf(item, inVariations) === token.slice(1));
      if (index >= 0) tokens[i] = String(index);
    }
    current = (current as Record<string, unknown> | undefined)?.[tokens[i]];
  });
  return formatPointer(tokens);
}

/** The value a pointer names, or `found: false` with what is there instead */
export function readPointer(
  root: unknown,
  pointer: string,
): { found: true; value: unknown } | { found: false; reason: string } {
  try {
    return { found: true, value: getPointer(root, pointer) };
  } catch (error) {
    if (error instanceof PointerError) return { found: false, reason: error.message };
    throw error;
  }
}

/**
 * A path in a value as a pointer that names list items by identity where it can, so it keeps
 * naming the same item when others are added, removed or moved. An item without an identity, with
 * one it shares, or that is a text rather than a name, as an expression is, keeps its index. A
 * path that goes on into a string, as lint's do inside an expression, ends at the string.
 */
export function keyedPointer(root: unknown, path: readonly (string | number)[]): string {
  const tokens: (string | number)[] = [];
  let current = root;
  for (const [i, part] of path.entries()) {
    const node = current;
    if (typeof node === "string") break;
    if (Array.isArray(node) && INDEX.test(String(part))) {
      current = node[Number(part)];
      const inVariations = path[i - 1] === "variations";
      const identity = identityOf(current, inVariations);
      const named =
        identity !== undefined &&
        !/\s/.test(identity) &&
        node.filter((item) => identityOf(item, inVariations) === identity).length === 1;
      tokens.push(named ? `@${identity}` : part);
    } else {
      current = isObject(node) && own(node, String(part)) ? node[String(part)] : undefined;
      tokens.push(part);
    }
  }
  return formatPointer(tokens);
}
