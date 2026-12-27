import type { InstructionIssue } from "@featurevisor/types";

import { findPart, type Outline, type Range } from "./outline";
import { fromPointer } from "./patch";
import { identityOf, isObject, type Path } from "./values";

/** Something wrong in a file, at the part of its text that it is about */
export interface SourceProblem extends Range {
  line: number;
  column: number;
  message: string;
  /** What is likely meant instead */
  fix?: string;
}

const MEANT = / Did you mean ["`']([^"`']+)["`']\?/;
const UNKNOWN = /Unknown (?:key|field|metadata key) "([^"]+)"\.(?: Did you mean "[^"]+"\?)?/g;

/** Each problem where it is, and those about something that the file says nothing of yet */
export function findProblems(
  source: string,
  outline: Outline,
  problems: InstructionIssue[],
): { placed: SourceProblem[]; others: InstructionIssue[] } {
  const starts = [0];
  for (let at = source.indexOf("\n"); at !== -1; at = source.indexOf("\n", at + 1)) {
    starts.push(at + 1);
  }
  const place = (range: Range, message: string): SourceProblem => {
    const line = starts.filter((start) => start <= range.start).length - 1;
    // Something over several lines is told at the first of them
    const lineEnd = (starts[line + 1] ?? source.length + 1) - 1;
    // Only where the text is the very word that the other would take the place of
    const said = source.slice(range.start, range.end).replace(/^(["'])(.*)\1$/, "$2");
    const meant = MEANT.exec(message)?.[1];
    const fix = said && message.split(MEANT)[0].includes(said) ? meant : undefined;
    return {
      start: range.start,
      end: Math.min(range.end, lineEnd),
      line: line + 1,
      column: range.start - starts[line] + 1,
      message,
      ...(fix && { fix }),
    };
  };

  const placed: SourceProblem[] = [];
  const others: InstructionIssue[] = [];
  for (const problem of problems) {
    const { message, line, column, path: pointer } = problem;
    if (line !== undefined) {
      placed.push(
        place(findWord(source, starts[Math.min(line, starts.length) - 1], column), message),
      );
      continue;
    }
    const path = toPath(outline.value, pointer ? fromPointer(pointer) : []);
    // Several at once, each by its name
    const unknown = [...message.matchAll(UNKNOWN)].flatMap(([said, name]) => {
      const at = path[path.length - 1] === name ? path : [...path, name];
      const part = outline.parts.find((each) => isSame(each.path, at));
      return part?.key ? [place(part.key, said)] : [];
    });
    if (unknown.length > 0) {
      placed.push(...unknown);
      continue;
    }
    const part = findPart(outline, path);
    if (!part) {
      others.push(problem);
      continue;
    }
    const isExact = part.path.length === path.length;
    placed.push(
      place((isExact && part.scalar) || part.key || part.scalar || { start: 0, end: 0 }, message),
    );
  }
  const seen = new Set<string>();
  return {
    placed: placed
      .filter(({ start, message }) => {
        const id = `${start} ${message}`;
        return !seen.has(id) && seen.add(id);
      })
      .sort((left, right) => left.start - right.start),
    others,
  };
}

const isSame = (left: Path, right: Path) =>
  left.length === right.length && left.every((part, at) => part === right[at]);

/** Items are named as people know them, such as `@everyone`, or by their place */
function toPath(value: unknown, parts: string[]): Path {
  const path: Array<string | number> = [];
  let current = value;
  for (const part of parts) {
    let step: string | number = part;
    if (Array.isArray(current)) {
      const name = part.startsWith("@") ? part.slice(1) : undefined;
      const list = path[path.length - 1];
      const named = current.findIndex(
        (item) => name !== undefined && identityOf(item, list) === name,
      );
      step = name === undefined ? Number(part) : named;
      if (!(step >= 0)) break;
      current = current[step];
    } else {
      current = isObject(current) ? current[part] : undefined;
    }
    path.push(step);
  }
  return path;
}

/** The word at a column, or all that a line says */
function findWord(source: string, lineStart: number, column: number | undefined): Range {
  const next = source.indexOf("\n", lineStart);
  const lineEnd = next === -1 ? source.length : next;
  const line = source.slice(lineStart, lineEnd);
  const lead = /^\s*/.exec(line)![0].length;
  if (column === undefined || column - 1 >= line.length) {
    return { start: lineStart + lead, end: lineEnd };
  }
  const from = Math.max(column - 1, 0);
  const word = /^(?:'[^']*'?|"[^"]*"?|[\w.-]+|\S)/.exec(line.slice(from))?.[0] ?? line.slice(from);
  return { start: lineStart + from, end: lineStart + from + word.length };
}
