import { align } from "./lines";

type Edit = { kind: " " | "-" | "+"; line: string };

/**
 * Line edits along the longest common subsequence, or along the lines another alignment
 * matches. Between two kept lines, the removed lines come before the added ones, as `diff -u`
 * prints them.
 */
export function lineEdits(
  before: string[],
  after: string[],
  alignment: (a: string[], b: string[]) => number[] = align,
): Edit[] {
  const matched = alignment(before, after);
  const edits: Edit[] = [];
  let j = 0;
  before.forEach((line, i) => {
    if (matched[i] === -1) {
      edits.push({ kind: "-", line });
      return;
    }
    while (j < matched[i]) edits.push({ kind: "+", line: after[j++] });
    edits.push({ kind: " ", line });
    j++;
  });
  while (j < after.length) edits.push({ kind: "+", line: after[j++] });
  return edits;
}

/** A text's lines. A last one that no newline ends says so, as `diff -u` and Git mark it. */
function splitLines(text: string): string[] {
  const lines = text.split("\n");
  const last = lines.pop();
  if (last) lines.push(`${last}\n\\ No newline at end of file`);
  return lines;
}

/**
 * A unified diff of two texts, as `diff -u` prints it, with three lines of context. After the lines
 * a hunk is about, `placeOf` may say where they stand, as Git does with the name of a function.
 */
export function unifiedDiff(
  fromName: string,
  toName: string,
  before: string,
  after: string,
  placeOf?: (lines: string[], index: number) => string,
) {
  const [beforeLines, afterLines] = [splitLines(before), splitLines(after)];
  const edits = lineEdits(beforeLines, afterLines);
  const context = 3;
  const output = [`--- ${fromName}`, `+++ ${toName}`];

  let index = 0;
  while (index < edits.length) {
    if (edits[index].kind === " ") {
      index++;
      continue;
    }

    // a hunk runs until two changes are more than twice the context apart
    const start = Math.max(0, index - context);
    let end = index;
    while (end < edits.length) {
      let next = end;
      while (next < edits.length && edits[next].kind === " ") next++;
      if (next >= edits.length || next - end > context * 2) break;
      end = next;
      while (end < edits.length && edits[end].kind !== " ") end++;
    }
    end = Math.min(edits.length, end + context);

    let beforeStart = 1;
    let afterStart = 1;
    for (let k = 0; k < start; k++) {
      if (edits[k].kind !== "+") beforeStart++;
      if (edits[k].kind !== "-") afterStart++;
    }
    const hunk = edits.slice(start, end);
    const beforeCount = hunk.filter((edit) => edit.kind !== "+").length;
    const afterCount = hunk.filter((edit) => edit.kind !== "-").length;

    const says = hunk.findIndex(({ kind, line }) => kind !== " " && line.trim());
    let place = "";
    if (placeOf && says >= 0) {
      const { kind } = hunk[says];
      const [lines, first] = kind === "+" ? [afterLines, afterStart] : [beforeLines, beforeStart];
      const above = hunk.slice(0, says).filter((edit) => edit.kind === " " || edit.kind === kind);
      place = placeOf(lines, first - 1 + above.length);
    }

    output.push(
      `@@ -${beforeCount ? beforeStart : beforeStart - 1},${beforeCount} +${afterCount ? afterStart : afterStart - 1},${afterCount} @@${place && ` ${place}`}`,
    );
    for (const edit of hunk) output.push(`${edit.kind}${edit.line}`);

    index = end;
  }

  return `${output.join("\n")}\n`;
}
