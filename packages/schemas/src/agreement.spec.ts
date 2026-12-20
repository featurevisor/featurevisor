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
import { createFeaturevisor } from "@featurevisor/sdk";

import { createSchemas } from "./index";

type Node = Record<string, any>;
type Value = Record<string, any>;
/** The form, and the schema its fields can reference. */
type Schemas = { form: Node; shared: Node };

const SEED = Number(process.env.SEED || 1);
const SCHEMAS = Number(process.env.SCHEMAS || 40);
const VALUES = 3;

const WORDS = ["a", "b", "c", "dd", "eee"];
const NUMBERS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const TABLE = { a: ["a", "b"], b: ["b"], c: ["c", "dd"] };

/** A random source that repeats for a seed, mulberry32. A weaker one soon writes the same schemas again. */
function createRandom(seed: number) {
  const next = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const below = (count: number) => Math.floor(next() * count);
  return {
    below,
    chance: (probability: number) => next() < probability,
    pick: <T>(list: ReadonlyArray<T>): T => list[below(list.length)],
  };
}

type Random = ReturnType<typeof createRandom>;

/** The node a field is, through a reference to the schema every form here shares. */
const settled = (node: Node, shared: Node): Node => (node.schema ? shared : node);
const holdsOne = (node: Node) => node.type !== "object" && node.type !== "array" && !node.schema;

/** A field's lookup by another one, never by itself, which would have no answer. */
const lookupBy = (key: string, table: object, ifMissing: unknown) => ({
  lookup: { table },
  key: { input: key },
  ifMissing,
});

function randomField(random: Random, depth: number, others: string[], shared?: Node): Node {
  const { below, chance, pick } = random;
  const kinds = [
    ...["text", "choice", "integer", "lookup"],
    ...(depth > 0 ? ["object", "rows"] : []),
    ...(shared ? ["reference"] : []),
  ];
  switch (pick(kinds)) {
    case "reference":
      return { schema: "shared" };
    case "choice":
      return { type: "string", enum: WORDS.slice(0, 2 + below(3)) };
    case "integer":
      return {
        type: "integer",
        ...(chance(0.6) ? { minimum: below(5) } : {}),
        ...(chance(0.6) ? { maximum: 4 + below(6) } : {}),
        ...(chance(0.2) ? { multipleOf: 2 } : {}),
        ...(chance(0.2) ? { exclusiveMinimum: below(4) } : {}),
      };
    case "lookup":
      return {
        type: "string",
        enum: lookupBy(pick(others), TABLE, pick(["skip", "fail", { value: ["eee"] }])),
      };
    case "object":
      return randomObject(random, depth - 1, ["x", "y", "z"], shared);
    case "rows":
      return {
        type: "array",
        ...(chance(0.4) ? { maxItems: 1 + below(2) } : {}),
        items:
          shared && chance(0.3)
            ? { schema: "shared" }
            : randomObject(random, depth - 1, ["p", "q", "r"], shared),
      };
    default:
      return { type: "string", ...(chance(0.5) ? { minLength: 1 + below(3) } : {}) };
  }
}

/** An operation that changes one field, or what the object requires. */
function randomOperation(random: Random, key: string, node: Node, fields: string[]): Node[] {
  const { below, pick } = random;
  const field = node.properties[key];
  const others = fields.filter((other) => other !== key);
  const at = (...path: string[]) => ["properties", key, ...path];
  const lookup =
    others.length > 0 ? lookupBy(pick(others), { a: ["a"], b: ["b", "c"] }, "skip") : undefined;
  const text = field.type === "string";
  switch (
    pick([
      "require",
      "drop",
      "unlist",
      "bring",
      "replace",
      "limit",
      "tighten",
      "choices",
      "lookup",
      "whole",
    ])
  ) {
    case "require":
      return [{ op: "appendUnique", path: ["required"], value: key }];
    case "drop":
      return [{ op: "set", path: ["required"], value: [] }];
    case "unlist":
      return node.required.length > 0 ? [{ op: "remove", path: ["required"] }] : [];
    case "bring":
      return node.dependentRequired
        ? [{ op: "set", path: ["dependentRequired", pick(fields)], value: [key] }]
        : [];
    case "replace":
      return [{ op: "set", path: ["dependentRequired"], value: { [pick(fields)]: [key] } }];
    case "limit":
      return text ? [] : [{ op: "set", path: at("maximum"), value: below(8) }];
    case "tighten":
      return text
        ? []
        : [{ op: "tighten", path: at(pick(["maximum", "minimum"])), value: below(8) }];
    case "choices":
      return text ? [{ op: "set", path: at("enum"), value: WORDS.slice(below(3)) }] : [];
    case "lookup":
      return text && lookup ? [{ op: "set", path: at("enum"), value: lookup }] : [];
    default: {
      // Written whole, it is read as before, which lint asks for.
      if (!text || !lookup) return [];
      const { excluded, blank, trim } = field;
      const reading = JSON.parse(JSON.stringify({ excluded, blank, trim }));
      return [{ op: "set", path: at(), value: { type: "string", enum: lookup, ...reading } }];
    }
  }
}

const oneOfs = (node: Node) =>
  Object.keys(node.properties).filter((key) => holdsOne(node.properties[key]));

/** An operation that changes one use of the shared schema, past the reference to it. */
function randomOverride(random: Random, key: string, node: Node, shared: Node): Node[] {
  const fields = oneOfs(shared);
  const to = ["properties", key, ...(node.properties[key].items ? ["items"] : [])];
  return randomOperation(random, random.pick(fields), shared, fields).map((operation) => ({
    ...operation,
    path: [...to, ...operation.path],
  }));
}

function randomObject(random: Random, depth: number, names: string[], shared?: Node): Node {
  const { below, chance, pick } = random;
  const keys = names.slice(0, 3 + below(names.length - 2));
  const properties: Record<string, Node> = {};
  for (const key of keys) {
    const field = randomField(
      random,
      depth,
      keys.filter((other) => other !== key),
      shared,
    );
    if (chance(0.4)) field.annotations = { title: `The ${key}` };
    if (holdsOne(field) && chance(0.6)) field.blank = "absent";
    if (field.type === "string" && chance(0.3)) field.trim = true;
    if (chance(0.25)) field.excluded = true;
    properties[key] = field;
  }
  const node: Node = { type: "object", properties, required: keys.filter(() => chance(0.3)) };
  const fields = keys.filter((key) => holdsOne(properties[key]));
  if (fields.length === 0) return node;

  if (fields.length > 1 && chance(0.4)) {
    const trigger = pick(fields);
    node.dependentRequired = { [trigger]: fields.filter((key) => key !== trigger && chance(0.6)) };
  }
  const condition = (among: string[]) => {
    const input = pick(among);
    const operator = pick(["equals", "exists", "notExists"]);
    return operator === "equals"
      ? { input, operator, value: pick([...WORDS, 1, 2, 3]) }
      : { input, operator };
  };
  node.mutations = [];
  for (let index = below(4); index > 0; index--)
    node.mutations.push({
      key: `changes${index}`,
      conditions: [condition(fields)],
      operations: randomOperation(random, pick(fields), node, fields),
    });
  const uses = keys.filter((key) => {
    const field = properties[key];
    return field.schema || (field.items && field.items.schema);
  });
  if (shared && uses.length > 0 && oneOfs(shared).length > 0 && chance(0.7))
    node.mutations.push({
      key: "override",
      conditions: chance(0.4) ? "*" : [condition(fields)],
      operations: randomOverride(random, pick(uses), node, shared),
    });
  // Whether a field applies reads only fields before it, so it never depends on itself, which lint refuses.
  for (let index = below(3); index > 0; index--) {
    const at = 1 + below(keys.length - 1);
    const before = fields.filter((key) => keys.indexOf(key) < at);
    if (before.length === 0) continue;
    const excluded = chance(0.5);
    node.mutations.push({
      key: `applies${index}`,
      conditions: [condition(before)],
      operations: chance(0.3)
        ? [
            {
              op: "set",
              path: ["properties", keys[at]],
              value: { ...properties[keys[at]], excluded },
            },
          ]
        : [{ op: "set", path: ["properties", keys[at], "excluded"], value: excluded }],
    });
  }
  if (chance(0.5))
    node.issues = [
      {
        key: "entry",
        conditions: [condition(fields), condition(fields)],
        path: pick(fields),
        message: "No",
        ...(chance(0.5) ? { params: { other: { input: pick(fields) } } } : {}),
      },
    ];
  return node;
}

/** An object with two variants, told apart by `kind`, each with fields of its own. */
function withVariants(random: Random, node: Node): Node {
  const branch = (kind: string) => {
    const own = randomObject(
      random,
      0,
      [1, 2, 3].map((index) => `${kind}${index}`),
    );
    return {
      ...own,
      properties: { kind: { const: kind, blank: "absent" }, ...own.properties },
      required: ["kind", ...own.required],
    };
  };
  return { ...node, oneOf: ["one", "two"].map(branch) };
}

function randomValue(random: Random, node: Node, shared: Node): Value {
  const { below, chance, pick } = random;
  // A form holds fields of the variant chosen before too.
  const value: Value = {};
  for (const branch of node.oneOf || []) Object.assign(value, randomValue(random, branch, shared));
  if (node.oneOf) value.kind = pick(["one", "two", "two", "three", "", undefined]);
  for (const [key, written] of Object.entries<Node>(node.properties)) {
    const field = settled(written, shared);
    if (chance(0.35) || field.const) continue;
    if (field.type === "object") value[key] = randomValue(random, field, shared);
    else if (field.type === "array") {
      const row = settled(field.items, shared);
      value[key] = Array.from({ length: below(4) }, () => randomValue(random, row, shared));
    } else if (field.type === "integer")
      value[key] = chance(0.2) ? pick([null, "", NaN]) : below(10);
    else value[key] = chance(0.3) ? pick(["", "  ", null, " a ", "b "]) : pick(WORDS);
  }
  return value;
}

const handleOf = ({ form, shared }: Schemas) =>
  createSchemas(
    createFeaturevisor({
      datafile: {
        schemaVersion: "4",
        revision: "1",
        segments: {},
        features: {},
        schemas: {
          form: { hash: "form", ...form },
          shared: { hash: "shared", ...shared },
        },
      } as never,
      logLevel: "fatal",
    }),
  ).get("form") as any;

/** A copy that keeps `NaN`, as a form holds it. */
const copy = (value: any): any =>
  Array.isArray(value)
    ? value.map(copy)
    : value && typeof value === "object"
      ? Object.fromEntries(Object.entries(value).map(([key, each]) => [key, copy(each)]))
      : value;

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

/** Every field that holds one value, by its path in a value, rows by index. */
function fieldsIn(
  { form, shared }: Schemas,
  value: Value,
  at = "",
): { path: string; type: string }[] {
  const inside = (node: Node, held: Value, path: string) =>
    fieldsIn({ form: settled(node, shared), shared }, held, path);
  const variant = (form.oneOf || []).find(
    ({ properties }: Node) => properties.kind.const === value.kind,
  );
  const fields = {
    ...form.properties,
    ...(variant && variant.properties),
    ...(form.oneOf && { kind: { type: "string" } }),
  };
  return Object.entries<Node>(fields).flatMap(([key, written]) => {
    const field = settled(written, shared);
    const path = at + key;
    if (holdsOne(field)) return [{ path, type: field.type }];
    const held = value[key];
    if (held === undefined) return [];
    return field.type === "object"
      ? inside(field, held, `${path}.`)
      : (held as Value[]).flatMap((row, index) => inside(field.items, row, `${path}.${index}.`));
  });
}

/** A schema without a keyword, at every depth. A field can have a keyword's name, so only its rules are read. */
function without<T>(schema: T, keywords: string[]): T;
function without(schema: any, keywords: string[]): any {
  if (Array.isArray(schema)) return schema.map((each) => without(each, keywords));
  if (!schema || typeof schema !== "object") return schema;
  return Object.fromEntries(
    Object.entries(schema)
      .filter(([key]) => !keywords.includes(key))
      .map(([key, each]) => [key, without(each, keywords)]),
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
const sorted = (list: string[]) => [...list].sort();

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

describe("what a form shows agrees with what validating says", () => {
  const random = createRandom(SEED);
  const cases = Array.from({ length: SCHEMAS }, (_, index) => {
    const sometimes = (node: Node) => (random.chance(0.4) ? withVariants(random, node) : node);
    const shared = sometimes(randomObject(random, 1, ["m", "n", "o"]));
    const form = sometimes(randomObject(random, 2, ["a", "b", "c", "d", "e", "f"], shared));
    const schema = { form, shared };
    const values = Array.from({ length: VALUES }, () => randomValue(random, form, shared));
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
    const asked = issuesOf(handle, value).filter(({ code }) => code === "required");
    same(sorted([...view.progress.missing]), sorted(asked.map(({ path }) => path.join("."))));
  });

  each("a field marked required is refused without a value", ({ schema, handle, value, same }) => {
    for (const { path } of fieldsIn(schema, value)) {
      const left = put(value, path, undefined);
      const field = handle.withInput(left).field(path);
      if (field.excluded) continue;
      const refused = issuesOf(handle, left).some(
        ({ code, path: at }) => code === "required" && at.join(".") === path,
      );
      same(field.constraints.required === true, refused, left);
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
        const refused = issuesOf(handle, entered).some(
          ({ code, path: at }) => /imum$|multipleOf/i.test(code) && at.join(".") === path,
        );
        same(number >= min && number <= max && number % step === 0, !refused, entered);
      }
    }
  });

  each("a field's options are the values it takes", ({ schema, handle, value, same }) => {
    for (const { path } of fieldsIn(schema, value)) {
      for (const word of WORDS) {
        const entered = put(value, path, word);
        const field = handle.withInput(entered).field(path);
        if (field.excluded || field.options.length === 0) continue;
        const refused = issuesOf(handle, entered).some(
          ({ code, path: at }) => code === "enum" && at.join(".") === path,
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
        const own = (list: ReturnType<typeof told>) =>
          list
            .filter(({ code }) => code !== "refine")
            .map(({ code, params }) => JSON.stringify([code, params]))
            .sort();
        same(
          own(told(issuesOf(view.field(path), get(value, path)))),
          own(issues.filter((issue) => issue.path === path)),
        );
      }
    },
  );

  each("titles change nothing that is accepted", ({ schema, handle, value, same }) => {
    const plain = handleOf(without(schema, ["annotations"]));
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
          if (field === path || field === "") continue;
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
      const { form, shared } = schema;
      const idle = {
        key: "idle",
        conditions: "*",
        operations: [{ op: "set", path: ["annotations", "note"], value: "x" }],
      };
      const other = handleOf({
        form: { ...form, mutations: [...(form.mutations || []), idle] },
        shared,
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

  describe("and with what is sent", () => {
    each("the payload is what was validated", ({ handle, value, view, same }) => {
      same(told(issuesOf(handle, view.payload)), told(issuesOf(handle, value)));
      same(handle.withInput(view.payload).payload, view.payload);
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
        const { form, shared } = onlyReading(schema);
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
        const branches = [form, other].map((branch) => handleOf({ form: branch, shared }));
        const one = handleOf({ form: union, shared });
        const list = handleOf({ form: rows, shared });

        for (const value of values) {
          const same = (first: unknown, second: unknown) =>
            agree("objects nothing tells apart", { form: union, shared }, value, first, second);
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
