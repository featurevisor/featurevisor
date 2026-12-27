/**
 * Detects regular expressions that backtracking engines evaluate in exponential time.
 *
 * Go and Rust use linear time engines, but the other SDKs backtrack, so a pattern
 * such as `(a+)+` lets a short context value block evaluation for seconds.
 * Only shapes that are certainly ambiguous are reported, so common delimited
 * patterns such as `([a-z]+\.)+[a-z]+` remain valid:
 *
 * - a repeated group whose body is one repeated element plus parts it can absorb,
 *   such as `(a+)+`, `(\w+\s?)*` or `((ab)+)+`
 * - a repeated group with a single character alternative and another alternative
 *   made only of those characters, such as `(a|aa)+` or `(\w|\d)*`
 *
 * Patterns a target delivers in schemas, which applications test request bodies
 * against, take a strict mode as well, which also reports:
 *
 * - a repeated group whose body matches runs of one set of characters in more
 *   than one length, however small the bound, such as `(a{1,3})+` or `(\d{1,4}-?)+`.
 *   A fixed count such as `([0-9a-f]{2})+` splits a run one way only, so it stays valid.
 * - a repeated group where one alternative can match the start of another,
 *   such as `(a|b|ab)*` or `(a|ab)+`
 *
 * The pattern must already compile with `new RegExp` and use the portable subset,
 * which has no lookaround, noncapturing groups or backreferences.
 */

export interface BacktrackingOptions {
  /** The stricter rules for patterns a target delivers in schemas. */
  strict?: boolean;
}

const OTHER = 128;
type CharSet = boolean[];

interface Item {
  node: Node;
  min: number;
  max: number;
}
type Node =
  | { kind: "chars"; set: CharSet }
  | { kind: "empty" }
  | { kind: "group"; alternatives: Item[][]; source: string };

function emptySet(): CharSet {
  return new Array(OTHER + 1).fill(false);
}
function fullSet(): CharSet {
  return new Array(OTHER + 1).fill(true);
}
function setOf(codes: number[]): CharSet {
  const set = emptySet();
  for (const code of codes) set[code < OTHER ? code : OTHER] = true;
  return set;
}
function range(from: number, to: number): number[] {
  const codes: number[] = [];
  for (let code = from; code <= Math.min(to, OTHER); code++) codes.push(code);
  return codes;
}
function union(a: CharSet, b: CharSet): CharSet {
  return a.map((value, index) => value || b[index]);
}
function complement(a: CharSet): CharSet {
  // Non ASCII stays possible on both sides of a negation.
  return a.map((value, index) => index === OTHER || !value);
}
function subset(a: CharSet, b: CharSet): boolean {
  return a.every((value, index) => !value || b[index]);
}
function isEmptySet(a: CharSet): boolean {
  return a.every((value) => !value);
}

const digits = () => setOf(range(48, 57));
const word = () => setOf([...range(48, 57), ...range(65, 90), ...range(97, 122), 95]);
const space = () => setOf([9, 10, 11, 12, 13, 32, OTHER]);

function escapeSet(letter: string): CharSet | undefined {
  switch (letter) {
    case "d":
      return digits();
    case "D":
      return complement(digits());
    case "w":
      return word();
    case "W":
      return complement(word());
    case "s":
      return space();
    case "S":
      return complement(space());
    case "n":
      return setOf([10]);
    case "r":
      return setOf([13]);
    case "t":
      return setOf([9]);
    case "f":
      return setOf([12]);
    case "v":
      return setOf([11]);
    case "0":
      return setOf([0]);
    case "x":
    case "u":
    case "c":
      return undefined;
    default:
      return setOf([letter.charCodeAt(0)]);
  }
}

class Parser {
  private index = 0;
  constructor(private readonly pattern: string) {}

  parse(): Item[][] {
    return this.alternatives();
  }

  private alternatives(): Item[][] {
    const alternatives: Item[][] = [[]];
    while (this.index < this.pattern.length) {
      const char = this.pattern[this.index];
      if (char === ")") break;
      if (char === "|") {
        this.index++;
        alternatives.push([]);
        continue;
      }
      const start = this.index;
      const item = this.quantified(this.atom());
      if (item.node.kind === "group") item.node.source = this.pattern.slice(start, this.index);
      alternatives[alternatives.length - 1].push(item);
    }
    return alternatives;
  }

  private atom(): Node {
    const char = this.pattern[this.index++];
    if (char === "(") {
      const start = this.index - 1;
      const alternatives = this.alternatives();
      this.index++; // closing parenthesis
      return { kind: "group", alternatives, source: this.pattern.slice(start, this.index) };
    }
    if (char === "^" || char === "$") return { kind: "empty" };
    if (char === ".") return { kind: "chars", set: complement(setOf([10, 13])) };
    if (char === "[") return { kind: "chars", set: this.characterClass() };
    if (char === "\\") {
      const letter = this.pattern[this.index++];
      if (letter === "b" || letter === "B") return { kind: "empty" };
      if (letter === "x") {
        this.index += 2;
        return { kind: "chars", set: fullSet() };
      }
      if (letter === "u") {
        if (this.pattern[this.index] === "{")
          this.index = this.pattern.indexOf("}", this.index) + 1;
        else this.index += 4;
        return { kind: "chars", set: fullSet() };
      }
      if (letter === "c") {
        this.index++;
        return { kind: "chars", set: fullSet() };
      }
      return { kind: "chars", set: escapeSet(letter) || fullSet() };
    }
    return { kind: "chars", set: setOf([char.charCodeAt(0)]) };
  }

  private characterClass(): CharSet {
    let negated = false;
    if (this.pattern[this.index] === "^") {
      negated = true;
      this.index++;
    }
    let set = emptySet();
    while (this.index < this.pattern.length) {
      const char = this.pattern[this.index];
      // Any unescaped `]` closes the class, including a first one as in JavaScript `[]`.
      if (char === "]") break;
      let low: number | CharSet;
      if (char === "\\") {
        const letter = this.pattern[this.index + 1];
        this.index += 2;
        const escaped = escapeSet(letter);
        if (letter === "x" || letter === "u" || letter === "c" || !escaped) {
          if (letter === "x") this.index += 2;
          else if (letter === "u") this.index += 4;
          else if (letter === "c") this.index += 1;
          set = fullSet();
          continue;
        }
        low = escaped;
      } else {
        low = char.charCodeAt(0);
        this.index++;
      }
      if (
        typeof low === "number" &&
        this.pattern[this.index] === "-" &&
        this.pattern[this.index + 1] !== "]" &&
        this.index + 1 < this.pattern.length
      ) {
        this.index++;
        let high = this.pattern.charCodeAt(this.index);
        if (this.pattern[this.index] === "\\") {
          const escaped = escapeSet(this.pattern[this.index + 1]);
          high = escaped ? escaped.indexOf(true) : OTHER;
          this.index++;
        }
        this.index++;
        set = union(set, setOf(range(low, high)));
        if (high >= OTHER) set[OTHER] = true;
      } else {
        set = union(set, typeof low === "number" ? setOf([low]) : low);
      }
    }
    this.index++; // closing bracket
    return negated ? complement(set) : set;
  }

  private quantified(node: Node): Item {
    const char = this.pattern[this.index];
    let min = 1;
    let max = 1;
    if (char === "*" || char === "+" || char === "?") {
      this.index++;
      min = char === "+" ? 1 : 0;
      max = char === "?" ? 1 : Infinity;
    } else if (char === "{") {
      const match = /^\{(\d+)(,(\d*))?\}/.exec(this.pattern.slice(this.index));
      if (!match) return { node, min, max };
      this.index += match[0].length;
      min = Number(match[1]);
      max = match[2] === undefined ? min : match[3] === "" ? Infinity : Number(match[3]);
    } else {
      return { node, min, max };
    }
    if (this.pattern[this.index] === "?") this.index++;
    return { node, min, max };
  }
}

function nullable(item: Item): boolean {
  if (item.min === 0) return true;
  const { node } = item;
  if (node.kind === "empty") return true;
  if (node.kind === "chars") return false;
  return node.alternatives.some((alternative) => alternative.every(nullable));
}

function chars(node: Node): CharSet {
  if (node.kind === "empty") return emptySet();
  if (node.kind === "chars") return node.set;
  let set = emptySet();
  for (const alternative of node.alternatives)
    for (const item of alternative) set = union(set, chars(item.node));
  return set;
}

const repeats = (item: Item) => item.max === Infinity || item.max >= 10;

/** Whether an item reads characters, and cannot match nothing even when it must occur once. */
function readsSomething(item: Item): boolean {
  return !nullable({ ...item, min: 1 }) && !isEmptySet(chars(item.node));
}

/** The group can split one input across its iterations in more than one way. */
function ambiguousBody(group: Extract<Node, { kind: "group" }>): boolean {
  for (const alternative of group.alternatives) {
    for (const item of alternative) {
      if (!repeats(item) || !readsSomething(item)) continue;
      const own = chars(item.node);
      const absorbable = alternative.every(
        (other) => other === item || nullable(other) || subset(chars(other.node), own),
      );
      if (absorbable) return true;
    }
  }
  // A single character alternative plus another alternative made of its characters.
  return group.alternatives.some(
    (alternative, index) =>
      !alternative.every(nullable) &&
      group.alternatives.some(
        (other, otherIndex) =>
          otherIndex !== index &&
          other.length === 1 &&
          other[0].min === 1 &&
          other[0].max === 1 &&
          other[0].node.kind === "chars" &&
          alternative.every((item) => subset(chars(item.node), chars(other[0].node))),
      ),
  );
}

/** How many characters a node can match at least and at most. */
function width(node: Node): [number, number] {
  if (node.kind === "empty") return [0, 0];
  if (node.kind === "chars") return [1, 1];
  let least = Infinity;
  let most = 0;
  for (const alternative of node.alternatives) {
    const [min, max] = sequenceWidth(alternative);
    least = Math.min(least, min);
    most = Math.max(most, max);
  }
  return [least === Infinity ? 0 : least, most];
}

function sequenceWidth(items: Item[]): [number, number] {
  let min = 0;
  let max = 0;
  for (const item of items) {
    const [least, most] = width(item.node);
    min += item.min * least;
    // Nothing repeated any number of times is still nothing.
    max += item.max === 0 || most === 0 ? 0 : item.max * most;
  }
  return [min, max];
}

/**
 * Strict mode's first rule: an alternative whose other parts can be skipped or
 * are made of one part's characters, and whose parts of those characters match
 * runs of more than one length, can split a run across iterations in many ways.
 */
function variableRun(alternative: Item[]): boolean {
  for (const item of alternative) {
    if (!readsSomething(item)) continue;
    const own = chars(item.node);
    const within = alternative.filter((other) => subset(chars(other.node), own));
    if (!alternative.every((other) => within.includes(other) || nullable(other))) continue;
    const [min, max] = sequenceWidth(within);
    if (max > min) return true;
  }
  return false;
}

/** A group's alternatives, through groups that hold nothing else and occur once. */
function alternativesOf(group: Extract<Node, { kind: "group" }>): Item[][] {
  const [only] = group.alternatives;
  if (
    group.alternatives.length === 1 &&
    only.length === 1 &&
    only[0].min === 1 &&
    only[0].max === 1 &&
    only[0].node.kind === "group"
  )
    return alternativesOf(only[0].node);
  return group.alternatives;
}

/** A nondeterministic automaton over character sets, with `null` for a move that reads nothing. */
interface Automaton {
  edges: { set: CharSet | null; to: number }[][];
  start: number;
  accept: number;
}

/** Copies of a bounded repeat kept as written. Beyond them, a repeat reads as unbounded, which matches more. */
const COPIES = 8;
const STATES = 5000;

class AutomatonBuilder {
  readonly edges: { set: CharSet | null; to: number }[][] = [];

  state(): number {
    if (this.edges.length >= STATES) throw new Error("Pattern too large to compare");
    this.edges.push([]);
    return this.edges.length - 1;
  }

  edge(from: number, set: CharSet | null, to: number): void {
    this.edges[from].push({ set, to });
  }

  sequence(items: Item[]): [number, number] {
    const start = this.state();
    let end = start;
    for (const item of items) {
      const [from, to] = this.item(item);
      this.edge(end, null, from);
      end = to;
    }
    return [start, end];
  }

  item(item: Item): [number, number] {
    const start = this.state();
    let end = start;
    const copies = Math.min(item.min, COPIES);
    for (let count = 0; count < copies; count++) {
      const [from, to] = this.node(item.node);
      this.edge(end, null, from);
      end = to;
    }
    const after = this.state();
    if (item.max === Infinity || item.min > COPIES || item.max - item.min > COPIES) {
      const [from, to] = this.node(item.node);
      this.edge(end, null, from);
      this.edge(to, null, from);
      this.edge(to, null, after);
    } else {
      for (let count = item.min; count < item.max; count++) {
        const [from, to] = this.node(item.node);
        this.edge(end, null, from);
        this.edge(end, null, after);
        end = to;
      }
    }
    this.edge(end, null, after);
    return [start, after];
  }

  node(node: Node): [number, number] {
    if (node.kind === "group") {
      const start = this.state();
      const end = this.state();
      for (const alternative of node.alternatives) {
        const [from, to] = this.sequence(alternative);
        this.edge(start, null, from);
        this.edge(to, null, end);
      }
      return [start, end];
    }
    const start = this.state();
    const end = this.state();
    this.edge(start, node.kind === "chars" ? node.set : null, end);
    return [start, end];
  }
}

function automaton(items: Item[]): Automaton {
  const builder = new AutomatonBuilder();
  const [start, accept] = builder.sequence(items);
  return { edges: builder.edges, start, accept };
}

function intersects(a: CharSet, b: CharSet): boolean {
  return a.some((value, index) => value && b[index]);
}

/** The states that can still reach acceptance. */
function live(machine: Automaton): boolean[] {
  const reaches = machine.edges.map(() => false);
  reaches[machine.accept] = true;
  let changed = true;
  while (changed) {
    changed = false;
    machine.edges.forEach((edges, state) => {
      if (reaches[state]) return;
      if (edges.some(({ set, to }) => reaches[to] && (set === null || !isEmptySet(set)))) {
        reaches[state] = true;
        changed = true;
      }
    });
  }
  return reaches;
}

/** Whether some text one alternative matches, of one character or more, starts some text the other matches. */
function startsAnother(first: Item[], second: Item[]): boolean {
  const a = automaton(first);
  const b = automaton(second);
  const alive = live(b);
  const size = b.edges.length;
  const seen = new Set<number>();
  const queue: [number, number, number][] = [[a.start, b.start, 0]];
  const visit = (x: number, y: number, read: number) => {
    const key = (x * size + y) * 2 + read;
    if (seen.has(key)) return;
    seen.add(key);
    queue.push([x, y, read]);
  };
  while (queue.length > 0) {
    const [x, y, read] = queue.pop()!;
    if (read && x === a.accept && alive[y]) return true;
    for (const edge of a.edges[x]) if (edge.set === null) visit(edge.to, y, read);
    for (const edge of b.edges[y]) if (edge.set === null) visit(x, edge.to, read);
    for (const edge of a.edges[x]) {
      if (edge.set === null) continue;
      for (const other of b.edges[y]) {
        if (other.set !== null && intersects(edge.set, other.set)) visit(edge.to, other.to, 1);
      }
    }
  }
  return false;
}

/** Strict mode's second rule: one alternative can match the start of another, or the same text. */
function overlappingAlternatives(group: Extract<Node, { kind: "group" }>): boolean {
  const alternatives = alternativesOf(group);
  try {
    return alternatives.some((first, index) =>
      alternatives.some((second, other) => other !== index && startsAnother(first, second)),
    );
  } catch {
    // Too large to compare, which the other rules still read.
    return false;
  }
}

type Finding = { source: string; reason: "split" | "overlap" };

function findAmbiguousGroup(alternatives: Item[][], strict: boolean): Finding | undefined {
  for (const alternative of alternatives) {
    for (const item of alternative) {
      if (item.node.kind !== "group") continue;
      if (repeats(item)) {
        const group = item.node;
        if (ambiguousBody(group)) return { source: group.source, reason: "split" };
        if (strict && group.alternatives.some(variableRun))
          return { source: group.source, reason: "split" };
        if (strict && overlappingAlternatives(group))
          return { source: group.source, reason: "overlap" };
      }
      const nested = findAmbiguousGroup(item.node.alternatives, strict);
      if (nested) return nested;
    }
  }
  return undefined;
}

function find(pattern: string, strict: boolean): Finding | undefined {
  try {
    return findAmbiguousGroup(new Parser(pattern).parse(), strict);
  } catch {
    return undefined;
  }
}

/** Returns the offending group, or undefined for a pattern without exponential backtracking. */
export function findExponentialBacktracking(
  pattern: string,
  { strict = false }: BacktrackingOptions = {},
): string | undefined {
  return find(pattern, strict)?.source;
}

export function getBacktrackingError(
  pattern: string,
  { strict = false }: BacktrackingOptions = {},
): string | null {
  const found = find(pattern, strict);
  if (!found) return null;
  return found.reason === "overlap"
    ? `repeats the group "${found.source}", where one alternative can match the start of another, so its repetitions can split the same text in more than one way. Most SDKs can then take exponential time on short inputs. Give each alternative a different first character`
    : `repeats the group "${found.source}", whose repetitions can split the same text in many ways. Most SDKs then take exponential time on short inputs. Make each repetition start or end with a distinct character`;
}

/** Why a pattern is outside the regular expressions every SDK reads alike, or null when it is inside. */
export function getPortableRegexError(pattern: string): string | null {
  try {
    new RegExp(pattern);
  } catch {
    return "must be a valid regular expression";
  }

  if (/\(\?/.test(pattern)) {
    return "must not use lookaround, named groups, noncapturing groups, atomic groups, or inline mode groups";
  }
  if (/\\(?:[1-9]|k<|k'|g<|g')/.test(pattern)) {
    return "must not use backreferences";
  }
  if (/(?:[?*+]|\{\d+(?:,\d*)?\})\+/.test(pattern)) {
    return "must not use possessive quantifiers";
  }

  return null;
}
