import { clauseStarts, lexFql, parseFql, READ_CALLS, type FqlProject, type FqlToken } from "./fql";
import { DETAILS, isRowProperty, type Subject } from "./report";

/** A definition of the project a query names, and where its key is written in the query */
export interface FqlReference {
  type: Subject | "target";
  key: string;
  start: number;
  end: number;
  /** Whether it is the key of a row of several kinds, so one of each is named, whichever there is */
  either?: true;
}

/** Properties of a row that hold keys, with what those are keys of. `key` is the row's own. */
const KEY_PROPERTIES: Record<string, FqlReference["type"]> = {
  segments: "segment",
  attributes: "attribute",
  requires: "feature",
  bucketBy: "attribute",
  targets: "target",
};

/** Comparisons whose text is a whole key, where `startsWith` and the like take a part of one */
const WHOLE = [
  ...["=", "!=", "in", "notIn"],
  ...["includes", "notIncludes", "includesAny", "notIncludesAny"],
];

const NAMES = ["word", "keyword", "string"];

/**
 * The definitions a query names, in the order it names them: the features and global variables it
 * reads, the attributes its contexts give, FOR EACH varies and its columns and conditions name,
 * and the keys WHERE compares a row's own key, segments, attributes or Targets with. A query that
 * does not parse names none, since what its words mean is then a guess.
 */
export function fqlReferences(source: string, project: FqlProject): FqlReference[] {
  const { report } = parseFql(source, project);
  if (!report) return [];

  const all = lexFql(source);
  const starts = clauseStarts(all);
  const clauseTokens = new Set([...starts].map((index) => all[index]));
  const tokens = all.filter((token) => !["space", "newline", "comment"].includes(token.type));

  const { subjects } = report;
  const headings = new Set(report.columns.map((column) => column.alias));
  const compared = new Set(report.where?.names);
  const references: FqlReference[] = [];

  /** A key at a token, without the quotes text has */
  const add = (type: FqlReference["type"], token: FqlToken, key?: string) => {
    const start = token.start + (token.type === "string" ? 1 : 0);
    const text = token.type === "string" ? token.text.slice(1, -1) : token.text;
    references.push({ type, key: key ?? text, start, end: start + (key ?? text).length });
  };
  /** An attribute, which a path such as `account.plan` starts with */
  const addAttribute = (token: FqlToken) => {
    const text = token.type === "string" ? token.text.slice(1, -1) : token.text;
    add("attribute", token, text.split(".")[0]);
  };

  let clause = "";
  const open: string[] = [];
  tokens.forEach((token, index) => {
    const previous = tokens[index - 1];
    const next = tokens[index + 1];
    if (clauseTokens.has(token)) {
      clause = token.text;
      return;
    }
    if (token.type === "punctuation" && "([{".includes(token.text)) {
      const call =
        token.text === "(" && [...READ_CALLS, ...Object.keys(DETAILS)].includes(previous?.text);
      open.push(call ? "call" : token.text);
      return;
    }
    if (token.type === "punctuation" && ")]}".includes(token.text)) {
      open.pop();
      return;
    }

    // feature('checkout') and variable('banner'), wherever a clause reads one
    if (token.type === "string" && previous?.text === "(" && open[open.length - 1] === "call") {
      add(tokens[index - 2].text as "feature" | "variable", token);
      return;
    }

    // { country: 'nl' }, in CONTEXT and in FOR EACH's list of contexts
    const inContext =
      (clause === "CONTEXT" && open.join("") === "{") ||
      (clause === "FOR" && open.join("") === "[{");
    if (inContext) {
      if (NAMES.includes(token.type) && next?.text === ":" && previous?.text !== ":")
        addAttribute(token);
      return;
    }

    // The rest are bare names. After AS is a heading, and after a dot the path of a read.
    if (token.type !== "word" || previous?.text === "AS" || previous?.text === ".") return;
    if (clause === "FOR" || clause === "PIVOT") {
      if (open.length === 0) addAttribute(token);
      return;
    }
    if (clause === "WHERE") {
      if (open.includes("call") || !compared.has(token.text)) return;
      if (!isRowProperty(token.text, subjects)) {
        addAttribute(token);
        return;
      }
      // the key of a row may be of any kind there is a row for
      const types = token.text === "key" ? subjects : [KEY_PROPERTIES[token.text]].filter(Boolean);
      if (!types.length || !WHOLE.includes(next?.text)) return;
      const values = tokens.slice(index + 2);
      const end =
        values[0]?.text === "[" ? values.findIndex((value) => value.text === "]") : undefined;
      for (const value of values.slice(0, end ?? 1)) {
        if (value.type !== "string") continue;
        for (const type of types) {
          if (type === "attribute") addAttribute(value);
          else add(type, value);
          if (types.length > 1) references[references.length - 1].either = true;
        }
      }
      return;
    }
    if (["SELECT", "GROUP", "ORDER"].includes(clause) && open.length === 0) {
      if (next?.text === "(" || isRowProperty(token.text, subjects)) return;
      if (clause === "ORDER" && headings.has(token.text)) return;
      addAttribute(token);
    }
  });
  return references;
}
