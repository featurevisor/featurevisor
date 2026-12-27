/** What an editor offers to finish what is typed, and how it finds what fits the letters so far */

export type CompletionKind =
  | "keyword"
  | "feature"
  | "variable"
  | "attribute"
  | "column"
  /** A word of Featurevisor's own in a file */
  | "key"
  | "operator"
  | "value"
  /** A number, or true, false or null */
  | "constant";

export interface CompletionItem {
  label: string;
  /** Text that replaces what is typed */
  insert: string;
  /** Where the caret lands within `insert`, when not at its end */
  cursor?: number;
  detail?: string;
  kind: CompletionKind;
  /** What it is one of, where its colour does not say */
  icon?: "feature" | "variable" | "attribute" | "segment" | "schema";
  /** More completions follow, such as keys after `feature('` */
  chain?: boolean;
  /** Says nothing by itself, so it is offered with what it needs also once its name is typed */
  isPart?: boolean;
}

export interface Completion {
  /** The range the chosen item replaces */
  from: number;
  to: number;
  items: CompletionItem[];
  /** How many more match than the list shows */
  more?: number;
  /**
   * What is there says something whole already, so all of this is only what could be said instead or
   * besides, and Enter ends the line. Without it, something of this has to follow.
   */
  isWhole?: boolean;
  /** What is typed of it, where the range holds more than that */
  typed?: string;
}

const MAX_ITEMS = 100;

const isLower = (code: number) => code >= 97 && code <= 122;
const isUpper = (code: number) => code >= 65 && code <= 90;
const isDigit = (code: number) => code >= 48 && code <= 57;

/** Where each word of a label starts: after a dot, dash, underscore, slash or space, or at a capital */
function wordStarts(label: string) {
  const starts: number[] = [];
  for (let at = 0; at < label.length; at++) {
    const code = label.charCodeAt(at);
    const before = label.charCodeAt(at - 1);
    if (
      at === 0 ||
      before === 46 || // .
      before === 95 || // _
      before === 45 || // -
      before === 47 || // /
      before === 32 || // space
      (isUpper(code) && (isLower(before) || isDigit(before)))
    )
      starts.push(at);
  }
  return starts;
}

/** The typed letters as the starts of words in order, as `expFl` in `mobile.expressFlow` */
function byWordStarts(wanted: string, lower: string, starts: number[]): number[] | undefined {
  const from = (typed: number, word: number): number[] | undefined => {
    if (typed === wanted.length) return [];
    for (let next = word; next < starts.length; next++) {
      const start = starts[next];
      const end = next + 1 < starts.length ? starts[next + 1] : lower.length;
      // The longest run of this word first, so `exp` stays in `express`
      for (let length = Math.min(end - start, wanted.length - typed); length > 0; length--) {
        if (!lower.startsWith(wanted.slice(typed, typed + length), start)) continue;
        const rest = from(typed + length, next + 1);
        if (rest) return [...Array.from({ length }, (_, at) => start + at), ...rest];
      }
    }
    return undefined;
  };
  return from(0, 0);
}

/** Where each typed letter falls, the first place each can after the one before, if all do */
function inOrder(wanted: string, lower: string): number[] | undefined {
  const letters: number[] = [];
  for (let at = 0; at < lower.length && letters.length < wanted.length; at++) {
    if (lower[at] === wanted[letters.length]) letters.push(at);
  }
  return letters.length === wanted.length ? letters : undefined;
}

/**
 * How what is typed matches a label, and which of its letters: from the start (0), within it
 * (1), at the starts of its words (2), or its letters anywhere in order (3).
 */
export function matchLabel(
  typed: string,
  label: string,
): { score: number; letters: number[] } | undefined {
  const score = scoreLabel(typed, label);
  if (score === undefined) return undefined;
  const lower = label.toLowerCase();
  const wanted = typed.toLowerCase();
  const run = (from: number) => Array.from({ length: wanted.length }, (_, at) => from + at);
  if (score === 0) return { score, letters: run(lower.startsWith(wanted) ? 0 : 1) };
  if (score === 1) return { score, letters: run(lower.indexOf(wanted)) };
  if (score === 2) return { score, letters: byWordStarts(wanted, lower, wordStarts(label))! };
  return { score, letters: inOrder(wanted, lower)! };
}

/**
 * The score alone, for ranking every item on each keystroke. Letters that are not even in order
 * match neither by words nor fuzzily, so most labels of a large project stop at that cheap test.
 */
function scoreLabel(typed: string, label: string): number | undefined {
  if (!typed) return 0;
  const lower = label.toLowerCase();
  const wanted = typed.toLowerCase();
  // A text is found by what it says, also before its quote is typed
  if (lower.startsWith(wanted, lower[0] === "'" && wanted[0] !== "'" ? 1 : 0)) return 0;
  // Within a name too, once there is more than a letter to go on
  if (wanted.length < 2) return undefined;
  if (lower.includes(wanted)) return 1;
  if (!inOrder(wanted, lower)) return undefined;
  if (byWordStarts(wanted, lower, wordStarts(label))) return 2;
  // Its letters in order, once there are a few
  return wanted.length > 2 ? 3 : undefined;
}

/** Whether a label is a word, but for the quotes or the colon that the label has */
const isNamed = (label: string, word: string) =>
  label === word || label === `'${word}'` || label === `${word}:`;

/**
 * The items that match what is typed, closest first and otherwise in their own order. Grouped
 * rather than sorted, since every keystroke ranks them all. An item typed in full comes first, or
 * is left out where it has nothing to add.
 *
 * With the caret within a word, what stands before it is what is typed. An item that lacks nothing
 * but letters at the caret comes first, as one may have just been deleted there, and then those
 * that have the letters after it as well.
 */
export function filterItems(items: CompletionItem[], typed: string, word = typed) {
  const rest = word.slice(typed.length).toLowerCase();
  const groups: CompletionItem[][] = Array.from({ length: 10 }, () => []);
  let matched = 0;
  let isWhole = false;
  for (const item of items) {
    const { label } = item;
    let group: number | undefined;
    if (word && isNamed(label, word)) {
      group = 0;
      if (label === word && !item.isPart) {
        isWhole = true;
        if (!rest) continue;
      }
    } else {
      const all = rest ? scoreLabel(word, label) : undefined;
      // A letter left over is too little to go by
      const isAny = typed || word.length < 2;
      const score = isAny ? scoreLabel(typed, label) : all;
      if (score === undefined) continue;
      const lacksOnly = typed && rest && score === 0 && /^[^]*?(?=[':]?$)/.exec(label)![0];
      if (lacksOnly && lacksOnly.toLowerCase().endsWith(rest)) group = 1;
      else group = score + (rest && all === undefined ? 6 : 2);
    }
    groups[group].push(item);
    matched++;
  }
  const shown: CompletionItem[] = [];
  for (const group of groups) {
    for (const item of group) {
      if (shown.length === MAX_ITEMS) break;
      shown.push(item);
    }
  }
  return { items: shown, more: matched - shown.length, ...(isWhole && { isWhole }) };
}

/**
 * Whether the first of what is offered is chosen beforehand, for Enter to take. It is not where
 * nothing has to follow, nor where a line may well break: right after a comma or a bracket that
 * opens, with nothing after it.
 */
export function isChosen({ from, typed, isWhole }: Completion, source: string, caret: number) {
  if (isWhole) return false;
  if (typed ?? source.slice(from, caret)) return true;
  const mayBreak = /(?:[[{,]|(?:^|[\s([{,])\()$/.test(source.slice(0, caret));
  return !mayBreak || !/^[ \t]*(?:\n|$)/.test(source.slice(caret));
}

/**
 * Whether the caret, with no word before it, is right beside text that one would run into. A word
 * after it is what it is about instead.
 */
export const isBeside = (source: string, caret: number) =>
  /[\w'")\]}]/.test(source.charAt(caret - 1)) || /['"[({/]/.test(source.charAt(caret));

/** How far the text goes that the caret is in the quotes of, and whether they are closed */
export function readString(source: string, caret: number) {
  const line = source.slice(caret).split("\n", 1)[0];
  const quotes = [...line.matchAll(/\\.|'/g)].filter(([text]) => text === "'");
  // Those of what follows come in pairs, so an odd one out is the end of this
  const isClosed = quotes.length % 2 === 1;
  const length = isClosed ? quotes[0].index : /^[\w.-]*/.exec(line)![0].length;
  return { end: caret + length, isClosed };
}

/** What taking an item does to the text, and where it leaves the caret */
export function takeItem(
  source: string,
  { from, to }: Completion,
  { insert, cursor = insert.length }: CompletionItem,
) {
  let end = insert.length;
  if (cursor === end) {
    // What stands there already, such as a space or brackets, is stepped over and not doubled
    const rest = source.slice(to);
    for (let start = 1; start < insert.length; start++) {
      const tail = insert.slice(start);
      if (/^\w|\n/.test(tail) || !rest.startsWith(tail)) continue;
      end = start;
      break;
    }
  }
  return { from, to, text: insert.slice(0, end), caret: from + cursor };
}
