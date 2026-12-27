import { formatPointer } from "./pointer";

/**
 * Where a line stands in a definition's file, as a pointer such as `/rules/production/@everyone`.
 * It goes by how far in the lines are, which YAML and JSON share, so it needs no parser and says
 * nothing of a format that is written another way.
 */

const BLANK = /^\s*(#.*)?$/;
/** Where an item begins: after its dash in YAML, on a line of its own in JSON */
const ITEM = /^\s*(-(?:\s+|$)|[{[]\s*$)/;
const KEY = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s"'[\]{}][^:]*?)\s*:(?=\s|$)/;

const depthOf = (line: string) => line.search(/\S/);
/** What a line says, after the dash of an item that begins on it */
const contentOf = (line: string) => line.replace(/^\s*-\s+/, "").trim();
/** How far in that is */
const contentDepthOf = (line: string) => line.match(/^\s*(?:-\s+)?/)![0].length;

function plain(text: string): string {
  const quoted = /^(["'])(.*?)\1/.exec(text);
  return quoted ? quoted[2] : text.replace(/\s+#.*$/, "").replace(/,$/, "");
}

const keyOf = (line: string) => {
  const key = KEY.exec(contentOf(line))?.[1];
  return key === undefined ? undefined : plain(key);
};

/** An item as pointers name it: by what identifies it, or else by its index */
function itemAt(lines: string[], at: number, list: string | number | undefined) {
  const depth = depthOf(lines[at]);
  const identity = list === "variations" ? /^"?(?:key|value)"?\s*:/ : /^"?key"?\s*:/;
  let inside: number | undefined;
  for (let i = at; i < lines.length; i++) {
    if (BLANK.test(lines[i]) || (i === at && !contentOf(lines[i]).includes(":"))) continue;
    if (i > at && depthOf(lines[i]) <= depth) break;
    const content = contentOf(lines[i]);
    inside ??= contentDepthOf(lines[i]);
    if (contentDepthOf(lines[i]) !== inside || !identity.test(content)) continue;
    const name = plain(content.slice(content.indexOf(":") + 1).trim());
    if (name && !/\s/.test(name)) return `@${name}`;
  }
  let index = 0;
  for (let i = at - 1; i >= 0; i--) {
    if (BLANK.test(lines[i]) || depthOf(lines[i]) > depth) continue;
    if (depthOf(lines[i]) < depth) break;
    if (ITEM.test(lines[i])) index++;
    else if (keyOf(lines[i]) !== undefined) break;
  }
  return index;
}

function pathOf(lines: string[], at: number): (string | number)[] {
  const depth = depthOf(lines[at]);
  const isItem = ITEM.test(lines[at]);
  for (let i = at - 1; i >= 0; i--) {
    const line = lines[i];
    if (BLANK.test(line)) continue;
    const isAbove = depthOf(line) < depth;
    // YAML may write the items of a list as far in as its key
    const isListKey = isItem && depthOf(line) === depth && !ITEM.test(line);
    if (!isAbove && !isListKey) continue;
    const path = pathOf(lines, i);
    const key = keyOf(line);
    if (!ITEM.test(line)) return key === undefined ? path : [...path, key];
    // The outermost braces of a JSON file are no item, as they are in no list
    if (path.length === 0) return path;
    path.push(itemAt(lines, i, path[path.length - 1]));
    return key !== undefined && contentDepthOf(line) < depth ? [...path, key] : path;
  }
  return [];
}

/** What the line is in, or nothing where it is at the root of the definition */
export const placeOf = (lines: string[], at: number) => formatPointer(pathOf(lines, at));
