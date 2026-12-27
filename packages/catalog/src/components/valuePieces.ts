import { getIdentity, isEntries, needsQuotes, type Entries } from "./valueShape";

/** What would read as the end of a part, or as the start of another */
const STRUCTURE = /[,{}[\]]/;

/** The longest value a table cell shows whole */
const CELL_LENGTH = 48;

/** A piece of a value on one line. Names are told from values by their tone, as they need no colon. */
export type Piece = { text: string; tone?: "name" | "structure" };

export const cut = (text: string, length: number) =>
  text.length > length ? `${text.slice(0, length - 1)}…` : text;
const lengthOf = (pieces: Piece[]) => pieces.reduce((sum, { text }) => sum + text.length, 0);

/**
 * A value on one line, with quotes only where a reader needs them, each part of it by itself. There
 * are as many as could be shown if each were a character long, however many it has.
 */
function getParts(value: unknown, isInner = false): Piece[][] {
  if (Array.isArray(value)) {
    // Things that have a name go by it
    const identity = getIdentity(value);
    return value
      .slice(0, CELL_LENGTH)
      .map((item) => getPieces(identity ? (item as Entries)[identity] : item, true));
  }
  if (isEntries(value)) {
    const entries = Object.entries(value).slice(0, CELL_LENGTH);
    return entries.map(([key, item]) => [
      { text: `${key} `, tone: "name" },
      ...getPieces(item, true),
    ]);
  }
  const isBare =
    typeof value === "string" &&
    !needsQuotes(value) &&
    !(isInner ? STRUCTURE.test(value) : /^[[{]/.test(value));
  return [[{ text: isBare ? value : (JSON.stringify(value) ?? "") }]];
}

function getPieces(value: unknown, isInner = false): Piece[] {
  const parts = getParts(value, isInner);
  if (parts.length === 0) return [{ text: "empty", tone: "structure" }];
  return wrap(value, join(parts), isInner);
}

const join = (parts: Piece[][]) =>
  parts.flatMap((part, index) =>
    index > 0 ? [{ text: ", ", tone: "structure" } as Piece, ...part] : part,
  );

function wrap(value: unknown, pieces: Piece[], isInner: boolean): Piece[] {
  const [open, close] = Array.isArray(value) ? "[]" : isEntries(value) && isInner ? "{}" : "";
  if (!open) return pieces;
  return [{ text: open, tone: "structure" }, ...pieces, { text: close, tone: "structure" }];
}

/** As many parts of a value as there is room for, and how many more there are */
export function getShown(value: unknown): Piece[] {
  const pieces = getPieces(value);
  if (lengthOf(pieces) <= CELL_LENGTH) return pieces;
  const parts = getParts(value);
  let count = 0;
  let length = " and 10 more".length;
  while (count < parts.length && (length += lengthOf(parts[count]) + 2) <= CELL_LENGTH) count++;
  // One that is too long by itself is cut short, as it says more than that there is one
  const first = parts.slice(0, Math.max(count, 1));
  if (count === 0) {
    let left = CELL_LENGTH;
    first[0] = first[0].flatMap((piece) => {
      const text = left > 0 ? cut(piece.text, left) : "";
      left -= piece.text.length;
      return text ? [{ ...piece, text }] : [];
    });
  }
  const all = Array.isArray(value)
    ? value.length
    : isEntries(value)
      ? Object.keys(value).length
      : 1;
  const more = all - first.length;
  const rest: Piece[] = more > 0 ? [{ text: ` and ${more} more`, tone: "structure" }] : [];
  return wrap(value, [...join(first), ...rest], false);
}

/** The same as text alone */
export const tell = (value: unknown) =>
  getShown(value)
    .map(({ text }) => text)
    .join("");

/** Whether a cell shows the value whole */
export function fitsCell(value: unknown) {
  const names = Array.isArray(value) && getIdentity(value) !== undefined;
  return !names && lengthOf(getPieces(value)) <= CELL_LENGTH;
}

const TONES = ["value", "name", "structure"] as const;

/** Pieces as text alone, as an index of thousands of variables holds them */
export const writePieces = (pieces: Piece[]): string[] =>
  pieces.map(({ text, tone = "value" }) => `${(TONES as readonly string[]).indexOf(tone)}${text}`);

export const readPieces = (written: string[]): Piece[] =>
  written.map((each) => {
    const tone = TONES[Number(each[0])];
    return tone === "name" || tone === "structure"
      ? { text: each.slice(1), tone }
      : { text: each.slice(1) };
  });
