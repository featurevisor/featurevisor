/**
 * Reads the YAML that definitions are mostly written in, many times faster than the `yaml`
 * package, and leaves everything else to it.
 *
 * It knows block mappings and sequences, collections in brackets on one line, and scalars on one
 * line, with comments anywhere. Whatever it has the slightest doubt about, such as an anchor, a tag,
 * a block scalar, an escape, text over several lines or a mistake, ends in `undefined`, and the
 * caller parses the whole source with `yaml` instead. It never guesses and it reports no errors of
 * its own, so a source has one meaning whichever of the two reads it.
 */

/** Tabs, carriage returns and other control characters, which YAML has rules of its own for */
const UNUSUAL_CHARACTERS = /[\x00-\x09\x0b-\x1f\x7f-\xa0\u2028\u2029\ufeff]/;

/** A key on one line and its colon. A plain one starts with a letter, so it is never a number. */
const KEY = /(?:([A-Za-z_$][A-Za-z0-9_$./:-]*)|"([^"\\\n]*)"|'([^'\n]*)'):(?=[ \n]|$)/y;
/** In braces, a quoted key needs no space after its colon */
const FLOW_KEY = /(?:([A-Za-z_$][A-Za-z0-9_$./:-]*):(?= )|"([^"\\\n]*)":|'([^'\n]*)':)/y;

/** What a plain scalar may start with here. Other characters mean something, or might. */
const PLAIN_START = /[A-Za-z0-9_$/(+.<=~^;-]|[^\x00-\xa0]/;
/** A whole plain scalar in brackets, where a colon is part of it unless something ends there */
const FLOW_PLAIN = /[^,[\]{}:#"'&*!|>%@`\\\n]+(?::(?=[^ ,[\]{}\n])[^,[\]{}:#"'&*!|>%@`\\\n]*)*/y;

const WORDS = new Map<string, unknown>([
  ["true", true],
  ["false", false],
  ["null", null],
  ["~", null],
]);
/** The other spellings of the words above, as plain scalars and as keys */
const OTHER_WORDS = /^(?:null|true|false|~)$/i;
const SIMPLE_NUMBER = /^-?(?:0|[1-9][0-9]{0,14})(?:\.[0-9]{1,15})?$/;
const MAYBE_NUMBER = /^[-+.]?[0-9]|^[-+]?\.(?:inf|nan)$/i;
const NUMBER =
  /^(?:0o[0-7]+|0x[0-9a-fA-F]+|[-+]?(?:\.[0-9]+|[0-9]+(?:\.[0-9]*)?)(?:[eE][-+]?[0-9]+)?|[-+]?\.(?:inf|nan))$/i;

/** Thrown to give up, always the same one, since only that it happened matters */
const UNSURE = new Error("Not plain enough");

const SPACE = 32;
const HASH = 35;
const DASH = 45;

/** Other blanks, such as an ideographic space, are part of the text, so `trimEnd` takes too much */
function withoutTrailingSpaces(text: string) {
  let { length } = text;
  while (length > 0 && text.charCodeAt(length - 1) === SPACE) length--;
  return length === text.length ? text : text.slice(0, length);
}

export function readPlainYml(source: string): { value: unknown } | undefined {
  if (UNUSUAL_CHARACTERS.test(source)) return undefined;
  const { length } = source;
  /** Where the line ends */
  let end = -1;
  /** Where reading is */
  let at = 0;
  /** How far what is read next is from the start of its line, or -1 after the last line */
  let indent = 0;

  /** Goes to the next line that says something */
  const nextLine = () => {
    while (end < length) {
      const start = end + 1;
      if (start >= length) break;
      const newline = source.indexOf("\n", start);
      end = newline === -1 ? length : newline;
      at = start;
      while (at < end && source.charCodeAt(at) === SPACE) at++;
      if (at === end || source.charCodeAt(at) === HASH) continue;
      indent = at - start;
      return;
    }
    end = at = length;
    indent = -1;
  };

  /** Goes on after spaces, and tells whether the line has something more than a comment */
  const hasMore = () => {
    const from = at;
    while (at < end && source.charCodeAt(at) === SPACE) at++;
    if (at === end) return false;
    if (source.charCodeAt(at) !== HASH) return true;
    if (at === from) throw UNSURE;
    return false;
  };

  const isItem = () =>
    source.charCodeAt(at) === DASH && (at + 1 === end || source.charCodeAt(at + 1) === SPACE);

  const toScalar = (text: string): unknown => {
    if (WORDS.has(text)) return WORDS.get(text);
    if (MAYBE_NUMBER.test(text)) {
      if (SIMPLE_NUMBER.test(text)) return Number(text);
      if (NUMBER.test(text)) throw UNSURE;
    } else if (OTHER_WORDS.test(text)) throw UNSURE;
    return text;
  };

  const readQuoted = (quote: string): string => {
    const start = ++at;
    const close = source.indexOf(quote, start);
    if (close === -1 || close >= end) throw UNSURE;
    at = close + 1;
    const text = source.slice(start, close);
    // An escape, which for a single quote is two of them
    if (quote === '"' ? text.includes("\\") : source[at] === "'") throw UNSURE;
    return text;
  };

  /** A key's name, or undefined where there is none */
  const readKey = (pattern: RegExp): string | undefined => {
    pattern.lastIndex = at;
    const match = pattern.exec(source);
    if (!match) return undefined;
    const key = match[1] ?? match[2] ?? match[3];
    if (key === "__proto__" || key.length > 1000) throw UNSURE;
    if (match[1] !== undefined && OTHER_WORDS.test(key)) throw UNSURE;
    at = pattern.lastIndex;
    return key;
  };

  const set = (map: Record<string, unknown>, key: string, value: unknown) => {
    if (Object.prototype.hasOwnProperty.call(map, key)) throw UNSURE;
    map[key] = value;
  };

  const skipSpaces = () => {
    while (at < end && source.charCodeAt(at) === SPACE) at++;
  };

  /** One value in brackets, or in place of a key's or item's value when it starts with one */
  const readFlow = (): unknown => {
    const first = source[at];
    if (first === '"' || first === "'") return readQuoted(first);
    if (first === "[") {
      const items: unknown[] = [];
      at++;
      skipSpaces();
      if (source[at] === "]") {
        at++;
        return items;
      }
      for (;;) {
        items.push(readFlow());
        skipSpaces();
        const next = source[at++];
        if (next === "]") return items;
        if (next !== ",") throw UNSURE;
        skipSpaces();
      }
    }
    if (first === "{") {
      const map: Record<string, unknown> = {};
      at++;
      skipSpaces();
      if (source[at] === "}") {
        at++;
        return map;
      }
      for (;;) {
        const key = readKey(FLOW_KEY);
        if (key === undefined) throw UNSURE;
        skipSpaces();
        set(map, key, readFlow());
        skipSpaces();
        const next = source[at++];
        if (next === "}") return map;
        if (next !== ",") throw UNSURE;
        skipSpaces();
      }
    }
    if (at >= end || !PLAIN_START.test(first)) throw UNSURE;
    if (first === "-" && !/[0-9]/.test(source[at + 1])) throw UNSURE;
    FLOW_PLAIN.lastIndex = at;
    const match = FLOW_PLAIN.exec(source);
    if (!match) throw UNSURE;
    at = FLOW_PLAIN.lastIndex;
    return toScalar(withoutTrailingSpaces(match[0]));
  };

  /** What follows a key or a dash on its line, which has to end there */
  const readInline = (): unknown => {
    const first = source[at];
    let value: unknown;
    if (first === '"' || first === "'" || first === "[" || first === "{") {
      value = readFlow();
      if (hasMore()) throw UNSURE;
    } else {
      if (!PLAIN_START.test(first)) throw UNSURE;
      if (first === "-" && !/[0-9]/.test(source[at + 1] || "")) throw UNSURE;
      let text = source.slice(at, end);
      const comment = text.indexOf(" #");
      if (comment !== -1) text = text.slice(0, comment);
      text = withoutTrailingSpaces(text);
      if (text.endsWith(":") || text.includes(": ")) throw UNSURE;
      value = toScalar(text);
    }
    return value;
  };

  /** The value after a key or a dash at `parent`, on the same line or on those below */
  const readValue = (parent: number, inSequence: boolean): unknown => {
    if (hasMore()) {
      const value = readInline();
      nextLine();
      return value;
    }
    nextLine();
    if (indent > parent) return readBlock();
    // A sequence may start right below its key
    if (!inSequence && indent === parent && isItem()) return readBlock();
    return null;
  };

  const readBlock = (): unknown => {
    const own = indent;
    if (isItem()) {
      const items: unknown[] = [];
      do {
        const dash = at++;
        const from = at;
        if (hasMore() && at > from) {
          // What follows the dash is as deep as it is written
          indent = own + (at - dash);
          KEY.lastIndex = at;
          if (isItem() || KEY.test(source)) {
            items.push(readBlock());
            continue;
          }
        }
        at = from;
        items.push(readValue(own, true));
      } while (indent === own && isItem());
      // More text for the last value, or a line that belongs to nothing
      if (indent > own) throw UNSURE;
      return items;
    }
    const map: Record<string, unknown> = {};
    do {
      const key = readKey(KEY);
      if (key === undefined) throw UNSURE;
      set(map, key, readValue(own, false));
    } while (indent === own && !isItem());
    if (indent > own) throw UNSURE;
    return map;
  };

  try {
    nextLine();
    if (indent > 0 || at === length) return undefined;
    const value = readBlock();
    return at === length ? { value } : undefined;
  } catch (error) {
    if (error === UNSURE) return undefined;
    throw error;
  }
}
