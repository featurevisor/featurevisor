import type { FileFormat } from "./outline";

/** A change of a text, as if it were typed, and what is selected once it is made */
export interface Typed {
  from: number;
  to: number;
  text: string;
  select?: [start: number, end: number];
}

export interface Pressed {
  key: string;
  shiftKey?: boolean;
  /** ⌘, or Ctrl where there is none */
  metaKey?: boolean;
}

const INDENT = "  ";
const LEAD = /^( *)((?:- +)*)/;

/**
 * What a key does in a file beyond typing itself: lines begin where they are likely to go on, Tab
 * moves them in and out, and ⌘/ makes comments of them.
 */
export function pressKey(
  { key, shiftKey, metaKey }: Pressed,
  source: string,
  start: number,
  end: number,
  format: FileFormat,
): Typed | undefined {
  if (metaKey) return key === "/" && format === "yml" ? comment(source, start, end) : undefined;
  if (key === "Tab") {
    const isSeveral = source.slice(start, end).includes("\n");
    if (!isSeveral && !shiftKey) return { from: start, to: end, text: INDENT };
    return changeLines(source, start, end, (line) =>
      shiftKey ? line.replace(/^ {1,2}/, "") : line && INDENT + line,
    );
  }
  if (shiftKey) return undefined;
  if (key === "Enter") return startLine(source, start, end, format);
  if (key === "Backspace" && start === end) {
    // Room at the start of a line goes as it came
    const before = source.slice(source.lastIndexOf("\n", start - 1) + 1, start);
    return /^(?: {2})+$/.test(before) ? { from: start - 2, to: start, text: "" } : undefined;
  }
  return undefined;
}

function startLine(source: string, start: number, end: number, format: FileFormat): Typed {
  const lineStart = source.lastIndexOf("\n", start - 1) + 1;
  const line = source.slice(lineStart, start);
  const [lead, spaces, dashes] = LEAD.exec(line)!;
  const type = (text: string): Typed => ({ from: start, to: end, text: `\n${text}` });

  /** Further in after a bracket that opens, whose other one goes on a line of its own */
  const open = (column: string): Typed => {
    const closer = /^[ \t]*[\]})]/.exec(source.slice(end));
    if (!closer) return type(column + INDENT);
    const caret = start + 1 + column.length + INDENT.length;
    return {
      ...type(`${column}${INDENT}\n${column}`),
      to: end + closer[0].length - 1,
      select: [caret, caret],
    };
  };

  if (format === "json") return /[[{]\s*$/.test(line) ? open(spaces) : type(spaces);

  const said = line
    .slice(lead.length)
    .replace(/(?:^|\s)#.*$/, "")
    .trimEnd();
  const column = " ".repeat(lead.length);
  if (/(?:^|[\s[{(])[[{(]$/.test(said)) return open(column);
  // What is in brackets goes on further in than the key that it is of
  if (/(?:^|:\s+)[[{][^\]}]*$/.test(said)) return type(column + INDENT);
  if (!said && dashes) {
    // An item that says nothing ends its list, and what is next stands beside what the list is of
    const owner = source
      .slice(0, lineStart)
      .split("\n")
      .reverse()
      .find((above) => above.trim() && /^ */.exec(above)![0].length < spaces.length);
    const [all, before] = LEAD.exec(owner ?? "")!;
    const next = all.length < spaces.length ? all.length : before.length;
    return { from: lineStart, to: end, text: " ".repeat(next) };
  }
  if (/:$|(?:^|\s)[|>][-+\d]*$/.test(said)) return type(column + INDENT);
  if (!dashes) return type(spaces);
  // More of what the item is, or another one where it is only a word
  return type(/^[^\s"'][^:]*:(?:\s|$)|^(["']).*?\1:/.test(said) ? column : lead);
}

/** Changes whole lines, all that a selection touches, and keeps it on them */
function changeLines(
  source: string,
  start: number,
  end: number,
  change: (line: string) => string,
): Typed {
  const from = source.lastIndexOf("\n", start - 1) + 1;
  // One that only reaches the start of a line has none of it
  const last = end > start && source[end - 1] === "\n" ? end - 1 : end;
  const next = source.indexOf("\n", last);
  const to = next === -1 ? source.length : next;
  const before = source.slice(from, to).split("\n");
  const after = before.map(change);
  const text = after.join("\n");
  const first = after[0].length - before[0].length;
  const left = Math.max(from, start + first);
  return { from, to, text, select: [left, start === end ? left : from + text.length] };
}

function comment(source: string, start: number, end: number): Typed {
  const isComment = (line: string) => /^\s*#/.test(line);
  const { from, to } = changeLines(source, start, end, (line) => line);
  const said = source
    .slice(from, to)
    .split("\n")
    .filter((line) => line.trim());
  const column = Math.min(...said.map((line) => /^ */.exec(line)![0].length));
  return changeLines(source, start, end, (line) =>
    !line.trim()
      ? line
      : said.every(isComment)
        ? line.replace(/^(\s*)# ?/, "$1")
        : `${line.slice(0, column)}# ${line.slice(column)}`,
  );
}
