import {
  filterItems,
  isBeside,
  readString,
  type Completion,
  type CompletionItem,
  type CompletionKind,
} from "../completion";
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
  features: Array<{
    key: string;
    description?: string;
    variables: string[];
    variations?: string[];
  }>;
  variables: Array<{ key: string; description?: string }>;
  segments: string[];
  attributes: Array<{ key: string; description?: string; type?: string }>;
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
    ["=", "on a day"],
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

/** Where a list that is open at the end of these tokens starts, if one is */
function openList(tokens: FqlToken[]) {
  const last = tokens[tokens.length - 1]?.text;
  if (last !== "[" && last !== ",") return undefined;
  let index = tokens.length - 1;
  while (index >= 0 && tokens[index].text !== "[") index--;
  return index === -1 ? undefined : index;
}

/** What a WHERE comparison compares: a column, a read, or what a read has after its dot */
function comparedWith(tokens: FqlToken[]) {
  const end = openList(tokens) ?? tokens.length;
  const operator = tokens[end - 1];
  const column = tokens[end - 2];
  if (operator?.type !== "operator" && operator?.type !== "word") return {};
  if (column?.type !== "word") return { read: readEndingAt(tokens, end - 2) };
  const read = tokens[end - 3]?.text === "." ? readEndingAt(tokens, end - 4) : undefined;
  return { column: column.text, read };
}

/** Operators that take a list */
const TAKES_LIST = new Set(["in", "notIn", "includesAny"]);

/** Any text, for what the project has none of to choose */
const TEXT: CompletionItem = {
  label: "'…'",
  insert: "''",
  cursor: 1,
  detail: "a text",
  kind: "value",
};

const LIST: CompletionItem = {
  label: "[ … ]",
  insert: "[]",
  cursor: 1,
  detail: "a list",
  kind: "value",
  chain: true,
};

type Operand = { value: unknown; detail?: string };

/** Days that a question is likely about */
const listDates = (): Operand[] =>
  [
    ["today", 0],
    ["a week ago", 7],
    ["30 days ago", 30],
    ["a year ago", 365],
  ].map(([detail, days]) => {
    const day = new Date(Date.now() - Number(days) * 24 * 60 * 60 * 1000);
    return { value: day.toISOString().slice(0, 10), detail: String(detail) };
  });

/** Operators that take no value after them */
const UNARY = new Set(["exists", "notExists", "empty", "notEmpty"]);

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
  /** The word at the caret is what is being chosen, and not chosen already */
  const isOther = (token: FqlToken) => token.start !== from;
  const used = new Set(allStarts.filter((at) => isOther(all[at])).map((at) => all[at].text));
  const fromIndex = allStarts.find((index) => all[index].text === "FROM");
  const subjects: Subject[] = [];
  if (fromIndex !== undefined) {
    for (const token of all.slice(fromIndex + 1)) {
      if (token.type === "keyword") break;
      if (token.type === "word" && SUBJECTS[token.text] && isOther(token))
        subjects.push(SUBJECTS[token.text]);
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

  if (!inString && !inWord && isBeside(source, caret)) return null;
  // Within a word, all of it gives way to another
  const wordEnd = caret + /^[\w.-]*/.exec(rest)![0].length;
  const result = (items: CompletionItem[], to = wordEnd, end = to): Completion | null => {
    const { items: found, more, isWhole } = filterItems(items, prefix, source.slice(from, end));
    if (!found.length) return null;
    return { from, to, items: found, ...(more && { more }), ...(isWhole && { isWhole }) };
  };

  /** What can follow something that was said in full, where nothing has to */
  const optional = (items: CompletionItem[]): Completion | null => {
    const found = result(items);
    return found && !prefix && wordEnd === caret ? { ...found, isWhole: true } : found;
  };

  const attributeKeys = new Set(project.attributes.map((item) => item.key));
  const valuesOf = (attribute: string) => project.values?.[attribute] || [];
  /** What a query compares an attribute as */
  const typeOf = (attribute: string): PropertyType => {
    const type = project.attributes.find(({ key }) => key === attribute)?.type;
    if (type === "integer" || type === "double") return "number";
    return type === "boolean" ? type : "text";
  };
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

  /**
   * What a WHERE comparison can compare with, by the tokens before it, but for what its list has,
   * and whether any other text would do as well
   */
  const operands = (): { values: Operand[]; isOpenEnded: boolean } => {
    const list = openList(sig);
    const { column = "", read } = comparedWith(sig);
    const listed = new Set(list === undefined ? [] : sig.slice(list).map(({ text }) => text));
    const take = (values: unknown[], detail?: string): Operand[] =>
      values.filter((value) => !listed.has(fqlValue(value))).map((value) => ({ value, detail }));
    // A flag by itself is whether it is on, and a share of a rollout is a number
    if (read && !column) {
      const isFlag = read.call === "feature";
      const isOpenEnded = !isFlag && read.call !== "rollout";
      return { values: isFlag ? take([true, false]) : [], isOpenEnded };
    }
    if (read) {
      const of = project.features.filter(({ key }) => read.key === null || key === read.key);
      const values = column === "variation" ? of.flatMap(({ variations = [] }) => variations) : [];
      return { values: take([...new Set(values)]), isOpenEnded: values.length === 0 };
    }
    // An attribute WHERE compares, in a query about contexts or beside FOR EACH or CONTEXT
    if (attributeKeys.has(column) && (people || !PROPERTIES[column])) {
      const type = typeOf(column);
      const values = type === "boolean" ? [true, false] : valuesOf(column);
      return {
        values: take(values, type === "boolean" ? undefined : COMPARED),
        isOpenEnded: values.length === 0 && type !== "number",
      };
    }
    const type = headingTypes.get(column) ?? PROPERTIES[column]?.type ?? "text";
    if (type === "date") return { values: listDates(), isOpenEnded: false };
    if (type === "boolean" || type === "flag") {
      return { values: take([true, false]), isOpenEnded: false };
    }
    const keys = (subjects.length ? subjects : (["feature"] as Subject[])).flatMap((subject) =>
      subject === "feature"
        ? featureKeys()
        : subject === "variable"
          ? variableKeys()
          : subject === "segment"
            ? project.segments
            : project.attributes.map((item) => item.key),
    );
    const known: Record<string, string[]> = {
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
    const values = known[column] || [];
    return { values: take(values), isOpenEnded: values.length === 0 && type !== "number" };
  };

  // A string: keys and environments inside a read, values in WHERE comparisons
  if (inString) {
    // A heading or a context's name in quotes is written freely
    if (previous?.text === "AS") return null;
    const { end, isClosed } = readString(source, caret);
    let to = end;
    const call =
      innermost?.text === "(" && ["feature", "variable"].includes(innermost.call || "")
        ? innermost.call
        : undefined;
    // A read that goes on to name an environment is not closed yet
    const close = call && !(isClosed && /^\s*,/.test(source.slice(to + 1))) ? "')" : "'";
    if (isClosed) to++;
    if (call && isClosed && source[to] === ")") to++;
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
        isPart: !isClosed,
      }));
    // An attribute's values its conditions compare that are text, since the quotes are open
    const compared = (attribute: string) =>
      result(
        strings(
          valuesOf(attribute).filter((value): value is string => typeof value === "string"),
          "value",
        ).map((item) => ({ ...item, detail: COMPARED })),
        to,
        end,
      );
    if (call && previous?.text === ",")
      return result(strings(project.environments, "value"), to, end);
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
        end,
      );
    if (call === "variable")
      return result(
        strings(
          variableKeys(),
          "variable",
          new Map(project.variables.map((item) => [item.key, item.description])),
        ),
        to,
        end,
      );
    if (clause === "WHERE") {
      const texts = operands().values.flatMap(({ value, detail }) =>
        typeof value === "string" ? [{ value, detail }] : [],
      );
      return result(
        strings(
          texts.map(({ value }) => value),
          "value",
          new Map(texts.map(({ value, detail }) => [value, detail])),
        ),
        to,
        end,
      );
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
    return result([{ label: "BY", insert: "BY ", kind: "keyword", chain: true }]);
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
    return optional([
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
  // What a comparison takes, or one more of the list it takes
  const list = clause === "WHERE" && innermost?.text === "[" ? openList(sig) : undefined;
  const isOperator =
    previous?.type === "operator" ||
    (previous?.type === "word" && OPERATOR_WORDS.has(previous.text) && !UNARY.has(previous.text));
  if (list !== undefined || (clause === "WHERE" && isOperator)) {
    if (list === undefined && TAKES_LIST.has(previous!.text)) return result([LIST]);
    const { values, isOpenEnded } = operands();
    const items = values.map(({ value, detail }) => valueItem(value, true, detail));
    return result(isOpenEnded ? [...items, TEXT] : items);
  }
  const inWhereGroup = clause === "WHERE" && innermost?.text === "(" && !innermost.call;
  if (!atTop && !inWhereGroup) return null;

  if (!clause) return sig.length > 0 ? optional(clauseKeywords()) : result(clauseKeywords());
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
    return optional(clauseKeywords());
  }
  if (clause === "SELECT" || clause === "GROUP" || clause === "ORDER") {
    if (previous?.text === "GROUP" || previous?.text === "ORDER")
      return result([{ label: "BY", insert: "BY ", kind: "keyword", chain: true }]);
    if (listStart("SELECT", "BY")) {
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
      // There is no need to say a column twice
      const start = sig.map(({ text }) => /^(?:SELECT|BY)$/.test(text)).lastIndexOf(true);
      const said = new Set(
        sig.slice(start + 1).flatMap(({ type, text }, index, tokens) => {
          const isFirst = index === 0 || tokens[index - 1].text === ",";
          const isAll = !/^[.(]$/.test(tokens[index + 1]?.text ?? "");
          return type === "word" && isFirst && isAll ? [text] : [];
        }),
      );
      const columns = [...named, ...own, ...properties(), ...reads(), ...details(), ...count];
      return result(columns.filter(({ insert }) => !said.has(insert)));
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
    return optional([...after, ...clauseKeywords()]);
  }
  if (clause === "FOR") {
    if (previous?.text === "FOR")
      return result([{ label: "EACH", insert: "EACH ", kind: "keyword", chain: true }]);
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
      return optional([
        {
          label: "[ … ]",
          insert: "[",
          detail: "only these values",
          kind: "value",
          chain: true,
        },
        ...clauseKeywords(),
      ]);
    return optional(clauseKeywords());
  }
  if (clause === "ENVIRONMENT") {
    if (listStart("ENVIRONMENT")) {
      const listed = new Set(
        clauseOf("ENVIRONMENT")
          .filter(isOther)
          .map((token) => token.text),
      );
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
    return optional(clauseKeywords());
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
    return optional(clauseKeywords());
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
    return optional(clauseKeywords());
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
    return optional(clauseKeywords());
  }
  if (clause === "WHERE") {
    const continuations = [...LOGIC, ...(atTop ? clauseKeywords() : [])];
    const operatorsOf = (type: PropertyType) =>
      OPERATORS[type].map(([operator, detail]) => ({
        label: operator,
        insert: UNARY.has(operator) ? operator : `${operator} `,
        detail,
        kind: "operator" as const,
      }));
    /** A name with room for its operator, but for one that is a condition by itself */
    const toCompare = (item: CompletionItem): CompletionItem => {
      const type = headingTypes.get(item.label) ?? (!people && PROPERTIES[item.label]?.type);
      const isAlone = type === "boolean" || type === "flag" || item.insert !== item.label;
      return isAlone ? item : { ...item, insert: `${item.insert} ` };
    };
    if (startsCondition(previous?.text)) {
      const attributes = people
        ? []
        : project.attributes.map((attribute) => ({
            label: attribute.key,
            insert: attribute.key,
            detail: "an attribute",
            kind: "attribute" as const,
          }));
      const named = headings.map((heading) => ({
        label: heading,
        insert: heading,
        detail: "a heading",
        kind: "column" as const,
      }));
      return result([
        ...[...named, ...properties()].map(toCompare),
        ...reads(),
        ...details(),
        ...(used.has("FOR") || used.has("CONTEXT") ? attributes.map(toCompare) : []),
        ...(previous?.text.toUpperCase() === "NOT" ? [] : [NOT]),
      ]);
    }
    // An attribute of people, which any of them may lack
    const isAttribute = previous?.type === "word" && attributeKeys.has(previous.text);
    if (isAttribute && (people || !PROPERTIES[previous.text]) && !headingTypes.has(previous.text)) {
      const type = typeOf(previous.text);
      const exists = operatorsOf("text").filter(({ label }) => UNARY.has(label));
      if (type === "number") return result([...operatorsOf(type), ...exists]);
      if (type === "text") return result(operatorsOf(type));
      return optional([...operatorsOf("text").slice(0, 2), ...continuations]);
    }
    // A heading names its column, compared as what that column holds
    if (previous && previous.type === "word" && headingTypes.has(previous.text)) {
      const type = headingTypes.get(previous.text)!;
      return type === "flag" || type === "boolean"
        ? optional(continuations)
        : result(operatorsOf(type));
    }
    // A read's value after its dot, such as `.variation`, compares as text
    if (previous?.type === "word" && sig[sig.length - 2]?.text === ".")
      return optional([...operatorsOf("text").slice(0, 4), ...continuations]);
    if (previous?.type === "word") {
      const property = people ? undefined : PROPERTIES[previous.text];
      const type: PropertyType | undefined = property
        ? property.type
        : previous.text.startsWith("metadata.")
          ? "text"
          : undefined;
      // true or false alone is a condition already, as `deprecated`, and NOT gives its opposite
      if (type === "boolean") return optional(continuations);
      if (type) return result(operatorsOf(type));
    }
    if (previous?.text === ")" && readEndingAt(sig, sig.length - 1)) {
      const read = readEndingAt(sig, sig.length - 1)!;
      // a flag alone is a condition, fully on, and a share compares as a number
      if (read.call === "feature") return optional(continuations);
      const operators =
        read.call === "rollout" ? operatorsOf("number") : operatorsOf("text").slice(0, 4);
      return optional([...operators, ...continuations]);
    }
    return optional(continuations);
  }
  return null;
}
