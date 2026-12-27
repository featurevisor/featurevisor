import type { Completion, CompletionItem } from "../completion";
import { filterItems } from "../completion";
import { formatComparisonOperator } from "../components/valueFormat";
import type { CatalogIndex } from "../types";
import {
  getChoices,
  getOperators,
  getValueKind,
  OPERATOR_HINTS,
  takesNothing,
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

const NAME = /[A-Za-z_][\w-]*(?:[./][A-Za-z_][\w-]*)*$/;
/** A subject and an operator before the caret, with a list or a quote that may be open already */
const COMPARED =
  /([A-Za-z_][\w./-]*|(?:variable|feature|input)\('[^']*'\)(?:\.[\w-]+)*)\s*(==|!=|>=|<=|>|<|(?<=\s)[a-z][A-Za-z]*)\s*(\[(?:[^\]]*,)?\s*)?$/;
const SUBJECT = /([A-Za-z_][\w./-]*|(?:variable|feature|input)\('[^']*'\)(?:\.[\w-]+)*)\s+$/;
const LOGIC = ["and", "or", "not"];

/** What an expression can name, and in a schema, the fields that it can read besides */
interface Names {
  index: CatalogIndex | null;
  read: Read;
  disallowed?: string[];
  inputs?: Record<string, Schema>;
}

/** What an expression reads at a place, by its attribute or variable, or one of a feature's */
function getSubject(text: string, { read, inputs }: Names): Schema | undefined {
  const call = /^(variable|feature|input)\('([^']*)'\)(?:\.([\w-]+))?/.exec(text);
  if (call?.[1] === "input") return inputs?.[call[2]];
  if (call?.[1] === "variable") return read("variable", call[2]) as Schema | undefined;
  if (call) {
    const schemas = read("feature", call[2])?.variablesSchema as Record<string, Schema> | undefined;
    return call[3] ? schemas?.[call[3]] : undefined;
  }
  const [key, ...path] = text.split(".");
  let schema = read("attribute", key) as Schema | undefined;
  for (const part of path) schema = (schema?.properties as Record<string, Schema>)?.[part];
  return schema;
}

/** What a condition written as an expression could say next at the caret */
export function completeExpression(
  source: string,
  caret: number,
  project: Names,
): Completion | null {
  const before = source.slice(0, caret);
  const { index, inputs } = project;
  if (!index) return null;
  const { entities } = index;
  const finish = (items: CompletionItem[], typed: string): Completion => ({
    from: caret - typed.length,
    to: caret,
    ...filterItems(items, typed),
  });

  // Inside quotes: a key in a read, or a value that something is compared with
  const quotes = before.replace(/\\./g, "").split("'").length - 1;
  if (quotes % 2 === 1) {
    const start = before.lastIndexOf("'");
    const typed = before.slice(start + 1);
    const call = /(variable|feature|input)\($/.exec(before.slice(0, start));
    const isClosed = source[caret] === "'";
    if (call?.[1] === "input") {
      return finish(
        Object.keys(inputs || {}).map(
          (path): CompletionItem => ({
            label: path,
            insert: isClosed ? path : `${path}')`,
            detail: "field",
            kind: "value",
          }),
        ),
        typed,
      );
    }
    if (call) {
      const items = entities[call[1] as "variable" | "feature"].map(
        ({ key, description }): CompletionItem => ({
          label: key,
          insert: isClosed ? key : `${key}')`,
          detail: description,
          kind: call[1] as "variable" | "feature",
        }),
      );
      return finish(items, typed);
    }
    const compared = COMPARED.exec(before.slice(0, start));
    return compared ? finish(getValues(compared[1], isClosed ? "" : "'", project), typed) : null;
  }

  // After a feature: its variation, or one of its variables
  const member = /feature\('([^']*)'\)\.([\w-]*)$/.exec(before);
  if (member) {
    const feature = entities.feature.find(({ key }) => key === member[1]);
    const items = [
      ...(feature?.hasVariations ? ["variation"] : []),
      ...(feature?.variableKeys || []),
    ].map((key): CompletionItem => ({ label: key, insert: key, kind: "variable" }));
    return finish(items, member[2]);
  }

  const typed = NAME.exec(before)?.[0] ?? "";
  const rest = before.slice(0, before.length - typed.length);
  const compared = COMPARED.exec(rest);
  if (compared && !LOGIC.includes(compared[1]) && !LOGIC.includes(compared[2])) {
    if (!takesNothing(compared[2])) {
      const values = getValues(compared[1], "", project).map((item) => ({
        ...item,
        label: item.kind === "value" ? `'${item.label}'` : item.label,
        insert: `'${item.insert}'`,
      }));
      return values.length > 0 ? finish(values, typed) : null;
    }
  }
  const subject = SUBJECT.exec(rest);
  const isSegment = entities.segment.some(({ key }) => key === subject?.[1]);
  if (subject && !LOGIC.includes(subject[1]) && !takesNothing(subject[1]) && !isSegment) {
    const kind = getValueKind(getSubject(subject[1], project));
    const items = getOperators(kind, project.disallowed).map((operator): CompletionItem => {
      const word = SYMBOLS[operator] ?? operator;
      return {
        label: SYMBOLS[operator] ?? formatComparisonOperator(operator),
        insert: takesNothing(operator) ? word : `${word} `,
        detail: OPERATOR_HINTS[operator],
        kind: "operator",
        chain: !takesNothing(operator),
      };
    });
    return finish(items, typed);
  }
  if (rest.trim() !== "" && !/(\(|\b(and|or|not))\s*$/.test(rest)) {
    // Something was said in full, so more of it is joined on
    const items = ["and", "or"].map(
      (word): CompletionItem => ({
        label: word,
        insert: `${word} `,
        detail: word === "and" ? "both must hold" : "either may hold",
        kind: "operator",
        chain: true,
      }),
    );
    return finish(items, typed);
  }

  return finish(
    [
      ...Object.keys(inputs || {}).map(
        (path): CompletionItem => ({
          label: `input('${path}')`,
          insert: `input('${path}') `,
          detail: "field",
          kind: "value",
          chain: true,
        }),
      ),
      ...entities.attribute.map(
        ({ key, attributeType }): CompletionItem => ({
          label: key,
          insert: `${key} `,
          detail: attributeType || "attribute",
          kind: "attribute",
          chain: true,
        }),
      ),
      ...entities.segment.map(
        ({ key }): CompletionItem => ({
          label: key,
          insert: key,
          detail: "segment",
          kind: "feature",
        }),
      ),
      ...(["feature", "variable"] as const)
        .filter((kind) => entities[kind].length > 0)
        .map(
          (kind): CompletionItem => ({
            label: `${kind}('`,
            insert: `${kind}('`,
            detail: kind === "feature" ? "whether a feature is on" : "a global variable",
            kind,
            chain: true,
          }),
        ),
      { label: "not", insert: "not ", detail: "the opposite", kind: "operator", chain: true },
    ],
    typed,
  );
}

function getValues(subject: string, closing: string, project: Names): CompletionItem[] {
  const { read } = project;
  const variation = /^feature\('([^']*)'\)\.variation$/.exec(subject);
  const schema = getSubject(subject, project);
  const values = variation
    ? (read("feature", variation[1])?.variations as Array<{ value: string }> | undefined)?.map(
        ({ value }) => value,
      )
    : getChoices(getValueKind(schema) === "array" ? (schema?.items as Schema | undefined) : schema);
  return (values || [])
    .filter((value) => typeof value === "string")
    .map((value) => ({ label: value, insert: value + closing, kind: "value" }));
}

/** Whether something particular follows where the caret is, so that it is offered unasked */
export function expectsMore(source: string, caret: number) {
  const before = source.slice(0, caret);
  return /(^|\(|\b(and|or|not))\s*$/.test(before) || SUBJECT.test(before) || COMPARED.test(before);
}
