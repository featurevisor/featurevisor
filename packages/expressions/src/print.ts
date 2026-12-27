import type { Conditions, Operator } from "@featurevisor/types";

import { compile } from "./compile.js";
import { isExpression, isNameCharacter } from "./keys.js";
import {
  KEYWORDS,
  LIST_OPERATORS,
  OPERATOR_SPELLINGS,
  REGEX_OPERATORS,
  TEXT_OPERATORS,
  isOperator,
} from "./operators.js";
import type { ExpressionOptions, ExpressionPrintOptions } from "./types.js";

const DEFAULT_WIDTH = 80;

type Printed = { text: string; group?: "and" | "or" };

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function has(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

export function quoteString(value: string): string {
  let result = "'";
  for (const character of value) {
    if (character === "'") result += "\\'";
    else if (character === "\\") result += "\\\\";
    else if (character === "\n") result += "\\n";
    else if (character === "\t") result += "\\t";
    else if (character < " " || character === "\u007f") {
      result += `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`;
    } else result += character;
  }
  return `${result}'`;
}

/** Whether a key can be written bare, as a segment or attribute name. */
function isBareName(name: string, options: ExpressionOptions): boolean {
  if (!name) return false;
  if (KEYWORDS.includes(name.toLowerCase())) return false;
  for (const character of name) {
    if (!isNameCharacter(character, options)) return false;
  }
  return true;
}

/** A value as an expression writes it, or undefined when it has no expression form */
export function printValue(value: unknown): string | undefined {
  if (typeof value === "string") return quoteString(value);
  if (typeof value === "number") return Number.isFinite(value) ? JSON.stringify(value) : undefined;
  if (typeof value === "boolean") return String(value);
  if (value === null) return "null";
  if (Array.isArray(value)) {
    const items = value.map((item) => (Array.isArray(item) ? undefined : printValue(item)));
    return items.every((item) => item !== undefined) ? `[${items.join(", ")}]` : undefined;
  }
  return undefined;
}

function printRegex(pattern: unknown, flags: unknown): string | undefined {
  if (typeof pattern !== "string" || pattern === "" || /[\n\r]/.test(pattern)) return undefined;
  // `\/` already reads as a slash in a literal, so a pattern holding it cannot round trip.
  if (pattern.includes("\\/")) return undefined;
  if (flags !== undefined && (typeof flags !== "string" || !/^[gims]*$/.test(flags)))
    return undefined;
  return `/${pattern.replace(/\//g, "\\/")}/${flags ?? ""}`;
}

/** One key of a path: `.name` when it reads bare, and `['...']` otherwise. */
function printKey(key: string): string {
  return /^[a-zA-Z0-9_-]+$/.test(key) && !/^(0|[1-9]\d*)$/.test(key)
    ? `.${key}`
    : `[${quoteString(key)}]`;
}

function printPath(path: unknown): string | undefined {
  if (path === undefined) return "";
  const segments =
    typeof path === "string"
      ? path.split(".").map((part) => (/^(0|[1-9]\d*)$/.test(part) ? Number(part) : part))
      : path;
  if (!Array.isArray(segments)) return undefined;
  let result = "";
  for (const segment of segments) {
    if (typeof segment === "number") {
      if (!Number.isInteger(segment) || segment < 0) return undefined;
      result += `[${segment}]`;
    } else if (typeof segment === "string") result += printKey(segment);
    else return undefined;
  }
  return result;
}

/**
 * What a `valueFrom` reads, as an expression writes it on the value side: a bare name for an
 * attribute, and a call for everything else. Undefined when it has no expression form.
 */
function printRead(from: unknown, options: ExpressionOptions): string | undefined {
  if (!isObject(from)) return undefined;
  if (typeof from.attribute === "string") {
    // After an operator, a digit or `-` starts a number, so a name starts with a letter or `_`.
    if (
      !hasOnlyKeys(from, ["attribute"]) ||
      !isBareName(from.attribute, options) ||
      !/^[a-zA-Z_]/.test(from.attribute)
    )
      return undefined;
    return from.attribute;
  }
  if (typeof from.input === "string") {
    if (!options.input || !hasOnlyKeys(from, ["input"]) || from.input === "") return undefined;
    return `input(${quoteString(from.input)})`;
  }
  if (typeof from.variable === "string") {
    if (!hasOnlyKeys(from, ["feature", "variable", "path"]) || from.variable === "")
      return undefined;
    return printVariableRead(from.feature, from.variable, from.path);
  }
  return undefined;
}

/** `variable('...')` with its path, or `feature('...').name` with its path. */
function printVariableRead(feature: unknown, variable: string, path: unknown): string | undefined {
  const printedPath = printPath(path);
  if (printedPath === undefined) return undefined;
  if (feature === undefined) return `variable(${quoteString(variable)})${printedPath}`;
  if (typeof feature !== "string" || feature === "") return undefined;
  // `.variation` reads the variation, so a variable named so is written in brackets.
  const key = variable === "variation" ? `[${quoteString(variable)}]` : printKey(variable);
  return `feature(${quoteString(feature)})${key}${printedPath}`;
}

/**
 * A comparison as an expression writes it. `read` is what its `valueFrom` reads, written where
 * the value goes.
 */
function printComparison(
  subject: string,
  condition: Record<string, unknown>,
  read?: string,
): string | undefined {
  const operator = condition.operator;
  if (typeof operator !== "string" || !isOperator(operator)) return undefined;
  const spelling = OPERATOR_SPELLINGS[operator as Operator];
  if (read !== undefined) {
    // No pattern is read from elsewhere, and a version operator wraps the read in semver(...).
    if (spelling.form === "postfix" || REGEX_OPERATORS.includes(operator as Operator))
      return undefined;
    if (condition.regexFlags !== undefined) return undefined;
    if (spelling.form === "symbol" && spelling.semver)
      return `${subject} ${spelling.symbol} semver(${read})`;
    return `${subject} ${spelling.form === "symbol" ? spelling.symbol : operator} ${read}`;
  }
  const value = condition.value;
  const hasValue = has(condition, "value");
  const regexFlags = condition.regexFlags;
  if (regexFlags !== undefined && !REGEX_OPERATORS.includes(operator as Operator)) return undefined;

  if (spelling.form === "postfix") return hasValue ? undefined : `${subject} ${operator}`;
  if (!hasValue) return undefined;

  if (spelling.form === "symbol") {
    if (Array.isArray(value)) return undefined;
    if (spelling.semver) {
      return typeof value === "string"
        ? `${subject} ${spelling.symbol} semver(${quoteString(value)})`
        : undefined;
    }
    if (["<", "<=", ">", ">="].includes(spelling.symbol) && typeof value !== "number")
      return undefined;
    const printed = printValue(value);
    return printed === undefined ? undefined : `${subject} ${spelling.symbol} ${printed}`;
  }

  if (REGEX_OPERATORS.includes(operator as Operator)) {
    const regex = printRegex(value, regexFlags);
    return regex === undefined ? undefined : `${subject} ${operator} ${regex}`;
  }
  if (LIST_OPERATORS.includes(operator as Operator)) {
    if (!Array.isArray(value)) return undefined;
  } else if (Array.isArray(value)) return undefined;
  if (TEXT_OPERATORS.includes(operator as Operator) && typeof value !== "string") return undefined;
  const printed = printValue(value);
  return printed === undefined ? undefined : `${subject} ${operator} ${printed}`;
}

/** A comparison with a literal `value`, or with what its `valueFrom` reads. */
function printWithValueFrom(
  subject: string,
  condition: Record<string, unknown>,
  options: ExpressionOptions,
): string | undefined {
  if (!has(condition, "valueFrom")) return printComparison(subject, condition);
  if (has(condition, "value")) return undefined;
  const read = printRead(condition.valueFrom, options);
  return read === undefined ? undefined : printComparison(subject, condition, read);
}

function printLeaf(value: unknown, options: ExpressionOptions): string | undefined {
  if (typeof value === "string") {
    return value !== "*" && !isExpression(value, options) && isBareName(value, options)
      ? value
      : undefined;
  }
  if (!isObject(value)) return undefined;

  if (typeof value.attribute === "string") {
    if (!hasOnlyKeys(value, ["attribute", "operator", "value", "valueFrom", "regexFlags"]))
      return undefined;
    if (!isBareName(value.attribute, options)) return undefined;
    return printWithValueFrom(value.attribute, value, options);
  }

  if (typeof value.input === "string") {
    if (!options.input || value.input === "") return undefined;
    if (!hasOnlyKeys(value, ["input", "operator", "value", "valueFrom", "regexFlags"]))
      return undefined;
    const subject = `input(${quoteString(value.input)})`;
    return printWithValueFrom(subject, value, options);
  }

  if (typeof value.variable === "string") {
    if (
      !hasOnlyKeys(value, [
        "feature",
        "variable",
        "path",
        "operator",
        "value",
        "valueFrom",
        "regexFlags",
      ])
    ) {
      return undefined;
    }
    if (value.variable === "") return undefined;
    const subject = printVariableRead(value.feature, value.variable, value.path);
    if (subject === undefined) return undefined;
    return printWithValueFrom(subject, value, options);
  }

  if (typeof value.feature === "string") {
    if (!hasOnlyKeys(value, ["feature", "enabled", "variation"]) || value.feature === "") {
      return undefined;
    }
    const subject = `feature(${quoteString(value.feature)})`;
    const hasEnabled = has(value, "enabled");
    const hasVariation = has(value, "variation");
    if (hasVariation) {
      // A disabled feature's variation has no expression form. It stays a tree.
      // `enabled: true` beside a variation adds nothing, since a variation check already needs
      // the feature enabled. Only exact printing keeps such a leaf a tree.
      const redundantEnabled =
        (options as ExpressionPrintOptions).exact === false && value.enabled === true;
      if ((hasEnabled && !redundantEnabled) || typeof value.variation !== "string")
        return undefined;
      return `${subject}.variation == ${quoteString(value.variation)}`;
    }
    if (hasEnabled) {
      return typeof value.enabled === "boolean" ? `${subject} == ${value.enabled}` : undefined;
    }
    return subject;
  }

  return undefined;
}

function printGroup(
  children: unknown,
  join: "and" | "or",
  options: ExpressionOptions,
): string[] | undefined {
  if (!Array.isArray(children) || children.length === 0) return undefined;
  const parts: string[] = [];
  for (const child of children) {
    const printed = printNode(child, options);
    if (!printed) return undefined;
    parts.push(printed.group ? `(${printed.text})` : printed.text);
  }
  return parts;
}

function printNode(value: unknown, options: ExpressionOptions): Printed | undefined {
  if (isObject(value)) {
    const groupKeys = ["and", "or", "not"].filter((key) => has(value, key));
    if (groupKeys.length) {
      if (groupKeys.length > 1 || Object.keys(value).length !== 1) return undefined;
      const key = groupKeys[0] as "and" | "or" | "not";
      const children = value[key];
      if (key === "not") {
        if (!Array.isArray(children) || children.length === 0) return undefined;
        if (children.length === 1) {
          const child = printNode(children[0], options);
          if (!child) return undefined;
          return { text: child.group ? `not (${child.text})` : `not ${child.text}` };
        }
        const parts = printGroup(children, "and", options);
        return parts ? { text: `not (${parts.join(" and ")})` } : undefined;
      }
      const parts = printGroup(children, key, options);
      return parts ? { text: parts.join(` ${key} `), group: key } : undefined;
    }
  }
  const text = printLeaf(value, options);
  return text === undefined ? undefined : { text };
}

/**
 * A condition tree as expression text, with each note's lines above the operand at its path, or
 * undefined when part of it has no expression form or a note names no operand. Notes are keyed
 * by the JSON of a path inside `value`, and each path found is added to `used`.
 */
export function printWithNotes(
  value: unknown,
  notes: Map<string, string[]>,
  used: Set<string>,
  options: ExpressionOptions,
  path: (string | number)[] = [],
): string | undefined {
  const noted = (at: (string | number)[], text: string) => {
    const key = JSON.stringify(at);
    const lines = notes.get(key);
    if (!lines) return text;
    used.add(key);
    return `\n${lines.join("\n")}\n${text}`;
  };
  const operand = (child: unknown, at: (string | number)[]): string | undefined => {
    const text = printWithNotes(child, notes, used, options, at);
    if (text === undefined) return undefined;
    const group =
      isObject(child) && (Array.isArray(child.and) || Array.isArray(child.or)) ? `(${text})` : text;
    return noted(at, group);
  };
  const chain = (children: unknown[], join: string, at: (string | number)[]) => {
    const parts = children.map((child, index) => {
      const text = operand(child, [...at, index]);
      // a blank line before each commented operand but the first, as a list spaces its items
      return index > 0 && text?.startsWith("\n") ? `\n${text}` : text;
    });
    return parts.every((part) => part !== undefined) ? parts.join(` ${join} `) : undefined;
  };

  if (Array.isArray(value)) return value.length ? chain(value, "and", path) : undefined;
  if (isObject(value) && Object.keys(value).length === 1) {
    for (const key of ["and", "or"] as const) {
      if (Array.isArray(value[key]) && value[key].length) {
        return chain(value[key] as unknown[], key, [...path, key]);
      }
    }
    if (Array.isArray(value.not) && value.not.length) {
      const children = value.not as unknown[];
      if (children.length > 1) {
        const inner = chain(children, "and", [...path, "not"]);
        return inner === undefined ? undefined : `not (${inner})`;
      }
      // a note between `not` and its operand has no line of its own
      if (notes.has(JSON.stringify([...path, "not", 0]))) return undefined;
      const child = printWithNotes(children[0], notes, used, options, [...path, "not", 0]);
      if (child === undefined) return undefined;
      const group = isObject(children[0]) && !!printNode(children[0], options)?.group;
      return group ? `not (${child})` : `not ${child}`;
    }
  }
  return printNode(value, options)?.text;
}

/** Top level operands of a printed value, for breaking long expressions over lines. */
function printOperands(
  value: Conditions,
  options: ExpressionOptions,
): { parts: string[]; join: "and" | "or" } | undefined {
  if (Array.isArray(value)) {
    const parts = printGroup(value, "and", options);
    return parts ? { parts, join: "and" } : undefined;
  }
  if (isObject(value) && Object.keys(value).length === 1) {
    for (const key of ["and", "or"] as const) {
      if (Array.isArray(value[key])) {
        const parts = printGroup(value[key], key, options);
        return parts ? { parts, join: key } : undefined;
      }
    }
  }
  return undefined;
}

/**
 * Expression text for a whole `conditions` value, or undefined when part of it has no expression form.
 * A list prints as its items joined with `and`. Long expressions break before each top level
 * `and` or `or`, one operand per line.
 */
export function print(value: Conditions, options: ExpressionPrintOptions = {}): string | undefined {
  const width = options.width ?? DEFAULT_WIDTH;
  const operands = printOperands(value, options);
  if (operands) {
    const line = operands.parts.join(` ${operands.join} `);
    if (line.length <= width || operands.parts.length < 2) return line;
    return [
      operands.parts[0],
      ...operands.parts.slice(1).map((part) => `${operands.join} ${part}`),
    ].join("\n");
  }
  return printNode(value, options)?.text;
}

/** How a printed string reads back, following the same rules as reading a project. */
function readBack(text: string, root: boolean, options: ExpressionOptions): unknown {
  if (!isExpression(text, options)) return text;
  const result = compile(text, { ...options, root });
  return result.errors.length ? undefined : result.conditions;
}

/**
 * Variable paths written as dotted strings become arrays when a datafile is built, exactly as
 * an expression's path does, so both are compared in that built form.
 */
function asBuilt(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(asBuilt);
  if (!isObject(value)) return value;
  const result: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === "path" && typeof child === "string" && typeof value.variable === "string") {
      result[key] = child
        .split(".")
        .map((part) => (/^(0|[1-9]\d*)$/.test(part) ? Number(part) : part));
    } else result[key] = asBuilt(child);
  }
  return result;
}

/** Whether two `conditions` values are the same in a built datafile, key order included. */
export function sameBuilt(left: unknown, right: unknown): boolean {
  return JSON.stringify(asBuilt(left)) === JSON.stringify(asBuilt(right));
}

/**
 * A tree in a form where trees that mean the same compare equal: keys sorted, a whole value's
 * `{ and: [...] }` or single item list read as its items, a `not` around one `and` group read
 * as `not` over its items, and `enabled: true` beside a variation dropped.
 */
function meaning(value: unknown, root: boolean): unknown {
  if (root && isObject(value) && Object.keys(value).length === 1 && Array.isArray(value.and)) {
    return meaning(value.and, true);
  }
  if (root && Array.isArray(value) && value.length === 1) return meaning(value[0], false);
  if (Array.isArray(value)) return value.map((item) => meaning(item, false));
  if (!isObject(value)) return value;
  if (Array.isArray(value.not) && value.not.length === 1 && isObject(value.not[0])) {
    const inner = value.not[0];
    if (Object.keys(inner).length === 1 && Array.isArray(inner.and)) {
      return { not: inner.and.map((item) => meaning(item, false)) };
    }
  }
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) {
    if (
      key === "enabled" &&
      value.enabled === true &&
      typeof value.feature === "string" &&
      "variation" in value
    ) {
      continue;
    }
    result[key] = meaning(value[key], false);
  }
  return result;
}

function printExactly(
  value: unknown,
  root: boolean,
  options: ExpressionPrintOptions,
): string | undefined {
  const text = root ? print(value as Conditions, options) : printNode(value, options)?.text;
  if (text === undefined || !isExpression(text, options)) return undefined;
  const read = readBack(text, root, options);
  if (options.exact === false) {
    return JSON.stringify(meaning(asBuilt(read), root)) ===
      JSON.stringify(meaning(asBuilt(value), root))
      ? text
      : undefined;
  }
  return sameBuilt(read, value) ? text : undefined;
}

/**
 * Converts a `conditions` value to expressions wherever the result reads back to exactly the same
 * tree, key order included, so a converted project builds identical datafiles. A leaf
 * without an exact expression form stays an object, and only the smallest group around it stays a
 * tree: a list keeps its items, and a group's children can be expressions.
 */
export function toExpressions(value: Conditions, options: ExpressionPrintOptions = {}): Conditions {
  if (typeof value === "string") return value;
  const whole = printExactly(value, true, options);
  if (whole !== undefined) return whole;

  const convert = (node: unknown): unknown => {
    if (typeof node === "string") return node;
    const text = printExactly(node, false, options);
    if (text !== undefined) return text;
    if (isObject(node) && Object.keys(node).length === 1) {
      for (const key of ["and", "or", "not"]) {
        if (Array.isArray(node[key])) return { [key]: (node[key] as unknown[]).map(convert) };
      }
    }
    return node;
  };

  if (Array.isArray(value)) return value.map(convert) as Conditions;
  // A whole value that is a single group keeps its object, since `a and b` alone reads as a list.
  if (isObject(value) && Object.keys(value).length === 1) {
    for (const key of ["and", "or", "not"]) {
      if (Array.isArray(value[key]))
        return { [key]: (value[key] as unknown[]).map(convert) } as unknown as Conditions;
    }
  }
  return value;
}
