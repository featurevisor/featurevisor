/**
 * Whatever a change lets through, `diff --fail-on=widening` says so.
 *
 * Each case writes random schemas that refer to one another, edits them, and
 * validates the same values against both. Where one refused before passes now,
 * the gate has to give a reason for the schema it passes, or for one it refers
 * to. The run in the suite is small and always the same. Run a longer one after
 * changing how a schema is weighed:
 *
 *   SEED=7 PAIRS=10000 SHOW=1 npx jest --config jest.config.js --coverage=false wideningAgreement
 *
 * Out of its scope, as the CLI page says: who a segment or a rollout reaches,
 * and a `schemaInput` worked out in code.
 */
import { createFeaturevisor } from "@featurevisor/sdk";
import { createSchemas } from "@featurevisor/schemas";
import type { Schema } from "@featurevisor/types";

import { toDatafileSchema } from "../builder/schemas";
import { DEFAULT_SCHEMA_INPUT } from "../config/projectConfig";
import { readsChanged, weighReadWidening } from "./readWidening";
import { describeSchemaWidening } from "./schemaWidening";
import { sidesOf } from "./wideningSides";

type Node = Record<string, any>;
/** Schemas by key, of which `form` refers to `one` and `two`, and `two` to `one`, and a variable. */
interface Project {
  schemas: Record<string, Node>;
  cap: Node;
}

const SEED = Number(process.env.SEED || 1);
const PAIRS = Number(process.env.PAIRS || 400);

/** A random source that repeats for a seed, mulberry32. */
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

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const TEXTS = ["", "a", "ab", "abc", "abcd", "skip"];
const VALUES = [...TEXTS, 0, 1, 2, 3, 4, 5, 6, 1.5, null, true, false];

function scalar({ below, chance, pick }: Random, refs: string[]): Node {
  const limits = (low: string, high: string) => ({
    ...(chance(0.4) ? { [low]: below(3) } : {}),
    ...(chance(0.6) ? { [high]: chance(0.15) ? { variable: "cap" } : 2 + below(4) } : {}),
  });
  const kinds = ["text", "text", "choice", "constant", "whole", "number", "boolean"];
  switch (pick([...kinds, ...refs.map(() => "reference")])) {
    case "reference":
      return { schema: pick(refs) };
    case "choice":
      return { type: "string", enum: TEXTS.filter((text) => text && chance(0.5)).concat("a") };
    case "constant":
      return { const: pick(["a", "skip", 1, 2, true, null]) };
    case "whole":
      return { type: "integer", ...limits("minimum", "maximum") };
    case "number":
      return {
        type: "number",
        ...limits("minimum", "maximum"),
        ...(chance(0.2) ? { multipleOf: 1 } : {}),
      };
    case "boolean":
      return { type: "boolean" };
    default:
      return {
        type: "string",
        ...limits("minLength", "maxLength"),
        ...(chance(0.1) ? { pattern: pick(["^a", "c"]) } : {}),
      };
  }
}

/** A limit looked up by the field beside it. */
const lookup = ({ below, pick }: Random): Node => ({
  type: "integer",
  maximum: {
    lookup: { table: { a: below(6), ab: below(6) } },
    key: { input: "k" },
    ifMissing: pick(["skip", "fail", { value: below(6) }]),
  },
});

/** An object that one constant tells apart. */
const variant = (kind: string): Node => ({
  type: "object",
  properties: { kind: { type: "string", const: kind } },
  required: ["kind"],
});

function nodeOf(random: Random, depth: number, refs: string[]): Node {
  const { chance, pick } = random;
  const inside = () => nodeOf(random, depth - 1, refs);
  switch (
    depth > 0
      ? pick(["scalar", "oneOf", "oneOf", "oneOf", "object", "object", "list", "variants"])
      : ""
  ) {
    case "oneOf":
      return { oneOf: Array.from({ length: chance(0.4) ? 3 : 2 }, inside) };
    // Fields beside variants, of which one can be written in a file of its own.
    case "variants":
      return {
        type: "object",
        properties: { c: scalar(random, refs) },
        required: chance(0.4) ? ["c"] : [],
        oneOf: [variant("one"), chance(0.5) ? { schema: "side" } : variant("two")],
      };
    case "list":
      return { type: "array", items: inside(), ...(chance(0.4) ? { maxItems: 1 } : {}) };
    case "object": {
      const properties: Node = { p: inside() };
      if (chance(0.7)) properties.q = chance(0.4) ? lookup(random) : scalar(random, refs);
      if (chance(0.6)) properties.k = { type: "string", enum: ["a", "ab"] };
      const node: Node = {
        type: "object",
        properties,
        required: Object.keys(properties).filter(() => chance(0.4)),
      };
      if (chance(0.2)) node.additionalProperties = chance(0.5) ? true : { type: "string" };
      const limited = Object.keys(properties).find(
        (key) => properties[key].type === "string" && !properties[key].enum,
      );
      if (limited && chance(0.5))
        node.mutations = ["first", "second"].map((key, index) => ({
          key,
          conditions: [{ input: pick(["p", "q", "k"]), operator: pick(["exists", "notExists"]) }],
          mutate: { [`properties.${limited}.maxLength`]: 1 + index * 2 },
        }));
      if (chance(0.2))
        node.issues = [
          {
            key: "entry",
            conditions: [{ input: "p", operator: "equals", value: pick(VALUES.slice(1, 8)) }],
            path: "p",
            message: "No",
          },
        ];
      return node;
    }
    default:
      return scalar(random, refs);
  }
}

const projectOf = (random: Random): Project => ({
  schemas: {
    one: nodeOf(random, 1, []),
    side: variant("two"),
    two: nodeOf(random, 1, ["one"]),
    form: nodeOf(random, 2, ["one", "two"]),
  },
  cap: { type: "integer", defaultValue: 1 + random.below(5) },
});

/** Every schema in a project, at any depth. */
function nodesIn(node: Node, found: Node[] = []): Node[] {
  found.push(node);
  for (const child of [
    ...Object.values<Node>(node.properties || {}),
    ...(node.items ? [node.items] : []),
    ...(node.oneOf || []),
  ])
    nodesIn(child, found);
  return found;
}

const LIMITS = ["minLength", "maxLength", "minimum", "maximum", "maxItems"];

/** A list with two of its members in each other's place. */
function swap<T>({ below }: Random, list: T[]): void {
  if (list.length < 2) return;
  const [from, to] = [below(list.length), below(list.length)];
  [list[from], list[to]] = [list[to], list[from]];
}

/** Changes one thing somewhere, as someone editing the files would. */
function edit(random: Random, project: Project): void {
  const { below, chance, pick } = random;
  if (chance(0.15)) {
    project.cap.defaultValue = 1 + below(5);
    return;
  }
  const refs: Record<string, string[]> = { one: [], two: ["one"], form: ["one", "two"] };
  const key = pick(["one", "one", "two", "form"]);
  const nodes = nodesIn(project.schemas[key]);
  const node = pick(nodes);
  const limits = LIMITS.filter((limit) => node[limit] !== undefined);
  const edits: Array<() => void> = [() => Object.assign(empty(node), nodeOf(random, 1, refs[key]))];
  if (limits.length > 0) {
    const limit = pick(limits);
    const { ifMissing, lookup: from } = Object(node[limit]);
    edits.push(() => void delete node[limit]);
    if (typeof node[limit] === "number")
      for (const by of [-2, -1, 1, 2])
        edits.push(() => (node[limit] = Math.max(0, node[limit] + by)));
    if (from) edits.push(() => (from.table[pick(["a", "ab"])] = below(6)));
    if (ifMissing)
      edits.push(() => (node[limit].ifMissing = pick(["skip", "fail", { value: below(6) }])));
  }
  if (node.enum) {
    edits.push(() => (node.enum = node.enum.filter(() => chance(0.6)).concat("a")));
    edits.push(() => node.enum.push(pick(TEXTS)));
  }
  if (node.oneOf) {
    edits.push(() => swap(random, node.oneOf));
    if (node.oneOf.length > 1)
      edits.push(() => void node.oneOf.splice(below(node.oneOf.length), 1));
    edits.push(() => node.oneOf.push(scalar(random, refs[key])));
  }
  if (node.required)
    edits.push(() => (node.required = Object.keys(node.properties).filter(() => chance(0.5))));
  if (node.mutations) edits.push(() => swap(random, node.mutations));
  if (node.issues) edits.push(() => void delete node.issues);
  pick(edits)();
}

function empty(node: Node): Node {
  for (const key of Object.keys(node)) delete node[key];
  return node;
}

/**
 * Whether lint takes a project: fields stand beside a `oneOf` of variants only,
 * and a limit a mutation sets never refuses a value a field lists.
 */
const isLinted = ({ schemas }: Project) =>
  Object.values(schemas)
    .flatMap((schema) => nodesIn(schema))
    .every((node) => {
      if (node.oneOf && node.properties) {
        const kinds = node.oneOf.map(
          (branch: Node) =>
            (branch.schema ? schemas[branch.schema] : branch).properties?.kind?.const,
        );
        if (kinds.includes(undefined) || new Set(kinds).size < kinds.length) return false;
      }
      return (node.mutations || []).every(({ mutate }: Node) => {
        const field = node.properties[Object.keys(mutate)[0].split(".")[1]];
        return field?.type === "string" && !field.enum;
      });
    });

const DELIVERED = { annotations: false, input: DEFAULT_SCHEMA_INPUT } as const;

/** A project's schemas as a datafile delivers them. */
const deliver = ({ schemas }: Project) =>
  Object.fromEntries(
    Object.entries(schemas).map(([key, schema]) => [
      key,
      toDatafileSchema(schema as Schema, { ...DELIVERED, schemasByKey: schemas as never }),
    ]),
  );

/** What the gate says of each schema, as `diff` asks it for one environment. */
function reasonsOf(before: Project, after: Project): Record<string, string[]> {
  const reads = {
    before: { variable: () => before.cap, feature: () => undefined },
    after: { variable: () => after.cap, feature: () => undefined },
  };
  const sides = sidesOf(deliver(before), deliver(after), (node) =>
    readsChanged(node, reads, undefined, {}),
  );
  return Object.fromEntries(
    Object.keys(after.schemas).map((key) => [
      key,
      [
        ...describeSchemaWidening(sides.before[key], sides.after[key], [], sides),
        ...weighReadWidening([sides.before[key], sides.after[key]], reads, undefined, {}).map(
          ({ reason }) => reason,
        ),
      ],
    ]),
  );
}

const validatorOf = (project: Project) => {
  const schemas = Object.fromEntries(
    Object.entries(deliver(project)).map(([key, schema]) => [
      key,
      { hash: key, ...(schema as object) },
    ]),
  );
  return createSchemas(
    createFeaturevisor({
      logLevel: "fatal",
      datafile: {
        schemaVersion: "4",
        revision: "1",
        segments: {},
        features: {},
        variables: { cap: { hash: "cap", ...project.cap } },
        schemas,
      } as never,
    }),
  );
};

/** A value for a schema, which its rules may refuse. */
function valueFor(random: Random, node: Node, schemas: Record<string, Node>): unknown {
  const { chance, pick } = random;
  if (node.schema) return valueFor(random, schemas[node.schema], schemas);
  if (node.oneOf) {
    const value = valueFor(random, pick(node.oneOf), schemas);
    if (!node.properties) return value;
    return {
      ...(value as Node),
      ...(valueFor(random, { ...node, oneOf: undefined }, schemas) as Node),
    };
  }
  if (node.type === "array")
    return Array.from({ length: random.below(3) }, () => valueFor(random, node.items, schemas));
  if (node.type === "object")
    return Object.fromEntries(
      Object.entries<Node>(node.properties)
        .filter(() => chance(0.8))
        .map(([key, field]) => [key, valueFor(random, field, schemas)]),
    );
  if (node.enum && chance(0.5)) return pick(node.enum);
  if ("const" in node && chance(0.5)) return node.const;
  return pick(VALUES);
}

/** The schemas one leads to, itself included. */
const REACHED: Record<string, string[]> = {
  one: ["one"],
  two: ["two", "one", "side"],
  form: ["form", "two", "one", "side"],
};

test("a value that passes since a change comes with a reason", () => {
  const random = createRandom(SEED);
  const missed: object[] = [];
  let widened = 0;
  for (let pair = 0; pair < PAIRS; pair++) {
    const before = projectOf(random);
    const after = copy(before);
    for (let count = 1 + random.below(2); count > 0; count--) edit(random, after);
    if (!isLinted(before) || !isLinted(after)) continue;
    const [was, now] = [before, after].map(validatorOf);
    const reasons = reasonsOf(before, after);
    for (const key of Object.keys(REACHED)) {
      const values = [
        ...VALUES,
        ...[before, after, before, after, before, after].flatMap(({ schemas }) => [
          valueFor(random, schemas[key], schemas),
          valueFor(random, schemas[key], schemas),
        ]),
      ];
      const passes = values.find((value) => !was.isValid(key, value) && now.isValid(key, value));
      if (passes === undefined) continue;
      widened++;
      if (REACHED[key].every((reached) => reasons[reached].length === 0))
        missed.push({ pair, key, value: passes, before, after });
    }
  }
  // The smallest is the quickest to read.
  missed.sort((one, two) => JSON.stringify(one).length - JSON.stringify(two).length);
  if (process.env.SHOW)
    console.log(widened, missed.length, JSON.stringify(missed.slice(0, 4), null, 1));
  expect(missed[0]).toBeUndefined();
  // Enough of the changes widen something for the above to mean much.
  expect(widened).toBeGreaterThan(PAIRS / 10);
});

/** A project with what decides nothing in another order, and other words. */
function rewritten(random: Random, project: Project): Project {
  const after = copy(project);
  for (const node of Object.values(after.schemas).flatMap((schema) => nodesIn(schema))) {
    if (node.oneOf)
      for (let count = node.oneOf.length; count > 0; count--) swap(random, node.oneOf);
    if (node.required) swap(random, node.required);
    if (node.enum) swap(random, node.enum);
    const written = copy(node);
    Object.assign(empty(node), Object.fromEntries(Object.entries(written).reverse()));
    if (node.issues) node.issues[0].message = "Not that one";
    if (!node.schema) node.messages = { type: "Something else" };
  }
  return after;
}

test("branches in another order, and other words, come with none", () => {
  const random = createRandom(SEED);
  for (let pair = 0; pair < PAIRS; pair++) {
    const before = projectOf(random);
    const after = rewritten(random, before);
    const reasons = reasonsOf(before, after);
    if (Object.values(reasons).some((each) => each.length > 0))
      throw new Error(JSON.stringify({ reasons, before, after }));
  }
});
