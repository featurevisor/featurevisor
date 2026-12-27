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
}

export interface Completion {
  /** The range the chosen item replaces */
  from: number;
  to: number;
  items: CompletionItem[];
  /** How many more match than the list shows */
  more?: number;
  /** What is typed says something whole already, so that Enter ends its line */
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
  if (score === 0) return { score, letters: run(0) };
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
  if (lower.startsWith(wanted)) return 0;
  // Within a name too, once there is more than a letter to go on
  if (wanted.length < 2) return undefined;
  if (lower.includes(wanted)) return 1;
  if (!inOrder(wanted, lower)) return undefined;
  if (byWordStarts(wanted, lower, wordStarts(label))) return 2;
  // Its letters in order, once there are a few
  return wanted.length > 2 ? 3 : undefined;
}

/**
 * The items that match what is typed, closest first and otherwise in their own order, leaving out
 * an item typed in full. Grouped by score rather than sorted, since every keystroke ranks them all.
 */
export function filterItems(items: CompletionItem[], prefix: string) {
  const byScore: CompletionItem[][] = [[], [], [], []];
  let matched = 0;
  let isWhole = false;
  for (const item of items) {
    if (item.label === prefix) {
      isWhole = true;
      continue;
    }
    const score = scoreLabel(prefix, item.label);
    if (score === undefined) continue;
    byScore[score].push(item);
    matched++;
  }
  const shown: CompletionItem[] = [];
  for (const group of byScore) {
    for (const item of group) {
      if (shown.length === MAX_ITEMS) break;
      shown.push(item);
    }
  }
  return { items: shown, more: matched - shown.length, ...(isWhole && { isWhole }) };
}
