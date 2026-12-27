import type { InstructionIssue } from "@featurevisor/types";

import { EXPECTED, WHOLE } from "../components/assertionParts";
import { formatFieldPath } from "../components/valueFormat";
import { fromPointer } from "./patch";
import { isObject, type Value } from "./values";

/** What is expected, by the shorter name that the page of a test has for it */
const SHORT = Object.fromEntries(Object.entries(EXPECTED).map(([short, field]) => [field, short]));

/** One of a list, which a pointer has from 0 or by its name */
const nameItem = (part = "0") => (/^\d+$/.test(part) ? String(Number(part) + 1) : part.slice(1));

const UNNAMED = /^(?:#\d+|at [\d.]+%)$/;

/**
 * Which case of a test a failure is of, and what of it, in the words that the page of the test
 * has for them rather than those of a terminal.
 */
export function tellFailure({ message, path = "", details }: InstructionIssue) {
  const of = typeof details?.case === "string" ? details.case : "";
  const [, number, about = ""] = /^Assertion #(\d+)(?: \([^)]*\))?(?:: (.*))?$/s.exec(of) || [];
  const isNamed = number === undefined || !UNNAMED.test(about || "#1");
  const says = isNamed ? about || of : `Assertion ${number}`;
  const parts = fromPointer(path);
  // The root of a scenario is the one assertion it has
  let own = parts[0] === "assertions" ? parts.slice(2) : parts;
  const within: string[] = [];
  if (own[0] === "children") {
    within.push(`case ${nameItem(own[1])}`);
    own = own.slice(2);
  }
  const [field = "", ...rest] = own;
  if (field === "checks") within.push(`check ${nameItem(rest[0])}`);
  else if (field === EXPECTED.variables && rest.length > 0) within.push(...rest);
  else if (field) within.push(SHORT[field] ?? field, ...rest);
  return {
    title: isNamed || !about.startsWith("at") ? says : `${says}, ${about}`,
    field,
    name: within.join(" › "),
    message: of && message.startsWith(`${of}: `) ? message.slice(of.length + 2) : message,
  };
}

const pathOf = (item: unknown) =>
  JSON.stringify(isObject(item) && Array.isArray(item.path) ? item.path : []);

/**
 * What a test would have to expect for it to hold, which says no more of what there is than it did
 * before. Nothing where that cannot be told.
 */
export function toExpected(field: string, expected: unknown, actual: unknown): unknown {
  if (!Array.isArray(expected) || !Array.isArray(actual)) return actual;
  const keep = (item: Value, keys: string[]) =>
    Object.fromEntries(keys.flatMap((key) => (key in item ? [[key, item[key]]] : [])));
  if (field === EXPECTED.issues) {
    const left = expected.filter(isObject);
    return actual.map((item: Value) => {
      const same = left.findIndex(
        (each) => pathOf(each) === pathOf(item) && each.code === item.code,
      );
      const [own] = same === -1 ? [] : left.splice(same, 1);
      return keep(item, own ? Object.keys(own) : ["path", "code"]);
    });
  }
  if (field === EXPECTED.constraints) {
    const isWhole =
      expected.length === actual.length &&
      actual.every((item) => isObject(item) && Object.keys(item).length > 0);
    if (!isWhole) return undefined;
    return expected.map((item: Value, index) => ({
      ...item,
      ...keep(actual[index] as Value, Object.keys(item)),
      path: item.path,
    }));
  }
  return actual;
}

/** The same with what is of a field told by its name, so that what differs is a word or two */
export function toTold(field: string, value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  const tell = (path: unknown) =>
    Array.isArray(path) ? formatFieldPath(path) || WHOLE : String(path);
  if (field === EXPECTED.excluded) return value.map(tell);
  if (field === EXPECTED.issues) {
    return value.map((item) =>
      isObject(item) ? `${tell(item.path)} ${String(item.code ?? "")}`.trim() : item,
    );
  }
  if (field === EXPECTED.constraints) {
    return Object.fromEntries(
      value.map((item, index) => {
        if (!isObject(item)) return [String(index), item];
        const { path, ...rest } = item;
        return [tell(path), rest];
      }),
    );
  }
  return value;
}

/** What is wrong with a value that was expected to be valid, a line each */
export function listIssues({ details }: InstructionIssue): string[] {
  const issues = Array.isArray(details?.issues) ? details.issues.filter(isObject) : [];
  return issues.map(({ path, code, message }) => {
    const at = Array.isArray(path) ? formatFieldPath(path) : "";
    return [at, String(message ?? code)].filter(Boolean).join(": ");
  });
}
