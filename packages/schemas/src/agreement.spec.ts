/**
 * @jest-environment node
 *
 * What a form shows and what validating says must agree, whatever the schema.
 * Each case writes a random schema and a random value, and holds the two to the
 * rules below. The run in the suite is small and always the same, since Jest's
 * sandbox runs it ten times slower. Run a longer one after changing the engine:
 *
 *   SEED=7 SCHEMAS=1000 npx jest --config jest.config.js --coverage=false agreement
 */
import * as fs from "fs";
import * as path from "path";
import { createFeaturevisor } from "@featurevisor/sdk";

import { createSchemas, flattenIssues, orderIssues } from "./index";
import {
  answersTo,
  copy,
  createRandom,
  datafileOf,
  fieldsIn,
  plain,
  randomCase,
  randomObject,
  WORDS,
  type Node,
  type Random,
  type Schemas,
  type Value,
} from "./randomSchemas.test-helper";

const SEED = Number(process.env.SEED || 1);
const SCHEMAS = Number(process.env.SCHEMAS || 40);
const VALUES = 3;

const NUMBERS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

const handleOf = (schemas: Schemas) =>
  createSchemas(
    createFeaturevisor({
      datafile: datafileOf(schemas) as never,
      context: schemas.context as never,
      logLevel: "fatal",
    }),
  ).get("form") as any;

function put(value: Value, path: string, found: unknown): Value {
  const result = copy(value);
  const steps = path.split(".");
  const last = steps.pop()!;
  let holder = result;
  for (const step of steps) {
    if (holder[step] === undefined) return result;
    holder = holder[step];
  }
  if (found === undefined) delete holder[last];
  else holder[last] = found;
  return result;
}

const get = (value: Value, path: string) =>
  path.split(".").reduce<any>((current, step) => current?.[step], value);

/** A schema without a keyword, at every depth. A field can have a keyword's name, so only its rules are read. */
function without<T>(schema: T, keywords: string[], operationsOn?: string): T;
function without(schema: any, keywords: string[], operationsOn?: string): any {
  if (Array.isArray(schema))
    return schema
      .filter((each) => !operationsOn || !(each.op && each.path.includes(operationsOn)))
      .map((each) => without(each, keywords, operationsOn));
  if (!schema || typeof schema !== "object") return schema;
  return Object.fromEntries(
    Object.entries(schema)
      .filter(([key]) => !keywords.includes(key))
      .map(([key, each]) => [key, without(each, keywords, operationsOn)]),
  );
}

/** A schema with only what says how a value is read, and its types, which most values pass. */
function onlyReading(schema: any): any {
  const changes = (node: any): any => {
    if (Array.isArray(node)) return node.map(changes);
    if (!node || typeof node !== "object") return node;
    const copied = Object.fromEntries(Object.entries(node).map(([key, at]) => [key, changes(at)]));
    if (Array.isArray(copied.mutations))
      copied.mutations = copied.mutations.filter(({ key }: Node) => key.startsWith("applies"));
    return copied;
  };
  return without(changes(schema), [
    "required",
    "dependentRequired",
    "enum",
    "minimum",
    "maximum",
    "issues",
  ]);
}

/** A value as a form posts it, each field by its path. */
function dataOf(value: unknown, path = "", data = new URLSearchParams()): URLSearchParams {
  if (value && typeof value === "object")
    for (const [key, each] of Object.entries(value))
      dataOf(each, path ? `${path}.${key}` : key, data);
  else if (path) data.append(path, String(value ?? ""));
  return data;
}

/** The fields excluded in a view, by path, without the ones inside them. */
const excludedIn = (view: any): string[] =>
  view.fields.flatMap((field: any) => (field.excluded ? [field.path] : excludedIn(field)));

const issuesOf = (handle: any, value: unknown): any[] => [...(handle.validate(value).issues || [])];
const told = (issues: any[]) =>
  issues.map(({ code, path, params, mutation }) => ({
    code,
    path: path.join("."),
    params,
    mutation,
  }));
/** What an issue says but its title, and how many times it is told. */
const untitled = (issues: any[]) =>
  issues.map(({ code, path, params }) => ({
    code,
    path,
    params: { ...params, title: undefined, titles: undefined },
  }));

const show = (value: unknown) =>
  JSON.stringify(value, (_, each) => (Number.isNaN(each) ? "NaN" : each));

/** Fails with the rule broken, and the schema and the value that broke it, to run again. */
function agree(rule: string, schema: Schemas, value: Value, first: unknown, second: unknown) {
  // `expect` is slow where it passes, and it passes tens of thousands of times.
  if (Object.is(first, second) || show(first) === show(second)) return;
  try {
    expect(first).toEqual(second);
  } catch (error) {
    const text = JSON.stringify({ schema, value }, (_, each) =>
      Number.isNaN(each) ? "NaN" : each,
    );
    throw new Error(`${rule}\n${(error as Error).message}\n${text}`);
  }
}

/** Whether conditions match a value, worked out here rather than by the package. */
function matches(condition: any, value: Value, context: Node): boolean {
  const every = (conditions: any[]) => conditions.every((each) => matches(each, value, context));
  if (condition === "*") return true;
  if (condition === "paying") return context.plan === "paid";
  if (Array.isArray(condition)) return every(condition);
  if (condition.and) return every(condition.and);
  if (condition.or) return condition.or.some((each: any) => matches(each, value, context));
  if (condition.not) return !every(condition.not);

  const read = (from: Node) => {
    if (from.variable) return context.plan === "paid" ? 8 : 5;
    return from.input ? value[from.input] : context[from.attribute];
  };
  const { operator, valueFrom } = condition;
  const left = read(condition);
  if (operator === "exists") return left !== undefined;
  if (operator === "notExists") return left === undefined;
  const right = valueFrom ? read(valueFrom) : condition.value;
  // What is read from outside the value compares only where both are there, but for
  // `notEquals` without the second. Two fields without a value are equal.
  if (valueFrom && !valueFrom.input && left === undefined) return false;
  if (valueFrom && !valueFrom.input && right === undefined) return operator === "notEquals";
  const numbers = typeof left === "number" && typeof right === "number";
  const dates = [left, right].every((each) => {
    const day = new Date(each);
    return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === each;
  });
  switch (operator) {
    case "equals":
      return left === right;
    case "notEquals":
      return left !== right;
    case "in":
      return right.includes(left);
    case "greaterThan":
      return numbers && left > right;
    case "lessThanOrEquals":
      return numbers && left <= right;
    case "before":
      return dates && left < right;
    case "after":
      return dates && left > right;
    default:
      throw new Error(`No ${operator} here yet`);
  }
}

/** A form as one would write it by hand once some of its mutations apply, with none of its own. */
function writtenOut({ form, shared }: Schemas, applying: Node[]): Node {
  const node = copy(form);
  delete node.mutations;
  for (const { op, path, value } of applying.flatMap(({ operations }) => copy(operations))) {
    const steps: string[] = [...path];
    let holder: Node = {};
    let at: any = node;
    let last = "";
    while (steps.length > 0) {
      holder = at;
      last = steps.shift()!;
      at = holder[last];
      if (!at || (!at.schema && !at.inFull) || steps.length === 0) continue;
      // What stands beside a reference is the use's own.
      if (["annotations", "excluded", "messages"].includes(steps[0])) continue;
      // Past it, one use of a schema changes, after that schema's own mutations. So the use is
      // written in full, with the change as the last of them.
      if (at.schema) {
        const own = at;
        at = holder[last] = { ...copy(shared), ...own, inFull: true };
        delete at.schema;
        for (const name of ["annotations", "messages"])
          if (own[name]) at[name] = { ...shared[name], ...own[name] };
      }
      const operations = [{ op, path: steps, ...(value === undefined ? {} : { value }) }];
      at.mutations = [...(at.mutations || []), { key: "use", conditions: "*", operations }];
      break;
    }
    if (steps.length > 0) continue;
    if (op === "set") holder[last] = value;
    else if (op === "append") holder[last] = [...at, value];
    else if (op === "prepend") holder[last] = [value, ...at];
    else if (op === "removeValue") holder[last] = at.filter((each: unknown) => each !== value);
    else if (op === "appendUnique") holder[last] = at.includes(value) ? at : [...at, value];
    else throw new Error(`No ${op} here yet`);
  }
  return without(node, ["inFull"]);
}

describe("what a form shows agrees with what validating says", () => {
  const random = createRandom(SEED);
  const cases = Array.from({ length: SCHEMAS }, (_, index) => {
    const { schema, values } = randomCase(random, VALUES);
    // Drawn here, so leaving one test out changes no other.
    return { index, schema, values, random: createRandom(SEED * 7919 + index) };
  });

  const each = (
    rule: string,
    check: (of: {
      schema: Schemas;
      value: Value;
      handle: any;
      view: any;
      random: Random;
      same: (first: unknown, second: unknown, value?: Value) => void;
    }) => void,
  ) =>
    test(rule, () => {
      for (const { schema, values, random } of cases) {
        const handle = handleOf(schema);
        for (const value of values)
          check({
            schema,
            value,
            handle,
            view: handle.withInput(value),
            random,
            same: (first, second, at = value) => agree(rule, schema, at, first, second),
          });
      }
    });

  each("what is missing is what validating asks for", ({ handle, value, view, same }) => {
    const issues = issuesOf(handle, value);
    const missing = [...view.progress.missing];
    // An object is no field to fill, so its own fields count instead.
    const holdsObject = (path: string) => {
      const field = view.field(path);
      return field.renderAs === "object" || field.fields.length > 0;
    };
    // Every field that takes a value and is asked for is missing.
    const asked = issues
      .filter(({ code }) => code === "required")
      .map(({ path }) => path.join("."))
      .filter((path) => !holdsObject(path));
    same(
      asked.filter((path) => missing.indexOf(path) === -1),
      [],
    );
    // And every field missing is asked for, at itself or at an object around it, is a value or a
    // list of them no longer a choice, which validating refuses, or is a list with nothing in it.
    const refused = (path: string) =>
      issues.some(({ path: at }) => {
        const where = `${at.join(".")}.`;
        return at.length > 0 && (`${path}.`.startsWith(where) || where.startsWith(`${path}.`));
      });
    const empty = (path: string) => {
      const held = get(view.payload, path);
      return Array.isArray(held) && held.length === 0;
    };
    same(
      missing.filter((path) => !refused(path) && !empty(path)),
      [],
    );
  });

  each("a field marked required is refused without a value", ({ schema, handle, value, same }) => {
    for (const { path, type, nullable } of fieldsIn(schema, value)) {
      // A form leaves a box unchecked and a list empty, which answer unless the rules say otherwise.
      if (type === "boolean" || type === "choices") continue;
      const left = put(value, path, undefined);
      const field = handle.withInput(left).field(path);
      if (field.excluded) continue;
      // An optional object left with no values once read is not there, so it asks for nothing.
      const parent = path.split(".").slice(0, -1).join(".");
      if (parent && get(handle.withInput(left).payload, parent) === undefined) continue;
      const refused = issuesOf(handle, left).some(
        ({ code, path: at }) => code === "required" && at.join(".") === path,
      );
      // Null answers a nullable field, so no input asks for more, though leaving it out is refused.
      same(field.constraints.required === true, refused && !nullable, left);
    }
  });

  each("a number's limits are the ones it is judged by", ({ schema, handle, value, same }) => {
    for (const { path, type } of fieldsIn(schema, value)) {
      if (type !== "integer") continue;
      for (const number of NUMBERS) {
        const entered = put(value, path, number);
        const field = handle.withInput(entered).field(path);
        if (field.excluded) continue;
        const { min = -Infinity, max = Infinity, step = 1 } = field.constraints;
        const own = issuesOf(handle, entered).filter(({ path: at }) => at.join(".") === path);
        // A limit read from something without a value refuses every number, which no limit shows.
        if (own.some(({ code }) => code === "refineError")) continue;
        const refused = own.some(({ code }) => /imum$|multipleOf/i.test(code));
        same(number >= min && number <= max && number % step === 0, !refused, entered);
      }
    }
  });

  each("a field's options are the values it takes", ({ schema, handle, value, same }) => {
    for (const { path, type } of fieldsIn(schema, value)) {
      const several = type === "choices";
      for (const word of WORDS) {
        const entered = put(value, path, several ? [word] : word);
        const field = handle.withInput(entered).field(path);
        if (field.excluded || field.options.length === 0) continue;
        const refused = issuesOf(handle, entered).some(
          ({ code, path: at }) =>
            ["enum", "oneOf", "const", "type"].includes(code) &&
            at.join(".") === (several ? `${path}.0` : path),
        );
        same(
          field.options.some((option: any) => option.value === word),
          !refused,
          entered,
        );
      }
    }
  });

  each(
    "a field alone in a view is judged as in the whole",
    ({ schema, handle, value, view, same }) => {
      const issues = told(issuesOf(handle, value));
      for (const { path } of fieldsIn(schema, value)) {
        const own = (list: ReturnType<typeof told>, from = "") =>
          list
            .filter(({ code, path: at }) => code !== "refine" && `${at}.`.startsWith(from))
            .map(({ code, path: at, params }) =>
              JSON.stringify([code, at.slice(from.length), params]),
            )
            .sort();
        same(own(told(issuesOf(view.field(path), get(value, path)))), own(issues, `${path}.`));
      }
    },
  );

  each("titles change nothing that is accepted", ({ schema, handle, value, same }) => {
    const plain = handleOf(without(schema, ["annotations"], "annotations"));
    same(untitled(issuesOf(handle, value)), untitled(issuesOf(plain, value)));
  });

  each(
    "`dependents` names every field a change affects",
    ({ schema, handle, value, random, same }) => {
      const before = told(issuesOf(handle, value));
      const at = (issues: typeof before, path: string) =>
        issues
          .filter((issue) => issue.path === path)
          .map((issue) => JSON.stringify(issue))
          .sort();
      for (const { path, type } of fieldsIn(schema, value)) {
        const found =
          type === "integer" ? random.below(10) : random.pick(["", undefined, ...WORDS]);
        const changed = put(value, path, found);
        const after = told(issuesOf(handle, changed));
        const named: string[] = handle.dependents(path);
        const covers = (name: string, field: string) => {
          const own = name.split(/\.|(?=\[\])/);
          return field
            .split(".")
            .slice(0, own.length)
            .every((part, index) => own[index] === "[]" || own[index] === part);
        };
        const affected = new Set([...before, ...after].map((issue) => issue.path));
        for (const field of affected) {
          if (field === "" || `${field}.`.startsWith(`${path}.`)) continue;
          if (JSON.stringify(at(before, field)) === JSON.stringify(at(after, field))) continue;
          same(
            { changed: path, named: named.some((name) => covers(name, field)) && field },
            { changed: path, named: field },
          );
        }
      }
    },
  );

  each(
    "a field outside `reads` changes nothing a form shows",
    ({ schema, handle, value, random, same }) => {
      const shown = (view: any): unknown =>
        view.fields.map((field: any) => [
          field.path,
          field.constraints,
          field.options,
          field.excluded,
          shown(field),
        ]);
      const reads: string[] = handle.reads;
      for (const { path, type } of fieldsIn(schema, value)) {
        if (reads.includes(path.replace(/\.\d+/g, "[]"))) continue;
        const changed = put(
          value,
          path,
          type === "integer" ? random.below(10) : random.pick(WORDS),
        );
        same(shown(handle.withInput(changed)), shown(handle.withInput(value)));
      }
    },
  );

  each(
    "a mutation that always applies and changes nothing changes nothing",
    ({ schema, handle, value, same }) => {
      const { form } = schema;
      // It reaches what is there, as lint requires, so it writes the annotations whole.
      const idle = {
        key: "idle",
        conditions: "*",
        operations: [
          { op: "set", path: ["annotations"], value: { ...(form.annotations || {}), note: "x" } },
        ],
      };
      const other = handleOf({
        ...schema,
        form: { ...form, mutations: [...(form.mutations || []), idle] },
      });
      const shown = (field: any): unknown => [
        field.path,
        field.renderAs,
        field.constraints,
        field.options,
        field.excluded,
        field.fields.map(shown),
      ];
      same(shown(other), shown(handle));
      const data = dataOf(value);
      same(other.fromFormData(data), handle.fromFormData(data));
      for (const { path } of fieldsIn(schema, value))
        same(
          told(issuesOf(other.field(path), get(value, path))),
          told(issuesOf(handle.field(path), get(value, path))),
        );
    },
  );

  each("mutations change what writing them out would", ({ schema, value, view, same }) => {
    const { form, context } = schema;
    const { mutations = [] } = form;
    let applying: Node[] = [];
    let plain = handleOf({ ...schema, form: writtenOut(schema, applying) });
    // What applies changes which fields are there, and so what applies.
    for (let round = 0; round <= mutations.length; round++) {
      const { payload } = plain.withInput(value);
      const next = mutations.filter(({ conditions }: Node) =>
        matches(conditions, payload, context),
      );
      if (show(next) === show(applying)) break;
      applying = next;
      plain = handleOf({ ...schema, form: writtenOut(schema, applying) });
    }
    const shown = (field: any): unknown => [
      [field.path, field.renderAs, field.excluded, field.annotations],
      [field.constraints, field.options],
      field.fields.map(shown),
    ];
    const other = plain.withInput(value);
    same(untitled(told(issuesOf(view, value))), untitled(told(issuesOf(plain, value))));
    same(view.payload, other.payload);
    same(view.progress, other.progress);
    same(view.fields.map(shown), other.fields.map(shown));
  });

  describe("and with what is sent", () => {
    each("the payload is what was validated", ({ handle, value, view, same }) => {
      same(told(issuesOf(handle, view.payload)), told(issuesOf(handle, value)));
      same(handle.withInput(view.payload).payload, view.payload);
    });

    each("a form opened with what was sent sends the same", ({ schema, view, same }) => {
      const { payload } = view;
      // Null is saved as nothing, and a default fills what nothing was saved for.
      if (show(payload).includes("null")) return;
      const plain = handleOf(without(schema, ["default"]));
      same(plain.withInput(plain.startingValues(payload)).payload, payload, payload);
    });

    each(
      "`blank` and `trim` change how a value is read and no rule",
      ({ schema, handle, value, view, same }) => {
        const plain = handleOf(without(schema, ["blank", "trim"]));
        same(told(issuesOf(plain, view.payload)), told(issuesOf(handle, value)));
      },
    );

    each(
      "whatever an excluded field holds changes nothing",
      ({ handle, value, view, random, same }) => {
        const excluded = excludedIn(view);
        let stale = value;
        for (const path of excluded)
          stale = put(stale, path, random.pick([undefined, "zz", 99, {}, [1], null]));
        same(told(issuesOf(handle, stale)), told(issuesOf(handle, value)), stale);
        same(handle.withInput(stale).payload, view.payload, stale);
        const inside = told(issuesOf(handle, value)).filter((issue) =>
          excluded.some((path) => issue.path === path || issue.path.startsWith(`${path}.`)),
        );
        same(inside, []);
        for (const path of excluded) same(issuesOf(view.field(path), get(value, path)), []);
      },
    );

    each(
      "validating changes no value, and answers with the payload",
      ({ handle, value, view, same }) => {
        const given = copy(value);
        const result = handle.validate(value);
        same(value, given);
        if (result.issues) return;
        same(result.value, view.payload);
        // What the rules read as it is comes back itself.
        if (show(result.value) === show(value)) same(Object.is(result.value, value), true);
      },
    );

    test("objects nothing tells apart answer as the one that took the value does", () => {
      let met = 0;
      for (const { schema, values, random } of cases) {
        // Few random values meet random rules, and what is read is what this compares.
        const { form } = onlyReading(schema);
        // One that takes none of these values, or any that takes some of them.
        const other = random.chance(0.7)
          ? { type: "object", properties: {}, required: ["z"] }
          : {
              ...randomObject(random, 1, ["a", "b", "c", "d"], schema.shared),
              required: ["a", "b"],
            };
        const union = {
          type: "object",
          properties: { who: { oneOf: random.chance(0.5) ? [form, other] : [other, form] } },
        };
        const rows = {
          type: "array",
          items: { oneOf: [{ type: "object", required: ["z"] }, union] },
        };
        const branches = [form, other].map((branch) => handleOf({ ...schema, form: branch }));
        const one = handleOf({ ...schema, form: union });
        const list = handleOf({ ...schema, form: rows });

        for (const value of values) {
          const same = (first: unknown, second: unknown) =>
            agree("objects nothing tells apart", { ...schema, form: union }, value, first, second);
          const took = branches
            .map((branch) => branch.validate(value))
            .filter((answer) => !answer.issues);
          const result = one.validate({ who: value });
          same(!result.issues, took.length === 1);
          if (result.issues) continue;
          if (show(took[0].value) !== show(value)) met++;
          same(result.value, { who: took[0].value });
          same(list.validate([{ who: value }, { who: copy(value) }]).value, [
            { who: took[0].value },
            { who: took[0].value },
          ]);
        }
      }
      // Enough of them leave something out for the rule to mean anything.
      expect(met).toBeGreaterThan(20);
    });
  });
});

// scripts/generate-schemas-agreement-conformance.mjs writes it, for every other SDK to answer the same.
test("the recorded cases are what this package answers", () => {
  const { cases } = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, "../../../conformance/schemas-agreement.json"), "utf8"),
  );
  for (const { schemas, context, reads, values } of cases) {
    const schema = { ...schemas, context };
    const handle = handleOf(schema);
    expect(handle.reads).toEqual(reads);
    for (const recorded of values) {
      const answers = answersTo(handle, schema, recorded.value, { flattenIssues, orderIssues });
      expect(plain(answers)).toEqual(recorded);
    }
  }
});
