import { getPortableRegexError } from "./regexSafety";

/**
 * Schema patterns are JavaScript regular expressions with the `u` flag, as
 * `@featurevisor/schemas` compiles them, so `.` and negated classes read code
 * points as every SDK's engine does, and lengths and patterns count alike.
 */

function compiles(source: string, flags: string): boolean {
  try {
    new RegExp(source, flags);
    return true;
  } catch {
    return false;
  }
}

/** Characters an escape may name with the `u` flag, and outside a class nothing else. */
const SYNTAX = "^$\\.*+?()[]{}|/";
const CLASS_ESCAPES = "dDwWsS";
const HEX = /^[0-9a-fA-F]$/;

function isHex(source: string, from: number, count: number): boolean {
  for (let index = from; index < from + count; index++) {
    if (index >= source.length || !HEX.test(source[index])) return false;
  }
  return true;
}

/**
 * An escape at `index`, written so that it means with `u` what it means
 * without, and how many characters of the source it takes.
 */
function rewriteEscape(source: string, index: number, inClass: boolean): [string, number] {
  const letter = source[index + 1];
  if (letter === undefined) return ["\\\\", 1];
  if ("dDwWsSfnrtv".includes(letter)) return [`\\${letter}`, 2];
  // A word boundary outside a class, a backspace inside one.
  if (letter === "b" || (letter === "B" && !inClass)) return [`\\${letter}`, 2];
  if (letter === "0") {
    // A legacy octal escape, such as `\012`, as its character.
    let end = index + 2;
    while (end < index + 4 && end < source.length && /[0-7]/.test(source[end])) end++;
    if (end === index + 2) return ["\\0", 2];
    const code = parseInt(source.slice(index + 1, end), 8);
    return [`\\x${code.toString(16).padStart(2, "0")}`, end - index];
  }
  if (letter === "c") {
    const control = source[index + 2];
    return control !== undefined && /[A-Za-z]/.test(control) ? [`\\c${control}`, 3] : ["\\\\c", 2];
  }
  if (letter === "x")
    return isHex(source, index + 2, 2) ? [source.slice(index, index + 4), 4] : ["x", 2];
  if (letter === "u")
    return isHex(source, index + 2, 4) ? [source.slice(index, index + 6), 6] : ["u", 2];
  if (letter === "k" && !source.includes("(?<")) return ["k", 2];
  if (/[1-9]/.test(letter)) return [`\\${letter}`, 2];
  if (SYNTAX.includes(letter) || (inClass && letter === "-")) return [`\\${letter}`, 2];
  // Any other escaped character is that character, which `u` writes without the escape.
  const codePoint = source.codePointAt(index + 1)!;
  const character = String.fromCodePoint(codePoint);
  return [character, 1 + character.length];
}

/** A pattern written for JavaScript without `u`, rewritten to mean the same with it. */
function rewrite(source: string): string {
  let out = "";
  let inClass = false;
  // Whether the last thing written in a class is a class escape, which cannot start or end a range with `u`.
  let afterClassEscape = false;
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    if (char === "\\") {
      const [text, length] = rewriteEscape(source, index, inClass);
      out += text;
      afterClassEscape =
        inClass && text.length === 2 && text[0] === "\\" && CLASS_ESCAPES.includes(text[1]);
      index += length;
      continue;
    }
    if (inClass) {
      if (char === "]") {
        inClass = false;
        out += "]";
      } else if (
        char === "-" &&
        source[index + 1] !== "]" &&
        (afterClassEscape ||
          (source[index + 1] === "\\" && CLASS_ESCAPES.includes(source[index + 2] ?? "")))
      ) {
        out += "\\-";
      } else {
        out += char;
      }
      afterClassEscape = false;
      index++;
      continue;
    }
    if (char === "[") {
      inClass = true;
      out += "[";
      index++;
      if (source[index] === "^") {
        out += "^";
        index++;
      }
      continue;
    }
    if (char === "{") {
      const quantifier = /^\{\d+(?:,\d*)?\}/.exec(source.slice(index));
      if (quantifier) {
        out += quantifier[0];
        index += quantifier[0].length;
      } else {
        out += "\\{";
        index++;
      }
      continue;
    }
    if (char === "}" || char === "]") {
      out += `\\${char}`;
      index++;
      continue;
    }
    out += char;
    index++;
  }
  return out;
}

/**
 * A schema pattern as it compiles with `u`: the pattern itself, or one written
 * for JavaScript without `u` rewritten to mean the same, such as `[a-z\_]` as
 * `[a-z_]`. Undefined when it does not compile either way.
 */
export function toUnicodePattern(source: string): string | undefined {
  if (compiles(source, "u")) return source;
  if (!compiles(source, "")) return undefined;
  const rewritten = rewrite(source);
  return compiles(rewritten, "u") ? rewritten : undefined;
}

/** A schema pattern compiled with `u`, through `toUnicodePattern`, or undefined when it does not compile. */
export function compileSchemaPattern(source: string): RegExp | undefined {
  const unicode = toUnicodePattern(source);
  return unicode === undefined ? undefined : new RegExp(unicode, "u");
}

/**
 * Why a pattern a target delivers is outside what every SDK reads alike, or
 * null when it is inside. A pattern that does not compile with `u` is the
 * schema's own lint error, so it is not reported again here.
 */
export function getSchemaPatternError(pattern: string): string | null {
  if (!compiles(pattern, "u")) return null;
  const portable = getPortableRegexError(pattern);
  if (portable) return portable;

  let inClass = false;
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern[index];
    if (char === "\\") {
      const letter = pattern[index + 1];
      if (letter === "b" || letter === "B") {
        return inClass
          ? "must not use `[\\b]`, a backspace some SDKs read otherwise"
          : `must not use \`\\${letter}\`, since SDKs count different characters as letters at a word boundary`;
      }
      if (letter === "p" || letter === "P") {
        return `must not use \`\\${letter}{...}\`, Unicode properties some SDKs do not have`;
      }
      if (letter === "u" || letter === "c" || letter === "0") {
        return `must not use \`\\${letter}\` escapes, which some SDKs cannot compile`;
      }
      index++;
      continue;
    }
    if (inClass) {
      if (char === "]") inClass = false;
      continue;
    }
    if (char === "[") {
      const rest = pattern.slice(index);
      if (rest.startsWith("[]") || rest.startsWith("[^]")) {
        return "must not use `[]` or `[^]`, which some SDKs cannot compile";
      }
      inClass = true;
      if (pattern[index + 1] === "^") index++;
    }
  }
  for (const char of pattern) {
    if (char.codePointAt(0)! > 0xffff) {
      return `must not contain "${char}", a character beyond U+FFFF, which some SDKs read as two`;
    }
  }
  return null;
}
