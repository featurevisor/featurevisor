import type { Completion, CompletionItem } from "../completion";
import { filterItems, matchLabel } from "../completion";
import type { CatalogIndex } from "../types";
import {
  getChoices,
  getOperators,
  getPropertySchema,
  getValueKind,
  listProperties,
  OPERATOR_HINTS,
  resolveSchema,
  takesList,
  takesNothing,
  takesPattern,
  type Read,
  type Schema,
} from "./schemas";

/** How an expression writes each operator that is a symbol there */
const SYMBOLS: Record<string, string> = {
  equals: "==",
  notEquals: "!=",
  greaterThan: ">",
  greaterThanOrEquals: ">=",
  lessThan: "<",
  lessThanOrEquals: "<=",
  semverEquals: "==",
  semverNotEquals: "!=",
  semverGreaterThan: ">",
  semverGreaterThanOrEquals: ">=",
  semverLessThan: "<",
  semverLessThanOrEquals: "<=",
};

const NAME = /[A-Za-z_][\w-]*(?:[./][A-Za-z_][\w-]*)*[./]?$/;
/** A subject and an operator before the caret, with a list that may be open already */
const COMPARED =
  /([A-Za-z_][\w./-]*|(?:variable|feature|input)\('[^']*'\)(?:\.[\w-]+)*)\s*(==|!=|>=|<=|>|<|(?<=\s)[a-z][A-Za-z]*)\s*(\[(?:[^\]]*,)?\s*)?$/;
const SUBJECT = /([A-Za-z_][\w./-]*|(?:variable|feature|input)\('[^']*'\)(?:\.[\w-]+)*)\s+$/;
const VARIATION = /^feature\('([^']*)'\)\.variation$/;
const LOGIC = ["and", "or", "not"];
/** Something said already, with nothing that waits for more of it */
const SAID = /[^\s(](?<!(?:^|[\s(])(?:and|or|not))\s*$/;

/** What an expression can name, and in a schema, the fields that it can read besides */
export interface Names {
  index: CatalogIndex | null;
  read: Read;
  disallowed?: string[];
  inputs?: Record<string, Schema>;
  /** What the project's conditions compare each attribute with already */
  values?: Record<string, unknown[]>;
}

/** What an expression reads at a place, by its attribute or variable, or one of a feature's */
function getSubject(text: string, { read, inputs }: Names): Schema | undefined {
  const call = /^(variable|feature|input)\('([^']*)'\)(?:\.(.+))?/.exec(text);
  if (call?.[1] === "input") return inputs?.[call[2]];
  const [key, ...path] = (call ? (call[3] ?? "") : text).split(".");
  if (call?.[1] === "variable") {
    const root = read("variable", call[2]) as Schema | undefined;
    return getPropertySchema(root, call[3] ? [key, ...path] : [], read);
  }
  const root = call
    ? (read("feature", call[2])?.variablesSchema as Record<string, Schema> | undefined)?.[key]
    : (read("attribute", key) as Schema | undefined);
  return getPropertySchema(root, path, read);
}

const quote = (text: string) => `'${text.replace(/[\\']/g, "\\$&")}'`;
const isPlain = (value: unknown) => ["string", "number", "boolean"].includes(typeof value);
const write = (value: unknown) => (typeof value === "string" ? quote(value) : String(value));

/** What a condition written as an expression could say next at the caret */
export function completeExpression(
  source: string,
  caret: number,
  project: Names,
): Completion | null {
  const before = source.slice(0, caret);
  const { index, inputs, read } = project;
  if (!index) return null;
  const { entities } = index;
  const finish = (items: CompletionItem[], typed: string, to = caret): Completion => ({
    from: caret - typed.length,
    to,
    ...filterItems(items, typed),
  });

  // Inside quotes: a key in a read, or a value that something is compared with
  const quotes = before.replace(/\\./g, "").split("'").length - 1;
  if (quotes % 2 === 1) {
    const start = before.lastIndexOf("'");
    const typed = before.slice(start + 1);
    const call = /(variable|feature|input)\($/.exec(before.slice(0, start));
    const isClosed = source[caret] === "'";
    if (call) {
      const kind = call[1] as "variable" | "feature" | "input";
      const items: Array<{ key: string; description?: string }> =
        kind === "input"
          ? Object.keys(inputs || {}).map((key) => ({ key, description: "field" }))
          : entities[kind].filter(({ archived }) => !archived);
      return finish(
        items.map(
          ({ key, description }): CompletionItem => ({
            label: key,
            insert: isClosed ? key : `${key}')`,
            detail: description,
            kind: kind === "input" ? "value" : kind,
          }),
        ),
        typed,
      );
    }
    const compared = COMPARED.exec(before.slice(0, start));
    if (!compared) return null;
    const texts = getValues(compared, project).filter((value) => typeof value === "string");
    return finish(
      texts.map(
        (text): CompletionItem => ({
          label: text,
          insert: isClosed ? text : `${text}'`,
          kind: "value",
        }),
      ),
      typed,
    );
  }

  // After a feature: its variation, or one of its variables
  const member = /feature\('([^']*)'\)\.([\w-]*)$/.exec(before);
  if (member) {
    const feature = entities.feature.find(({ key }) => key === member[1]);
    const items = [
      ...(feature?.hasVariations ? ["variation"] : []),
      ...(feature?.variableKeys || []),
    ].map(
      (key): CompletionItem => ({ label: key, insert: `${key} `, kind: "variable", chain: true }),
    );
    return finish(items, member[2]);
  }

  const typed = NAME.exec(before)?.[0] ?? "";
  // Within a name, all of it gives way to another
  const to = typed ? caret + /^[\w./-]*/.exec(source.slice(caret))![0].length : caret;
  const rest = before.slice(0, before.length - typed.length);
  const compared = COMPARED.exec(rest);
  if (compared && !LOGIC.includes(compared[1]) && !LOGIC.includes(compared[2])) {
    if (!takesNothing(compared[2])) return finish(getOperands(compared, typed, project), typed, to);
  }
  const subject = SUBJECT.exec(rest)?.[1];
  const isSegment = entities.segment.some(({ key }) => key === subject);
  const isAttribute = entities.attribute.some(({ key }) => key === subject);
  const joins = ["and", "or"].map(
    (word): CompletionItem => ({
      label: word,
      insert: `${word} `,
      detail: word === "and" ? "both must hold" : "either may hold",
      kind: "operator",
      chain: true,
    }),
  );
  const isCompared = subject && !LOGIC.includes(subject) && !takesNothing(subject);
  if (isCompared && (isAttribute || !isSegment)) {
    const isFeature = /^feature\('[^']*'\)$/.test(subject);
    // A feature by itself is whether it is on, and says it in full
    if (isFeature) return finish(joins, typed, to);
    const kind = getValueKind(getSubject(subject, project));
    return finish([...listOperators(kind, project), ...(isSegment ? joins : [])], typed, to);
  }
  // Something was said in full, so more of it is joined on, once there is room for it
  if (SAID.test(rest)) return /\s$/.test(rest) ? finish(joins, typed, to) : null;

  // The parts of an object, once it is named
  const [parent, ...path] = typed.split(".");
  const properties = path.length > 0 ? listProperties(read("attribute", parent), read) : [];
  // Each by its own name only when there is one to go by, or there is no end to them
  const calls = (["feature", "variable"] as const).flatMap((kind): CompletionItem[] => {
    const all = entities[kind].filter(({ archived }) => !archived);
    if (all.length === 0) return [];
    const detail = kind === "feature" ? "whether a feature is on" : "a global variable";
    const start = `${kind}('`;
    return [
      { label: start, insert: start, detail, kind, icon: kind, chain: true },
      ...(typed.length < 2 || start.startsWith(typed)
        ? []
        : all
            // By its key, as any letters could be found in how a read is written
            .filter(({ key }) => (matchLabel(typed, key)?.score ?? 3) < 3)
            .map(({ key, description }) => {
              const whole = `${kind}('${key}')`;
              return {
                label: whole,
                insert: kind === "variable" ? `${whole} ` : whole,
                detail: description,
                kind,
                icon: kind,
                chain: kind === "variable",
              };
            })),
    ];
  });

  return finish(
    [
      ...Object.keys(inputs || {}).map(
        (each): CompletionItem => ({
          label: `input('${each}')`,
          insert: `input('${each}') `,
          detail: "field",
          kind: "value",
          chain: true,
        }),
      ),
      ...properties.map(
        (each): CompletionItem => ({
          label: `${parent}.${each}`,
          insert: `${parent}.${each} `,
          kind: "attribute",
          icon: "attribute",
          chain: true,
        }),
      ),
      ...entities.attribute
        .filter(({ archived }) => !archived)
        .map(
          ({ key, description, attributeType }): CompletionItem => ({
            label: key,
            // The parts of an object are what is compared, for the most part
            insert: attributeType === "object" ? `${key}.` : `${key} `,
            detail: description || attributeType,
            kind: "attribute",
            icon: "attribute",
            chain: true,
          }),
        ),
      ...entities.segment
        .filter(({ archived }) => !archived)
        .map(
          ({ key, description }): CompletionItem => ({
            label: key,
            insert: key,
            detail: description,
            kind: "feature",
            icon: "segment",
          }),
        ),
      ...calls,
      { label: "not", insert: "not ", detail: "the opposite", kind: "operator", chain: true },
    ],
    typed,
    to,
  );
}

function listOperators(kind: ReturnType<typeof getValueKind>, project: Names): CompletionItem[] {
  const seen = new Set<string>();
  return getOperators(kind, project.disallowed).flatMap((operator): CompletionItem[] => {
    const word = SYMBOLS[operator] ?? operator;
    // Versions are compared with the symbols that numbers are
    if (seen.has(word)) return [];
    seen.add(word);
    const { insert, cursor } = takesNothing(operator)
      ? { insert: word }
      : takesList(operator)
        ? { insert: `${word} []`, cursor: word.length + 2 }
        : takesPattern(operator)
          ? { insert: `${word} //`, cursor: word.length + 2 }
          : { insert: `${word} ` };
    return [
      {
        label: word,
        insert,
        cursor,
        detail: OPERATOR_HINTS[operator],
        kind: "operator",
        chain: !takesNothing(operator),
      },
    ];
  });
}

/** What a comparison takes: the values it can have, the ones used before, or how to write one */
function getOperands(compared: RegExpExecArray, typed: string, project: Names): CompletionItem[] {
  const [, subject, operator, list] = compared;
  const schema = getSubject(subject, project);
  const kind = getValueKind(getItemSchema(schema, project.read));
  if (takesPattern(operator)) {
    return [{ label: "/…/", insert: "//", cursor: 1, detail: "a pattern", kind: "value" }];
  }
  if (takesList(operator) && list === undefined) {
    return [
      { label: "[…]", insert: "[]", cursor: 1, detail: "a list", kind: "value", chain: true },
    ];
  }
  const values = getValues(compared, project);
  const items = values.map(
    (value): CompletionItem =>
      kind === "semver"
        ? { label: `semver(${write(value)})`, insert: `semver(${write(value)})`, kind: "value" }
        : { label: write(value), insert: write(value), kind: "value" },
  );
  const isOpenEnded = !VARIATION.test(subject) && !getChoices(getItemSchema(schema, project.read));
  if (kind === "date" && list === undefined) items.push(...listDates(schema));
  else if (kind === "semver") {
    items.push({
      label: "semver('…')",
      insert: "semver('')",
      cursor: 8,
      detail: "a version",
      kind: "value",
    });
  } else if (isOpenEnded && (kind === "string" || kind === undefined)) {
    items.push({ label: "'…'", insert: "''", cursor: 1, detail: "a text", kind: "value" });
  }
  // Another attribute can stand for a value too, which is rare enough to wait until it is named
  if (typed && list === undefined) {
    items.push(
      ...(project.index?.entities.attribute || [])
        .filter(({ key, archived }) => !archived && key !== subject)
        .map(
          ({ key }): CompletionItem => ({
            label: key,
            insert: key,
            detail: "what this attribute is",
            kind: "attribute",
            icon: "attribute",
          }),
        ),
    );
  }
  return items;
}

/** Days that are likely meant, as the file writes them */
function listDates(schema: Schema | undefined): CompletionItem[] {
  const DAY = 24 * 60 * 60 * 1000;
  return [
    ["today", 0],
    ["tomorrow", 1],
    ["in a week", 7],
    ["in 30 days", 30],
  ].map(([detail, days]) => {
    const day = new Date(Date.now() + Number(days) * DAY).toISOString().slice(0, 10);
    const text = quote(schema?.format === "date" ? day : `${day}T00:00:00Z`);
    return { label: text, insert: text, detail: String(detail), kind: "value" };
  });
}

/** Of a list, it is its items that are compared */
const getItemSchema = (schema: Schema | undefined, read: Read) =>
  getValueKind(schema) === "array"
    ? resolveSchema(schema?.items as Schema | undefined, read)
    : schema;

/** The values a subject can have, or that conditions compare it with, but for those in the list */
function getValues([, subject, , list = ""]: RegExpExecArray, project: Names): unknown[] {
  const { read, values } = project;
  const variation = VARIATION.exec(subject);
  const known = variation
    ? (read("feature", variation[1])?.variations as Array<{ value: string }> | undefined)?.map(
        ({ value }) => value,
      )
    : (getChoices(getItemSchema(getSubject(subject, project), read)) ??
      (getValueKind(getSubject(subject, project)) === "boolean"
        ? [true, false]
        : values?.[subject]));
  const isListed = (value: unknown) =>
    list
      .slice(1)
      .split(",")
      .some((each) => each.trim() === write(value));
  return (known || []).filter((value) => isPlain(value) && !isListed(value));
}

/** Whether something particular follows where the caret is, so that it is offered unasked */
export function expectsMore(source: string, caret: number) {
  const before = source.slice(0, caret);
  if (!SAID.test(before) || SUBJECT.test(before) || COMPARED.test(before)) return true;
  // What was said can go on, though not in the middle of what already does
  return /\s$/.test(before) && /^\s*($|\n|\))/.test(source.slice(caret));
}
