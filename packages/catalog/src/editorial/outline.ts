import type { Path } from "../editable";
import type { Value } from "./values";

/**
 * What a YAML or JSON file says and where, read while it is typed. It is no parser: whatever is
 * not finished or wrong is taken for what it most likely becomes, and never keeps the rest from
 * being read. What the file means is up to the project's own parser, on the server.
 */

export type FileFormat = "yml" | "json";

export function getFormat(path: string | undefined): FileFormat | undefined {
  const extension = path?.split(".").pop();
  return extension === "json" ? "json" : /^ya?ml$/.test(extension || "") ? "yml" : undefined;
}

export interface Range {
  start: number;
  end: number;
}

/** A stretch of a text as the file has it, beside what it says, which is another for `\n` */
interface Piece extends Range {
  text: string;
}

/** Text, a number or the like, from its first character to its last, quotes included */
export interface Scalar extends Range {
  style: "plain" | "single" | "double" | "block";
  pieces: Piece[];
  text: string;
  value: unknown;
}

/** One thing the file says: a key with what it is, or an item of a list */
export interface Part {
  path: Path;
  /** Its key, or the dash of an item */
  key?: Range;
  scalar?: Scalar;
  /** How far in its key or its dash stands */
  column: number;
  /** What it says begins on a line of its own, below its key */
  isBelow?: boolean;
  /** Within brackets, where line breaks and room mean nothing */
  isInline?: boolean;
}

/** A word that is no key yet, as its colon is still to come */
export interface Loose extends Range {
  /** The object that it would be a key of, or the list that it stands in */
  path: Path;
  column: number;
  isInline?: boolean;
}

export interface Token extends Range {
  type: "key" | "scalar" | "punctuation" | "comment";
  part?: Part;
}

export interface Outline {
  value: unknown;
  parts: Part[];
  loose: Loose[];
  /** In the order they are written, for their colours */
  tokens: Token[];
}

/** Stands for the caret while the place it is in is looked for, as no file has it */
const CARET = "\uE000";
const withoutCaret = (text: string) => text.replace(CARET, "");

const KEY =
  /^("(?:[^"\\\n]|\\.)*"|'(?:[^'\n]|'')*'|[^\s#'"[\]{},&*!|>%@`-][^\n]*?|-[^\s][^\n]*?)[ \t]*(:)(?=\s|$)/;
const NUMBER = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?$/i;
const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", "0": "\0", b: "\b", f: "\f" };

/** What plain text means, as YAML 1.2 and JSON have it */
function resolvePlain(text: string): unknown {
  if (text === "" || text === "~" || text === "null") return null;
  if (text === "true" || text === "false") return text === "true";
  return NUMBER.test(text) ? Number(text) : text;
}

const toScalar = (range: Range, style: Scalar["style"], pieces: Piece[]): Scalar => {
  const text = withoutCaret(pieces.map((piece) => piece.text).join(""));
  return {
    ...range,
    style,
    pieces,
    text,
    value: style === "plain" ? resolvePlain(text) : text,
  };
};

type Put = (value: unknown) => void;

export function readOutline(source: string, format: FileFormat): Outline {
  const parts: Part[] = [];
  const loose: Loose[] = [];
  const tokens: Token[] = [];
  let root: unknown;

  const say = (type: Token["type"], start: number, end: number, part?: Part) => {
    if (end > start) tokens.push({ type, start, end, ...(part && { part }) });
  };
  const lineEnd = (at: number) => {
    const end = source.indexOf("\n", at);
    return end === -1 ? source.length : end;
  };
  const indentAt = (start: number) => {
    let at = start;
    while (source[at] === " ") at++;
    return at - start;
  };
  const isBlank = (start: number) => source.slice(start, lineEnd(start)).trim() === "";
  /** Where the lines end that are further in than a column, which is as far as a value can go */
  const endOfDeeper = (at: number, column: number) => {
    let end = lineEnd(at);
    for (let next = end + 1; next < source.length; next = lineEnd(next) + 1) {
      if (isBlank(next)) continue;
      const isCloser = /^\s*[\]}]/.test(withoutCaret(source.slice(next, lineEnd(next))));
      if (indentAt(next) <= column && !isCloser) break;
      end = lineEnd(next);
    }
    return end;
  };

  function readQuoted(start: number, end: number): Scalar {
    const quote = source[start];
    const pieces: Piece[] = [];
    let at = start + 1;
    let from = at;
    const flush = () => {
      if (at > from) pieces.push({ start: from, end: at, text: source.slice(from, at) });
    };
    while (at < end && source[at] !== "\n") {
      const isEscape =
        quote === '"' ? source[at] === "\\" : source[at] === "'" && source[at + 1] === "'";
      if (isEscape && at + 1 < end) {
        flush();
        const code = /^\\u([\da-f]{4})/i.exec(source.slice(at, at + 6))?.[1];
        const length = code ? 6 : 2;
        const next = source[at + 1];
        const text = code ? String.fromCharCode(parseInt(code, 16)) : (ESCAPES[next] ?? next);
        pieces.push({ start: at, end: at + length, text: quote === "'" ? "'" : text });
        at += length;
        from = at;
      } else if (source[at] === quote) {
        break;
      } else at++;
    }
    flush();
    const close = source[at] === quote && at < end ? at + 1 : at;
    return toScalar({ start, end: close }, quote === '"' ? "double" : "single", pieces);
  }

  /** What is in brackets, and all of a JSON file. Returns where it ends. */
  function readInline(from: number, end: number, part: Part, put: Put): number {
    const skip = (at: number) => {
      while (at < end) {
        if (/\s/.test(source[at])) at++;
        else if (source[at] === "#" && /\s/.test(source[at - 1] ?? " ")) {
          const stop = Math.min(end, lineEnd(at));
          say("comment", at, stop);
          at = stop;
        } else break;
      }
      return at;
    };
    const punctuate = (at: number) => {
      say("punctuation", at, at + 1);
      return at + 1;
    };
    let at = skip(from);
    if (at >= end) return at;
    const columnAt = (position: number) => position - (source.lastIndexOf("\n", position - 1) + 1);

    if (source[at] === "[") {
      const list: unknown[] = [];
      put(list);
      at = punctuate(at);
      while ((at = skip(at)) < end) {
        if (source[at] === "]") return punctuate(at);
        if (/[,:}]/.test(source[at])) {
          at = punctuate(at);
          continue;
        }
        const index = list.push(null) - 1;
        const item: Part = {
          path: [...part.path, index],
          column: columnAt(at),
          isInline: true,
        };
        parts.push(item);
        at = readInline(at, end, item, (value) => (list[index] = value));
      }
      return at;
    }

    if (source[at] === "{") {
      const object: Value = {};
      put(object);
      at = punctuate(at);
      while ((at = skip(at)) < end) {
        if (source[at] === "}") return punctuate(at);
        if (/[,:[\]{]/.test(source[at])) {
          at = punctuate(at);
          continue;
        }
        const start = at;
        const quoted = /["']/.test(source[at]) ? readQuoted(at, end) : undefined;
        if (quoted) at = quoted.end;
        else while (at < end && !/[,:[\]{}\n]/.test(source[at])) at++;
        const name = quoted ? quoted.text : withoutCaret(source.slice(start, at)).trim();
        const stop = quoted ? at : start + source.slice(start, at).trimEnd().length;
        const colon = /^\s*:/.exec(source.slice(at, end));
        if (!colon) {
          say("key", start, stop);
          loose.push({
            path: part.path,
            start,
            end: stop,
            column: columnAt(start),
            isInline: true,
          });
          continue;
        }
        const entry: Part = {
          path: [...part.path, name],
          key: { start, end: stop },
          column: columnAt(start),
          isInline: true,
        };
        parts.push(entry);
        say("key", start, stop, entry);
        object[name] = null;
        at = punctuate(at + colon[0].length - 1);
        const next = skip(at);
        if (!/[,}\]]/.test(source[next] ?? ",")) {
          at = readInline(next, end, entry, (value) => (object[name] = value));
        }
      }
      return at;
    }

    if (/["']/.test(source[at])) {
      part.scalar = readQuoted(at, end);
    } else {
      const start = at;
      const over = format === "json" ? /^[,[\]{}:\s]/ : /^(?:[,[\]{}\n]|:\s|\s#)/;
      while (at < end && !over.test(source.slice(at, at + 2))) at++;
      const stop = start + source.slice(start, at).trimEnd().length;
      if (stop === start) return punctuate(start);
      const text = source.slice(start, stop);
      part.scalar = toScalar({ start, end: stop }, "plain", [{ start, end: stop, text }]);
    }
    put(part.scalar.value);
    say("scalar", part.scalar.start, part.scalar.end, part);
    return part.scalar.end;
  }

  function readBlock() {
    interface Frame {
      column: number;
      path: Path;
      value: Value | unknown[];
    }
    /** A key or an item that has nothing beside it, so that what it says may come below */
    interface Open {
      part: Part;
      put: Put;
    }
    const frames: Frame[] = [];
    let open: Open | undefined;

    /** The object or list that stands at a column, which may be the first of it */
    function enter(isList: boolean, column: number): Frame | undefined {
      const isOwn = (frame: Frame) =>
        frame.column === column && Array.isArray(frame.value) === isList;
      // A list may stand as far out as the key it belongs to
      const isUnder =
        open && (open.part.column < column || (isList && open.part.column === column));
      while (frames.length > 0) {
        const top = frames[frames.length - 1];
        if (isOwn(top)) return top;
        if (top.column < column || (isUnder && top.column === column)) break;
        frames.pop();
      }
      const value: Frame["value"] = isList ? [] : {};
      if (open && isUnder) open.put(value);
      else if (root === undefined && frames.length === 0) root = value;
      else return undefined;
      const frame = { column, path: open && isUnder ? open.part.path : [], value };
      frames.push(frame);
      open = undefined;
      return frame;
    }

    /** What is said beside a key or a dash. Returns where the next line to read starts. */
    function readBeside(from: number, owner: Open): number {
      const stop = lineEnd(from);
      const { part, put } = owner;
      let at = from;
      while (source[at] === " " || source[at] === "\t") at++;
      const head = /^(?:[&!][^\s]*[ \t]*)+/.exec(source.slice(at, stop))?.[0] ?? "";
      say("punctuation", at, at + head.trimEnd().length);
      at += head.length;
      if (at >= stop || source[at] === "#") {
        say("comment", at, stop);
        open = owner;
        return stop + 1;
      }
      open = undefined;
      if (/^[|>][-+\d]*[ \t]*(?:#|$)/.test(source.slice(at, stop))) {
        return readLines(at, owner);
      }
      if (source[at] === "[" || source[at] === "{") {
        const end = readInline(at, endOfDeeper(at, part.column), part, put);
        return endLine(end);
      }
      if (/["']/.test(source[at])) {
        part.scalar = readQuoted(at, stop);
        put(part.scalar.value);
        say("scalar", part.scalar.start, part.scalar.end, part);
        return endLine(part.scalar.end);
      }
      const pieces: Piece[] = [];
      let next = at;
      do {
        const end = lineEnd(next);
        const comment = /\s#/.exec(source.slice(next, end));
        const over = comment ? next + comment.index : end;
        const text = source.slice(next, over).trimEnd();
        const last = pieces[pieces.length - 1];
        if (last) pieces.push({ start: last.end, end: next, text: " " });
        pieces.push({ start: next, end: next + text.length, text });
        at = next + text.length;
        next = end + 1 + indentAt(end + 1);
        if (comment) break;
        // The same text goes on below, further in, for as long as it says nothing of its own
      } while (
        next < source.length &&
        !isBlank(next) &&
        next - (source.lastIndexOf("\n", next - 1) + 1) > part.column &&
        !/^(?:-\s|#)/.test(source.slice(next, next + 2)) &&
        !KEY.test(source.slice(next, lineEnd(next)))
      );
      part.scalar = toScalar({ start: pieces[0].start, end: at }, "plain", pieces);
      put(part.scalar.value);
      say("scalar", part.scalar.start, part.scalar.end, part);
      return endLine(at);
    }

    /** What is left of a line that said all it can, which is a comment at most */
    function endLine(at: number): number {
      const stop = lineEnd(at);
      const rest = source.slice(at, stop);
      const start = at + rest.length - rest.trimStart().length;
      say(rest.trim().startsWith("#") ? "comment" : "punctuation", start, stop);
      return stop + 1;
    }

    /** Text over several lines, after `|` or `>` */
    function readLines(start: number, { part, put }: Open): number {
      const headEnd = lineEnd(start);
      say("punctuation", start, headEnd);
      let first = headEnd + 1;
      while (first < source.length && isBlank(first)) first = lineEnd(first) + 1;
      const column = indentAt(first);
      const pieces: Piece[] = [];
      let end = headEnd;
      let next = headEnd + 1;
      if (first < source.length && column > part.column) {
        let line = headEnd + 1;
        while (line < source.length && (isBlank(line) || indentAt(line) >= column)) {
          const stop = lineEnd(line);
          const from = Math.min(line + column, stop);
          if (line > headEnd + 1) pieces.push({ start: line - 1, end: from, text: "\n" });
          pieces.push({ start: from, end: stop, text: source.slice(from, stop) });
          if (!isBlank(line)) {
            end = stop;
            next = stop + 1;
          }
          line = stop + 1;
        }
      }
      const said = pieces.filter((piece) => piece.end <= end);
      part.scalar = toScalar({ start, end }, "block", said);
      const { text } = part.scalar;
      const isFolded = source[start] === ">";
      const isStripped = /^[|>]\d*-/.test(source.slice(start, headEnd));
      part.scalar.value =
        (isFolded
          ? // Lines run on, unless one is left out between them
            text.replace(/([^\n])\n(\n*)(?=\S)/g, (_, last, more) => last + (more || " "))
          : text) + (said.length > 0 && !isStripped ? "\n" : "");
      put(part.scalar.value);
      if (said.length > 0) say("scalar", said[0].start, end, part);
      return next;
    }

    let line = 0;
    while (line < source.length) {
      const stop = lineEnd(line);
      let column = indentAt(line);
      let at = line + column;
      if (at >= stop || source.slice(at, stop).trim() === "") {
        line = stop + 1;
        continue;
      }
      if (source[at] === "#" || /^(?:---|\.\.\.|%)/.test(source.slice(line, stop))) {
        say(source[at] === "#" ? "comment" : "punctuation", at, stop);
        line = stop + 1;
        continue;
      }

      let owner: Open | undefined;
      let isLost = false;
      let dash: RegExpExecArray | null;
      while ((dash = /^-(?:[ \t]+|$)/.exec(source.slice(at, stop)))) {
        const list = enter(true, column);
        say("punctuation", at, at + 1);
        const items = (list?.value ?? []) as unknown[];
        const index = items.push(null) - 1;
        isLost ||= !list;
        const part: Part = {
          path: [...(list?.path || []), index],
          key: { start: at, end: at + 1 },
          column,
        };
        if (!isLost) parts.push(part);
        owner = { part, put: (value) => (items[index] = value) };
        open = owner;
        at += dash[0].length;
        column += dash[0].length;
      }

      const key = KEY.exec(source.slice(at, stop));
      if (key && !/\s#/.test(key[1].replace(/^(["']).*\1$/, ""))) {
        const object = enter(false, column);
        const isQuoted = /^["']/.test(key[1]);
        const name = isQuoted
          ? readQuoted(at, at + key[1].length).text
          : withoutCaret(key[1]).trim();
        const value = (object?.value ?? {}) as Value;
        value[name] = null;
        const part: Part = {
          path: [...(object?.path || []), name],
          key: { start: at, end: at + key[1].length },
          column,
        };
        if (object) parts.push(part);
        say("key", at, at + key[1].length, object && part);
        const colon = at + key[0].length;
        say("punctuation", colon - 1, colon);
        line = readBeside(colon, { part, put: (next) => (value[name] = next) });
        continue;
      }

      if (owner) {
        line = at >= stop ? stop + 1 : readBeside(at, owner);
        continue;
      }
      if (open && open.part.column < column && at < stop) {
        // What the line above left to be said here
        open.part.isBelow = true;
        line = readBeside(at, open);
        continue;
      }
      // A word by itself, which is likely to become a key beside those it stands with
      const text = source
        .slice(at, stop)
        .replace(/\s#.*$/, "")
        .trimEnd();
      const isWithin = (frame: Frame) => frame.column === column;
      const own = frames.find(isWithin);
      if (own || (frames.length === 0 && root === undefined && column === 0)) {
        loose.push({ path: own?.path || [], start: at, end: at + text.length, column });
      }
      say("key", at, at + text.length);
      line = endLine(at + text.length);
    }
  }

  if (format === "json") {
    const part: Part = { path: [], column: 0, isInline: true };
    readInline(0, source.length, part, (value) => (root = value));
  } else readBlock();
  return { value: root, parts, loose, tokens };
}

/** Where a position in a text is in the file */
export function toOffset({ pieces, end }: Scalar, position: number): number {
  let at = 0;
  for (const piece of pieces) {
    if (
      position < at + piece.text.length ||
      (position === at + piece.text.length && !isBreak(piece))
    ) {
      const within = position - at;
      const isSame = piece.end - piece.start === piece.text.length;
      return isSame ? piece.start + within : within === 0 ? piece.start : piece.end;
    }
    at += piece.text.length;
  }
  return pieces[pieces.length - 1]?.end ?? end;
}

/** A line's own break ends where the text of the next line starts, which is where a caret is */
const isBreak = ({ text }: Piece) => text === "\n";

/** Where a place in the file is in a text it is within */
export function toPosition({ pieces }: Scalar, offset: number): number {
  let at = 0;
  for (const piece of pieces) {
    if (offset < piece.end) {
      const isSame = piece.end - piece.start === piece.text.length;
      return at + (isSame ? Math.max(0, offset - piece.start) : 0);
    }
    at += piece.text.length;
  }
  return at;
}

/** Where the caret is: on a key of an object, or in what something is */
export interface Place {
  /** Of the object that the key is in, or of what is said */
  path: Path;
  isKey: boolean;
  /** The word, which something chosen takes the place of, without its quotes */
  from: number;
  to: number;
  /** What of it is before the caret */
  typed: string;
  /** Its quotes, if it has any, and whether they are closed */
  quote?: '"' | "'";
  isClosed?: boolean;
  /** How far in it stands, and the key or the dash that it belongs to */
  column: number;
  owner: number;
  /**
   * What it stands beside: nothing on its line, a dash, or a key. Within brackets it matters as
   * little as line breaks do.
   */
  beside: "nothing" | "dash" | "key" | "brackets";
  /** A key that has its colon already */
  hasColon: boolean;
  /** The whole file without the caret, and the text that it is in */
  outline: Outline;
  scalar?: Scalar;
  /** The key as it is so far, which is no other key of its object */
  own?: string;
}

export function findPlace(source: string, caret: number, format: FileFormat): Place | undefined {
  const marked = source.slice(0, caret) + CARET + source.slice(caret);
  const outline = readOutline(marked, format);
  const has = (range: Range | undefined) => range && range.start <= caret && caret < range.end;
  const back = (offset: number) => (offset > caret ? offset - 1 : offset);
  const shift = <Type extends Range>(range: Type): Type => ({
    ...range,
    start: back(range.start),
    end: back(range.end),
  });

  /** The word between the quotes it may have */
  const readWord = ({ start, end }: Range) => {
    const first = marked[start];
    const quote = first === '"' || first === "'" ? first : undefined;
    const isClosed = Boolean(quote) && end - start > 1 && marked[end - 1] === quote;
    const from = quote ? start + 1 : start;
    return {
      from,
      to: back(isClosed ? end - 1 : end),
      typed: source.slice(from, caret),
      quote: quote as Place["quote"],
      isClosed,
    };
  };

  const word = outline.loose.find(has);
  if (word) {
    return {
      ...readWord(word),
      path: word.path,
      isKey: true,
      column: word.column,
      owner: word.column,
      beside: word.isInline
        ? "brackets"
        : /(?:^|\n)\s*(?:-\s+)+$/.test(source.slice(0, word.start))
          ? "dash"
          : "nothing",
      hasColon: false,
      outline,
      own: withoutCaret(marked.slice(word.start, word.end)),
    };
  }
  for (const part of outline.parts) {
    if (part.key && has(part.key) && typeof part.path[part.path.length - 1] === "string") {
      return {
        ...readWord(part.key),
        path: part.path.slice(0, -1),
        isKey: true,
        column: part.column,
        owner: part.column,
        beside: part.isInline ? "brackets" : "nothing",
        hasColon: true,
        outline,
        own: String(part.path[part.path.length - 1]),
      };
    }
    const { scalar } = part;
    if (!scalar || !has(scalar)) continue;
    const lineStart = source.lastIndexOf("\n", scalar.start - 1) + 1;
    const isItem = typeof part.path[part.path.length - 1] === "number";
    const isBlock = scalar.style === "block";
    return {
      ...readWord(scalar),
      ...(isBlock && { quote: undefined, isClosed: undefined }),
      path: part.path,
      isKey: false,
      column: scalar.start - lineStart,
      owner: part.column,
      beside: part.isInline ? "brackets" : part.isBelow ? "nothing" : isItem ? "dash" : "key",
      hasColon: false,
      outline,
      scalar: {
        ...shift(scalar),
        pieces: scalar.pieces.map((piece) => ({
          ...shift(piece),
          text: withoutCaret(piece.text),
        })),
      },
    };
  }
  return undefined;
}

/** What an outline has at a path, or at the part of it that there is */
export function findPart({ parts }: Outline, path: Path): Part | undefined {
  for (let length = path.length; length > 0; length--) {
    const found = parts.find(
      (part) => part.path.length === length && part.path.every((each, at) => each === path[at]),
    );
    if (found) return found;
  }
  return undefined;
}
