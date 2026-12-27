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

/** A pointer from tokens, escaped */
export function formatPointer(tokens: (string | number)[]): string {
  return tokens
    .map((token) => `/${String(token).replace(/~/g, "~0").replace(/\//g, "~1")}`)
    .join("");
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function own(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

/** How an item in a list is named, for messages */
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
  const available = identities.includes(token)
    ? ` To name the ${named} "${token}", write "@${token}".`
    : identities.length
      ? ` The list has ${identities.map((each) => `"@${each}"`).join(", ")}.`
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
      const keys = Object.keys(current);
      throw new PointerError(
        `"${upTo(i + 1)}" does not exist.${keys.length ? ` ${describeKeys(keys, upTo(i))}` : ""}`,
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

/** The value a pointer names, or `found: false` */
export function readPointer(
  root: unknown,
  pointer: string,
): { found: true; value: unknown } | { found: false } {
  try {
    return { found: true, value: getPointer(root, pointer) };
  } catch (error) {
    if (error instanceof PointerError) return { found: false };
    throw error;
  }
}

/**
 * A path in a value as a pointer that names list items by identity where it can, so it keeps
 * naming the same item when others are added, removed or moved. An item without an identity, or
 * with one it shares, keeps its index. The pointer resolves to what the path does.
 */
export function keyedPointer(root: unknown, path: readonly (string | number)[]): string {
  let current = root;
  const tokens = path.map((part, i) => {
    const node = current;
    if (Array.isArray(node) && INDEX.test(String(part))) {
      current = node[Number(part)];
      const inVariations = path[i - 1] === "variations";
      const identity = identityOf(current, inVariations);
      const unique =
        identity !== undefined &&
        node.filter((item) => identityOf(item, inVariations) === identity).length === 1;
      return unique ? `@${identity}` : part;
    }
    current = isObject(node) && own(node, String(part)) ? node[String(part)] : undefined;
    return part;
  });
  return formatPointer(tokens);
}

function describeKeys(keys: string[], at: string): string {
  const shown = keys.slice(0, 12).map((key) => `"${key}"`);
  if (keys.length > 12) shown.push(`and ${keys.length - 12} more`);
  return `${at ? `"${at}"` : "The root"} has ${shown.join(", ")}.`;
}

export function describeValue(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "a list";
  if (typeof value === "object") return "an object";
  if (typeof value === "string") return `the string ${JSON.stringify(value)}`;
  return `${typeof value === "number" ? "the number" : "the boolean"} ${String(value)}`;
}
