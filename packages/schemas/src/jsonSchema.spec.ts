/**
 * @jest-environment node
 *
 * The keywords come from JSON Schema, so Ajv, a validator of it that knows
 * nothing of Featurevisor, must find the same values invalid, at the same places
 * and for the same reasons. The shared cases in `conformance` record what this
 * package answers, right or wrong. This does not take its word.
 *
 * `translate` writes a schema as JSON Schema, and `read` a value as a schema
 * sees it, both from what the documentation says and without the package's code.
 * Run a longer one after changing the engine:
 *
 *   SEED=7 SCHEMAS=5000 npx jest --config jest.config.js --coverage=false jsonSchema
 */
import { createFeaturevisor } from "@featurevisor/sdk";
import Ajv, { type ErrorObject } from "ajv";

import { createSchemas } from "./index";
import { createRandom, plain, type Node } from "./randomSchemas.test-helper";

const SEED = Number(process.env.SEED || 1);
const SCHEMAS = Number(process.env.SCHEMAS || 150);
const VALUES = 10;

type Nodes = Record<string, Node>;
const isObject = (value: unknown): value is Node =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const { below, chance, pick } = createRandom(SEED);

// Schemas

const some = (keyword: string, value: unknown): Node => (chance(0.35) ? { [keyword]: value } : {});

const scalar = (): Node =>
  pick([
    () => ({
      type: "string",
      ...some("minLength", below(3)),
      ...some("maxLength", 1 + below(3)),
      ...some("pattern", pick(["^a", "b$", "^[a-c]+$"])),
    }),
    () => ({
      type: "integer",
      ...some("minimum", below(4) - 1),
      ...some("maximum", below(5)),
      ...some("multipleOf", 2),
    }),
    () => ({
      type: "number",
      ...some("exclusiveMinimum", below(3)),
      ...some("exclusiveMaximum", 1 + below(4)),
    }),
    () => ({ type: "boolean" }),
    () => ({ type: "string", enum: pick([["a"], ["a", "ab"], ["ab", "c"]]) }),
    () => ({
      enum: pick<unknown[]>([
        [1, "1", null],
        ["a", true],
        [0, false, ""],
        [[1], { a: 1 }],
      ]),
    }),
    () => ({ const: pick<unknown>(["a", 1, true, ["a"], { a: 1 }]) }),
    () => ({ schema: pick(["word", "count", "card"]) }),
  ])();

function object(depth: number, names: string[]): Node {
  const properties: Node = {};
  for (const name of names) if (chance(0.75)) properties[name] = field(depth - 1);
  const keys = Object.keys(properties);
  const node: Node = { type: "object", properties };
  if (chance(0.3)) node.additionalProperties = chance(0.5) ? true : field(0);
  if (chance(0.6)) node.required = keys.filter(() => chance(0.4));
  // Only an open object can require a key it does not list.
  if (node.additionalProperties && chance(0.3)) node.required = [...(node.required || []), "x"];
  if (keys.length > 1 && chance(0.3)) node.dependentRequired = { [keys[0]]: [keys[1]] };
  return node;
}

/** Whether a field holds one constant, its own or that of the schema it references. */
const holdsConstant = (node?: Node) => !!node && ("const" in node || node.schema === "card");

/** An object whose branches `kind` tells apart, by a constant written in place or in a schema of its own. */
function variants(depth: number): Node {
  const constants = pick<[Node, Node]>([
    [{ const: "card" }, { const: "bank" }],
    [{ schema: "card" }, { schema: "bank" }],
    [{ type: "string", const: "card" }, { schema: "bank" }],
    [{ schema: "card" }, { const: "bank" }],
    [{ const: 1 }, { const: 2 }],
    [{ const: true }, { const: false }],
  ]);
  const branches = constants.map((kind, index) => {
    const branch = object(depth, index ? ["a", "b"] : ["b", "c"]);
    branch.properties = { kind, ...branch.properties };
    if (chance(0.6)) branch.required = ["kind", ...(branch.required || [])];
    return branch;
  });
  // Lint refuses a second field that could tell them apart.
  if (branches.every(({ properties }) => holdsConstant(properties.b))) return variants(depth);
  const shared = chance(0.6) ? object(depth, ["s", "t"]) : { type: "object" };
  return { ...shared, oneOf: branches };
}

const list = (items: Node): Node => ({
  type: "array",
  items,
  ...some("minItems", below(3)),
  ...some("maxItems", 1 + below(2)),
  ...some("uniqueItems", true),
});

/** Shapes to choose from, which nothing tells apart. */
function shapes(): Node {
  const other = pick([scalar, () => list(scalar()), () => object(0, ["a", "b"])])();
  const first = scalar();
  // Lint refuses a choice listed twice.
  return JSON.stringify(first) === JSON.stringify(other) ? first : { oneOf: [first, other] };
}

function field(depth: number): Node {
  if (depth <= 0) return scalar();
  return pick([
    scalar,
    () => object(depth, ["a", "b", "c"]),
    () => variants(depth),
    () => list(field(depth - 1)),
    () => ({ schema: pick(["address", "tree", "way", "maybe"]) }),
    () => ({
      oneOf: [pick([() => object(depth, ["a", "b"]), () => list(scalar())])(), { const: null }],
    }),
    () => ({ oneOf: [{ const: "a" }, { const: 1 }, { const: "c" }] }),
    shapes,
  ])();
}

const drawSchemas = (): Nodes => ({
  word: { type: "string", minLength: 1 + below(2) },
  count: { type: "integer", minimum: 0 },
  card: { type: "string", const: "card" },
  bank: { type: "string", const: "bank" },
  address: object(1, ["a", "b"]),
  tree: {
    type: "object",
    properties: { a: scalar(), kids: { type: "array", items: { schema: "tree" } } },
    required: ["a"],
  },
  way: variants(1),
  maybe: { oneOf: [{ schema: "address" }, { const: null }] },
  form: object(3, ["a", "b", "c", "d"]),
});

// What a node is, as the documentation says it

const follow = (node: Node, schemas: Nodes): Node =>
  node.schema ? follow(schemas[node.schema], schemas) : node;

const isNullable = (node: Node) => node.oneOf?.length === 2 && node.oneOf[1].const === null;
const isVariants = (node: Node) => !!node.oneOf?.every((each: Node) => each.properties?.kind);
const isChoices = (node: Node, schemas: Nodes) =>
  !!node.oneOf?.every((each: Node) => "const" in follow(each, schemas));

/** The types of value a node takes, each one once. */
const kindsOf = (node: Node): string[] => {
  if (node.type) return [node.type === "integer" ? "number" : node.type];
  const kindOf = (value: unknown) =>
    value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
  return [...new Set<string>((node.enum || [node.const]).map(kindOf))];
};

const constantOf = (branch: Node, schemas: Nodes) => follow(branch.properties.kind, schemas).const;
const branchFor = (node: Node, value: Node, schemas: Nodes): Node | undefined =>
  node.oneOf.find((each: Node) => constantOf(each, schemas) === value.kind);

/** The object a value of variants is: the shared fields with those of the branch, if it says which. */
const settled = (node: Node, branch: Node | undefined): Node => ({
  type: "object",
  properties: { ...node.properties, ...branch?.properties },
  required: [...new Set(["kind", ...(node.required || []), ...(branch?.required || [])])],
  dependentRequired: { ...node.dependentRequired, ...branch?.dependentRequired },
  additionalProperties: branch ? (branch.additionalProperties ?? node.additionalProperties) : true,
});

/**
 * A value without what is not there: a field of a variant it does not say it
 * is, and an optional object that holds nothing.
 */
function read(written: Node, value: unknown, schemas: Nodes): unknown {
  let node = follow(written, schemas);
  if (isNullable(node)) return value === null ? null : read(node.oneOf[0], value, schemas);
  if (Array.isArray(value))
    return node.items ? value.map((each) => read(node.items, each, schemas)) : value;
  if (!isObject(value)) return value;
  const others = isVariants(node)
    ? node.oneOf.flatMap((each: Node) => Object.keys(each.properties))
    : [];
  if (isVariants(node)) node = settled(node, branchFor(node, value, schemas));
  if (!node.properties) return value;
  const result: Node = {};
  for (const [key, given] of Object.entries(value)) {
    const own = node.properties[key];
    if (!own && key !== "kind" && others.includes(key)) continue;
    const open = isObject(node.additionalProperties) ? node.additionalProperties : {};
    result[key] = read(own || open, given, schemas);
  }
  const { dependentRequired = {}, required = [] } = node;
  for (const [key, own] of Object.entries<Node>(node.properties)) {
    const held = follow(own, schemas);
    const holds =
      held.type === "object" ||
      (isNullable(held) && follow(held.oneOf[0], schemas).type === "object");
    if (!holds || !isObject(result[key]) || Object.keys(result[key]).length > 0) continue;
    // The field that asks for another comes before it here, so what is not there is gone already.
    const asked = Object.keys(dependentRequired).some(
      (by) => result[by] !== undefined && dependentRequired[by].includes(key),
    );
    if (!required.includes(key) && !asked) delete result[key];
  }
  return result;
}

const PLAIN = ["type", "enum", "const", "pattern", "multipleOf", "required"]
  .concat(["minLength", "maxLength", "minItems", "maxItems"])
  .concat(["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"]);

/** A node as JSON Schema: objects are closed, and one with variants is what its constant says. */
function translate(node: Node, schemas: Nodes): Node | boolean {
  const write = (each: Node) => translate(each, schemas);
  if (node.schema) return { $ref: `#/definitions/${node.schema}` };
  if (isChoices(node, schemas))
    return { enum: node.oneOf.map((each: Node) => follow(each, schemas).const) };
  if (isVariants(node)) {
    const says = (value: unknown) => ({
      properties: { kind: { const: value } },
      required: ["kind"],
    });
    const constants = node.oneOf.map((each: Node) => constantOf(each, schemas));
    return {
      type: "object",
      properties: { kind: { enum: constants } },
      allOf: [
        ...node.oneOf.map((each: Node, index: number) => ({
          if: says(constants[index]),
          then: write(settled(node, each)),
        })),
        { if: { not: { anyOf: constants.map(says) } }, then: write(settled(node, undefined)) },
      ],
    };
  }
  if (node.oneOf) {
    // Where no two branches take a value of one type, its type says which one judges it.
    const kinds: string[][] = node.oneOf.map((each: Node) => kindsOf(follow(each, schemas)));
    if (new Set(kinds.flat()).size < kinds.flat().length) return { oneOf: node.oneOf.map(write) };
    return node.oneOf.reduceRight(
      (rest: Node, each: Node, index: number) => ({
        if: { type: kinds[index] },
        then: write(each),
        else: rest,
      }),
      { oneOf: [false, false] },
    );
  }
  const result: Node = {};
  for (const keyword of PLAIN) if (node[keyword] !== undefined) result[keyword] = node[keyword];
  if (node.items) result.items = write(node.items);
  // Apart from `items`, whose type Ajv otherwise takes every item to have.
  if (node.uniqueItems) result.allOf = [{ uniqueItems: true }];
  if (node.properties) {
    const { additionalProperties = false } = node;
    result.properties = Object.fromEntries(
      Object.entries<Node>(node.properties).map(([key, each]) => [key, write(each)]),
    );
    result.additionalProperties = isObject(additionalProperties)
      ? write(additionalProperties)
      : additionalProperties;
  }
  if (node.dependentRequired) result.dependencies = node.dependentRequired;
  return result;
}

// Values

const anything = () =>
  pick<unknown>(["", "a", "ab", "abc", "c", "card", "bank", 0, 1, 2, 3, 1.5, -1]);
const ODD = [true, false, null, ["a"], [1], { a: 1 }, {}];

function valueFor(written: Node, schemas: Nodes, depth: number): unknown {
  if (chance(0.08)) return chance(0.5) ? anything() : pick<unknown>(ODD);
  const node = follow(written, schemas);
  if (node.oneOf && !isVariants(node)) return valueFor(pick(node.oneOf), schemas, depth);
  if ("const" in node) return node.const;
  if (node.enum) return pick(node.enum);
  if (node.type === "string") return pick(["a", "ab", "abc", "b", ""]);
  if (node.type === "integer") return below(5);
  if (node.type === "number") return pick([0, 0.5, 1, 2, 3.5]);
  if (node.type === "boolean") return chance(0.5);
  if (node.type === "array")
    return Array.from({ length: below(4) }, () => valueFor(node.items, schemas, depth - 1));
  const branch = isVariants(node) ? pick<Node>(node.oneOf) : undefined;
  const required = [...(node.required || []), ...(branch?.required || [])];
  const value: Node = {};
  for (const [key, each] of Object.entries<Node>({ ...node.properties, ...branch?.properties }))
    if (depth > 0 && chance(required.includes(key) ? 0.95 : 0.6))
      value[key] = valueFor(each, schemas, depth - 1);
  if (chance(0.15)) value[pick(["x", "a", "b", "c"])] = anything();
  return value;
}

// Issues

/** Where Ajv finds a value invalid and why, in this package's words. */
function errorsOf(errors: ErrorObject[]): string[] {
  const at = (...keywords: string[]) =>
    errors.filter((each) => keywords.includes(each.keyword)).map((each) => each.dataPath);
  // Where no shape fits, what each of them has against the value says nothing.
  const shapeless = at("oneOf");
  // A value that is none of the choices, or of another type, is told that alone.
  const chosen = at("enum", "const");
  const mistyped = at("type");
  return errors
    .filter(({ keyword, dataPath }) => {
      if (keyword === "oneOf") return true;
      if (keyword === "if") return false;
      if (shapeless.some((path) => dataPath === path || dataPath.startsWith(`${path}/`)))
        return false;
      if (chosen.includes(dataPath)) return keyword === "enum" || keyword === "const";
      return keyword === "type" || !mistyped.includes(dataPath);
    })
    .map(({ keyword, dataPath, params }) => {
      const { missingProperty, additionalProperty } = params as Record<string, string | undefined>;
      const key = missingProperty ?? additionalProperty;
      const code = keyword === "dependencies" ? "required" : keyword;
      return `${dataPath}${key === undefined ? "" : `/${key}`} ${code}`;
    });
}

const sorted = (issues: string[]) => [...new Set(issues)].sort();

function handleOf(schemas: Nodes) {
  const delivered = Object.entries(schemas).map(([key, node]) => [key, { hash: key, ...node }]);
  const datafile = {
    schemaVersion: "4",
    revision: "1",
    segments: {},
    features: {},
    schemas: Object.fromEntries(delivered),
  };
  return createSchemas(createFeaturevisor({ datafile, logLevel: "fatal" })).get("form");
}

test("a value is as valid as JSON Schema says, at the same places and for the same reasons", () => {
  const differences: object[] = [];
  const asked = { valid: 0, invalid: 0 };
  for (let round = 0; round < SCHEMAS; round++) {
    const schemas = drawSchemas();
    const definitions = Object.fromEntries(
      Object.entries(schemas).map(([key, node]) => [key, translate(node, schemas)]),
    );
    const accepts = new Ajv({ allErrors: true, jsonPointers: true }).compile({
      definitions,
      $ref: "#/definitions/form",
    });
    const handle = handleOf(schemas);
    for (let index = 0; index < VALUES; index++) {
      const value = valueFor({ schema: "form" }, schemas, 5);
      const seen = read({ schema: "form" }, value, schemas);
      const theirs = accepts(seen) ? [] : sorted(errorsOf(accepts.errors!));
      const { value: given, issues = [] } = handle.validate(plain(value)) as {
        value?: unknown;
        issues?: { path: unknown[]; code: string }[];
      };
      const ours = sorted(
        issues.map(({ path, code }) => `${path.map((part) => `/${part}`).join("")} ${code}`),
      );
      asked[theirs.length ? "invalid" : "valid"]++;
      if (
        JSON.stringify([ours, given]) !== JSON.stringify([theirs, theirs.length ? undefined : seen])
      )
        differences.push({ schemas, value, theirs, ours, given, seen });
    }
  }

  expect(differences.slice(0, 1)).toEqual([]);
  // Both are asked about often enough to mean something.
  expect(Math.min(asked.valid, asked.invalid)).toBeGreaterThan(SCHEMAS);
});
