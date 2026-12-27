import { clauseStarts, lexFql, type FqlToken } from "./fql";
import { DETAILS, PROPERTIES, SUBJECTS, type PropertyType, type Subject } from "./report";

/**
 * What FQL could say next at the caret: clause keywords, what each clause takes, the rows'
 * properties, reads and their details, and the project's own names, such as feature keys inside
 * `feature('`, a feature's variables after `feature('foo').`, and keys or tags inside a WHERE
 * comparison's quotes.
 */

/** The names a project offers for completing */
export interface CompletionSource {
  environments: string[];
  features: Array<{ key: string; description?: string; variables: string[] }>;
  variables: Array<{ key: string; description?: string }>;
  segments: string[];
  attributes: Array<{ key: string; description?: string }>;
  tags: string[];
  owners: string[];
  /**
   * The values the project's conditions compare each attribute with, once its datafiles are
   * read, which are the values that change what someone gets
   */
  values?: Record<string, unknown[]>;
  /** Test scenarios, each a context to read for, as their spec writes it */
  scenarios?: Array<{
    key: string;
    description?: string;
    context: Record<string, unknown>;
    at?: number;
  }>;
}

export type CompletionKind =
  | "keyword"
  | "feature"
  | "variable"
  | "attribute"
  | "column"
  | "operator"
  | "value";

export interface CompletionItem {
  label: string;
  /** Text that replaces what is typed */
  insert: string;
  /** Where the caret lands within `insert`, when not at its end */
  cursor?: number;
  detail?: string;
  kind: CompletionKind;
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
}

const MAX_ITEMS = 100;

const CLAUSE_ITEMS: Array<{ clause: string; item: CompletionItem }> = [
  {
    clause: "FROM",
    item: { label: "FROM", insert: "FROM ", detail: "what each row is", kind: "keyword" },
  },
  {
    clause: "WHERE",
    item: { label: "WHERE", insert: "WHERE ", detail: "filter rows", kind: "keyword" },
  },
  {
    clause: "CONTEXT",
    item: {
      label: "CONTEXT",
      insert: "CONTEXT ",
      detail: "the attributes to evaluate with",
      kind: "keyword",
    },
  },
  {
    clause: "AT",
    item: { label: "AT", insert: "AT ", detail: "a place in every rollout", kind: "keyword" },
  },
  {
    clause: "FOR",
    item: {
      label: "FOR EACH",
      insert: "FOR EACH ",
      detail: "a row for each value or context",
      kind: "keyword",
    },
  },
  {
    clause: "ENVIRONMENT",
    item: {
      label: "ENVIRONMENT",
      insert: "ENVIRONMENT ",
      detail: "which environments",
      kind: "keyword",
    },
  },
  {
    clause: "SELECT",
    item: { label: "SELECT", insert: "SELECT ", detail: "the columns", kind: "keyword" },
  },
  {
    clause: "GROUP",
    item: {
      label: "GROUP BY",
      insert: "GROUP BY ",
      detail: "count rows by a column",
      kind: "keyword",
    },
  },
  {
    clause: "ORDER",
    item: { label: "ORDER BY", insert: "ORDER BY ", detail: "order rows", kind: "keyword" },
  },
  {
    clause: "LIMIT",
    item: { label: "LIMIT", insert: "LIMIT ", detail: "the first rows only", kind: "keyword" },
  },
  {
    clause: "PIVOT",
    item: {
      label: "PIVOT BY",
      insert: "PIVOT BY ",
      detail: "what goes across the top",
      kind: "keyword",
    },
  },
];

/** What PIVOT BY puts across the top besides an attribute's values, in capitals as FQL's own */
const ACROSS: Array<[string, string]> = [
  ["ENVIRONMENT", "each environment across the top"],
  ["CONTEXT", "each context across the top"],
];

/** WHERE's operators for each type of property, each with what it asks */
export const OPERATORS: Record<PropertyType, Array<[string, string]>> = {
  text: [
    ["=", "equals"],
    ["!=", "does not equal"],
    ["in", "one of a list"],
    ["notIn", "none of a list"],
    ["contains", "has the text"],
    ["startsWith", "starts with"],
    ["endsWith", "ends with"],
    ["matches", "matches a pattern"],
    ["exists", "has a value"],
    ["notExists", "has no value"],
  ],
  list: [
    ["includes", "has the item"],
    ["notIncludes", "lacks the item"],
    ["includesAny", "has any of a list"],
    ["empty", "has no items"],
    ["notEmpty", "has items"],
  ],
  boolean: [
    ["= true", "is true"],
    ["= false", "is false"],
  ],
  number: [
    ["=", "equals"],
    ["!=", "does not equal"],
    [">", "more than"],
    [">=", "at least"],
    ["<", "less than"],
    ["<=", "at most"],
  ],
  date: [
    ["before", "earlier than a date"],
    ["after", "later than a date"],
    ["exists", "has a date"],
    ["notExists", "has none"],
  ],
};

/** WHERE's logic, written in capitals as SQL writes it, and what each does */
const LOGIC: CompletionItem[] = [
  { label: "AND", insert: "AND ", detail: "both must hold", kind: "operator" },
  { label: "OR", insert: "OR ", detail: "either may hold", kind: "operator" },
];
const NOT: CompletionItem = {
  label: "NOT",
  insert: "NOT ",
  detail: "the opposite, as NOT deprecated",
  kind: "operator",
};

/** A word that starts a condition after it, in any case, since the parser reads both */
const startsCondition = (text: string | undefined) =>
  text !== undefined && ["WHERE", "AND", "OR", "NOT", "("].includes(text.toUpperCase());

/** Operator words, which a value follows */
const OPERATOR_WORDS = new Set(
  Object.values(OPERATORS)
    .flat()
    .map(([operator]) => operator)
    .filter((operator) => /^[a-z]/i.test(operator)),
);

/** Words some properties hold, offered inside a WHERE comparison's quotes */
const PROPERTY_WORDS: Record<string, string[]> = {
  kind: ["feature", "variable", "segment", "attribute"],
  status: ["production", "other", "disabled", "enabled"],
  deadlineStatus: ["overdue", "today", "upcoming", "later", "done"],
  type: ["boolean", "string", "integer", "double", "array", "object", "json", "semver", "date"],
};

/** A value as FQL writes it: text in single quotes, keys bare where they can be */
export function fqlValue(value: unknown): string {
  if (typeof value === "string") return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
  if (Array.isArray(value)) return `[${value.map(fqlValue).join(", ")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).filter(
      ([, item]) => item !== undefined,
    );
    if (!entries.length) return "{}";
    return `{ ${entries
      .map(
        ([key, item]) =>
          `${/^[A-Za-z_][\w-]*$/.test(key) ? key : fqlValue(key)}: ${fqlValue(item)}`,
      )
      .join(", ")} }`;
  }
  if (value === undefined) return "null";
  return String(value);
}

const significant = (token: FqlToken) => !["space", "newline", "comment"].includes(token.type);

/** A string token still open at the caret, so completing goes inside it */
function isOpenString(text: string) {
  return text.length === 1 || !text.endsWith("'") || /(^|[^\\])(\\\\)*\\'$/.test(text);
}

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
function filter(items: CompletionItem[], prefix: string) {
  const byScore: CompletionItem[][] = [[], [], [], []];
  let matched = 0;
  for (const item of items) {
    if (item.label === prefix) continue;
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
  return { items: shown, more: matched - shown.length };
}

/** A value as an item, quoted as FQL writes it, or bare inside quotes already open */
const valueItem = (value: unknown, quoted: boolean, detail?: string): CompletionItem => ({
  label: quoted ? fqlValue(value) : String(value),
  insert: quoted ? fqlValue(value) : String(value),
  detail,
  kind: "value",
});

/** The read a `)` closes, as in `feature('foo')` or `feature(key, 'staging')`: its call and key */
function readEndingAt(tokens: FqlToken[], close: number) {
  if (tokens[close]?.text !== ")") return undefined;
  let depth = 0;
  for (let index = close; index >= 0; index--) {
    if (tokens[index].text === ")") depth++;
    else if (tokens[index].text === "(" && --depth === 0) {
      const call = tokens[index - 1]?.text;
      const key = tokens[index + 1];
      if (!call) return undefined;
      return {
        call,
        key:
          key?.type === "string"
            ? key.text.slice(1, -1).replace(/\\(.)/g, "$1")
            : key?.text === "key"
              ? null
              : undefined,
      };
    }
  }
  return undefined;
}

/** The column a WHERE comparison is about, for the value being typed after its operator */
function comparedColumn(tokens: FqlToken[]) {
  let index = tokens.length - 1;
  // Inside a list, as in `key in ['a', '`, step back to its opening bracket
  if (tokens[index]?.text === "[" || tokens[index]?.text === ",") {
    while (index >= 0 && tokens[index].text !== "[") index--;
    index--;
  }
  const operator = tokens[index];
  const column = tokens[index - 1];
  if (!operator || !column || column.type !== "word") return undefined;
  if (operator.type !== "operator" && operator.type !== "word") return undefined;
  return column.text;
}

/** Operators that take no value after them */
const UNARY = new Set(["exists", "notExists", "empty", "notEmpty"]);

/**
 * Whether the query waits for something particular at the caret, just after a space or a
 * bracket: after a clause's keyword, AND, OR or NOT, an operator, a comma or an opening bracket.
 * The editor then offers what fits without being asked. After a value, a heading's name or a
 * direction it does not, since anything may follow.
 */
export function expectsMore(source: string, caret: number): boolean {
  const tokens = lexFql(source.slice(0, caret)).filter(significant);
  const last = tokens[tokens.length - 1];
  if (!last) return false;
  if (last.type === "keyword") return !["AS", "ASC", "DESC", "OTHER"].includes(last.text);
  if (startsCondition(last.text) || last.type === "operator") return true;
  if (OPERATOR_WORDS.has(last.text)) return !UNARY.has(last.text);
  // A name WHERE compares takes an operator, a subject the next clause, a column its direction.
  // A column in SELECT does not, since a list of them would open the list after each.
  if (last.type === "word") {
    const before = tokens[tokens.length - 2];
    return startsCondition(before?.text) || before?.text === "FROM" || before?.text === "BY";
  }
  return last.type === "punctuation" && "([{,:".includes(last.text);
}

export function completeFql(
  source: string,
  caret: number,
  project: CompletionSource,
): Completion | null {
  const typed = lexFql(source.slice(0, caret));
  const last = typed[typed.length - 1];
  const atCaret = last && last.start + last.text.length === caret ? last : undefined;
  const inString = atCaret?.type === "string" && isOpenString(atCaret.text);
  const inWord = atCaret?.type === "word" || atCaret?.type === "keyword";
  const prefix = inString ? atCaret!.text.slice(1) : inWord ? atCaret!.text : "";
  const from = inString ? atCaret!.start + 1 : inWord ? atCaret!.start : caret;
  const rest = source.slice(caret);
  const before = inString || inWord ? typed.slice(0, -1) : typed;
  const sig = before.filter(significant);
  const previous = sig[sig.length - 1];

  // Where the caret sits: inside which brackets, each with the call it opens, and in which clause
  const brackets: Array<{ text: string; call?: string; after?: string; index: number }> = [];
  sig.forEach((token, index) => {
    if (token.type !== "punctuation") return;
    if ("([{".includes(token.text))
      brackets.push({
        text: token.text,
        call:
          token.text === "(" && sig[index - 1]?.type === "word" ? sig[index - 1].text : undefined,
        // What it follows, which tells FOR EACH's list of contexts from an attribute's values
        after: sig[index - 1]?.text,
        index,
      });
    else if (")]}".includes(token.text)) brackets.pop();
  });
  const innermost = brackets[brackets.length - 1];
  const starts = clauseStarts(before);
  const clauseIndex = Math.max(-1, ...[...starts]);
  const clause = clauseIndex >= 0 ? before[clauseIndex].text : undefined;

  // What the whole query says, for choices that depend on clauses elsewhere
  const all = lexFql(source);
  const allStarts = [...clauseStarts(all)];
  const used = new Set(allStarts.map((index) => all[index].text));
  const fromIndex = allStarts.find((index) => all[index].text === "FROM");
  const subjects: Subject[] = [];
  if (fromIndex !== undefined) {
    for (const token of all.slice(fromIndex + 1)) {
      if (token.type === "keyword") break;
      if (token.type === "word" && SUBJECTS[token.text]) subjects.push(SUBJECTS[token.text]);
    }
  }
  const people = fromIndex === undefined;
  const grouped = used.has("GROUP");
  // The headings SELECT gives, which WHERE and ORDER BY may name, and what PIVOT BY may name
  const clauseOf = (keyword: string) => {
    const start = allStarts.find((index) => all[index].text === keyword);
    if (start === undefined) return [];
    const end = allStarts.find((index) => index > start);
    return all.slice(start + 1, end).filter(significant);
  };
  // A heading WHERE and ORDER BY can name: one word, bare or in single quotes after AS
  const headingAfter = (token: FqlToken, before: FqlToken | undefined) =>
    before?.text !== "AS"
      ? undefined
      : token.type === "word"
        ? token.text
        : token.type === "string" && /^'[A-Za-z_][\w-]*'$/.test(token.text)
          ? token.text.slice(1, -1)
          : undefined;
  const headings = clauseOf("SELECT").flatMap((token, index, tokens) => {
    const heading = headingAfter(token, tokens[index - 1]);
    return heading ? [heading] : [];
  });
  // What each heading holds, from the column it names, so WHERE compares it as its type
  const headingTypes = new Map<string, PropertyType | "flag">();
  clauseOf("SELECT").forEach((token, index, tokens) => {
    const heading = headingAfter(token, tokens[index - 1]);
    if (!heading) return;
    const column = tokens[index - 2];
    if (column?.text === ")") {
      const read = readEndingAt(tokens, index - 2);
      headingTypes.set(
        heading,
        read?.call === "rollout" ? "number" : read?.call === "feature" ? "flag" : "text",
      );
    } else if (column?.type === "word" && tokens[index - 3]?.text !== ".") {
      headingTypes.set(heading, PROPERTIES[column.text]?.type ?? "text");
    } else headingTypes.set(heading, "text");
  });
  const pivots = [
    ...allStarts
      .filter((index) => all[index].text === "FOR")
      .flatMap((index) => {
        const end = allStarts.find((next) => next > index);
        let depth = 0;
        return all.slice(index + 1, end).flatMap((token) => {
          if (token.type === "punctuation" && "([{".includes(token.text)) depth++;
          if (token.type === "punctuation" && ")]}".includes(token.text)) depth--;
          return depth === 0 && token.type === "word" ? [token.text] : [];
        });
      }),
  ];
  // Several places in the rollout can go across too
  const places = clauseOf("AT").some((token) => token.text === ",");

  const result = (
    items: CompletionItem[],
    to = caret + (rest.match(/^[\w.-]*/)?.[0].length ?? 0),
  ): Completion | null => {
    const matched = filter(items, prefix);
    if (!matched.items.length) return null;
    return { from, to, items: matched.items, ...(matched.more ? { more: matched.more } : {}) };
  };

  const attributeKeys = new Set(project.attributes.map((item) => item.key));
  const valuesOf = (attribute: string) => project.values?.[attribute] || [];
  /** The attribute whose value goes at the caret: in a context, or in FOR EACH's list of values */
  const valueAttribute = (): string | undefined => {
    const key = sig[sig.length - 2];
    if (innermost?.text === "{" && previous?.text === ":" && key?.type === "word") return key.text;
    if (
      clause === "FOR" &&
      innermost?.text === "[" &&
      innermost.after !== undefined &&
      attributeKeys.has(innermost.after) &&
      (previous?.text === "[" || previous?.text === ",")
    )
      return innermost.after;
    return undefined;
  };
  const COMPARED = "compared in conditions";

  const featureKeys = () => project.features.map((item) => item.key);
  const variableKeys = () => project.variables.map((item) => item.key);
  const allFeatureVariables = () => [
    ...new Set(project.features.flatMap((item) => item.variables)),
  ];

  // A string: keys and environments inside a read, values in WHERE comparisons
  if (inString) {
    // A heading or a context's name in quotes is written freely
    if (previous?.text === "AS") return null;
    const inside = rest.match(/^(?:[^'\\\n]|\\.)*/)![0].length;
    let to = caret + inside;
    const call =
      innermost?.text === "(" && ["feature", "variable"].includes(innermost.call || "")
        ? innermost.call
        : undefined;
    const close = call ? "')" : "'";
    if (source[to] === "'") to++;
    if (call && source[to - 1] === "'" && source[to] === ")") to++;
    const strings = (
      values: string[],
      kind: CompletionKind,
      details?: Map<string, string | undefined>,
    ) =>
      values.map((value) => ({
        label: value,
        insert: `${value.replace(/'/g, "\\'")}${close}`,
        detail: details?.get(value),
        kind,
      }));
    // An attribute's values its conditions compare that are text, since the quotes are open
    const compared = (attribute: string) =>
      result(
        strings(
          valuesOf(attribute).filter((value): value is string => typeof value === "string"),
          "value",
        ).map((item) => ({ ...item, detail: COMPARED })),
        to,
      );
    if (call && previous?.text === ",") return result(strings(project.environments, "value"), to);
    const attribute = call ? undefined : valueAttribute();
    if (attribute) return compared(attribute);
    if (call === "feature")
      return result(
        strings(
          featureKeys(),
          "feature",
          new Map(project.features.map((item) => [item.key, item.description])),
        ),
        to,
      );
    if (call === "variable")
      return result(
        strings(
          variableKeys(),
          "variable",
          new Map(project.variables.map((item) => [item.key, item.description])),
        ),
        to,
      );
    if (clause === "WHERE") {
      const column = comparedColumn(sig);
      const keys = (subjects.length ? subjects : (["feature"] as Subject[])).flatMap((subject) =>
        subject === "feature"
          ? featureKeys()
          : subject === "variable"
            ? variableKeys()
            : subject === "segment"
              ? project.segments
              : project.attributes.map((item) => item.key),
      );
      // An attribute WHERE compares, in a query about contexts or beside FOR EACH or CONTEXT
      if (column && attributeKeys.has(column) && (people || !PROPERTIES[column]))
        return compared(column);
      const values: Record<string, string[]> = {
        key: keys,
        tags: project.tags,
        owner: project.owners,
        owners: project.owners,
        environments: project.environments,
        environment: project.environments,
        segments: project.segments,
        attributes: project.attributes.map((item) => item.key),
        bucketBy: project.attributes.map((item) => item.key),
        requires: featureKeys(),
        variables: allFeatureVariables(),
        ...PROPERTY_WORDS,
      };
      return result(strings(column ? values[column] || [] : [], "value"), to);
    }
    return null;
  }

  // After a read's `)` and a dot: a feature's variation or one of its variables
  if (previous?.text === ".") {
    const read = readEndingAt(sig, sig.length - 2);
    if (read?.call !== "feature") return null;
    const variables =
      read.key === null
        ? allFeatureVariables()
        : project.features.find((item) => item.key === read.key)?.variables || [];
    return result([
      { label: "variation", insert: "variation", detail: "its variation", kind: "column" },
      ...variables.map((variable) => ({
        label: variable,
        insert: variable,
        detail: "variable",
        kind: "variable" as const,
      })),
    ]);
  }

  // Reads, as each clause can write them
  const reads = (wrap = "") => {
    const close = wrap ? ")" : "";
    const items: CompletionItem[] = [];
    if (subjects.includes("feature"))
      items.push(
        {
          label: `${wrap}feature(key)${close}`,
          insert: `${wrap}feature(key)${close}`,
          detail: "whether the row's feature is on",
          kind: "feature",
        },
        {
          label: `${wrap}feature(key).variation${close}`,
          insert: `${wrap}feature(key).variation${close}`,
          detail: "its variation",
          kind: "feature",
        },
      );
    if (subjects.includes("variable"))
      items.push({
        label: `${wrap}variable(key)${close}`,
        insert: `${wrap}variable(key)${close}`,
        detail: "the row's global variable",
        kind: "variable",
      });
    items.push(
      {
        label: `${wrap}feature('…')`,
        insert: `${wrap}feature('`,
        detail: "a feature: on, .variation or a variable",
        kind: "feature",
        chain: true,
      },
      {
        label: `${wrap}variable('…')`,
        insert: `${wrap}variable('`,
        detail: "a global variable",
        kind: "variable",
        chain: true,
      },
    );
    return items;
  };
  const details = () =>
    (Object.keys(DETAILS) as Array<keyof typeof DETAILS>).map((detail) => ({
      label: `${detail}(…)`,
      insert: `${detail}(`,
      detail: DETAILS[detail],
      kind: "column" as const,
      chain: true,
    }));
  const properties = () =>
    people
      ? project.attributes.map((attribute) => ({
          label: attribute.key,
          insert: attribute.key,
          detail: attribute.description || "attribute",
          kind: "attribute" as const,
        }))
      : [
          ...Object.entries(PROPERTIES)
            .filter(([, property]) =>
              subjects.some((subject) => property.subjects.includes(subject)),
            )
            .map(([name, property]) => ({
              label: name,
              insert: name,
              detail: property.about,
              kind: "column" as const,
            })),
          {
            label: "metadata.…",
            insert: "metadata.",
            detail: "a key from its metadata",
            kind: "column" as const,
          },
        ];

  // Inside a call's brackets: a read's key, or the read a detail wraps
  if (innermost?.text === "(" && innermost.call) {
    const call = innermost.call;
    if ((call === "feature" || call === "variable") && previous?.text === "(") {
      const own = call === "feature" ? subjects.includes("feature") : subjects.includes("variable");
      return result([
        ...(own
          ? [{ label: "key", insert: "key)", detail: "the row's own", kind: "keyword" as const }]
          : []),
        {
          label: "'…'",
          insert: "'",
          detail: `a ${call === "feature" ? "feature" : "global variable"} by key`,
          kind: "value",
          chain: true,
        },
      ]);
    }
    if ((call === "feature" || call === "variable") && previous?.text === ",") {
      return result(
        project.environments.map((environment) => ({
          label: `'${environment}'`,
          insert: `'${environment}')`,
          detail: "in this environment",
          kind: "value",
        })),
      );
    }
    if (call in DETAILS && previous?.text === "(") {
      // rollout() reads a flag, so only feature reads without a variation or variable
      return result(
        reads().filter(
          (item) =>
            call !== "rollout" || (item.label.startsWith("feature(") && !item.label.includes(".")),
        ),
      );
    }
  }

  // An attribute's values the project's conditions compare, in a context or FOR EACH's list
  const attribute = valueAttribute();
  if (attribute) {
    const values = valuesOf(attribute).map((value) => valueItem(value, true, COMPARED));
    const other: CompletionItem[] =
      innermost?.text === "["
        ? [{ label: "OTHER", insert: "OTHER", detail: "any other value", kind: "keyword" }]
        : [];
    return values.length || other.length ? result([...values, ...other]) : null;
  }

  // Attributes, as keys of CONTEXT's object or of a context in FOR EACH's list
  if (
    innermost?.text === "{" &&
    (clause === "CONTEXT" || clause === "FOR") &&
    (previous?.text === "{" || previous?.text === ",")
  ) {
    // Attributes the context names already are left out
    let depth = 0;
    const named = new Set<string>();
    sig.slice(innermost.index + 1).forEach((token, index, tokens) => {
      if ("([{".includes(token.text)) depth++;
      else if (")]}".includes(token.text)) depth--;
      else if (depth === 0 && tokens[index + 1]?.text === ":") named.add(token.text);
    });
    return result(
      project.attributes
        .filter((attribute) => !named.has(attribute.key))
        .map((attribute) => ({
          label: attribute.key,
          insert: `${attribute.key}: `,
          detail: attribute.description,
          kind: "attribute",
        })),
    );
  }

  // A heading or a context's name comes after AS, written freely
  if (previous?.text === "AS") return null;
  // What PIVOT BY puts across the top: environments, contexts, or what FOR EACH varies
  if (clause === "PIVOT" && innermost === undefined && previous?.text === "PIVOT")
    return result([{ label: "BY", insert: "BY ", kind: "keyword" }]);
  if (clause === "PIVOT" && innermost === undefined && previous?.text === "BY") {
    return result([
      ...[...ACROSS, ...(places ? [["AT", "each place across the top"]] : [])].map(
        ([word, detail]) => ({ label: word, insert: word, detail, kind: "keyword" as const }),
      ),
      ...[...new Set(pivots)].map((name) => ({
        label: name,
        insert: name,
        detail: "its values across the top",
        kind: "attribute" as const,
      })),
    ]);
  }
  // FOR EACH's list of contexts takes another context, or everyone matching none of them
  if (
    clause === "FOR" &&
    innermost?.text === "[" &&
    brackets.length === 1 &&
    (innermost.after === "EACH" || innermost.after === ",") &&
    (previous?.text === "[" || previous?.text === ",")
  ) {
    return result([
      {
        label: "{ … }",
        insert: "{ ",
        detail: "a context, a combination of attributes",
        kind: "value",
        chain: true,
      },
      { label: "OTHER", insert: "OTHER", detail: "anyone matching none of them", kind: "keyword" },
    ]);
  }
  // A context in FOR EACH's list, named for its column. An attribute's values, as in
  // `FOR EACH country ['nl', OTHER]`, take no names.
  if (
    clause === "FOR" &&
    innermost?.text === "[" &&
    brackets.length === 1 &&
    (innermost.after === "EACH" || innermost.after === ",") &&
    (previous?.text === "}" || previous?.text === "OTHER")
  ) {
    return result([
      {
        label: "AS '…'",
        insert: "AS ''",
        cursor: 4,
        detail: "a name for its column",
        kind: "keyword",
      },
    ]);
  }

  // Clauses yet to be written. FROM only comes first.
  const clauseKeywords = () =>
    CLAUSE_ITEMS.filter(({ clause: name }) => {
      if (name === "FROM") return starts.size === 0;
      if (name === "FOR") return true;
      return !used.has(name);
    }).map(({ item }) => item);
  const listStart = (...keywords: string[]) =>
    previous !== undefined && [...keywords, ","].includes(previous.text);
  const atTop = innermost === undefined;
  const inWhereGroup = clause === "WHERE" && innermost?.text === "(" && !innermost.call;
  if (!atTop && !inWhereGroup) return null;

  if (!clause) return result(clauseKeywords());
  if (clause === "FROM") {
    if (listStart("FROM"))
      return result(
        Object.entries(SUBJECTS)
          .filter(([, subject]) => !subjects.includes(subject))
          .map(([name]) => ({
            label: name,
            insert: name,
            detail: `a row per ${name.slice(0, -1)}`,
            kind: "value" as const,
          })),
      );
    return result(clauseKeywords());
  }
  if (clause === "SELECT" || clause === "GROUP" || clause === "ORDER") {
    if (listStart("SELECT", "GROUP", "ORDER", "BY")) {
      const count =
        clause === "SELECT" || (clause === "ORDER" && grouped)
          ? [
              {
                label: "count()",
                insert: "count()",
                detail: "rows in each group",
                kind: "column" as const,
              },
            ]
          : [];
      const named =
        clause === "ORDER"
          ? headings.map((heading) => ({
              label: heading,
              insert: heading,
              detail: "a heading",
              kind: "column" as const,
            }))
          : [];
      // FQL's own columns, in capitals, when several environments or places make rows
      const several = clauseOf("ENVIRONMENT").some(
        (token) => token.text === "*" || token.text === ",",
      );
      const own: CompletionItem[] = [
        ...(several
          ? [{ label: "ENVIRONMENT", insert: "ENVIRONMENT", detail: "the row's environment" }]
          : []),
        ...(places
          ? [{ label: "AT", insert: "AT", detail: "the row's place in the rollout" }]
          : []),
      ].map((item) => ({ ...item, kind: "keyword" as const }));
      return result([...named, ...own, ...properties(), ...reads(), ...details(), ...count]);
    }
    // The column being written, back to its comma, takes a heading unless it has one
    let named = false;
    if (clause === "SELECT") {
      let depth = 0;
      for (let index = sig.length - 1; index >= 0; index--) {
        const token = sig[index];
        if (token.type === "keyword" && token.text === "SELECT") break;
        if (token.type !== "punctuation") named ||= depth === 0 && token.text === "AS";
        else if (")]}".includes(token.text)) depth++;
        else if ("([{".includes(token.text)) depth--;
        else if (depth === 0 && token.text === ",") break;
      }
    }
    const after: CompletionItem[] =
      clause === "SELECT" && !named
        ? [{ label: "AS '…'", insert: "AS ''", cursor: 4, detail: "a heading", kind: "keyword" }]
        : clause === "ORDER"
          ? [
              {
                label: "DESC",
                insert: "DESC",
                detail: "largest, latest or last first",
                kind: "keyword",
              },
              {
                label: "ASC",
                insert: "ASC",
                detail: "smallest, earliest or first first",
                kind: "keyword",
              },
            ]
          : [];
    return result([...after, ...clauseKeywords()]);
  }
  if (clause === "FOR") {
    if (previous?.text === "FOR")
      return result([{ label: "EACH", insert: "EACH ", kind: "keyword" }]);
    if (listStart("EACH"))
      return result([
        { label: "*", insert: "*", detail: "every attribute compared", kind: "value" },
        {
          label: "[{ … }]",
          insert: "[{ ",
          detail: "contexts, each a combination",
          kind: "value",
          chain: true,
        },
        ...project.attributes.map((attribute) => ({
          label: attribute.key,
          insert: attribute.key,
          detail: attribute.description || "attribute",
          kind: "attribute" as const,
        })),
      ]);
    // An attribute varies by every value its conditions compare, or by the values listed
    if (previous?.type === "word" && attributeKeys.has(previous.text))
      return result([
        {
          label: "[ … ]",
          insert: "[",
          detail: "only these values",
          kind: "value",
          chain: true,
        },
        ...clauseKeywords(),
      ]);
    return result(clauseKeywords());
  }
  if (clause === "ENVIRONMENT") {
    if (listStart("ENVIRONMENT")) {
      const listed = new Set(clauseOf("ENVIRONMENT").map((token) => token.text));
      return result([
        ...(listed.size
          ? []
          : [{ label: "*", insert: "*", detail: "every environment", kind: "value" as const }]),
        ...project.environments
          .filter((environment) => !listed.has(environment))
          .map((environment) => ({
            label: environment,
            insert: environment,
            kind: "value" as const,
          })),
      ]);
    }
    return result(clauseKeywords());
  }
  if (clause === "CONTEXT") {
    if (previous?.text === "CONTEXT")
      return result([
        { label: "{}", insert: "{}", detail: "everyone, as audiences", kind: "value" },
        {
          label: "{ … }",
          insert: "{ ",
          detail: "attributes",
          kind: "value",
          chain: true,
        },
        // A test scenario's context, and its place in the rollout when it has one
        ...(project.scenarios || []).map((scenario) => ({
          label: scenario.key,
          insert: `${fqlValue(scenario.context)}${
            scenario.at !== undefined && !used.has("AT") ? `\nAT ${scenario.at}` : ""
          }`,
          detail: scenario.description || "test scenario",
          kind: "value" as const,
        })),
      ]);
    return result(clauseKeywords());
  }
  if (clause === "AT") {
    if (listStart("AT"))
      return result(
        ["0", "25", "50", "75", "100"].map((value) => ({
          label: value,
          insert: value,
          detail: "a place from 0 to 100",
          kind: "value" as const,
        })),
      );
    return result(clauseKeywords());
  }
  if (clause === "LIMIT") {
    if (previous?.text === "LIMIT")
      return result(
        ["10", "20", "50", "100"].map((value) => ({
          label: value,
          insert: value,
          kind: "value" as const,
        })),
      );
    return result(clauseKeywords());
  }
  if (clause === "WHERE") {
    const continuations = [...LOGIC, ...(atTop ? clauseKeywords() : [])];
    const operatorsOf = (type: PropertyType) =>
      OPERATORS[type].map(([operator, detail]) => ({
        label: operator,
        insert: operator,
        detail,
        kind: "operator" as const,
      }));
    if (startsCondition(previous?.text)) {
      const attributes = people
        ? []
        : project.attributes.map((attribute) => ({
            label: attribute.key,
            insert: attribute.key,
            detail: "an attribute",
            kind: "attribute" as const,
          }));
      return result([
        ...headings.map((heading) => ({
          label: heading,
          insert: heading,
          detail: "a heading",
          kind: "column" as const,
        })),
        ...properties(),
        ...reads(),
        ...details(),
        ...(used.has("FOR") || used.has("CONTEXT") ? attributes : []),
        ...(previous?.text.toUpperCase() === "NOT" ? [] : [NOT]),
      ]);
    }
    // A value after an operator: an attribute's values its conditions compare
    const operator = previous;
    const column = sig[sig.length - 2];
    if (
      operator &&
      column &&
      (operator.type === "operator" ||
        (OPERATOR_WORDS.has(operator.text) && !UNARY.has(operator.text))) &&
      column.type === "word" &&
      attributeKeys.has(column.text) &&
      (people || !PROPERTIES[column.text])
    ) {
      const values = valuesOf(column.text).map((value) => valueItem(value, true, COMPARED));
      return values.length ? result(values) : null;
    }
    // A heading names its column, compared as what that column holds
    if (previous && previous.type === "word" && headingTypes.has(previous.text)) {
      const type = headingTypes.get(previous.text)!;
      return result(type === "flag" || type === "boolean" ? continuations : operatorsOf(type));
    }
    // A read's value after its dot, such as `.variation`, compares as text
    if (previous?.type === "word" && sig[sig.length - 2]?.text === ".")
      return result([...operatorsOf("text").slice(0, 4), ...continuations]);
    if (previous?.type === "word") {
      const property = people ? undefined : PROPERTIES[previous.text];
      const type: PropertyType | undefined = property
        ? property.type
        : previous.text.startsWith("metadata.") ||
            project.attributes.some((item) => item.key === previous.text)
          ? "text"
          : undefined;
      // true or false alone is a condition already, as `deprecated`, and NOT gives its opposite
      if (type === "boolean") return result(continuations);
      if (type) return result(operatorsOf(type));
    }
    if (previous?.text === ")" && readEndingAt(sig, sig.length - 1)) {
      const read = readEndingAt(sig, sig.length - 1)!;
      // a flag alone is a condition, fully on, and a share compares as a number
      if (read.call === "feature") return result(continuations);
      const operators =
        read.call === "rollout" ? operatorsOf("number") : operatorsOf("text").slice(0, 4);
      return result([...operators, ...continuations]);
    }
    return result(continuations);
  }
  return null;
}
