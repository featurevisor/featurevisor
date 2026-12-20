import type { Metadata } from "./metadata";
import type { Tag, VariableMutations } from "./feature";
import type { Conditions, ValueFrom } from "./condition";
import type { VariableMutationOperation, VariableMutationPathPart } from "./variable";
export type SchemaKey = string;

export type ObjectValue = { [key: string]: Value };
export type Value =
  | null
  | boolean
  | string
  | number // covers integer and number
  // | Date // @TODO: support in future
  | ObjectValue
  | Value[];

export type SchemaType = "boolean" | "string" | "integer" | "number" | "object" | "array";

/** Semantic string formats. `semver` is Featurevisor's portable version grammar. */
/**
 * What text a string holds: a day such as `2026-01-31`, a timestamp, a version,
 * an identifier, an address for mail, or one for the web.
 */
export type SchemaFormat = "date" | "date-time" | "email" | "semver" | "uri" | "uuid";

/**
 * Messages for a schema node's issues. A text value is a message template for
 * one of the node's own issues, keyed by its code, such as `minLength`. A map
 * is a field of the node, such as `email`, holding that field's messages the
 * same way. `"[]"` holds the messages of an array's items, and `"*"` those of
 * an object's values that `additionalProperties` allows.
 */
export interface SchemaMessages {
  [codeOrField: string]: string | SchemaMessages;
}

/**
 * Values beside a node's rules, for forms and anything else that presents a
 * schema, which validation never reads. `title`, `default`, `examples`,
 * `readOnly`, `deprecated`, `order` and `options` are built in, and a schema's
 * `annotationsSchema` declares the rest.
 */
export interface SchemaAnnotations {
  /** A field's or a form's name for people. */
  title?: string;
  /** The value a form starts with, checked against the field's own rules. Validation never fills it in. */
  default?: Value;
  /** Values the field could hold, each checked against its own rules. */
  examples?: Value[];
  /** The field is shown and not changed here, such as in a record that is locked. Its value still validates. */
  readOnly?: boolean;
  /** The field is on its way out, so nothing new should fill it in. */
  deprecated?: boolean;
  /** The order of an object's fields. Fields it leaves out come last. */
  order?: string[];
  /** Beside an `enum`: what each choice carries, keyed by its value, or a value's JSON text. */
  options?: { [value: string]: { [name: string]: Value } };
  [name: string]: Value | undefined;
}

/**
 * Rules that change when conditions match, as authored: `mutate` changes the
 * node it sits on, in the notation global variable overrides use. Every
 * mutation whose conditions match applies, in order. A mutation's own
 * `mutations` are checked only once it matches, and apply after it.
 */
export interface SchemaMutation {
  /** Unique across the node's mutations, nested ones included. */
  key: string;
  description?: string;
  /** Context attributes, segments, features and variables, and `input` leaves over the value validated. */
  conditions: Conditions;
  /** What it changes. A mutation with nested `mutations` can leave it out, to group them. */
  mutate?: VariableMutations;
  /** Mutations checked only once this one matches, applied after its own `mutate`. */
  mutations?: SchemaMutation[];
}

/**
 * An operation of a schema's mutation: those of variable overrides, and
 * `tighten`, which keeps the stricter of a limit and the value given.
 */
export type SchemaMutationOperation =
  | VariableMutationOperation
  | { op: "tighten"; path: VariableMutationPathPart[]; value: Value };

/** A mutation as a datafile carries it, with `mutate` compiled into operations. */
export interface DatafileSchemaMutation {
  key: string;
  conditions: Conditions;
  operations: SchemaMutationOperation[];
}

/** A value outside the schema: an attribute, a global variable, or a feature's variable. */
export type SchemaSource = Exclude<ValueFrom, { input: string }>;

/**
 * An entry of a table by a key: the table is a source that holds a map, or a
 * map written in place, and the key a source, or a field of the object around
 * the one that looks it up.
 */
export interface SchemaLookup {
  lookup: SchemaSource | { table: { [key: string]: Value } };
  key: SchemaSource | { input: string };
}

/**
 * A value read when validating, in place of one written in the schema. In a
 * schema file and in a datafile, a field's bounds, lengths, counts and `enum`
 * can each be one, and so can its `default` annotation, though `Schema` types
 * them as the literals a variable's schema and lint's own checks hold.
 * `ifMissing` says what a keyword does when there is none: `fail` every value,
 * the default, `skip` the keyword, or use a `value` instead.
 */
export type SchemaRead = (SchemaSource | SchemaLookup) & {
  ifMissing?: "fail" | "skip" | { value: Value };
};

/**
 * An issue an object reports when its conditions match, as authored: after
 * the node's own rules, unless an issue of shape sits at or inside its `path`,
 * or anywhere in the node for an entry without one, or at or inside a field
 * its conditions read. Its conditions say when a value fails, so one meant
 * for some users joins their condition and its check with `and`.
 */
export interface SchemaIssueEntry {
  /** Unique across the node's issues, nested ones included, and the issue's `params.refine`. */
  key: string;
  description?: string;
  /** Context attributes, segments, features and variables, and `input` leaves over the value validated. */
  conditions: Conditions;
  /**
   * The field the issue belongs to, by dots relative to the node, or the node
   * itself when absent. A list reports the issue at each of its fields, with
   * the same key, as one entry per path in a datafile.
   */
  path?: string | string[];
  /** Values the message can show beside `refine` and `title`, by name, such as `{price}`. */
  params?: SchemaIssueParams;
  /** The schema's message for the issue, as a template. An entry with nested `issues` can leave it out, to group them. */
  message?: string;
  /** Entries checked only once this one's conditions match, each joining them with its own. */
  issues?: SchemaIssueEntry[];
}

/**
 * One of an `issues` entry's params: a literal, such as `class: deferred`, or a
 * value read when the entry reports and left out when there is none: a field
 * of the entry's node by dots, a source outside the schema, or a lookup.
 */
export type SchemaIssueParam =
  | string
  | number
  | boolean
  | { input: string }
  | SchemaSource
  | SchemaLookup;

/** An `issues` entry's params, by name. */
export interface SchemaIssueParams {
  [name: string]: SchemaIssueParam;
}

/**
 * An issue entry as a datafile carries it: flat, with its conditions joined
 * with those of the entries it was nested in, and written as features' are.
 */
export interface DatafileSchemaIssueEntry {
  key: string;
  conditions: Conditions;
  path?: string;
  params?: SchemaIssueParams;
  message: string;
}

/**
 * A schema's mutations by environment, as features' rules are: at the root of
 * a schema in a project with environments, which may instead list them once
 * for every environment. An environment without a list uses the list of the
 * one it inherits from, and `[]` means none.
 */
export interface SchemaMutationsByEnvironment {
  [environment: string]: SchemaMutation[];
}

/** A schema's issues by environment, at its root, as its mutations can be. */
export interface SchemaIssuesByEnvironment {
  [environment: string]: SchemaIssueEntry[];
}

/** The schema each environment embeds, by key, at the root of a schema in a project with environments. */
export interface SchemaEmbed {
  [environment: string]: SchemaKey;
}

// adapted JSON Schema for Featurevisor
export interface Schema {
  // Basic metadata
  description?: string;
  promotable?: boolean;
  /** Only at the root of a schema definition, never in a nested schema */
  metadata?: Metadata;
  /** Only at the root. Tag based targets deliver the schema in their datafiles. */
  tags?: Tag[];
  /**
   * Only at the root, in a project with environments: the schema each
   * environment uses, copied into this one when its datafiles are built. A
   * schema that embeds holds no rules of its own, only `description`, `tags`,
   * `metadata` and `promotable`. An environment without an entry uses the one
   * it inherits from.
   */
  embed?: SchemaEmbed;
  /** Only at the root: what this file's `annotations` hold, as one object schema, inline or by reference. */
  annotationsSchema?: Schema;
  /**
   * What each of this node's choices carries, as one object schema, inline or
   * by reference. It goes beside the choices, on a node with an `enum` or a
   * `oneOf` of consts, and nothing inherits it.
   */
  optionSchema?: Schema;
  // General validation keywords
  type?: SchemaType;
  enum?: Value[];
  const?: Value;

  // Numeric validation keywords (when type is "integer" or "number")
  maximum?: number;
  minimum?: number;
  /** A number the value stays below, and never equals. */
  exclusiveMaximum?: number;
  /** A number the value stays above, and never equals. */
  exclusiveMinimum?: number;
  /** An integer the value divides by evenly, for `type: integer` only. */
  multipleOf?: number;

  // String validation keywords (when type is "string")
  maxLength?: number;
  minLength?: number;
  pattern?: string;
  format?: SchemaFormat;

  // Array validation keywords (when type is "array")
  items?: Schema;
  maxItems?: number;
  minItems?: number;
  uniqueItems?: boolean;

  // Object validation keywords
  required?: string[];
  /** Keys required once another is there, such as `street: [city, postcode]`. */
  dependentRequired?: { [key: string]: string[] };
  properties?: { [key: string]: Schema };
  /** A schema for every key not in `properties`, or `true` for any key with any value. */
  additionalProperties?: Schema | true;

  // How a value is read before the rules see it, which never changes the value itself
  /**
   * On a field in `properties`: it does not apply, so nothing about it is
   * judged, other rules read it as absent, and a form leaves it out of what it
   * sends. Usually set by a mutation.
   */
  excluded?: boolean;
  /**
   * On a field that holds one value: whether `null`, `NaN`, and text that is
   * empty or all white space are `absent`, as if the field were not there, or a
   * `value` like any other. The project's `schemaInput` sets it where a field
   * does not.
   */
  blank?: "absent" | "value";
  /** On text: the rules read it, and a form sends it, without the white space around it. */
  trim?: boolean;

  // when referencing another Schema by name
  schema?: SchemaKey;

  // value must match exactly one branch
  oneOf?: Schema[];

  /** Messages for this node's issues and its fields' issues. */
  messages?: SchemaMessages;

  /** Values beside the rules, for forms and tools, which validation never reads. */
  annotations?: SchemaAnnotations;

  /**
   * Changes to this node's rules when conditions match, at validation time. A
   * list applies in every environment. At a schema's root in a project with
   * environments, a list per environment instead. A datafile carries them
   * compiled, as `DatafileSchema` types them.
   */
  mutations?: SchemaMutation[] | SchemaMutationsByEnvironment;

  /**
   * Issues an object reports when their conditions match, after its own rules.
   * A list applies in every environment. At a schema's root in a project with
   * environments, a list per environment instead.
   */
  issues?: SchemaIssueEntry[] | DatafileSchemaIssueEntry[] | SchemaIssuesByEnvironment;
}

/**
 * A schema as a datafile carries it, in its `schemas` section: the rules,
 * messages and annotations as authored, `schema` references resolving by key
 * in the same datafile, without `description`, `metadata`, `promotable`,
 * `tags` and the vocabularies, and with a `hash` that covers every schema it
 * references. A target with `includeAnnotations: false` leaves annotations out.
 */
export type DatafileSchema = Omit<
  Schema,
  | "description"
  | "metadata"
  | "promotable"
  | "tags"
  | "annotationsSchema"
  | "optionSchema"
  | "embed"
  | "mutations"
  | "issues"
> & {
  hash?: string;
  /** The environment's list, compiled, with the mutations that always apply already applied. */
  mutations?: DatafileSchemaMutation[];
  /** The environment's list, flat. */
  issues?: SchemaIssueEntry[] | DatafileSchemaIssueEntry[];
};
