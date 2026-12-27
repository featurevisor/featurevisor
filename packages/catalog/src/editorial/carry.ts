import { walkSchemaNodes } from "../components/schemaNodes";
import {
  changeSchema,
  inItems,
  inOthers,
  inProperty,
  reshapeChanges,
  reshapeWhole,
  withRequired,
  type Reshape,
} from "./reshape";
import type { Read, Schema } from "./schemas";
import { equal, getAt, isObject, omit, type Path, type Value } from "./values";

/**
 * What becomes of a value that goes by `schema`, as another schema that is named somewhere in it
 * changes. Nothing does, where it is not. Of several kinds a value may be, it is not said which one
 * it was, so those are left to the reader.
 */
function reshapeWithin(
  schema: unknown,
  key: string,
  reshape: Reshape,
  read: Read,
  passed: string[] = [],
): Reshape | undefined {
  if (!isObject(schema)) return undefined;
  if (typeof schema.schema === "string") {
    if (schema.schema === key) return reshape;
    // One that holds itself is gone through once
    if (passed.includes(schema.schema)) return undefined;
    const named = read("schema", schema.schema);
    return reshapeWithin(named, key, reshape, read, [...passed, schema.schema]);
  }
  const inner = (part: unknown, lift: (reshape: Reshape) => Reshape) => {
    const found = reshapeWithin(part, key, reshape, read, passed);
    return found ? [lift(found)] : [];
  };
  const properties = isObject(schema.properties) ? schema.properties : {};
  const names = Object.keys(properties);
  const all = [
    ...names.flatMap((name) => inner(properties[name], (each) => inProperty(name, each))),
    ...inner(schema.additionalProperties, (each) => inOthers(names, each)),
    ...inner(schema.items, inItems),
  ];
  if (all.length === 0) return undefined;
  return (part) => all.reduce<ReturnType<Reshape>>((now, each) => now && each(now), part);
}

/** What changes in a definition along with a schema: which of its variables, and how */
function listCarried(file: Value, key: string, reshape: Reshape, read: Read) {
  const variables = isObject(file.variablesSchema) ? Object.keys(file.variablesSchema) : undefined;
  const places: Path[] = variables ? variables.map((name) => ["variablesSchema", name]) : [[]];
  return places.flatMap((at) => {
    const schema = getAt(file, at) as Schema;
    const inside = reshapeWithin(schema, key, reshape, read);
    return inside ? [{ at, schema, reshape: inside }] : [];
  });
}

/** A definition with every value in it that goes by a schema as that comes to be */
export function carryInto(file: Value, key: string, reshape: Reshape, read: Read): Value {
  return listCarried(file, key, reshape, read).reduce(
    (now, { at, schema, reshape: inside }) => changeSchema(now, at, schema, inside, read),
    file,
  );
}

/** What becomes of what a test expects, or has kept, of whatever it is of */
export interface Expected {
  /** Of a feature: what is said of each variable, by its name */
  variables?: (sets: Value) => Value;
  variation?: (value: unknown) => unknown;
  /** Of a variable: what it is */
  value?: (value: unknown) => unknown;
}

const PLACES: Record<keyof Expected, string[]> = {
  variables: ["expectedVariables", "defaultVariableValues"],
  variation: ["expectedVariation", "defaultVariationValue"],
  value: ["expectedValue", "defaultVariableValue"],
};

/** A test of something that changed, with what it expects as that is now called and made up */
export function changeExpected(test: Value, expected: Expected): Value {
  const change = (said: Value, names: string[], how?: (value: never) => unknown): Value =>
    names.reduce((now, name) => {
      if (!how || now[name] === undefined) return now;
      const next = how(now[name] as never);
      // One that only expected something of what is gone expects nothing any more
      const isGone = next === undefined || (equal(next, {}) && !equal(now[name], {}));
      return isGone ? omit(now, name) : { ...now, [name]: next };
    }, said);
  const inAssertion = (assertion: Value): Value => {
    let next = assertion;
    for (const what of ["variables", "variation", "value"] as const) {
      next = change(next, PLACES[what], expected[what]);
    }
    next = change(next, ["expectedEvaluations"], (each: Value) =>
      change(each, ["variables"], expected.variables),
    );
    // What somebody has kept is by the feature it is of
    next = change(next, ["stickyFeatures"], (kept: Value) =>
      change(kept, [String(test.feature)], (each: Value) =>
        change(change(each, ["variables"], expected.variables), ["variation"], expected.variation),
      ),
    );
    return change(next, ["children"], inEach);
  };
  const inEach = (list: unknown) =>
    Array.isArray(list) ? list.map((each) => (isObject(each) ? inAssertion(each) : each)) : list;
  return change(test, ["assertions"], inEach);
}

/** What a test expects of a variable, as its value comes to be. One a matrix fills in stays. */
export const expectReshaped = (name: string | undefined, reshape: Reshape): Expected => {
  const inWhole = (value: unknown) =>
    typeof value === "string" && value.includes("${{") ? value : reshapeWhole(reshape, value);
  return name === undefined
    ? { value: inWhole }
    : { variables: (sets) => reshapeChanges(sets, reshape, [name]) as Value };
};

/**
 * A test of a schema with what it validates, and which fields it says something of, as those are
 * now called. What is wrong with a value there may be wrong on purpose, so nothing else is changed.
 */
function carryIntoInput(test: Value, reshape: Reshape): Value {
  /** Where a field is by now, or nothing where it is gone */
  const follow = (path: unknown): unknown[] | undefined => {
    if (!Array.isArray(path)) return undefined;
    const at = path.map((part) => (typeof part === "number" ? `[${part}]` : String(part)));
    return reshape({ at, value: undefined })?.at.map((part) => {
      const index = /^\[(\d+)\]$/.exec(part);
      return index ? Number(index[1]) : part;
    });
  };
  const inAssertion = (assertion: unknown): unknown => {
    if (!isObject(assertion)) return assertion;
    let next = assertion;
    if (isObject(assertion.value) || Array.isArray(assertion.value)) {
      next = { ...next, value: reshapeWhole(reshape, assertion.value) };
    }
    for (const name of ["expectedIssues", "expectedConstraints", "expectedExcluded"]) {
      const said = assertion[name];
      if (!Array.isArray(said)) continue;
      const left = said.flatMap((each): unknown[] => {
        const isPath = Array.isArray(each);
        if (!isPath && (!isObject(each) || each.path === undefined)) return [each];
        const path = follow(isPath ? each : each.path);
        return path ? [isPath ? path : { ...each, path }] : [];
      });
      // One that is about nothing else is left for whoever wrote it
      if (left.length > 0 || said.length === 0) next = { ...next, [name]: left };
    }
    return next;
  };
  return Array.isArray(test.assertions)
    ? { ...test, assertions: test.assertions.map(inAssertion) }
    : test;
}

/** What a name says elsewhere in a schema, from the place that what has it is at: see `carryField` */
export type Follow = (root: Schema, base?: Path) => Schema;

/** Everywhere in a schema that another one is named, also by way of others */
function listUses(schema: Schema, key: string, read: Read, passed: string[] = []): Path[] {
  const uses: Path[] = [];
  walkSchemaNodes(schema, (node, _field, _card, at) => {
    if (typeof node.schema !== "string") return;
    if (node.schema === key) uses.push(at);
    else if (!passed.includes(node.schema)) {
      const named = read("schema", node.schema) as Schema | undefined;
      const inner = named ? listUses(named, key, read, [...passed, node.schema]) : [];
      uses.push(...inner.map((path) => [...at, ...path]));
    }
  });
  return uses;
}

/** Another schema with its own messages, mutations and conditions about a field as that is now called */
export const carryIntoSchema = (file: Schema, key: string, follow: Follow, read: Read): Schema =>
  listUses(file, key, read).reduce((now, base) => follow(now, base), file);

/** The same of all in a definition that goes by a schema */
export function carryIntoTest(
  test: Value,
  subject: Value,
  key: string,
  reshape: Reshape,
  read: Read,
  /** Only something is called otherwise or gone, which is so for whatever is validated as well */
  isNaming = false,
): Value {
  if (test.schema !== undefined) {
    const inside = test.schema === key ? reshape : reshapeWithin(subject, key, reshape, read);
    return isNaming && inside ? carryIntoInput(test, inside) : test;
  }
  return listCarried(subject, key, reshape, read).reduce(
    (now, { at: [, name], schema, reshape: inside }) =>
      changeExpected(
        now,
        expectReshaped(name as string | undefined, withRequired(inside, schema, read)),
      ),
    test,
  );
}
