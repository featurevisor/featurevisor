import { compile } from "@featurevisor/expressions";
import { getPortableTimestamp } from "@featurevisor/sdk";
import type { Condition } from "@featurevisor/types";

import { ANY_OTHER, formatValue, PLACE, type Person } from "./engine";
import { filterToCondition } from "./fromSearch";
import type { CatalogIndex } from "../types";
import {
  DETAILS,
  ENVIRONMENT_COLUMN,
  PROPERTIES,
  ROW_KEY,
  SUBJECTS,
  exprText,
  isRowProperty,
  propertyOf,
  readOf,
  type Detail,
  type Expr,
  type PropertyType,
  type Read,
  type ReadKey,
  type Report,
  type ReportColumn,
  type ReportSort,
  type ReportVary,
  type ReportWhere,
  type Subject,
  varyAttributes,
  writtenName,
} from "./report";

/**
 * FQL, the text form of a Query report. One clause a line, keywords in capitals:
 *
 *   FROM features
 *   WHERE tags includes 'checkout' and share < 100
 *   CONTEXT { country: 'nl' }
 *   AT 20
 *   FOR EACH country, device ['mobile', OTHER]
 *   ENVIRONMENT staging, production
 *   SELECT key, owner, rollout(feature(key)) AS share, feature(key).variation AS 'Variation'
 *   ORDER BY owner, key DESC
 *   LIMIT 20
 *   PIVOT BY ENVIRONMENT
 *
 * A bare name is a property of the row, such as `owner` or `bucketBy`, an attribute of the
 * context, or a heading SELECT gives, and alone in WHERE it means true. FQL's own words are
 * capitals: its clauses, and the environment, the context and the place in the rollout where
 * PIVOT BY, and for ENVIRONMENT and AT also SELECT, GROUP BY and ORDER BY, name them. So
 * lowercase `environment`, `context` and `at` are always a project's own attributes. A call reads
 * what someone gets, as conditions read it:
 * `feature('foo')`, its `.variation` or a variable, or `variable('foo')`, with `key` standing for
 * the row's own key and an environment of its own as a second argument. `rollout()`, `rule()`,
 * `reason()` and `override()` read what an evaluation says beside its answer, and `count()`
 * counts the rows GROUP BY gathers. WHERE compares with a single `=`, as SQL does. Text takes
 * single quotes, and so does a heading or a context's name after AS, which is text to show, as
 * NRQL labels its columns. WHERE and ORDER BY name a heading as one bare word. FQL has no double
 * quotes.
 *
 * AT places everyone in every rollout at a position from 0 to 100, as test specs write `at`, and
 * several positions make a row each. Without FROM, each row is a context, one per combination
 * CONTEXT, AT and FOR EACH give. PIVOT BY puts each environment, each context, each place, or each
 * value of one attribute FOR EACH varies, across the top.
 */

export const CLAUSES = [
  "FROM",
  "WHERE",
  "CONTEXT",
  "AT",
  "FOR",
  "ENVIRONMENT",
  "SELECT",
  "GROUP",
  "ORDER",
  "LIMIT",
  "PIVOT",
] as const;
type ClauseKeyword = (typeof CLAUSES)[number];
const KEYWORDS = new Set<string>([...CLAUSES, "EACH", "AS", "OTHER", "BY", "ASC", "DESC"]);

/**
 * What PIVOT BY names besides an attribute, in capitals as FQL's own words are: each environment,
 * each context or each place in the rollout across the top
 */
export const PIVOTS = ["ENVIRONMENT", "CONTEXT", "AT"];

/** The clauses whose items may be FQL's own dimensions, ENVIRONMENT, CONTEXT and AT, after BY */
const ITEM_CLAUSES = new Set(["SELECT", "GROUP", "ORDER", "PIVOT"]);

/** Calls a column can make, each reading what someone gets or counting rows */
export const READ_CALLS = ["feature", "variable"];
export const CALLS = [...READ_CALLS, ...Object.keys(DETAILS), "count"];

export interface FqlError {
  message: string;
  line: number;
  column: number;
  /** Where in the query what it is about starts and ends, for the editor to underline it */
  start: number;
  /** Equal to start at the end of the query or of a line, where there is nothing to underline */
  end: number;
}

export type FqlTokenType =
  | "keyword"
  | "comment"
  | "string"
  | "number"
  | "word"
  | "operator"
  | "punctuation"
  | "space"
  | "newline"
  | "other";

export interface FqlToken {
  type: FqlTokenType;
  text: string;
  start: number;
}

const RULES: Array<[FqlTokenType, RegExp]> = [
  ["space", /^[ \t]+/],
  ["newline", /^\r?\n/],
  ["string", /^'(?:[^'\\\n]|\\.)*'?/],
  // Double quotes are not FQL, so text in them is one token, which an error underlines whole
  ["other", /^"(?:[^"\\\n]|\\.)*"?/],
  ["number", /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/],
  ["operator", /^(?:==|!=|>=|<=|=|>|<)/],
  ["word", /^[A-Za-z_][\w-]*(?:[./][A-Za-z_][\w-]*)*/],
  ["punctuation", /^[()[\]{},:*.]/],
];

/** FQL's tokens, for highlighting and for finding clauses */
export function lexFql(source: string): FqlToken[] {
  const tokens: FqlToken[] = [];
  let at = 0;
  let lineStart = true;
  while (at < source.length) {
    const rest = source.slice(at);
    let token: FqlToken | undefined;
    if (lineStart && rest.startsWith("#")) {
      token = { type: "comment", text: /^#[^\n]*/.exec(rest)![0], start: at };
    }
    for (const [type, pattern] of RULES) {
      if (token) break;
      const match = pattern.exec(rest);
      if (match) token = { type, text: match[0], start: at };
    }
    token ??= { type: "other", text: rest[0], start: at };
    if (token.type === "word" && KEYWORDS.has(token.text)) token.type = "keyword";
    tokens.push(token);
    at += token.text.length;
    if (token.type === "newline") lineStart = true;
    else if (token.type !== "space") lineStart = false;
  }
  return tokens;
}

/** Tokens an error underlines whole when it points at their start or inside them */
const UNDERLINED = new Set<FqlTokenType>([
  "keyword",
  "word",
  "string",
  "number",
  "operator",
  "other",
]);

/**
 * Where an error sits: its line and column, and the range it underlines, the token at its offset
 * unless it says where it ends.
 */
function located(source: string, tokens: FqlToken[], offset: number, end?: number) {
  // An error can be recorded before the spaces ahead of what it is about, so it points at the word
  while (offset < source.length && (source[offset] === " " || source[offset] === "\t")) offset++;
  const before = source.slice(0, offset).split("\n");
  const token = tokens.find(
    (item) => item.start <= offset && offset < item.start + item.text.length,
  );
  const fallback = !token
    ? offset
    : UNDERLINED.has(token.type)
      ? token.start + token.text.length
      : token.type === "newline"
        ? offset
        : offset + 1;
  return {
    line: before.length,
    column: before[before.length - 1].length + 1,
    start: offset,
    end: Math.max(offset, end ?? fallback),
  };
}

interface Clause {
  keyword: ClauseKeyword;
  start: number;
  /** Where its text starts, after the keyword */
  textStart: number;
  text: string;
}

/**
 * The tokens that start a clause: its keyword, outside brackets and braces. ENVIRONMENT, CONTEXT
 * and AT right after SELECT, BY or a comma in SELECT, GROUP BY, ORDER BY or PIVOT BY name what the
 * clause takes, as in PIVOT BY ENVIRONMENT, so they start nothing.
 */
export function clauseStarts(tokens: FqlToken[]): Set<number> {
  const starts = new Set<number>();
  let depth = 0;
  let clause: string | undefined;
  let previous: FqlToken | undefined;
  tokens.forEach((token, index) => {
    if (token.type === "punctuation" && "([{".includes(token.text)) depth++;
    if (token.type === "punctuation" && ")]}".includes(token.text)) depth--;
    const item =
      PIVOTS.includes(token.text) &&
      clause !== undefined &&
      ITEM_CLAUSES.has(clause) &&
      (previous?.text === "BY" ||
        previous?.text === "," ||
        (clause === "SELECT" && previous?.text === "SELECT"));
    if (token.type !== "space" && token.type !== "newline" && token.type !== "comment")
      previous = token;
    if (depth !== 0 || token.type !== "keyword" || item) return;
    if ((CLAUSES as readonly string[]).includes(token.text)) {
      starts.add(index);
      clause = token.text;
    }
  });
  return starts;
}

function clausesOf(source: string, tokens: FqlToken[]): Clause[] {
  const clauses: Clause[] = [];
  const starts = clauseStarts(tokens);
  for (const [index, token] of tokens.entries()) {
    if (!starts.has(index)) continue;
    const previous = clauses[clauses.length - 1];
    if (previous) previous.text = source.slice(previous.textStart, token.start);
    clauses.push({
      keyword: token.text as ClauseKeyword,
      start: token.start,
      textStart: token.start + token.text.length,
      text: "",
    });
  }
  const last = clauses[clauses.length - 1];
  if (last) last.text = source.slice(last.textStart);
  return clauses;
}

class Failure extends Error {
  constructor(
    message: string,
    readonly offset: number,
    /** Where what it is about ends, when it is more than one token */
    readonly end?: number,
  ) {
    super(message);
  }
}

/** An expression as written, and where its parts sit, for errors that point at them */
interface Located {
  expr: Expr;
  offset: number;
  keyOffset?: number;
  variableOffset?: number;
  environmentOffset?: number;
}

interface SelectItem extends Located {
  alias?: string;
  aliasOffset?: number;
}

/** Literal values and expressions, as conditions write them */
class Literals {
  private at = 0;

  constructor(
    private readonly text: string,
    private readonly offset: number,
  ) {}

  private fail(message: string): never {
    throw new Failure(message, this.offset + this.at);
  }

  private skip() {
    while (this.at < this.text.length) {
      if (/\s/.test(this.text[this.at])) this.at++;
      else if (this.text[this.at] === "#") {
        while (this.at < this.text.length && this.text[this.at] !== "\n") this.at++;
      } else break;
    }
  }

  /** Where the next character sits in the whole query */
  here() {
    this.skip();
    return this.offset + this.at;
  }

  /** Moves to a place in the text, for reading an expression from the middle of it */
  seek(at: number) {
    this.at = at;
  }

  /** Where reading stopped, within the text */
  stop() {
    return this.at;
  }

  peek() {
    this.skip();
    return this.text[this.at];
  }

  done() {
    return this.peek() === undefined;
  }

  expect(character: string) {
    if (this.peek() !== character) this.fail(`Expected \`${character}\`.`);
    this.at++;
  }

  /** Takes a keyword such as `BY` or `DESC`, when it comes next */
  keyword(word: string) {
    this.skip();
    if (!new RegExp(`^${word}\\b`).test(this.text.slice(this.at))) return false;
    this.at += word.length;
    return true;
  }

  word(): string {
    this.skip();
    const match = /^[A-Za-z_][\w-]*(?:[./][A-Za-z_][\w-]*)*/.exec(this.text.slice(this.at));
    if (!match) this.fail("Expected a name.");
    this.at += match[0].length;
    return match[0];
  }

  value(allowOther = false): unknown {
    const character = this.peek();
    if (character === "'") {
      const match = /^'((?:[^'\\\n]|\\.)*)'/.exec(this.text.slice(this.at));
      if (!match) this.fail("Close the text with `'`.");
      this.at += match[0].length;
      return match[1].replace(/\\(.)/g, (_, escaped) =>
        escaped === "n" ? "\n" : escaped === "t" ? "\t" : escaped,
      );
    }
    if (character === '"') this.fail("Text uses single quotes, as in conditions.");
    if (character === "[") return this.list(allowOther);
    if (character === "{") return this.object();
    const number = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(this.text.slice(this.at));
    if (number) {
      this.at += number[0].length;
      return Number(number[0]);
    }
    const word = this.word();
    if (word === "true" || word === "false") return word === "true";
    if (word === "null") return null;
    if (word === "OTHER" && allowOther) return ANY_OTHER;
    this.at -= word.length;
    return this.fail(`Unexpected \`${word}\`. Quote text, such as '${word}'.`);
  }

  list(allowOther = false): unknown[] {
    this.expect("[");
    const items: unknown[] = [];
    if (this.peek() === "]") {
      this.at++;
      return items;
    }
    while (true) {
      items.push(this.value(allowOther));
      if (this.peek() === ",") {
        this.at++;
        continue;
      }
      this.expect("]");
      return items;
    }
  }

  object(): Record<string, unknown> {
    this.expect("{");
    const object: Record<string, unknown> = {};
    if (this.peek() === "}") {
      this.at++;
      return object;
    }
    while (true) {
      const key = this.peek() === "'" ? String(this.value()) : this.word();
      this.expect(":");
      object[key] = this.value();
      if (this.peek() === ",") {
        this.at++;
        continue;
      }
      this.expect("}");
      return object;
    }
  }

  /** Names or text separated by commas, such as environments */
  names(): string[] {
    const names: string[] = [];
    while (true) {
      names.push(this.peek() === "'" ? String(this.value()) : this.word());
      if (this.peek() !== ",") return names;
      this.at++;
    }
  }

  /**
   * An expression: a property's name, a read as conditions write one, `feature('foo')`,
   * `feature(key).variation`, `feature('foo', 'staging').label`, `variable(key).currency`, a
   * detail of a read, such as `rollout(feature(key))`, or `count()`.
   */
  expr(): Located {
    const offset = this.here();
    const name = this.word();
    // FQL's own environment and place in the rollout, in capitals, as columns of a row
    if (name === "ENVIRONMENT")
      return { offset, expr: { kind: "property", name: ENVIRONMENT_COLUMN } };
    if (name === "AT") return { offset, expr: { kind: "property", name: PLACE } };
    if (this.peek() !== "(" || !CALLS.includes(name))
      return { offset, expr: { kind: "property", name } };
    if (name === "count") {
      this.expect("(");
      this.expect(")");
      return { offset, expr: { kind: "count" } };
    }
    if (name in DETAILS) {
      this.expect("(");
      const inner = this.expr();
      this.expect(")");
      const read = readOf(inner.expr);
      if (!read || inner.expr.kind !== "read")
        throw new Failure(`${name}() takes a read, such as ${name}(feature(key)).`, inner.offset);
      return { ...inner, offset, expr: { kind: "detail", detail: name as Detail, read } };
    }
    return { offset, ...this.read(name) };
  }

  private read(name: string): Omit<Located, "offset"> {
    this.expect("(");
    const keyOffset = this.here();
    let key: ReadKey;
    if (this.text[this.at] === "'") {
      const value = this.value();
      if (typeof value !== "string" || value === "")
        throw new Failure(
          `${name}() takes a key in quotes, such as ${name}('checkout').`,
          keyOffset,
        );
      key = value;
    } else if (/^key\b/.test(this.text.slice(this.at))) {
      this.at += 3;
      key = ROW_KEY;
    } else {
      throw new Failure(
        `${name}() takes a key in quotes, such as ${name}('checkout'), or key for the row's own.`,
        keyOffset,
      );
    }
    let environment: string | undefined;
    let environmentOffset: number | undefined;
    if (this.peek() === ",") {
      this.at++;
      environmentOffset = this.here();
      const value = this.value();
      if (typeof value !== "string")
        throw new Failure(
          "An environment goes in quotes, such as 'production'.",
          environmentOffset,
        );
      environment = value;
    }
    this.expect(")");
    const accessors = this.accessors();
    const where = environment === undefined ? {} : { environment };
    if (name === "variable") {
      const read: Read = {
        kind: "global",
        variable: key,
        path: accessors.map((item) => item.key),
        ...where,
      };
      return { expr: { kind: "read", read }, keyOffset, environmentOffset };
    }
    if (accessors.length === 0)
      return {
        expr: { kind: "read", read: { kind: "flag", feature: key, ...where } },
        keyOffset,
        environmentOffset,
      };
    if (accessors[0].style === "dot" && accessors[0].key === "variation") {
      if (accessors.length > 1)
        throw new Failure(
          "A variation is text, so nothing can follow `.variation`.",
          accessors[1].offset,
        );
      return {
        expr: { kind: "read", read: { kind: "variation", feature: key, ...where } },
        keyOffset,
        environmentOffset,
      };
    }
    const [variable, ...path] = accessors;
    if (typeof variable.key !== "string")
      throw new Failure(
        "Read a variable by its name, such as feature(key).label.",
        variable.offset,
      );
    const read: Read = {
      kind: "variable",
      feature: key,
      variable: variable.key,
      path: path.map((item) => item.key),
      ...where,
    };
    return {
      expr: { kind: "read", read },
      keyOffset,
      variableOffset: variable.offset,
      environmentOffset,
    };
  }

  /** `.name`, `.0`, `['name']` or `[0]` after a read, as conditions write paths */
  private accessors() {
    const accessors: Array<{ key: string | number; style: "dot" | "bracket"; offset: number }> = [];
    while (true) {
      const offset = this.offset + this.at;
      const character = this.text[this.at];
      if (character === ".") {
        this.at++;
        const match = /^(\d+|[A-Za-z_][\w-]*)/.exec(this.text.slice(this.at));
        if (!match) this.fail("Expected a name after `.`.");
        this.at += match[0].length;
        accessors.push({
          key: /^\d/.test(match[0]) ? Number(match[0]) : match[0],
          style: "dot",
          offset,
        });
      } else if (character === "[") {
        this.at++;
        const key = this.value();
        if (typeof key !== "string" && typeof key !== "number")
          throw new Failure("A path reads a name in quotes or a position.", offset + 1);
        this.expect("]");
        accessors.push({ key, style: "bracket", offset });
      } else {
        return accessors;
      }
    }
  }

  /**
   * Quoted text where it does not belong, in single or double quotes, as an error that says how to
   * write it. The message is given the text between the quotes.
   */
  quoted(message: (text: string) => string): never {
    const offset = this.here();
    const match = /^(["'])((?:(?!\1)[^\\\n]|\\.)*)\1?/.exec(this.text.slice(this.at))!;
    throw new Failure(message(match[2].replace(/\\(.)/g, "$1")), offset, offset + match[0].length);
  }

  /**
   * A heading `AS` gives, or a context's name: one word bare, or any text in single quotes, as
   * NRQL labels its columns. A name is text to show, so it is quoted as text is.
   */
  name(example: (text: string) => string): string {
    const offset = this.here();
    if (this.peek() === '"')
      this.quoted((text) => `Names take single quotes, such as ${example(text)}.`);
    if (this.peek() !== "'") return this.word();
    const name = String(this.value());
    if (!name.trim()) throw new Failure("A name in single quotes needs text.", offset);
    return name;
  }

  /** A SELECT item: an expression, then optionally `AS` and a heading */
  column(): SelectItem {
    const item: SelectItem = this.expr();
    if (this.keyword("AS")) {
      item.aliasOffset = this.here();
      item.alias = this.name((text) => `AS '${text}'`);
    }
    return item;
  }

  /** Items separated by commas, until the clause ends */
  items<T>(read: () => T): T[] {
    const items: T[] = [];
    while (true) {
      items.push(read());
      if (this.done()) return items;
      this.expect(",");
    }
  }
}

/** What the project has, for checking the names a query reads */
export interface FqlProject {
  environments: string[];
  /** Feature keys, each with its variables' keys */
  features?: Record<string, string[]>;
  variables?: string[];
  attributes?: string[];
  /** Attributes whose values are timestamps (`format: date-time`), which take a time and a timezone */
  timestamps?: string[];
}

/** A full timestamp to suggest for a date written alone, or a stand in for anything else */
const timestampFor = (value: unknown) =>
  `${typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : "2027-01-01"}T00:00:00Z`;

/** The names a report may read, from a Catalog index, as the page and `featurevisor query` check them */
export function projectOf(index: CatalogIndex, environments: string[]): FqlProject {
  return {
    environments,
    features: Object.fromEntries(
      (index.entities.feature || []).map((entity) => [entity.key, entity.variableKeys || []]),
    ),
    variables: (index.entities.variable || []).map((entity) => entity.key),
    attributes: (index.entities.attribute || []).map((entity) => entity.key),
    timestamps: (index.entities.attribute || [])
      .filter((entity) => entity.attributeFormat === "date-time")
      .map((entity) => entity.key),
  };
}

/** What people call a property before they know its name */
const CALLED: Record<string, string> = {
  name: "key",
  team: "owner",
  author: "createdBy",
  creator: "createdBy",
  createdAt: "created",
  modified: "updated",
  modifiedBy: "updatedBy",
  lastModified: "updated",
  changed: "updated",
  changedBy: "updatedBy",
  updatedAt: "updated",
};

/** Names that used to be columns but are what someone gets, with how to read each now */
const READ_INSTEAD: Record<string, string> = {
  enabled: "feature(key)",
  variation: "feature(key).variation",
  value: "variable(key)",
  rule: "rule(feature(key))",
  reason: "reason(feature(key))",
  override: "override(variable(key))",
};

/** What a map says of a name somebody typed, which may be one every object has */
const said = (map: Record<string, string>, name: string) =>
  Object.prototype.hasOwnProperty.call(map, name) ? map[name] : undefined;

/** Placeholder names that stand in for reads while WHERE compiles as a condition expression */
const placeholder = (index: number, length: number) => `q${index}`.padEnd(Math.max(length, 3), "_");

/** What an expression holds, when it can be told, for a name WHERE uses alone */
function typeOf(expr: Expr): PropertyType | "flag" | undefined {
  if (expr.kind === "property") return propertyOf(expr.name)?.type;
  if (expr.kind === "count") return "number";
  if (expr.kind === "detail") return expr.detail === "rollout" ? "number" : "text";
  if (expr.read.kind === "flag") return "flag";
  return expr.read.kind === "variation" ? "text" : undefined;
}

/** How to compare a name of each type, for an error about one used alone */
const COMPARE: Record<PropertyType, string> = {
  text: "exists",
  list: "notEmpty",
  number: "> 0",
  date: "exists",
  boolean: "",
};

/** Comparisons for being the same, and whether each asks for the opposite */
const SAME: Record<string, boolean> = { equals: false, in: false, notEquals: true, notIn: true };

const DAY = 24 * 60 * 60 * 1000;

/** A date that falls on a day, or that is the same moment as one written with a time */
function onDate(attribute: string, value: string, start: number) {
  const leaf = (operator: string, at?: string) => ({ attribute, operator, value: at });
  const end = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? leaf("before", new Date(start + DAY).toISOString())
    : { not: [leaf("after", value)] };
  return { and: [{ attribute, operator: "exists" }, { not: [leaf("before", value)] }, end] };
}

const TYPE_WORDS: Record<PropertyType, string> = {
  text: "text",
  list: "a list",
  number: "a number",
  date: "a date",
  boolean: "true or false",
};

/**
 * WHERE as conditions, each read swapped for a name of the same length that the row's context
 * then holds the read's answer under, so errors point where they did in the text. A heading
 * SELECT gives is a bare name too, and reads its column's value. `AND`,
 * `OR` and `NOT` may be capitals, as SQL writes them, and a name alone means true.
 */
function parseWhere(
  text: string,
  offset: number,
  headings: Map<string, Expr>,
): { where: ReportWhere; reads: Located[]; alone: string[]; offsetOf: (name: string) => number } {
  const literals = new Literals(text, offset);
  const located: Located[] = [];
  const reads: Record<string, Expr> = {};
  let substituted = "";
  let copied = 0;
  const tokens = lexFql(text);
  const offsetOf = (name: string) =>
    offset + (tokens.find((token) => token.text === name)?.start ?? 0);
  // A list's filter, as `tag:web`, is a condition here
  for (const [index, token] of tokens.entries()) {
    const colon = tokens[index + 1];
    if (token.type !== "word" || colon?.text !== ":") continue;
    if (colon.start !== token.start + token.text.length) continue;
    const value = /^[^\s()]+/.exec(text.slice(colon.start + 1))?.[0];
    if (!value) continue;
    const condition = filterToCondition(token.text, value.replace(/^"|"$/g, ""));
    throw new Failure(
      condition
        ? `${token.text}:${value} is a list's filter. Here it is a condition: ${condition}.`
        : `${token.text}:${value} is a list's filter, and FQL has no property for it.`,
      offset + token.start,
    );
  }
  /** A heading's column, which WHERE compares as it would a read */
  const heading = (name: string, at: number) => {
    const expr = headings.get(name);
    if (expr?.kind === "count")
      throw new Failure("count() counts groups, so WHERE cannot compare it.", at);
    return expr;
  };
  /** What to write for a heading in quotes, since WHERE names one bare */
  const bare = (name: string) =>
    /^[A-Za-z_][\w-]*$/.test(name)
      ? `WHERE names a heading bare, such as ${name}.`
      : "WHERE names a heading as one word, such as share. Give this column one, or compare what it reads.";
  let count = 0;
  for (const [index, token] of tokens.entries()) {
    if (token.start < copied) continue;
    let replacement: string;
    let end = token.start + token.text.length;
    if (token.type === "word" && CALLS.includes(token.text) && tokens[index + 1]?.text === "(") {
      literals.seek(token.start);
      const item = literals.expr();
      if (item.expr.kind === "count")
        throw new Failure("count() counts groups, so WHERE cannot compare it.", item.offset);
      end = literals.stop();
      replacement = placeholder(count++, end - token.start);
      reads[replacement] = item.expr;
      located.push(item);
    } else if (token.type === "other" && token.text.startsWith('"')) {
      // Double quotes are not FQL: text takes single quotes, and a heading is named bare
      literals.seek(token.start);
      literals.quoted((name) =>
        headings.has(name) ? bare(name) : `Text takes single quotes, such as '${name}'.`,
      );
    } else if (token.type === "word" && ["AND", "OR", "NOT"].includes(token.text)) {
      replacement = token.text.toLowerCase();
    } else {
      continue;
    }
    substituted += text.slice(copied, token.start) + replacement;
    copied = end;
  }
  substituted += text.slice(copied);

  const result = compile(substituted, { root: true, singleEquals: true });
  if (result.errors.length) {
    const error = result.errors[0];
    // A heading in single quotes where a condition starts, as AS writes it, is named bare. Text
    // that matches a heading where a value goes is still text.
    const quoted =
      error.code === "expression_value_first"
        ? tokens.find((token) => token.type === "string" && token.start === error.start.offset)
        : undefined;
    const name = quoted && /^'((?:[^'\\\n]|\\.)*)/.exec(quoted.text)![1].replace(/\\(.)/g, "$1");
    if (quoted && name !== undefined && headings.has(name)) {
      literals.seek(quoted.start);
      literals.quoted(bare);
    }
    throw new Failure(error.message, offset + error.start.offset, offset + error.end.offset);
  }
  const names = new Set<string>();
  const alone = new Set<string>();
  /** A bare name: a heading, which reads its column, or a property or attribute of the row */
  const nameOf = (name: string) => {
    if (reads[name]) return;
    const expr = heading(name, offsetOf(name));
    if (expr) reads[name] = expr;
    else names.add(name);
  };
  const resolve = (conditions: unknown): unknown => {
    // A name alone, as `deprecated` or `feature(key)`, compiles as a segment's: it means true
    if (typeof conditions === "string") {
      if (conditions === "*") return conditions;
      nameOf(conditions);
      if (!reads[conditions] || headings.has(conditions)) alone.add(conditions);
      return { attribute: conditions, operator: "equals", value: true };
    }
    if (Array.isArray(conditions)) return conditions.map(resolve);
    if (!conditions || typeof conditions !== "object") return conditions;
    const leaf = conditions as Record<string, unknown>;
    if (typeof leaf.attribute === "string") {
      nameOf(leaf.attribute);
      // A date is a day or a time with a timezone, as conditions compare it. Any other text would
      // match nothing, and the table would come back empty without a word.
      const toTimestamp = (value: string) => {
        const timestamp = getPortableTimestamp(value, true);
        if (timestamp !== null) return timestamp;
        const at = text.indexOf(`'${value}'`);
        throw new Failure(
          `A date is a day, such as '2027-01-01', or a time with a timezone, such as '2027-01-01T00:00:00Z'.`,
          offset + Math.max(0, at),
          at < 0 ? undefined : offset + at + value.length + 2,
        );
      };
      const operator = String(leaf.operator);
      if ((operator === "before" || operator === "after") && typeof leaf.value === "string")
        toTimestamp(leaf.value);
      const { attribute } = leaf;
      const expr = reads[attribute];
      const type = expr ? typeOf(expr) : propertyOf(attribute)?.type;
      const dates = [leaf.value].flat().filter((value) => typeof value === "string") as string[];
      if (type === "date" && operator in SAME && dates.length > 0) {
        const found = { or: dates.map((value) => onDate(attribute, value, toTimestamp(value))) };
        return SAME[operator] ? { not: [found] } : found;
      }
      // A bare name after the operator compares with another property of the row, and a read
      // such as variable('x') with what it answers, either way round.
      if (leaf.valueFrom !== undefined) {
        const other = (leaf.valueFrom as { attribute?: unknown }).attribute;
        if (typeof other !== "string")
          throw new Failure(
            "WHERE compares a property with a value or with another property, such as owner = maintainer.",
            offset,
          );
        nameOf(other);
      }
      return leaf;
    }
    return Object.fromEntries(
      Object.entries(leaf).map(([key, value]) =>
        ["and", "or", "not"].includes(key) ? [key, resolve(value)] : [key, value],
      ),
    );
  };
  const conditions = resolve(result.conditions) as Condition | Condition[];
  return {
    where: { conditions, reads, names: [...names] },
    reads: located,
    alone: [...alone],
    offsetOf,
  };
}

/** The names a project offers, for an error's "it has" hint */
function some(names: string[]) {
  return names.length > 6 ? `${names.slice(0, 6).join(", ")} and more` : names.join(", ");
}

const subjectWords = (subjects: Subject[]) =>
  subjects.map((subject) => `${subject}s`).join(" and ");

const significant = (token: FqlToken) => !["space", "newline", "comment"].includes(token.type);

/** Errors in the order they appear, since WHERE is read after the other clauses */
const inOrder = (errors: FqlError[]) => errors.sort((a, b) => a.start - b.start || a.end - b.end);

/** Natural guesses from SQL, each with what to write instead, among the tokens outside brackets */
function guesses(tokens: FqlToken[]): Array<{ message: string; start: number }> {
  const found: Array<{ message: string; start: number }> = [];
  let depth = 0;
  const top: FqlToken[] = [];
  for (const token of tokens) {
    if (token.type === "punctuation" && "([{".includes(token.text)) depth++;
    if (token.type === "punctuation" && ")]}".includes(token.text)) depth--;
    if (depth === 0 && significant(token)) top.push(token);
  }
  top.forEach((token, index) => {
    const [next] = top.slice(index + 1, index + 2).map((item) => item.text);
    const say = (message: string) => found.push({ message, start: token.start });
    if (token.text === "FOR" && next !== "EACH")
      say(
        "One context is written with CONTEXT, such as CONTEXT { country: 'nl' }, and a row for each value with FOR EACH, such as FOR EACH country.",
      );
    else if (token.text === "SORT" && next === "BY")
      say("Rows are ordered with ORDER BY, such as ORDER BY key.");
  });
  return found;
}

/**
 * A report from FQL, or the errors that keep it from being one, each at its line and column.
 * Environments are checked against the project's, and so are the features, variables and
 * attributes a query reads, when the project lists them.
 */
export function parseFql(
  source: string,
  project: FqlProject,
): { report?: Report; errors: FqlError[] } {
  const errors: FqlError[] = [];
  const tokens = lexFql(source);
  const fail = (message: string, offset: number, end?: number) =>
    errors.push({ message, ...located(source, tokens, offset, end) });

  /**
   * Refuses a value a timestamp attribute does not take, underlined where it is written after
   * `from`. Its `format: date-time` asks for a time and a timezone, as lint does of a context in a
   * spec, so an answer is never about a value no application sends.
   */
  const timestamps = new Set(project.timestamps || []);
  const timestamp = (attribute: string, value: unknown, from: number) => {
    if (!timestamps.has(attribute) || value === ANY_OTHER || getPortableTimestamp(value) !== null)
      return;
    const written = typeof value === "string" ? `'${value}'` : String(value);
    const at = source.indexOf(written, from);
    throw new Failure(
      `${attribute} is a timestamp, so it takes a time and a timezone, such as '${timestampFor(value)}'.`,
      at < 0 ? from : at,
      at < 0 ? undefined : at + written.length,
    );
  };

  // Natural guesses say what to write, before clauses split on them
  for (const guess of guesses(tokens)) fail(guess.message, guess.start);
  if (errors.length) return { errors };

  const clauses = clausesOf(source, tokens);
  const firstText = source.replace(/^(\s|#[^\n]*)*/, "");
  const firstOffset = source.length - firstText.length;
  if (!clauses.length || clauses[0].start !== firstOffset) {
    fail(
      "Start with a clause, such as FROM features, or SELECT feature('key') for a row per context.",
      firstOffset,
    );
    return { errors };
  }

  const report: Report = {
    subjects: [],
    vary: [],
    environments: project.environments.slice(-1),
    columns: [],
    group: [],
    sort: [],
  };
  const seen = new Set<string>();
  let selected: SelectItem[] | undefined;
  let grouped: Located[] = [];
  let sorted: Array<{ item: Located; descending: boolean }> = [];
  let whereClause: Clause | undefined;
  let person: Person | undefined;
  let place: number | undefined;
  let varied = false;
  let pivotOffset: number | undefined;

  for (const clause of clauses) {
    if (seen.has(clause.keyword) && clause.keyword !== "FOR") {
      fail(`${clause.keyword} appears twice.`, clause.start);
      continue;
    }
    seen.add(clause.keyword);
    const literals = new Literals(clause.text, clause.textStart);
    try {
      if (clause.keyword === "FROM") {
        if (clause !== clauses[0]) throw new Failure("FROM comes first.", clause.start);
        for (const name of literals.names()) {
          const subject = SUBJECTS[name];
          if (!subject)
            throw new Failure(
              "FROM reads features, variables, segments or attributes. Leave it out for a row per context.",
              clause.textStart + clause.text.indexOf(name),
            );
          if (!report.subjects.includes(subject)) report.subjects.push(subject);
        }
      } else if (clause.keyword === "WHERE") {
        // Read once SELECT's headings are known, since WHERE may compare them
        whereClause = clause;
      } else if (clause.keyword === "CONTEXT") {
        const value = literals.value();
        if (!value || typeof value !== "object" || Array.isArray(value))
          throw new Failure(
            "CONTEXT takes attributes, such as { country: 'nl' }.",
            clause.textStart,
          );
        if ("at" in value && !project.attributes?.includes("at")) {
          const at = (value as Person).at;
          throw new Failure(
            `A place in the rollout is a clause of its own, as test specs write it: AT ${typeof at === "number" ? at : 50}.`,
            clause.textStart + Math.max(0, clause.text.search(/\bat\b/)),
          );
        }
        for (const [attribute, given] of Object.entries(value))
          timestamp(attribute, given, clause.textStart);
        person = value as Person;
      } else if (clause.keyword === "AT") {
        const positions = literals.items(() => {
          const offset = literals.here();
          const value = literals.value();
          if (typeof value !== "number" || value < 0 || value > 100)
            throw new Failure(
              "AT takes a place in the rollout from 0 to 100, such as AT 50.",
              offset,
            );
          return value;
        });
        if (positions.length === 1) place = positions[0];
        else {
          varied = true;
          report.vary.push({ attribute: PLACE, values: [...new Set(positions)] });
        }
      } else if (clause.keyword === "FOR") {
        literals.keyword("EACH");
        if (literals.done())
          throw new Failure(
            "FOR EACH takes an attribute, * or a list of contexts, such as FOR EACH country.",
            literals.here(),
          );
        varied = true;
        while (!literals.done()) {
          if (literals.peek() === "*") {
            literals.expect("*");
            report.vary.push({ attribute: "*", values: [] });
          } else if (literals.peek() === "[") {
            // Contexts written out, each a combination, rather than every value crossed, and
            // each perhaps named with AS for its column
            const offset = literals.here();
            literals.expect("[");
            const people: NonNullable<ReportVary["people"]> = [];
            const labels: Array<string | undefined> = [];
            const labelOffsets: number[] = [];
            while (literals.peek() !== "]") {
              const at = literals.here();
              const entry = literals.value(true);
              if (entry !== ANY_OTHER) {
                if (!entry || typeof entry !== "object" || Array.isArray(entry))
                  throw new Failure(
                    "A list in FOR EACH holds contexts, such as [{ country: 'nl', city: 'amsterdam' }, OTHER].",
                    at,
                  );
                if ("at" in entry && !project.attributes?.includes("at"))
                  throw new Failure(
                    "Places in the rollout are a clause of their own, a row each: AT 10, 50, 90.",
                    at,
                  );
                for (const [attribute, given] of Object.entries(entry))
                  timestamp(attribute, given, at);
              }
              let label: string | undefined;
              if (literals.keyword("AS")) {
                labelOffsets[people.length] = literals.here();
                label = literals.name((text) => `{ city: 'amsterdam' } AS '${text}'`);
              }
              people.push(entry as NonNullable<ReportVary["people"]>[number]);
              labels.push(label);
              if (literals.peek() !== ",") break;
              literals.expect(",");
            }
            literals.expect("]");
            if (!people.length)
              throw new Failure(
                "FOR EACH's list of contexts is empty. Add one, such as [{ country: 'nl', city: 'amsterdam' }].",
                offset,
              );
            // Each context needs a name of its own, for its column and its rows
            if (labels.some((label) => label !== undefined)) {
              const names = people.map(
                (entry, index) =>
                  labels[index] ??
                  (entry === ANY_OTHER
                    ? ANY_OTHER
                    : Object.values(entry as Record<string, unknown>)
                        .map(formatValue)
                        .join(" · ")),
              );
              names.forEach((name, index) => {
                const first = names.indexOf(name);
                if (first === index) return;
                const named = labels[index] !== undefined ? index : first;
                if (labels[named] !== undefined)
                  throw new Failure(
                    `Two contexts are called "${name}". Give each a name of its own.`,
                    labelOffsets[named],
                  );
              });
            }
            report.vary.push({
              attribute: "",
              values: [],
              people,
              ...(labels.some((label) => label !== undefined) ? { labels } : {}),
            });
          } else {
            const offset = literals.here();
            const attribute = literals.word();
            if (attribute === "at" && !project.attributes?.includes("at"))
              throw new Failure(
                "Places in the rollout are a clause of their own, a row each: AT 10, 50, 90.",
                offset,
              );
            if (attribute === "environment" && !project.attributes?.includes("environment"))
              throw new Failure(
                "Environments are a clause of their own: ENVIRONMENT staging, production, or ENVIRONMENT *.",
                offset,
              );
            const values = literals.peek() === "[" ? literals.list(true) : [];
            for (const given of values) timestamp(attribute, given, offset);
            report.vary.push({ attribute, values } satisfies ReportVary);
          }
          if (literals.done()) break;
          literals.expect(",");
        }
      } else if (clause.keyword === "ENVIRONMENT") {
        if (literals.peek() === "*") {
          literals.expect("*");
          report.environments = project.environments;
        } else {
          const environments = literals.names();
          for (const environment of environments) {
            if (!project.environments.includes(environment))
              throw new Failure(
                `No environment called ${environment}. The project has ${project.environments.join(", ") || "none"}.`,
                clause.textStart + clause.text.indexOf(environment),
              );
          }
          report.environments = environments;
        }
      } else if (clause.keyword === "SELECT") {
        selected = literals.items(() => literals.column());
      } else if (clause.keyword === "GROUP") {
        literals.keyword("BY");
        grouped = literals.items(() => literals.expr());
      } else if (clause.keyword === "ORDER") {
        literals.keyword("BY");
        sorted = literals.items(() => {
          // A heading is named bare, as a property is, since quotes hold text
          if (literals.peek() === "'" || literals.peek() === '"')
            literals.quoted((text) =>
              /^[A-Za-z_][\w-]*$/.test(text)
                ? `ORDER BY names a heading bare, such as ORDER BY ${text}.`
                : "ORDER BY names a heading as one word, such as ORDER BY share, or sorts by what its column reads.",
            );
          const item = literals.expr();
          const descending = literals.keyword("DESC");
          if (!descending) literals.keyword("ASC");
          return { item, descending };
        });
      } else if (clause.keyword === "LIMIT") {
        const offset = literals.here();
        const value = literals.value();
        if (typeof value !== "number" || !Number.isInteger(value) || value < 1)
          throw new Failure("LIMIT takes how many rows to show, such as LIMIT 10.", offset);
        report.limit = value;
      } else if (clause.keyword === "PIVOT") {
        const across =
          "PIVOT BY says what goes across the top: ENVIRONMENT, CONTEXT, AT, or an attribute FOR EACH varies, such as PIVOT BY ENVIRONMENT.";
        if (!literals.keyword("BY") || literals.done()) throw new Failure(across, clause.start);
        pivotOffset = literals.here();
        report.pivot = literals.word();
      }
      // WHERE's text is a condition expression, compiled whole below
      // What is left of a clause is invalid, underlined to the clause's end
      if (clause.keyword !== "WHERE" && !literals.done()) {
        const at = literals.here();
        const word = /^(?:[A-Za-z_][\w-]*|\S)/.exec(source.slice(at))![0];
        const last = tokens
          .filter(
            (token) =>
              significant(token) &&
              token.start >= at &&
              token.start < clause.textStart + clause.text.length,
          )
          .pop();
        throw new Failure(
          `Unexpected \`${word}\` after ${clause.keyword}.`,
          at,
          last && last.start + last.text.length,
        );
      }
    } catch (error) {
      if (!(error instanceof Failure)) throw error;
      fail(error.message, error.offset, error.end);
    }
  }

  // WHERE reads SELECT's headings as names, as SQL dialects let a filter name a column
  const headings = new Map<string, Expr>();
  for (const item of selected || []) {
    if (item.alias === undefined) continue;
    if (headings.has(item.alias))
      fail(
        `Two columns are headed ${item.alias}. Give each a heading of its own.`,
        item.aliasOffset ?? item.offset,
      );
    else headings.set(item.alias, item.expr);
  }
  let whereReads: Located[] = [];
  let alone: string[] = [];
  let offsetOf: (name: string) => number = () => whereClause?.textStart ?? 0;
  if (whereClause) {
    try {
      const parsed = parseWhere(whereClause.text, whereClause.textStart, headings);
      report.where = parsed.where;
      whereReads = parsed.reads;
      alone = parsed.alone;
      offsetOf = parsed.offsetOf;
    } catch (error) {
      if (!(error instanceof Failure)) throw error;
      fail(error.message, error.offset, error.end);
    }
  }
  if (errors.length) return { errors: inOrder(errors) };
  // One AT position joins the person, and several make a row each, after FOR EACH's own
  if (place !== undefined) person = { ...(person || {}), [PLACE]: place };
  const positions = report.vary.findIndex((vary) => vary.attribute === PLACE);
  if (positions >= 0) report.vary.push(...report.vary.splice(positions, 1));

  const people = report.subjects.length === 0;
  // Reading what someone gets needs someone: CONTEXT's person, or everyone when it says none
  const reads = [
    ...(selected || []),
    ...grouped,
    ...sorted.map((sort) => sort.item),
    ...whereReads,
  ];
  if (person || varied || people || reads.some((item) => readOf(item.expr)))
    report.person = person ?? {};
  const evaluating = report.person !== undefined;

  const ownAttributes = [
    ...Object.keys(report.person || {}),
    ...report.vary.flatMap(varyAttributes),
  ];
  const attributes = project.attributes && [...project.attributes, ...ownAttributes];
  const isAttribute = (name: string) => (attributes ? attributes.includes(name) : evaluating);

  // A heading may not take a name WHERE and ORDER BY already read, so neither hides the other
  for (const item of selected || []) {
    const { alias } = item;
    if (alias === undefined || headings.get(alias) !== item.expr) continue;
    const property = propertyOf(alias);
    const taken =
      ownAttributes.includes(alias) ||
      (people
        ? Boolean(project.attributes?.includes(alias))
        : Boolean(property?.subjects.some((subject) => report.subjects.includes(subject))));
    if (taken)
      fail(
        `${alias} is already ${people || !property ? "an attribute" : "a property"}, so a heading of that name would hide it. Choose another, such as ${alias[0].toUpperCase()}${alias.slice(1)}.`,
        item.aliasOffset ?? item.offset,
      );
    // The column of environments is headed environment too
    else if (evaluating && alias === "environment")
      fail(
        "environment heads the column of environments, so a heading of that name would hide it. Choose another, such as Environment.",
        item.aliasOffset ?? item.offset,
      );
  }

  // Whether AT places everyone, for a column of the place
  const placed = place !== undefined || report.vary.some((vary) => vary.attribute === PLACE);

  /**
   * What to write instead of FQL's own words in lowercase, in a project without such an
   * attribute: in capitals in PIVOT BY, SELECT, GROUP BY and ORDER BY, or a clause of their own
   */
  const ownWord = (name: string, clause: string) =>
    clause === "PIVOT BY"
      ? name === "environment"
        ? "Environments go across the top with PIVOT BY ENVIRONMENT."
        : name === "context"
          ? "Contexts go across the top with PIVOT BY CONTEXT."
          : name === "at"
            ? "Places in the rollout go across the top with PIVOT BY AT."
            : undefined
      : name === "environment"
        ? clause === "WHERE"
          ? "environment is not an attribute of this project. Choose environments with ENVIRONMENT, such as ENVIRONMENT production."
          : `environment is not an attribute of this project. FQL's own words are capitals, such as ${clause} ENVIRONMENT.`
        : name === "context"
          ? "context is not an attribute of this project. Contexts go across the top with PIVOT BY CONTEXT."
          : name === "at"
            ? "at is not an attribute of this project. Places in the rollout are a clause of their own: AT 10, 50, 90."
            : undefined;

  /** Checks an expression's names against the rows and the project */
  const check = (item: Located, place: "SELECT" | "GROUP BY" | "ORDER BY" | "WHERE") => {
    const { expr } = item;
    if (expr.kind === "count") {
      if (place === "GROUP BY")
        fail("GROUP BY gathers rows by a column, and count() counts them.", item.offset);
      return;
    }
    if (expr.kind === "property") {
      const { name } = expr;
      if (name === ENVIRONMENT_COLUMN) {
        if (place === "WHERE")
          fail(
            "Choose environments with ENVIRONMENT, such as ENVIRONMENT production.",
            item.offset,
          );
        else if (!evaluating)
          fail(
            "ENVIRONMENT names where a row is read, so it needs a read, such as SELECT feature(key).",
            item.offset,
          );
        return;
      }
      if (name === PLACE) {
        if (place === "WHERE")
          fail("Places in the rollout are a clause of their own: AT 10, 50, 90.", item.offset);
        else if (!placed)
          fail(
            "AT is the place in the rollout, so it needs AT, such as AT 10, 50, 90.",
            item.offset,
          );
        return;
      }
      if (name === "CONTEXT") {
        fail(
          "CONTEXT goes across the top with PIVOT BY CONTEXT, and is not a column.",
          item.offset,
        );
        return;
      }
      if (people) {
        if (!isAttribute(name))
          fail(
            ownWord(name, place) ??
              `No attribute called ${name}. Read a feature with feature('key'), or a global variable with variable('key').`,
            item.offset,
          );
        return;
      }
      const property = propertyOf(name);
      if (property && report.subjects.some((subject) => property.subjects.includes(subject)))
        return;
      if (property) {
        fail(`${name} is a property of ${subjectWords(property.subjects)} only.`, item.offset);
        return;
      }
      const read = said(READ_INSTEAD, name);
      if (read || name.startsWith("variables.")) {
        const instead = read ?? `feature(key).${name.slice("variables.".length)}`;
        fail(`${name} is what someone gets, not a property. Read it with ${instead}.`, item.offset);
        return;
      }
      if (evaluating && isAttribute(name)) return;
      const known = Object.keys(PROPERTIES).filter((key) =>
        report.subjects.some((subject) => PROPERTIES[key].subjects.includes(subject)),
      );
      fail(
        ownWord(name, place) ??
          (said(CALLED, name)
            ? `No property called ${name}. Did you mean ${CALLED[name]}?`
            : `No property called ${name}. Try ${some(known)}, or metadata.<key>.`),
        item.offset,
      );
      return;
    }
    const read = expr.read;
    if (expr.kind === "detail") {
      const fits =
        expr.detail === "rollout"
          ? read.kind === "flag"
          : expr.detail === "override"
            ? read.kind === "variable" || read.kind === "global"
            : expr.detail === "rule"
              ? read.kind !== "global"
              : true;
      if (!fits)
        fail(
          expr.detail === "rollout"
            ? "rollout() reads how much of an audience a feature is on for, such as rollout(feature(key))."
            : expr.detail === "override"
              ? "override() reads which override a variable's value came from, such as override(variable(key))."
              : "Global variables have overrides, not rules. Read override(variable(key)) instead.",
          item.offset,
        );
    }
    if (read.environment !== undefined && !project.environments.includes(read.environment))
      fail(
        `No environment called ${read.environment}. The project has ${project.environments.join(", ") || "none"}.`,
        item.environmentOffset ?? item.offset,
      );
    const global = read.kind === "global";
    const key = global ? read.variable : read.feature;
    if (typeof key !== "string") {
      const subject: Subject = global ? "variable" : "feature";
      if (people)
        fail(
          `key names each row's own key, and a row per context has none. Name one, such as ${global ? "variable" : "feature"}('checkout').`,
          item.keyOffset ?? item.offset,
        );
      else if (!report.subjects.includes(subject))
        fail(
          `${global ? "variable" : "feature"}(key) reads each row's own ${global ? "global variable" : "feature"}, so it needs FROM ${subject}s.`,
          item.keyOffset ?? item.offset,
        );
      return;
    }
    if (global) {
      if (project.variables && !project.variables.includes(key))
        fail(
          `No global variable called ${key}.${project.features?.[key] ? ` ${key} is a feature, read with feature('${key}').` : ""}`,
          item.keyOffset ?? item.offset,
        );
      return;
    }
    if (!project.features) return;
    const variables = project.features[key];
    if (!variables) {
      fail(
        `No feature called ${key}.${project.variables?.includes(key) ? ` ${key} is a global variable, read with variable('${key}').` : ""}`,
        item.keyOffset ?? item.offset,
      );
    } else if (read.kind === "variable" && !variables.includes(read.variable)) {
      fail(
        variables.length
          ? `${key} has no variable called ${read.variable}. It has ${some(variables)}.`
          : `${key} has no variables.`,
        item.variableOffset ?? item.offset,
      );
    }
  };

  for (const item of selected || []) check(item, "SELECT");
  for (const item of grouped) check(item, "GROUP BY");
  for (const item of whereReads) check(item, "WHERE");
  for (const name of report.where?.names || [])
    check({ expr: { kind: "property", name }, offset: offsetOf(name) }, "WHERE");
  // A name alone means true, so it has to be true or false
  for (const name of alone) {
    const expr = headings.get(name) ?? { kind: "property", name };
    const type = people && !headings.has(name) ? undefined : typeOf(expr);
    if (type && type !== "boolean" && type !== "flag")
      fail(
        `${name} is ${TYPE_WORDS[type]}, not true or false. Compare it, such as ${name} ${COMPARE[type]}.`,
        offsetOf(name),
      );
  }

  report.group = grouped.map((item) => ({ expr: item.expr }));
  const groupTexts = new Set(report.group.map((column) => exprText(column.expr)));
  const counting = (selected || []).some((item) => item.expr.kind === "count");

  // Columns: as written, or what the rows are best known by
  if (selected) {
    report.columns = selected.map((item) => ({ expr: item.expr, alias: item.alias }));
  } else if (report.group.length) {
    report.columns = [...report.group, { expr: { kind: "count" } }];
  } else if (people) {
    fail(
      "SELECT what to read, such as SELECT feature('key'), feature('key').variation or variable('key').",
      source.length,
    );
  } else {
    const subjects = report.subjects;
    const read: ReportColumn[] =
      evaluating && subjects.length === 1 && subjects[0] === "feature"
        ? [{ expr: { kind: "read", read: { kind: "flag", feature: ROW_KEY } } }]
        : evaluating && subjects.length === 1 && subjects[0] === "variable"
          ? [{ expr: { kind: "read", read: { kind: "global", variable: ROW_KEY, path: [] } } }]
          : [];
    const names = read.length
      ? ["key"]
      : [...(subjects.length > 1 ? ["kind"] : []), "key", "description", "owner", "tags"];
    report.columns = [
      ...names.map((name) => ({ expr: { kind: "property" as const, name } })),
      ...read,
    ];
  }

  if (report.group.length || counting) {
    for (const item of selected || []) {
      if (item.expr.kind !== "count" && !groupTexts.has(exprText(item.expr)))
        fail(
          report.group.length
            ? `${item.expr.kind === "property" ? writtenName(item.expr.name) : exprText(item.expr)} is not in GROUP BY. SELECT what GROUP BY names, and count().`
            : "count() counts groups. Add GROUP BY, such as GROUP BY owner, or SELECT count() alone.",
          item.offset,
        );
    }
  }

  // ORDER BY names a column by its heading, or by an expression of its own
  for (const { item, descending } of sorted) {
    const byHeading = report.columns.find(
      (column) =>
        column.alias !== undefined &&
        item.expr.kind === "property" &&
        column.alias === item.expr.name,
    );
    if (byHeading) {
      report.sort.push({ column: byHeading, descending } satisfies ReportSort);
      continue;
    }
    if (report.group.length || counting) {
      if (item.expr.kind !== "count" && !groupTexts.has(exprText(item.expr)))
        fail(`ORDER a grouped query by what GROUP BY names, or by count().`, item.offset);
    } else if (item.expr.kind === "count") {
      fail("count() counts groups, so it orders a query with GROUP BY.", item.offset);
      continue;
    } else {
      check(item, "ORDER BY");
    }
    report.sort.push({ column: { expr: item.expr }, descending });
  }

  // PIVOT BY puts environments, contexts, places or one attribute's values across the top
  const pivot = report.pivot;
  if (pivot !== undefined) {
    const at = pivotOffset!;
    const own = report.vary.some(
      (vary) => !vary.people && vary.attribute === (pivot === "AT" ? PLACE : pivot),
    );
    if (!evaluating)
      fail("PIVOT BY shows what people get, so it needs a read, such as SELECT feature(key).", at);
    else if (report.group.length || counting)
      fail("PIVOT BY cannot show groups. Leave out one or the other.", at);
    else if (pivot === "CONTEXT" && people)
      fail(
        "PIVOT BY CONTEXT puts each context across the top, so it needs FROM for its rows, such as FROM features.",
        at,
      );
    else if (pivot === "AT" && !own)
      fail(
        "PIVOT BY AT puts places in the rollout across the top, so it needs several: AT 10, 50, 90.",
        at,
      );
    else if (!PIVOTS.includes(pivot) && !own)
      fail(
        report.vary.some((vary) => vary.people && varyAttributes(vary).includes(pivot))
          ? `${pivot} is set by a list of contexts. PIVOT BY CONTEXT puts each of them across the top.`
          : (!isAttribute(pivot) && ownWord(pivot, "PIVOT BY")) ||
              `PIVOT BY ${pivot} puts each value of ${pivot} across the top, so it needs FOR EACH ${pivot}.`,
        at,
      );
  }

  // With FROM, a bare name is the rows' property, so an attribute FOR EACH varies under the same
  // name has a column of its own, and a query must not leave a reader guessing which it means
  if (!people)
    for (const vary of report.vary) {
      if (vary.people || vary.attribute === PLACE) continue;
      const name = vary.attribute;
      if (!isRowProperty(name, report.subjects)) continue;
      for (const item of selected || [])
        if (item.alias === undefined && item.expr.kind === "property" && item.expr.name === name)
          fail(
            `${name} is a property of these rows and an attribute FOR EACH varies, so two columns would be headed ${name}. Give the property a heading of its own, such as ${name} AS ${name[0].toUpperCase()}${name.slice(1)}.`,
            item.offset,
          );
      if (report.where?.names.includes(name)) {
        const first = vary.values.find((value) => value !== ANY_OTHER);
        const example =
          typeof first === "string" ? `'${first.replace(/'/g, "\\'")}'` : (first ?? "'…'");
        fail(
          `${name} is a property of these rows and an attribute FOR EACH varies, so WHERE cannot tell which it compares. FOR EACH already picks the attribute's values. To compare the property, write the contexts out, such as FOR EACH [{ ${name}: ${example} }, OTHER].`,
          offsetOf(name),
        );
      }
    }

  return errors.length ? { errors: inOrder(errors) } : { report, errors };
}
