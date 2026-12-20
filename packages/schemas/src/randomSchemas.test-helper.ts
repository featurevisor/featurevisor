/**
 * Random schemas, with random values for them, that repeat for a seed: what
 * `agreement.spec.ts` holds to its rules, and what
 * `scripts/generate-schemas-agreement-conformance.mjs` records JavaScript's
 * answers to, for every other SDK. Each schema is one lint could accept, and
 * changing how one is drawn changes every one after it.
 */
export type Node = Record<string, any>;
export type Value = Record<string, any>;
/** The form, and the schema its fields can reference. */
export type Schemas = { form: Node; shared: Node };

export const WORDS = ["a", "b", "c", "dd", "eee"];
const TABLE = { a: ["a", "b"], b: ["b"], c: ["c", "dd"] };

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

export type Random = ReturnType<typeof createRandom>;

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
    pick(["require", "drop", "unlist", "bring", "replace", "limit", "choices", "lookup", "whole"])
  ) {
    case "require":
      return [{ op: "appendUnique", path: ["required"], value: key }];
    case "drop":
      return [{ op: "set", path: ["required"], value: [] }];
    case "unlist":
      // Taking a key out leaves the list, so every other operation still reaches it, as lint asks.
      return node.required.length > 0
        ? [{ op: "removeValue", path: ["required"], value: key }]
        : [];
    case "bring":
      return node.dependentRequired
        ? [{ op: "set", path: ["dependentRequired", pick(fields)], value: [key] }]
        : [];
    case "replace":
      return [{ op: "set", path: ["dependentRequired"], value: { [pick(fields)]: [key] } }];
    case "limit":
      return text ? [] : [{ op: "set", path: at(pick(["maximum", "minimum"])), value: below(8) }];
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

export function randomObject(random: Random, depth: number, names: string[], shared?: Node): Node {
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

/** One case: the schemas a form needs, and values to try them with. */
export function randomCase(random: Random, count: number): { schema: Schemas; values: Value[] } {
  const sometimes = (node: Node) => (random.chance(0.4) ? withVariants(random, node) : node);
  const shared = sometimes(randomObject(random, 1, ["m", "n", "o"]));
  const form = sometimes(randomObject(random, 2, ["a", "b", "c", "d", "e", "f"], shared));
  const values = Array.from({ length: count }, () => randomValue(random, form, shared));
  return { schema: { form, shared }, values };
}
