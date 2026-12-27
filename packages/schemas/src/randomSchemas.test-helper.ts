/**
 * Random schemas, with random values for them, that repeat for a seed: what
 * `agreement.spec.ts` holds to its rules, and what
 * `scripts/generate-schemas-agreement-conformance.mjs` records JavaScript's
 * answers to, for every other SDK. Each schema is one lint accepts, so that a
 * difference is always one an author could meet. Changing how one is drawn
 * changes every one after it.
 */
export type Node = Record<string, any>;
export type Value = Record<string, any>;
/** The form, the schema its fields can reference, and the context both are read with. */
export type Schemas = { form: Node; shared: Node; context: Value };

export const WORDS = ["a", "b", "c", "dd", "eee"];
const NUMBERS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const DATES = ["2026-12-24", "2027-01-31"];
const TABLE = { a: ["a", "b"], b: ["b"], c: ["c", "dd"] };

/** What every case can read beside its value and its context. */
export const OUTSIDE = {
  segments: {
    paying: {
      hash: "paying",
      conditions: [{ attribute: "plan", operator: "equals", value: "paid" }],
    },
  },
  variables: {
    cap: {
      type: "integer",
      defaultValue: 5,
      overrides: [{ key: "paying", conditions: "paying", value: 8 }],
    },
    words: { type: "object", defaultValue: { ...TABLE, short: ["a", "b", "c"] } },
  },
};

/** The datafile that delivers a case's schemas. */
export const datafileOf = ({ form, shared }: Pick<Schemas, "form" | "shared">) => ({
  schemaVersion: "4",
  revision: "1",
  ...OUTSIDE,
  features: {},
  schemas: { form: { hash: "form", ...form }, shared: { hash: "shared", ...shared } },
});

/** A random source that repeats for a seed, mulberry32. A weaker one soon writes the same schemas again. */
export function createRandom(seed: number) {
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

export type Random = ReturnType<typeof createRandom> & {
  /**
   * Whether this case's operations reach into a field, or write it and its
   * choices whole, after which there may be nothing left to reach. Lint asks for
   * mutations that apply together, so no case does both.
   */
  reachesIn?: boolean;
};

/** The node a field is, through a reference to the schema every form here shares. */
const settled = (node: Node, shared: Node): Node => (node.schema ? shared : node);
const holdsOne = (node: Node) => node.type !== "object" && node.type !== "array" && !node.schema;
/** The rules of a field, inside the `oneOf` that makes a nullable one. */
const rulesOf = (node: Node): Node =>
  node.oneOf && node.oneOf[1].const === null ? node.oneOf[0] : node;
/** A list of choices, whose items are no fields of their own. */
const holdsChoices = (node: Node) => node.type === "array" && Boolean(node.items.enum);

/** What a field's values are to a condition: only two of the same kind compare. */
function kindOf(field: Node): "text" | "number" | "date" | "boolean" | "constant" {
  const { type, format, oneOf, const: only } = rulesOf(field);
  if (oneOf || only) return "constant";
  if (type === "string") return format ? "date" : "text";
  return type === "integer" || type === "number" ? "number" : "boolean";
}

/** Values a field's own rules take, which is what lint lets a condition compare it with. */
function takenBy(field: Node): any[] {
  const rules = rulesOf(field);
  const { minLength = 0, maxLength = 9, multipleOf = 1 } = rules;
  const limit = (name: string, none: number) =>
    typeof rules[name] === "number" ? rules[name] : none;
  switch (kindOf(field)) {
    case "date":
      return DATES;
    case "boolean":
      return [true, false];
    case "text":
      return (Array.isArray(rules.enum) ? rules.enum : WORDS).filter(
        (word: string) =>
          word.length >= minLength &&
          word.length <= maxLength &&
          (!rules.pattern || new RegExp(rules.pattern).test(word)),
      );
    case "constant":
      return rules.oneOf ? rules.oneOf.map((branch: Node) => branch.const) : [rules.const];
    default:
      return NUMBERS.filter(
        (number) =>
          number >= limit("minimum", 0) &&
          number <= limit("maximum", 9) &&
          number > limit("exclusiveMinimum", -1) &&
          number < limit("exclusiveMaximum", 10) &&
          number % multipleOf === 0,
      );
  }
}

/** Choices looked up by another field. By itself, a field would have no answer. */
const lookupBy = (key: string, table: object, ifMissing: unknown) => ({
  lookup: { table },
  key: { input: key },
  ifMissing,
});

const HOLDS_ONE = [
  ...["text", "choice", "integer", "lookup", "decimal", "flag", "accept", "constants"],
  ...["pattern", "date", "nullable", "limited", "listed"],
];
/** The kinds whose text or whole number finds a row in a table. */
const FINDS_A_ROW = ["text", "choice", "integer", "pattern", "limited"];

/** A field of a kind, whose choices can be looked up by one of the fields in `by`. */
function randomField(random: Random, kind: string, depth: number, by: string[], shared?: Node) {
  const { below, chance, pick } = random;
  const field = (of: string): Node => {
    switch (of) {
      case "reference":
        return { schema: "shared" };
      case "choice":
        return { type: "string", enum: WORDS.slice(0, 2 + below(3)) };
      case "integer":
        return {
          type: "integer",
          ...(chance(0.6) ? { minimum: below(4) } : {}),
          ...(chance(0.6) ? { maximum: 5 + below(5) } : {}),
          ...(chance(0.2) ? { multipleOf: 2 } : {}),
          ...(chance(0.2) ? { exclusiveMinimum: below(4) } : {}),
        };
      case "decimal":
        return {
          type: "number",
          ...(chance(0.5) ? { minimum: 0.5 } : { exclusiveMinimum: 0 }),
          ...(chance(0.5) ? { exclusiveMaximum: 4.5 } : { maximum: 6 }),
        };
      case "flag":
        return { type: "boolean" };
      case "accept":
        return { const: true };
      case "constants":
        return {
          oneOf: [1, 2, 3].map((each) => ({
            const: each,
            ...(chance(0.7) ? { annotations: { title: `Number ${each}` } } : {}),
          })),
        };
      case "pattern":
        return { type: "string", pattern: "^[a-c]+$", maxLength: 1 + below(4) };
      case "date":
        return { type: "string", format: "date" };
      case "nullable":
        return {
          oneOf: [field(pick(["text", "choice", "integer", "date", "listed"])), { const: null }],
        };
      case "lookup":
        if (by.length === 0) return field("choice");
        return {
          type: "string",
          enum: lookupBy(pick(by), TABLE, pick(["skip", "fail", { value: ["eee"] }])),
        };
      // Limits and choices read from outside the value: an attribute, a variable or a path in one.
      case "limited":
        return {
          type: "integer",
          minimum: { attribute: "floor", ifMissing: pick(["skip", "fail", { value: 1 }]) },
          maximum: { variable: "cap" },
        };
      case "listed":
        return {
          type: "string",
          enum: chance(0.5)
            ? { variable: "words", path: ["short"] }
            : {
                lookup: { variable: "words" },
                key: by.length > 0 && chance(0.5) ? { input: pick(by) } : { attribute: "word" },
                ifMissing: { value: ["dd"] },
              },
        };
      case "choices":
        return {
          type: "array",
          items: { type: "string", enum: WORDS.slice(0, 3 + below(3)) },
          ...(chance(0.5) ? { uniqueItems: true } : {}),
          ...(chance(0.4) ? { minItems: below(3) } : {}),
          ...(chance(0.4) ? { maxItems: 2 + below(2) } : {}),
        };
      case "open":
        return {
          type: "object",
          ...(chance(0.3) ? { properties: { k: { type: "string", minLength: 2 } } } : {}),
          ...(chance(0.3) ? { required: ["l"] } : {}),
          additionalProperties: chance(0.5)
            ? { type: "integer", minimum: below(5) }
            : randomObject(random, 0, ["s", "t", "u"], shared),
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
  };
  return field(kind);
}

/** What a field says for itself: how it is read, what a form shows, and messages of its own. */
function describe(random: Random, field: Node, key: string): Node {
  const { chance, pick } = random;
  const annotations: Node = {};
  if (chance(0.4)) annotations.title = `The ${key}`;
  const taken = holdsOne(field) ? takenBy(field) : [];
  if (taken.length > 0 && chance(0.25))
    annotations.default =
      kindOf(field) === "text" && taken.length === WORDS.length && chance(0.5)
        ? { attribute: "word", ifMissing: { value: "a" } }
        : pick(taken);
  if (Array.isArray(field.enum) && chance(0.4))
    annotations.options = Object.fromEntries(
      field.enum.map((each: string) => [each, { title: `Word ${each}` }]),
    );
  if (Object.keys(annotations).length > 0)
    field.annotations = { ...field.annotations, ...annotations };
  if (holdsOne(field) && chance(0.2))
    field.messages = {
      ...(field.minLength ? { minLength: "{title} needs {minLength}, not {length}" } : {}),
      ...(field.maximum ? { maximum: "Up to {maximum}" } : {}),
      type: "Not a {type}",
    };
  if (holdsOne(field) && rulesOf(field) === field && chance(0.6)) field.blank = "absent";
  if (field.type === "string" && chance(0.3)) field.trim = true;
  if (chance(0.25)) field.excluded = true;
  return field;
}

/** One condition on a field among some. */
function randomRead(random: Random, properties: Record<string, Node>, among: string[]): Node {
  const { chance, pick } = random;
  const input = pick(among);
  const field = properties[input];
  const kind = kindOf(field);
  const taken = takenBy(field);
  if (taken.length === 0 || chance(0.3)) return { input, operator: pick(["exists", "notExists"]) };
  const alike = among.filter(
    (other) => other !== input && kind !== "constant" && kindOf(properties[other]) === kind,
  );
  const from = [
    ...alike.map((other) => ({ input: other })),
    ...(kind === "text" ? [{ attribute: "word" }] : []),
    ...(kind === "number" ? [{ variable: "cap" }] : []),
  ];
  const ordered = { number: ["greaterThan", "lessThanOrEquals"], date: ["before", "after"] };
  const operator = pick([
    ...["equals", "notEquals"],
    ...(kind === "number" || kind === "date" ? ordered[kind] : []),
  ]);
  if (from.length > 0 && chance(0.25)) return { input, operator, valueFrom: pick(from) };
  if (kind === "text" && chance(0.3)) return { input, operator: "in", value: taken.slice(0, 2) };
  return { input, operator, value: pick(taken) };
}

/** Conditions on some fields, and at times on who is asking. */
function randomCondition(random: Random, properties: Record<string, Node>, among: string[]): any {
  const { pick } = random;
  const read = () => randomRead(random, properties, among);
  const outside = pick(["paying", { attribute: "plan", operator: "equals", value: "paid" }]);
  switch (pick(["read", "read", "read", "outside", "or", "and", "not"])) {
    case "outside":
      return outside;
    case "or":
      return { or: [read(), outside] };
    case "and":
      return { and: [read(), read()] };
    case "not":
      return { not: [read()] };
    default:
      return read();
  }
}

/** An operation that changes one field, or what the object requires. */
function randomOperation(random: Random, key: string, node: Node, fields: string[]): Node[] {
  const { below, pick } = random;
  const field = node.properties[key];
  const at = (...path: string[]) => ["properties", key, ...path];
  const set = (path: string[], value: unknown) => [{ op: "set", path, value }];
  const text = field.type === "string" && !field.format && !field.pattern && !field.minLength;
  const by = fields.filter((other) => {
    const { type } = node.properties[other];
    return other !== key && (type === "string" || type === "integer");
  });
  const looksUp = text && by.length > 0;
  const lookup = looksUp ? lookupBy(pick(by), { a: ["a"], b: ["b", "c"] }, "skip") : undefined;
  const choices = Array.isArray(field.enum);
  const ways: Record<string, () => Node[]> = {
    require: () => [{ op: "appendUnique", path: ["required"], value: key }],
    drop: () => set(["required"], []),
    // Taking a key out leaves the list, so every other operation still reaches it.
    unlist: () =>
      node.required.length > 0 ? [{ op: "removeValue", path: ["required"], value: key }] : [],
    bring: () => {
      const trigger = pick(fields);
      return node.dependentRequired && trigger !== key
        ? set(["dependentRequired", trigger], [key])
        : [];
    },
    replace: () => {
      const trigger = pick(fields);
      return trigger === key ? [] : set(["dependentRequired"], { [trigger]: [key] });
    },
    limit: () =>
      field.type === "integer"
        ? set(...pick([[at("minimum"), below(4)] as const, [at("maximum"), 5 + below(4)] as const]))
        : [],
    choices: () => (text ? set(at("enum"), ["a", ...WORDS.slice(1 + below(3))]) : []),
    words: () => set(at("messages"), { type: `Another ${key}` }),
    ...(random.reachesIn
      ? {
          choice: () =>
            choices
              ? [
                  pick([
                    { op: "append", path: at("enum"), value: "f" },
                    { op: "prepend", path: at("enum"), value: "f" },
                    { op: "appendUnique", path: at("enum"), value: "a" },
                    { op: "removeValue", path: at("enum"), value: "b" },
                  ]),
                ]
              : [],
          title: () => (field.annotations ? set(at("annotations", "title"), `New ${key}`) : []),
        }
      : {
          lookup: () => (lookup && !field.annotations ? set(at("enum"), lookup) : []),
          // Written whole, it is read as before, which lint asks for.
          whole: () => {
            const { excluded, blank, trim } = field;
            const reading = JSON.parse(JSON.stringify({ excluded, blank, trim }));
            return lookup ? set(at(), { type: "string", enum: lookup, ...reading }) : [];
          },
        }),
  };
  return ways[pick(Object.keys(ways))]();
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

export function randomObject(random: Random, depth: number, names: string[], shared?: Node): Node {
  const { below, chance, pick } = random;
  const keys = names.slice(0, 3 + below(names.length - 2));
  const kinds = keys.map(() =>
    pick([
      ...HOLDS_ONE,
      ...["choices"],
      ...(depth > 0 ? ["object", "object", "rows", "rows", "open"] : []),
      ...(shared ? ["reference", "reference"] : []),
    ]),
  );
  const properties: Record<string, Node> = {};
  keys.forEach((key, at) => {
    const by = keys.filter((_, other) => other !== at && FINDS_A_ROW.includes(kinds[other]));
    properties[key] = describe(random, randomField(random, kinds[at], depth, by, shared), key);
  });
  const node: Node = { type: "object", properties, required: keys.filter(() => chance(0.3)) };
  const fields = keys.filter((key) => holdsOne(properties[key]));
  if (fields.length === 0) return node;

  if (fields.length > 1 && chance(0.4)) {
    const [trigger, brought, ...rest] = fields;
    node.dependentRequired = { [trigger]: [brought, ...rest.filter(() => chance(0.5))] };
  }
  if (chance(0.2)) node.annotations = { order: [pick(keys)] };
  if (chance(0.3)) node.messages = { [pick(fields)]: { required: "{title} is asked for" } };

  const condition = (among: string[]) => randomCondition(random, properties, among);
  const mutations: Node[] = [];
  const change = (key: string, conditions: unknown, operations: Node[]) => {
    if (operations.length > 0) mutations.push({ key, conditions, operations });
  };
  for (let index = below(4); index > 0; index--)
    change(
      `changes${index}`,
      [condition(fields)],
      randomOperation(random, pick(fields), node, fields),
    );
  const uses = keys.filter((key) => {
    const field = properties[key];
    return field.schema || (field.items && field.items.schema);
  });
  if (shared && uses.length > 0 && oneOfs(shared).length > 0 && chance(0.7))
    change(
      "override",
      chance(0.4) ? "*" : [condition(fields)],
      randomOverride(random, pick(uses), node, shared),
    );
  // Whether a field applies reads only fields before it, so it never depends on itself, which lint refuses.
  for (let index = below(3); index > 0; index--) {
    const at = 1 + below(keys.length - 1);
    const [key, field] = [keys[at], properties[keys[at]]];
    const before = fields.filter((other) => keys.indexOf(other) < at);
    if (before.length === 0) continue;
    const excluded = chance(0.5);
    change(
      `applies${index}`,
      [condition(before)],
      holdsOne(field) && chance(0.3)
        ? [{ op: "set", path: ["properties", key], value: { ...field, excluded } }]
        : [{ op: "set", path: ["properties", key, "excluded"], value: excluded }],
    );
  }
  if (mutations.length > 0) node.mutations = mutations;
  if (chance(0.5))
    node.issues = [
      {
        key: "entry",
        conditions: [randomRead(random, properties, fields), condition(fields)],
        path: pick(fields),
        message: "No {other}",
        params: { other: pick([{ input: pick(fields) }, { variable: "cap" }, "way"]) },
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
  const { chance, pick } = random;
  // A form holds fields of the variant chosen before too.
  const value: Value = {};
  for (const branch of node.oneOf || []) Object.assign(value, randomValue(random, branch, shared));
  if (node.oneOf) value.kind = pick(["one", "two", "two", "three", "", undefined]);
  for (const [key, written] of Object.entries<Node>(node.properties)) {
    const field = settled(written, shared);
    if (chance(0.35) || typeof field.const === "string") continue;
    value[key] = valueFor(random, rulesOf(field), shared);
  }
  return value;
}

function valueFor(random: Random, field: Node, shared: Node): unknown {
  const { below, chance, pick } = random;
  const several = <T>(make: () => T) => Array.from({ length: below(4) }, make);
  if (field.additionalProperties) {
    const { properties = {}, additionalProperties } = field;
    const keys = ["k", "l", "m"].filter(() => chance(0.6));
    return Object.fromEntries(
      keys.map((key) => [key, valueFor(random, properties[key] || additionalProperties, shared)]),
    );
  }
  if (field.type === "object") return randomValue(random, field, shared);
  if (holdsChoices(field)) return chance(0.1) ? null : several(() => pick(WORDS));
  if (field.type === "array") {
    const row = settled(field.items, shared);
    return several(() => randomValue(random, row, shared));
  }
  if (chance(0.2)) return pick(["", "  ", null, " a ", "b ", NaN]);
  if (field.type === "integer" || field.oneOf) return below(10);
  if (field.type === "number") return below(14) / 2 + pick([0, 0, 0.25]);
  if (field.type === "boolean" || field.const) return chance(0.5);
  if (field.format) return pick(["2026-12-24", "2026-02-30", "24 December"]);
  return pick(WORDS);
}

/** A copy that keeps `NaN`, as a form holds it. */
export const copy = (value: any): any =>
  Array.isArray(value)
    ? value.map(copy)
    : value && typeof value === "object"
      ? Object.fromEntries(Object.entries(value).map(([key, each]) => [key, copy(each)]))
      : value;

/** Every field that holds one value, by its path in a value, rows by index. */
export function fieldsIn(
  { form, shared }: Schemas,
  value: Value,
  at = "",
): { path: string; type: string; nullable?: boolean }[] {
  const inside = (node: Node, held: Value, path: string) =>
    fieldsIn({ form: settled(node, shared), shared, context: {} }, held, path);
  // The field that tells the variants apart, whose constant a reference can hold.
  const variants: Node[] = form.oneOf || [];
  const [kind] = variants.flatMap(({ properties }) =>
    Object.keys(properties).filter((key) => properties[key].const !== undefined),
  );
  const variant = variants.find(({ properties }) => properties[kind].const === value[kind]);
  // The keys an open object holds beside those it lists.
  const open = Object.keys(form.additionalProperties ? value : {});
  const fields = {
    ...Object.fromEntries(open.map((key) => [key, form.additionalProperties])),
    ...form.properties,
    ...(variant && variant.properties),
    ...(form.oneOf && { [kind]: { type: "string" } }),
  };
  return Object.entries<Node>(fields).flatMap(([key, written]) => {
    const field = settled(written, shared);
    const path = at + key;
    if (holdsOne(field))
      return [{ path, type: rulesOf(field).type, nullable: rulesOf(field) !== field }];
    if (holdsChoices(field)) return [{ path, type: "choices" }];
    const held = value[key];
    if (held === undefined) return [];
    return field.type === "object"
      ? inside(field, held, `${path}.`)
      : (held as Value[]).flatMap((row, index) => inside(field.items, row, `${path}.${index}.`));
  });
}

/** One case: the schemas a form needs, and values to try them with. */
export function randomCase(drawn: Random, count: number): { schema: Schemas; values: Value[] } {
  const random = { ...drawn, reachesIn: drawn.chance(0.5) };
  const sometimes = (node: Node) => (random.chance(0.4) ? withVariants(random, node) : node);
  const shared = sometimes(randomObject(random, 1, ["m", "n", "o"]));
  const form = sometimes(randomObject(random, 2, ["a", "b", "c", "d", "e", "f"], shared));
  const values = Array.from({ length: count }, () => randomValue(random, form, shared));
  const context = {
    ...(random.chance(0.5) ? { plan: random.pick(["paid", "free"]) } : {}),
    ...(random.chance(0.6) ? { floor: random.below(4) } : {}),
    ...(random.chance(0.6) ? { word: random.pick(["a", "b", "short", "none"]) } : {}),
  };
  return { schema: { form, shared, context }, values };
}

/** As JSON holds it, with `null` for what it cannot, such as the `NaN` of an empty number input. */
export const plain = (value: unknown): Value =>
  JSON.parse(JSON.stringify(value === undefined ? null : value));

/** An object without what is empty, so a recorded case holds only what it says. */
const told = (object: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(object).filter(
      ([, each]) =>
        each !== undefined &&
        each !== false &&
        !(each && typeof each === "object" && Object.keys(each).length === 0),
    ),
  );

const issuesOf = (issues: ReadonlyArray<any> = []): Value[] =>
  plain(issues).map(({ code, path, params, mutation, message }: Value) => ({
    code,
    path,
    params,
    ...(mutation === undefined ? {} : { mutation }),
    message,
  }));

const placesOf = (issues: ReadonlyArray<any>): Value[] =>
  issues
    .map(({ path }) => plain(path))
    .filter((path, index, all) => index === 0 || String(path) !== String(all[index - 1]));

const valueAt = (value: Value, path: string): Value =>
  path.split(".").reduce((held, step) => held?.[step], value);

/** What a browser posts for the fields of a form: text, a ticked box, and each choice by one name. */
const postOf = (fields: ReturnType<typeof fieldsIn>, value: Value): [string, string][] =>
  fields.flatMap(({ path }): [string, string][] => {
    const held = valueAt(value, path);
    if (Array.isArray(held)) return held.map((each) => [path, String(each)]);
    if (typeof held === "boolean") return held ? [[path, "on"]] : [];
    return [[path, String(held ?? "")]];
  });

/** Everything a form asks of its handle for a value, as the fixture every SDK answers records it. */
export function answersTo(
  handle: any,
  schema: Schemas,
  value: Value,
  { flattenIssues, orderIssues }: Record<"flattenIssues" | "orderIssues", (...given: any[]) => any>,
): Value {
  const view = handle.withInput(value);
  const { issues, value: validated } = handle.validate(value);
  const fields = fieldsIn(schema, value);
  const post = postOf(fields, value);
  return {
    value,
    issues: issuesOf(issues),
    ...(issues
      ? { flat: plain(flattenIssues(issues)), ordered: placesOf(orderIssues(issues, view)) }
      : { validated: plain(validated) }),
    payload: plain(view.payload),
    progress: plain(view.progress),
    startingValues: plain(handle.startingValues(value)),
    post,
    posted: plain(handle.fromFormData(post)),
    fields: Object.fromEntries(
      fields.map(({ path }) => {
        const field = view.field(path);
        return [
          path,
          told({
            annotations: plain(field.annotations),
            constraints: plain(field.constraints),
            options: plain(field.options),
            renderAs: field.renderAs,
            excluded: field.excluded,
            dependents: handle.dependents(path),
            issues: issuesOf(field.validate(valueAt(value, path)).issues),
          }),
        ];
      }),
    ),
  };
}
