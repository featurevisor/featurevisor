import type { Path } from "../editable";
import { getFormat, readOutline, type Outline, type Token } from "./outline";
import type { Typed } from "./sourceKeys";
import { equal, getAt, identityOf, isObject, type Value } from "./values";

/** What a file says beside its values, which its own page has as well */
export interface Comment {
  text: string;
  /** Where it begins in the file, and the first line of it as it is there */
  start: number;
  line: string;
  /** The part of it that it is about, where that is not all of it, and what that is called */
  beside?: Path;
  part?: string;
}

/** Lists of a definition whose items each have a row on its page */
const LISTS = new Set([
  "assertions",
  "force",
  "issues",
  "mutations",
  "overrides",
  "rules",
  "variations",
]);
/** What is given rather than said of an item, where a name may be any */
const VALUES = new Set(["context", "defaultValue", "mutate", "value", "variables"]);

/** The innermost row of its page that a place in a definition is in */
export function findRow(path: Path): Path | undefined {
  let found: number | undefined;
  for (const [index, part] of path.entries()) {
    if (VALUES.has(String(part))) break;
    const list = path[index - 1];
    const isOfList =
      typeof part === "number" &&
      // By environment, or by the variable that some get another value of
      (LISTS.has(String(list)) ||
        LISTS.has(String(path[index - 2])) ||
        path[index - 2] === "variableOverrides");
    if (isOfList || (list === "variablesSchema" && index === 1)) found = index;
  }
  return found === undefined ? undefined : path.slice(0, found + 1);
}

/** For a tool that reads the file, and not for people */
const FOR_TOOLS = /^(?:yaml-language-server|prettier-ignore|cspell|yamllint|vim):?/;
/** Lines that were taken out rather than words about those that are there */
const TAKEN_OUT = /^(?:- |[a-z][\w.]*:(?: \S+)?$)/;

/** What it says, on as many lines as it is shown on and without what is drawn around it */
function toWords(lines: string[]) {
  const words = lines
    .map((line) => line.replace(/^#+/, "").replace(/^[-=*~#\s]+$|[-=*~#\s]+$/g, ""))
    .filter((line) => line.trim() !== "")
    .map((line) => line.replace(/^ /, ""));
  if (words.length === 0 || FOR_TOOLS.test(words[0]) || TAKEN_OUT.test(words[0])) return "";
  return words.map((line) => line.trim()).join(" ");
}

/** Every comment that is about one of the rows of a page, with the place it is about */
export function listComments(source: string, tokens: Token[]): Array<Comment & { at: Path }> {
  const lineOf = ({ start }: Token) => source.lastIndexOf("\n", start - 1) + 1;
  const columnOf = (token: Token) => token.start - lineOf(token);
  const isAlone = (token: Token) => source.slice(lineOf(token), token.start).trim() === "";
  const isRightBelow = (token: Token, above: Token) =>
    /^\r?\n[ \t]*$/.test(source.slice(above.end, token.start));
  const found: Array<Comment & { at: Path }> = [];

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token.type !== "comment") continue;
    const block = [token];
    /** The last thing said before it that stands no further in */
    const above = (column: number) => {
      let at = index;
      while (at >= 0 && !((tokens[at].part?.column ?? Infinity) <= column)) at--;
      return tokens[at]?.part?.path;
    };
    let about = above(columnOf(token));
    let below: Path | undefined;
    if (isAlone(token)) {
      // One line right below another says more of the same
      while (
        tokens[index + 1]?.type === "comment" &&
        isRightBelow(tokens[index + 1], tokens[index])
      ) {
        block.push(tokens[++index]);
      }
      // Further in than what comes next it is about what is above it, and else about that, but for
      // a heading, which a blank line sets apart
      const next = tokens[index + 1];
      if (columnOf(token) <= (next ? columnOf(next) : 0)) {
        about =
          next && isRightBelow(next, tokens[index])
            ? tokens.slice(index + 1).find(({ part }) => part)?.part?.path
            : undefined;
        if (next?.type === "punctuation") below = about;
      }
    }
    const at = about && findRow(about);
    // Above an item it is about all of that, whatever is said first of it
    const isOfAll = about === below || at?.length === about?.length;
    const beside = at && !isOfAll && about.slice(at.length).filter((part) => part !== "mutate");
    const text = toWords(block.map(({ start, end }) => source.slice(start, end)));
    const line = source.slice(token.start, token.end).trimEnd();
    if (!at || !text) continue;
    found.push({ at, text, start: token.start, line, ...(beside && { beside }) });
  }
  return found;
}

/** What is typed for a comment above one of a list, which leaves the caret where its words go */
export function startComment(source: string, { tokens }: Outline, at: Path): Typed | undefined {
  const first = tokens.findIndex(({ part }) => part && equal(part.path.slice(0, at.length), at));
  const dash = tokens[first - 1];
  if (!dash || source[dash.start] !== "-") return undefined;
  const from = source.lastIndexOf("\n", dash.start - 1) + 1;
  const room = source.slice(from, dash.start);
  // In brackets there is no line of its own for it
  if (room.trim() !== "") return undefined;
  const text = `${room}# `;
  return { from, to: from, text: `${text}\n`, select: [from + text.length, from + text.length] };
}

/** What a part of a row is called beside what is said of it, which for one of a list is its value */
function callPart(row: Value, path: Path) {
  const last = path[path.length - 1];
  if (typeof last !== "number") return String(last);
  const list = path[path.length - 2];
  const item = getAt(row, path);
  return identityOf(item, list) ?? (isObject(item) ? `${list} ${last + 1}` : String(item));
}

interface Text {
  source: string;
  value: Value;
}

const known = new WeakMap<Text, Map<unknown, Comment[]>>();

/** The comments of a file by what they are about, which goes on being that wherever it is moved */
export function getComments(file: Text, path: string | undefined): Map<unknown, Comment[]> {
  const found = known.get(file) ?? new Map<unknown, Comment[]>();
  if (known.has(file)) return found;
  known.set(file, found);
  // Most files have none, and are not read for it
  if (getFormat(path) !== "yml" || !/(?:^|\s)#/.test(file.source)) return found;
  for (const { at, ...comment } of listComments(
    file.source,
    readOutline(file.source, "yml").tokens,
  )) {
    const about = getAt(file.value, at);
    if (!isObject(about)) continue;
    const part = comment.beside && callPart(about, comment.beside);
    found.set(about, [...(found.get(about) ?? []), { ...comment, part }]);
  }
  return found;
}
