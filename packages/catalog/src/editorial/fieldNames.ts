import type { Schema } from "./schemas";
import { changeAt, getAt, isObject, omit, type Path, type Value } from "./values";

/**
 * What a field of a form is called, wherever its schema says it: in the order they come in, in the
 * messages and mutations of whatever it is in, and in the conditions that read it. In a file that
 * is a search and replace, and here it is part of giving it another name or none.
 */

/** Something on the way from a schema to a field in it, as each place that names one has it */
interface Step {
  /** `properties`, a name, `items` and the like, as a mutation goes there */
  at: string[];
  /** In messages, where a list's items have a place of their own */
  message?: string;
  /** In what is filled in, where they do not, and nor does a form */
  field?: string;
}

function getSteps(path: Path): Step[] {
  const steps: Step[] = [];
  for (let index = 0; index < path.length; index++) {
    const part = String(path[index]);
    if (part === "properties") {
      const name = String(path[++index]);
      steps.push({ at: [part, name], message: name, field: name });
    } else if (part === "oneOf") steps.push({ at: [`oneOf[${path[++index]}]`] });
    else if (part === "items") steps.push({ at: [part], message: "[]" });
    else steps.push({ at: [part], message: "*", field: "*" });
  }
  return steps;
}

const pick = (steps: Step[], what: "message" | "field") =>
  steps.map((step) => step[what]).filter((name): name is string => name !== undefined);

type Rename = (name: string) => string | undefined;

const inList = (list: unknown, rename: Rename): unknown =>
  Array.isArray(list)
    ? list.map((each) => rename(String(each))).filter((each) => each !== undefined)
    : typeof list === "string"
      ? (rename(list) ?? [])
      : list;

const inKeys = (value: unknown, rename: Rename): unknown =>
  isObject(value)
    ? Object.fromEntries(
        Object.entries(value).flatMap(([key, each]) => {
          const next = rename(key);
          return next === undefined ? [] : [[next, each]];
        }),
      )
    : value;

/** Changes what there is at a path, and leaves nothing behind that the change emptied */
function changeOnly(value: Schema, path: Path, change: (current: unknown) => unknown): Schema {
  const current = getAt(value, path);
  if (current === undefined) return value;
  const next = change(current);
  const isEmptied =
    (Array.isArray(next) ? next.length === 0 : isObject(next) && Object.keys(next).length === 0) &&
    JSON.stringify(current) !== JSON.stringify(next);
  return changeAt(value, path, () => (isEmptied ? undefined : next), true) as Schema;
}

/** `address.country` or `invites[].role`, with one of the names on the way being another */
function renamePath(path: string, fields: string[], to: string): string {
  const parts = path.split(".");
  const isSame = fields.every((name, index) => parts[index]?.replace(/\[.*$/, "") === name);
  if (!isSame) return path;
  const at = fields.length - 1;
  parts[at] = to + parts[at].slice(fields[at].length);
  return parts.join(".");
}

/** Conditions that read what is filled in, as expressions or as the tree of them */
function renameRead(value: unknown, rename: (path: string) => string): unknown {
  if (typeof value === "string") {
    return value.replace(/\binput\(\s*'([^']*)'\s*\)/g, (all, path: string) =>
      all.replace(`'${path}'`, () => `'${rename(path)}'`),
    );
  }
  if (Array.isArray(value)) return value.map((each) => renameRead(each, rename));
  if (!isObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, each]) => [
      key,
      key === "input" && typeof each === "string" ? rename(each) : renameRead(each, rename),
    ]),
  );
}

/** Each entry of a list, or of a list for every environment, with those within it */
function inEntries(value: unknown, within: string, change: (entry: Value) => Value | undefined) {
  const inAll = (list: unknown): unknown =>
    Array.isArray(list)
      ? list.flatMap((entry) => {
          if (!isObject(entry)) return [entry];
          const inner = entry[within];
          const next = change(inner === undefined ? entry : { ...entry, [within]: inAll(inner) });
          return next ? [next] : [];
        })
      : list;
  return isObject(value)
    ? Object.fromEntries(Object.entries(value).map(([key, list]) => [key, inAll(list)]))
    : inAll(value);
}

/** What a mutation says, by the names that fields have now */
function renameMutate(mutate: unknown, steps: Step[], from: string, to: string | undefined) {
  const rename: Rename = (name) => (name === from ? to : name);
  const holder = steps.flatMap(({ at }) => at);
  const own = [...holder, "properties", from];
  // Whatever is around it can say what goes wrong with it
  const messages = [...steps.keys(), steps.length].map((count) => [
    ...steps.slice(0, count).flatMap(({ at }) => at),
    "messages",
    ...pick(steps.slice(count), "message"),
    from,
  ]);
  const leads = (parts: string[], path: string[]) => path.every((name, at) => parts[at] === name);
  const change = (key: string, value: unknown): Array<[string, unknown]> => {
    const [path, operation] = key.split(/(?=:[A-Za-z]+$)/);
    const parts = path.split(".");
    const found = [own, ...messages].find((each) => leads(parts, each));
    if (found) {
      if (to === undefined) return [];
      parts[found.length - 1] = to;
      return [[parts.join(".") + (operation ?? ""), value]];
    }
    const said = parts.slice(holder.length).join(".");
    if (!leads(parts, holder) || !["required", "annotations.order"].includes(said)) {
      return [[key, value]];
    }
    const next = inList(value, rename);
    // One that only asked for what is gone asks for nothing any more
    const isGone = to === undefined && Array.isArray(next) && next.length === 0;
    return isGone ? [] : [[key, next]];
  };
  const inOne = (each: unknown) =>
    isObject(each)
      ? Object.fromEntries(Object.entries(each).flatMap(([key, value]) => change(key, value)))
      : each;
  return Array.isArray(mutate)
    ? mutate.map(inOne).filter((each) => !isObject(each) || Object.keys(each).length > 0)
    : inOne(mutate);
}

const isNothing = (value: unknown) =>
  Array.isArray(value) ? value.length === 0 : isObject(value) && Object.keys(value).length === 0;

/**
 * A schema in which a field is called something else, or is no more. The field itself is changed
 * already, so this is all that is said of it elsewhere. Conditions that read one that is gone are
 * left to whoever wrote them, as there is no telling what they should read instead.
 */
export function carryField(
  root: Schema,
  /** What the field is a property of */
  holder: Path,
  from: string,
  to: string | undefined,
): Schema {
  const rename: Rename = (name) => (name === from ? to : name);
  const steps = getSteps(holder);
  let next = root;
  const inHolder = (...at: string[]) => [...holder, ...at];
  next = changeOnly(next, inHolder("annotations", "order"), (order) => inList(order, rename));
  next = changeOnly(next, inHolder("dependentRequired"), (dependent) =>
    isObject(dependent)
      ? Object.fromEntries(
          Object.entries(inKeys(dependent, rename) as Value)
            .map(([key, others]) => [key, inList(others, rename)] as const)
            .filter(([, others]) => !isNothing(others)),
        )
      : dependent,
  );

  // From all of it to the object that has the field, each can say something of it by the way there
  for (let count = 0; count <= steps.length; count++) {
    const inner = steps.slice(count);
    const at = getPath(holder, steps.slice(0, count));
    const node = getAt(next, at);
    if (!isObject(node)) continue;
    const fields = [...pick(inner, "field"), from];
    const renameIn = (path: string) => (to === undefined ? path : renamePath(path, fields, to));

    next = changeOnly(next, [...at, "messages", ...pick(inner, "message")], (messages) =>
      inKeys(messages, rename),
    );
    next = changeOnly(next, [...at, "mutations"], (mutations) =>
      inEntries(mutations, "mutations", (mutation) => {
        const read = { ...mutation, conditions: renameRead(mutation.conditions, renameIn) };
        const changed = mutation.conditions === undefined ? omit(read, "conditions") : read;
        if (mutation.mutate === undefined) return changed;
        const mutate = renameMutate(mutation.mutate, inner, from, to);
        const isLeft = !isNothing(mutate) || isNothing(mutation.mutate);
        if (isLeft) return { ...changed, mutate };
        return isNothing((changed as Value).mutations ?? []) ? undefined : omit(changed, "mutate");
      }),
    );
    next = changeOnly(next, [...at, "issues"], (issues) =>
      inEntries(issues, "issues", (issue) =>
        Object.fromEntries(
          Object.entries(issue).map(([key, value]) => [
            key,
            key === "path" && (typeof value === "string" || Array.isArray(value))
              ? Array.isArray(value)
                ? value.map((path) => renameIn(String(path)))
                : renameIn(value)
              : key === "conditions" || key === "params"
                ? renameRead(value, renameIn)
                : value,
          ]),
        ),
      ),
    );
    // What a field looks up by another is read beside it
    if (to !== undefined && isObject(node.properties)) {
      next = changeOnly(next, [...at, "properties"], (properties) =>
        Object.fromEntries(
          Object.entries(properties as Value).map(([key, property]) => [
            key,
            isObject(property) ? renameLookups(property, renameIn) : property,
          ]),
        ),
      );
    }
  }
  return next;
}

/** What is within a field has fields of its own, by which it goes */
const PARTS = ["properties", "items", "oneOf", "additionalProperties", "mutations", "issues"];

const renameLookups = (field: Value, rename: (path: string) => string): Value =>
  Object.fromEntries(
    Object.entries(field).map(([key, value]) => [
      key,
      PARTS.includes(key) || !isObject(value) ? value : renameRead(value, rename),
    ]),
  );

/** How far some steps go in the path that they were made of */
function getPath(path: Path, steps: Step[]): Path {
  const length = steps.reduce(
    (sum, { at: [first] }) => sum + (first === "properties" || first.startsWith("oneOf") ? 2 : 1),
    0,
  );
  return path.slice(0, length);
}
