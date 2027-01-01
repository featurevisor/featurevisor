import type { ExtensionEvaluation } from "@featurevisor/sdk";
import type { Context } from "@featurevisor/types";

import type { StandardSchemaV1 } from "./standard.js";

/** The code of an issue: the name of the keyword that failed, so a message keys by the rule it explains. */
export type IssueCode =
  | "type"
  | "const"
  | "enum"
  | "minimum"
  | "maximum"
  | "exclusiveMinimum"
  | "exclusiveMaximum"
  | "multipleOf"
  | "minLength"
  | "maxLength"
  | "pattern"
  | "format"
  | "minItems"
  | "maxItems"
  | "uniqueItems"
  | "required"
  | "additionalProperties"
  | "oneOf"
  | "refine"
  | "refineError"
  | "schemaNotFound";

/** A path segment: an object key, or an array index. */
export type PathKey = string | number;

/**
 * Why a schema's evaluation answered as it did: its rules passed, failed, or the
 * datafile has no such schema. An evaluation that failed, such as one whose
 * mutation's conditions read a dependency cycle, answers `error`.
 */
export type SchemaEvaluationReason = "valid" | "invalid" | "schema_not_found";

/**
 * What a schema's evaluation tells modules about a validation of its rules,
 * never a value and never a message, since either can carry what people typed.
 * Checks in code run after the evaluation, so they are not in it.
 */
export interface SchemaEvaluationDetails {
  valid: boolean;
  /** Names the rules that answered, so versions of a schema can be compared. */
  hash?: string;
  /**
   * Each issue by its path, its code, the key of the `issues` entry that
   * reported it, and the mutation that set its rule.
   */
  issues: Array<{
    path: ReadonlyArray<PathKey>;
    code: IssueCode;
    refine?: string;
    mutation?: string;
  }>;
}

/** A validation of a schema's rules, as modules see it in `afterEvaluation` and `observeEvaluation`. */
export type SchemaEvaluation = ExtensionEvaluation<
  "schema",
  SchemaEvaluationReason,
  SchemaEvaluationDetails
>;

declare module "@featurevisor/sdk" {
  interface ExtensionEvaluations {
    schema: SchemaEvaluation;
  }
  interface FeaturevisorExtensions {
    schemas: Schemas;
  }
}

/** One problem with a value, as Standard Schema reports it, with what an application needs to word it. */
export interface SchemaIssue extends StandardSchemaV1.Issue {
  readonly message: string;
  readonly path: ReadonlyArray<PathKey>;
  /** The keyword that failed, such as `minLength`. */
  readonly code: IssueCode;
  /** The keyword's value under its own name, and what was found, such as `{ minLength: 2, length: 1 }`. */
  readonly params: Readonly<Record<string, unknown>>;
  /** The key of the schema validated, such as `signUp`. */
  readonly schema: string;
  /** The key of the mutation that set or changed the rule that failed, when one did. */
  readonly mutation?: string;
}

export interface SchemaSuccess<T> {
  readonly value: T;
  readonly issues?: undefined;
}

export interface SchemaFailure {
  readonly issues: ReadonlyArray<SchemaIssue>;
}

/** A Standard Schema result: the value as the rules read it, which is the one given where they read all of it as it is, or the issues found. */
export type SchemaResult<T> = SchemaSuccess<T> | SchemaFailure;

/** What a message function gets besides the issue's params. */
export interface MessageInfo {
  readonly context: Context;
}

/** A message template such as `Use at least {minLength} characters`, or a function of the params. */
export type Message =
  | string
  | ((params: Readonly<Record<string, unknown>>, info: MessageInfo) => string);

/** Messages for every schema, per issue code. */
export type CodeMessages = Partial<Record<IssueCode, Message>>;

/**
 * Messages for one form, in the shape a schema's `messages` take: a message per
 * code for a field, and a map per field, with `"[]"` for array items and `"*"`
 * for the values of an object that allows any key.
 */
export interface FieldMessages {
  [codeOrField: string]: Message | FieldMessages;
}

export interface SchemasOptions {
  /** A message per issue code, for every schema, used where neither a form nor a schema words the issue. */
  messages?: CodeMessages;
  /**
   * The last step for every issue, with the chosen message and the context,
   * for translating. The issue names the mutation that set or changed its
   * rule, when one did. Returning `undefined` keeps the chosen message. A
   * message a schema holds is text or a key, as a project writes them, and this
   * is where a key becomes text.
   */
  translate?: (issue: SchemaIssue, info: MessageInfo) => string | undefined;
  /**
   * Whether `f.getExtension("schemas")` finds this instance. The first one made
   * on an SDK instance, or on a child, takes the name while it is free. `true`
   * takes it from whichever has it, and `false` leaves it alone.
   */
  register?: boolean;
}

/** What a check in code gets besides the value at its path. */
export interface CheckInfo<TInput> {
  /**
   * The value the handle validates: the whole value for the schema's handle,
   * and the field's value for a field's handle, such as `field("city")`,
   * which runs only the checks that read no other field. A field of a view
   * from the schema's root, such as `withInput(values).field("city")`, gets
   * the whole input. It is read as the rules read it: without fields that are
   * excluded or blank, and with text trimmed where the schema says, as the
   * value checked is.
   */
  readonly input: TInput;
  /** The context validation uses: the instance's, with any given to `validate` merged over it. */
  readonly context: Context;
  /** Aborted when the validation is, so a check can hand it to `fetch`. */
  readonly signal: AbortSignal;
}

/** What an option source's `search` gets besides the query. */
export interface SearchInfo<TInput> {
  /** The values typed so far, from the handle's `withInput`, read as a check's are, or undefined without them. */
  readonly input: TInput | undefined;
  /** The instance's context, with any given to `search` merged over it. */
  readonly context: Context;
  /** Aborted when the search is, so a source can hand it to `fetch`. */
  readonly signal: AbortSignal;
}

type Primitive = string | number | boolean | bigint | symbol | null | undefined;

/** One level less, so field paths of a recursive type end. */
type Shallower = [never, 0, 1, 2, 3, 4, 5, 6];

type IsUnion<T, U = T> = T extends unknown ? ([U] extends [T] ? false : true) : never;

/** Whether a union of objects is of variants: they share a field whose values differ, such as `method`. */
type AreVariants<T, K extends keyof T = keyof T> = true extends (
  K extends unknown ? IsUnion<T[K]> : never
)
  ? true
  : false;

/**
 * The object or array `field` steps into, a nullable one's own, and each
 * variant of a union in turn. Never for a leaf, or for any other `oneOf`, where
 * `field` stops.
 */
type Steppable<T> = [T] extends [Primitive]
  ? never
  : true extends IsUnion<Exclude<T, null>>
    ? AreVariants<Exclude<T, null>> extends true
      ? // Inferred, so a component generic over its values never works out every variant it could have.
        Exclude<T, null> extends infer Variant extends object
        ? Variant
        : never
      : never
    : T extends object
      ? T
      : never;

/** An object's own keys, without its index signature. */
type KnownKeys<T> = keyof {
  [K in keyof T as string extends K ? never : number extends K ? never : K]: unknown;
} &
  string;

type Join<Prefix extends string, Step extends string> = Prefix extends ""
  ? Step
  : Step extends `[${string}`
    ? `${Prefix}${Step}`
    : `${Prefix}.${Step}`;

/**
 * A key as a path writes it: by itself, or quoted in brackets where a path
 * would read it otherwise, `labels["member.joined"]`. Digits can be either,
 * since only some read as an index.
 */
type KeyStep<K extends string> = K extends
  | ""
  | "*"
  | `${string}.${string}`
  | `${string}[${string}`
  | `${string}]${string}`
  ? `["${K}"]`
  : K extends `${number}`
    ? K | `["${K}"]`
    : K;

interface FieldEntry<P extends string, V> {
  path: P;
  value: V;
}

/** Every field path below a value, each with the type of the value there. */
type FieldEntries<T, P extends string, D extends number> =
  | (P extends "" ? never : FieldEntry<P, T>)
  | ([D] extends [never] ? never : StepEntries<Steppable<T>, P, Shallower[D]>);

type StepEntries<C, P extends string, D extends number> = [C] extends [never]
  ? never
  : C extends readonly (infer Item)[]
    ?
        | FieldEntries<Exclude<Item, undefined>, Join<P, `${number}`>, D>
        | FieldEntries<Exclude<Item, undefined>, Join<P, `[${number}]`>, D>
        | FieldEntries<Exclude<Item, undefined>, Join<P, "[]">, D>
    :
        | {
            [K in KnownKeys<C>]-?: FieldEntries<
              Exclude<K extends keyof C ? C[K] : never, undefined>,
              Join<P, KeyStep<K>>,
              D
            >;
          }[KnownKeys<C>]
        | (string extends keyof C
            ? unknown extends C[string]
              ? never
              :
                  | FieldEntries<Exclude<C[string], undefined>, Join<P, "*">, D>
                  | FieldEntries<Exclude<C[string], undefined>, Join<P, string>, D>
                  | FieldEntries<Exclude<C[string], undefined>, Join<P, `["${string}"]`>, D>
            : never);

/**
 * The field paths `field` takes for a value of type `T`, such as `address.city`,
 * `items.0.name`, `items[0].name`, `items[].name` or `labels.*`, typed like
 * React Hook Form's field names, with a key a path would read otherwise
 * quoted, `labels["member.joined"]`. Any string when `T` is unknown.
 */
export type FieldPath<T> = unknown extends T ? string : FieldEntries<T, "", 6>["path"];

/** A key's text up to the next dot or bracket, and what is left after it. */
type KeyRun<P extends string, Key extends string = ""> = P extends `${infer C}${infer Rest}`
  ? C extends "." | "["
    ? [Key, P]
    : KeyRun<Rest, `${Key}${C}`>
  : [Key, ""];

/** A literal path's steps, as `field` reads them: keys, indexes, `[]`, `*` and quoted keys. */
type PathSteps<P extends string, Steps extends string[] = []> = P extends ""
  ? Steps
  : P extends `.${infer Rest}`
    ? PathSteps<Rest, Steps>
    : P extends `["${infer Key}"]${infer Rest}`
      ? PathSteps<Rest, [...Steps, Key]>
      : P extends `['${infer Key}']${infer Rest}`
        ? PathSteps<Rest, [...Steps, Key]>
        : P extends `[${infer Inside}]${infer Rest}`
          ? PathSteps<Rest, [...Steps, Inside extends "" ? "[]" : Inside]>
          : KeyRun<P> extends [infer Key extends string, infer Rest extends string]
            ? PathSteps<Rest, [...Steps, Key]>
            : Steps;

/** What one step leads to in a value, or never for a step into text, a number or another leaf. */
type StepInto<T, Step extends string> = T extends readonly (infer Item)[]
  ? Step extends "[]" | `${number}`
    ? Item
    : never
  : T extends Primitive
    ? never
    : T extends object
      ? Step extends KnownKeys<T>
        ? T[Step & keyof T]
        : string extends keyof T
          ? T[string & keyof T]
          : never
      : never;

/** What a literal path leads to in a value, step by step, or never where a step goes into a leaf. */
type ValueThrough<T, Steps extends string[]> = Steps extends [
  infer Step extends string,
  ...infer Rest extends string[],
]
  ? ValueThrough<StepInto<Exclude<T, null | undefined>, Step>, Rest>
  : T;

/**
 * A path `field` takes, checked step by step where its type is known, so a
 * key that holds a dot, written unquoted, such as `labels.member.joined` where
 * `member.joined` is a key, is refused, since its second step goes into a leaf.
 */
export type CheckedPath<T, P extends string> = unknown extends T
  ? P
  : [ValueThrough<T, PathSteps<P>>] extends [never]
    ? never
    : P;

/** The type of the value at a field path of `T`. */
export type FieldValue<T, P extends string> = unknown extends T
  ? unknown
  : FieldEntries<T, "", 6> extends infer E
    ? E extends FieldEntry<infer EP, infer V>
      ? P extends EP
        ? V
        : never
      : never
    : never;

/**
 * What a check in code answers: `true` when the value passes, `false` when it
 * fails, or `{ params }`, a failure whose params its message fills in, such as
 * the slug that is taken.
 */
export type CheckAnswer = boolean | { readonly params: Readonly<Record<string, unknown>> };

/** A check's answer, now or as a promise. */
export type CheckResult = CheckAnswer | Promise<CheckAnswer>;

interface RefinementBase<TInput> {
  /** Names the check in its issue's params, `{ refine: key }`. */
  key: string;
  /** Other fields whose issues hold the check back too, such as `items` for a total. */
  reads?: ReadonlyArray<FieldPath<TInput>>;
  /** Its own message, which wins over every other, with the issue's params filled in. */
  message?: string;
}

/** A check of the whole value. */
type RootRefinement<TInput, TResult> = RefinementBase<TInput> & {
  path?: "";
  /**
   * Returns true when the value passes, false or `{ params }` when it fails, or
   * a promise of one. A handle may hold checks that answer now beside some
   * that answer later.
   */
  check: (value: TInput, info: CheckInfo<TInput>) => TResult | CheckAnswer;
};

/** A check of one field, whose value is typed by its path. */
type FieldRefinement<TInput, P, TResult> = P extends string
  ? RefinementBase<TInput> & {
      /**
       * The field it checks, as `field` takes it, such as `username` or
       * `contacts[].email`, which checks every item.
       */
      path: P;
      /** Returns true when the value passes, false or `{ params }` when it fails, or a promise of one. */
      check: (value: FieldValue<TInput, P>, info: CheckInfo<TInput>) => TResult | CheckAnswer;
    }
  : never;

/** A check whose value's type is not known. */
type UntypedRefinement<TInput, TResult> = RefinementBase<unknown> & {
  /**
   * The field it checks, as `field` takes it, such as `username` or `contacts[].email`,
   * which checks every item. Without one, the check gets the whole value.
   */
  path?: string;
  /** Returns true when the value passes, false or `{ params }` when it fails, or a promise of one. */
  check: (value: any, info: CheckInfo<TInput>) => TResult | CheckAnswer;
};

/** An option a source gives: a value alone, or with its title and what else it carries. */
export type SourceOption<TValue = unknown> =
  | TValue
  | { readonly value: TValue; readonly title?: string; readonly [field: string]: unknown };

/** What a source's `search` returns, at once or later. */
type SearchResult<TValue> =
  | ReadonlyArray<SourceOption<TValue>>
  | Promise<ReadonlyArray<SourceOption<TValue>>>;

interface OptionSourceBase<TInput> {
  /** Names the source in its issues' params, `{ optionSource: key }`. */
  key: string;
  /**
   * Other fields whose issues hold the lookup back, and whose values a search
   * depends on, such as `country` for cities.
   */
  reads?: ReadonlyArray<FieldPath<TInput>>;
  /** Its own message when `lookup` finds nothing, which wins over every other. */
  message?: string;
}

/** A source for one field, whose values are typed by its path. */
type FieldOptionSource<TInput, P> = P extends string
  ? OptionSourceBase<TInput> & {
      /** The field, as `field` takes it, such as `city`, or `reviewers[]` for a multiple select's items. */
      path: P;
      /** Choices for what someone typed, as `{ value, title, ...fields }` or values alone. */
      search?: (query: string, info: SearchInfo<TInput>) => SearchResult<FieldValue<TInput, P>>;
      /** The choice for a value, or undefined when there is none, or a promise of either. */
      lookup?: (value: FieldValue<TInput, P>, info: CheckInfo<TInput>) => unknown;
    }
  : never;

/** A source whose field's type is not known. */
type UntypedOptionSource<TInput> = OptionSourceBase<unknown> & {
  /** The field, as `field` takes it, such as `city`, or `reviewers[]` for a multiple select's items. */
  path: string;
  /** Choices for what someone typed, as `{ value, title, ...fields }` or values alone. */
  search?: (query: string, info: SearchInfo<TInput>) => SearchResult<any>;
  /** The choice for a value, or undefined when there is none, or a promise of either. */
  lookup?: (value: any, info: CheckInfo<TInput>) => unknown;
};

/**
 * Choices only the application can answer for, such as cities: `search`
 * suggests them as someone types, and `lookup` finds the choice for a value,
 * which validation runs as a check, reporting `enum` when it finds none.
 */
export type OptionSource<TInput = unknown> = unknown extends TInput
  ? UntypedOptionSource<TInput>
  : FieldOptionSource<TInput, FieldPath<TInput>>;

/**
 * A check only the application can make, such as whether a username is free.
 * With a typed schema, `path` and `reads` are its field paths, and the value a
 * check gets is typed by its path.
 */
export type Refinement<
  TInput = unknown,
  TResult extends CheckResult = CheckResult,
> = unknown extends TInput
  ? UntypedRefinement<TInput, TResult>
  : RootRefinement<TInput, TResult> | FieldRefinement<TInput, FieldPath<TInput>, TResult>;

/** Nothing more a form's messages take. */
type NoMessages = { readonly [K in never]?: never };

/** The messages of a list's items, under `"[]"`. */
type ItemMessages<T> =
  T extends ReadonlyArray<infer I> ? { readonly "[]"?: FormMessages<I> } : NoMessages;

/** The messages of an object's fields, nested by key. */
type NestedMessages<T> =
  T extends ReadonlyArray<unknown>
    ? NoMessages
    : T extends object
      ? { readonly [K in keyof T & string]?: FormMessages<T[K]> }
      : NoMessages;

/**
 * A form's messages, typed by its schema: a message per issue code, and a map
 * per field, nested by key, with `"[]"` for a list's items, or written out as
 * `field` takes a path, such as `address.city` or `items[].name`.
 */
export type FormMessages<T = unknown> = unknown extends T
  ? FieldMessages
  : CodeMessages &
      ItemMessages<NonNullable<T>> &
      NestedMessages<NonNullable<T>> & { readonly [P in FieldPath<T>]?: CodeMessages };

export interface HandleOptions<
  TInput = unknown,
  TResult extends CheckResult = boolean | Promise<boolean>,
> {
  /** Messages for this form, which win over the schema's and the application's. */
  messages?: FormMessages<TInput>;
  /** Checks in code, run after the schema's rules. */
  refine?: ReadonlyArray<Refinement<TInput, TResult>>;
  /** Options from the application, each source for one field, whose lookups run with the checks. */
  optionSources?: ReadonlyArray<OptionSource<TInput>>;
}

/** Options whose option sources only search, which never make validation wait. */
export type SearchOnlyOptions<
  TInput = unknown,
  TResult extends CheckResult = boolean | Promise<boolean>,
> = HandleOptions<TInput, TResult> & {
  optionSources?: ReadonlyArray<OptionSource<TInput> & { lookup?: undefined }>;
};

/** What `search` and `lookup` take beside the query or value. */
export interface SearchOptions<TContext extends Context = Context> {
  /** Merged over the view's and the instance's context. */
  context?: TContext;
  /** Aborts the call, which then rejects with its reason. */
  signal?: AbortSignal;
}

export interface ValidateOptions<TContext extends Context = Context> {
  /** Merged over the instance's context, for checks and messages. */
  context?: TContext;
  /** Aborts the checks in code, and rejects the validation with its reason. */
  signal?: AbortSignal;
}

/** What `withInput` takes beside the input. */
export interface ViewOptions<TContext extends Context = Context> {
  /** Merged over the instance's context, such as a request's on a server. */
  context?: TContext;
}

/**
 * What a form has yet to fill: every field required now, by dots with each
 * row's index, such as `guests.1.email`, and those of them without a value.
 */
export interface SchemaProgress {
  readonly required: ReadonlyArray<string>;
  readonly missing: ReadonlyArray<string>;
}

/**
 * The HTML validation attributes a field's rules imply. None refuses a value
 * the rules take. `min` is the lowest value a `multipleOf` allows, since
 * browsers count steps from it, and where a decimal may come as close to an
 * exclusive bound as it likes, `min` or `max` is the bound itself. A `number`
 * has no `step`, and a number input without one takes whole steps, so write
 * `step="any"` before these.
 */
export interface FieldConstraints {
  required?: boolean;
  minLength?: number;
  maxLength?: number;
  min?: number;
  max?: number;
  step?: number;
  multiple?: boolean;
  /** The fewest items a list takes, for a counter such as "1 of 3 at least". */
  minItems?: number;
  /** The most items a list takes, so an add button can stop there. */
  maxItems?: number;
}

/** A part of a schema's value at every depth, which a form starts with: not yet what its rules ask for. */
export type StartingValues<T> = unknown extends T
  ? any
  : T extends readonly (infer Item)[]
    ? StartingValues<Item>[]
    : T extends object
      ? { -readonly [K in keyof T]?: StartingValues<T[K]> }
      : T;

/**
 * What a handle answers: at once, or for a handle with a check that can wait,
 * a value or a promise to await. It is a promise whenever the handle can tell a
 * check waits, a lookup or a check written `async`, but a check that returns a
 * promise without being written `async` counts only once it has returned one.
 */
type Awaitable<TAsync extends boolean, T> = TAsync extends true ? T | Promise<T> : T;

/**
 * An object's constraints are by field path, as `field` takes one, and any
 * other value's are its own, a nullable object's too. Untyped handles allow
 * both, since only the datafile knows the schema's type.
 */
export type ConstraintsOf<T> = unknown extends T
  ? any
  : [T] extends [readonly unknown[]]
    ? FieldConstraints
    : [T] extends [object]
      ? { readonly [P in FieldPath<T>]?: FieldConstraints }
      : FieldConstraints;

/**
 * What a schema's vocabularies declare, as generated code writes them for each
 * schema: what its `annotationsSchema` lets annotations hold, and what the
 * `optionSchema` beside its root's own choices lets each carry, with `{}` for
 * one it lacks, as a form's root always does.
 */
export interface Vocabulary {
  readonly annotations?: object;
  readonly options?: object;
  /**
   * What the choices of each list below the root carry, from the
   * `optionSchema` beside them or a referenced schema's, by the field's
   * canonical path, such as `plan`, `items[].size` or `labels.*`. A list it
   * leaves out carries what `options` says.
   */
  readonly fields?: { readonly [path: string]: object };
}

/** One step of a field path as `fields` keys it: `0` and `items[0]` become `[]` and `items[]`. */
type CanonicalStep<Prefix extends string, Step extends string> = Step extends `${number}`
  ? `${Prefix}[]`
  : Step extends `${infer Name}[${number}]`
    ? Join<Prefix, `${Name}[]`>
    : Join<Prefix, Step>;

/** A field path as `fields` keys it, from any form `field` takes: `items.0.size` and `items[0].size` are `items[].size`. */
type CanonicalPath<
  P extends string,
  Prefix extends string = "",
> = P extends `${infer Step}.${infer Rest}`
  ? CanonicalPath<Rest, CanonicalStep<Prefix, Step>>
  : CanonicalStep<Prefix, P>;

/** The vocabulary for the field at canonical path `C`: its own choices', and the per field ones below it. */
type VocabularyBelow<V, F, C extends string> = Omit<V, "options" | "fields"> & {
  readonly options?: C extends keyof F ? F[C] : V extends { options?: infer O } ? O : undefined;
  readonly fields: {
    readonly [K in keyof F as K extends `${C}.${infer Rest}`
      ? Rest
      : K extends `${C}[]${infer Rest}`
        ? `[]${Rest}`
        : never]: F[K];
  };
};

/**
 * The vocabulary a handle from `field(path)` has: what its own choices carry,
 * from `fields` where it lists the path, and the vocabularies of the fields
 * below it. The same as `V` when it has no `fields`.
 */
export type VocabularyAt<V, P extends string> = V extends { readonly fields: infer F }
  ? VocabularyBelow<V, F, CanonicalPath<P>>
  : V;

/**
 * The vocabulary of a handle `fields` gives, which can be any field: its
 * annotations as the schema's, and any choice field, when some field's choices
 * follow another vocabulary.
 */
type FieldsVocabulary<V> = V extends { readonly fields: unknown }
  ? Omit<V, "options" | "fields"> & { readonly options?: Readonly<Record<string, unknown>> }
  : V;

/**
 * The annotations Featurevisor uses itself, which every schema can carry
 * without a vocabulary. A type rather than an interface, so a typed handle's
 * annotations still fit where an untyped handle's are asked for.
 */
export type BuiltInAnnotations = {
  /** A field's or a form's name for people, which issues carry in their params. */
  readonly title?: string;
  /**
   * The value a form starts with, checked by lint against the field's own rules
   * and changed by mutations as any annotation is. Validation never fills it in.
   */
  readonly default?: unknown;
  /** Values the field could hold, each checked by lint against its own rules. */
  readonly examples?: ReadonlyArray<unknown>;
  /**
   * The field is shown and not changed here, as JSON Schema means it, such as
   * once a mutation locks a record. Its value still validates.
   */
  readonly readOnly?: boolean;
  /** The field is on its way out, so nothing new should fill it in. */
  readonly deprecated?: boolean;
  /** The order of an object's fields, which `fields` follows. */
  readonly order?: ReadonlyArray<string>;
  /** Beside an `enum`, what each choice carries, keyed by its value. `options` on a handle reads it. */
  readonly options?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
};

/**
 * A handle's annotations: the built in ones, and what its schema's vocabulary
 * declares, or any name for an untyped handle, since only the datafile knows.
 * Every annotation is optional, even one `required` lists, since a target with
 * `includeAnnotations: false` delivers none, and the built in names keep their
 * own types whatever a vocabulary's type says.
 */
export type AnnotationsOf<V = unknown> = unknown extends V
  ? BuiltInAnnotations & Readonly<Record<string, unknown>>
  : BuiltInAnnotations &
      (V extends { annotations?: infer A }
        ? Readonly<Partial<Omit<A, keyof BuiltInAnnotations>>>
        : unknown);

/**
 * What a choice carries besides its value and title: its vocabulary's fields,
 * or any for an untyped handle. Every field is optional, even one `required`
 * lists, since a few choices cannot carry an entry, and `value` and `title`
 * stay Featurevisor's whatever a vocabulary's type says.
 */
export type OptionFieldsOf<V = unknown> = unknown extends V
  ? Readonly<Record<string, unknown>>
  : V extends { options?: infer O }
    ? Readonly<Partial<Omit<O, "value" | "title">>>
    : unknown;

/**
 * One value an `enum`, a `const` or a `oneOf` of consts allows, with what the
 * schema says about it: its `title` and the fields its `optionSchema` declares.
 */
export type SchemaOption<T = unknown, V = unknown> = {
  readonly value: T;
  readonly title?: string;
} & OptionFieldsOf<V>;

/** The value one choice of a field holds: an item's for an array, or none for an object. */
export type ChoiceOf<T> = unknown extends T
  ? unknown
  : T extends readonly (infer Item)[]
    ? Item
    : T extends object
      ? never
      : T;

/** An object's options are by field path, and any other value's are its own list, of every choice its union holds. */
export type OptionsOf<T, V = unknown> = unknown extends T
  ? any
  : [T] extends [readonly unknown[]]
    ? ReadonlyArray<SchemaOption<ChoiceOf<T>, V>>
    : [T] extends [object]
      ? {
          readonly [E in FieldEntries<T, "", 6> as E["path"]]?: ReadonlyArray<
            SchemaOption<ChoiceOf<E["value"]>, VocabularyAt<V, E["path"]>>
          >;
        }
      : ReadonlyArray<SchemaOption<T, V>>;

/**
 * What a field's rules say it renders as, for a renderer to choose an input by.
 * A nullable field renders as its other branch, and any other `oneOf` has no
 * answer.
 */
export type RenderAs =
  | "text"
  | "date"
  | "date-time"
  | "version"
  | "number"
  | "boolean"
  | "select"
  | "multiselect"
  | "object"
  | "list";

/** What every handle has, synchronous or not. `V` is its schema's vocabularies, from generated code. */
export interface SchemaHandleBase<
  T = unknown,
  TAsync extends boolean = false,
  V = unknown,
  TContext extends Context = Context,
> extends StandardSchemaV1<T, T> {
  /** The schema's key, such as `signUp`. */
  readonly key: string;
  /** Where a field's handle sits, such as `address.city`, or an empty string for the schema itself. */
  readonly path: string;
  /** Its own key in the object it sits in, such as `city`, or an empty string for the schema itself. */
  readonly name: string;
  /**
   * What the schema says beside the field's rules, such as `title`, `order` or
   * a vocabulary's `placeholder`, over those of a schema the field references.
   * Validation never reads them. `default` is typed as the field's value.
   */
  readonly annotations: AnnotationsOf<V> & { readonly default?: T };
  /** An object's fields' handles, the ones its `order` lists first, then the rest in name order by Unicode code point. None for any other value. */
  readonly fields: ReadonlyArray<SchemaHandle<unknown, TAsync, FieldsVocabulary<V>, TContext>>;
  /**
   * The value to send or store on success, or the issues found. It is the value as
   * the rules read it: without fields that are excluded or blank, and with text
   * trimmed where the schema says, so nothing in it went unchecked. A value they
   * read as it is comes back itself, and the one given never changes. Never
   * coerces, fills in defaults or drops a key the schema allows.
   */
  validate(value: unknown, options?: ValidateOptions<TContext>): Awaitable<TAsync, SchemaResult<T>>;
  /**
   * Whether `value` passes, as `validate` judges it. Not a type guard, since
   * what passes is the value as the rules read it, which can differ from the
   * one given: use what `validate` or `parse` answers with as the value.
   */
  isValid(value: unknown, options?: ValidateOptions<TContext>): Awaitable<TAsync, boolean>;
  /**
   * The handle for one field, such as `field("displayName")`, `field("items.0")` or
   * `field("items[].name")`, typed by the field with a typed schema.
   */
  field<P extends FieldPath<T>>(
    path: CheckedPath<T, P>,
  ): SchemaHandle<FieldValue<T, P>, TAsync, VocabularyAt<V, P>, TContext>;
  /**
   * A list's row by its index, a whole number from 0, the same handle as
   * `field("1")` for `field(1)`. Any other number throws a `TypeError`.
   */
  field(
    index: number,
  ): SchemaHandle<
    T extends ReadonlyArray<infer Item> ? Item : unknown,
    TAsync,
    VocabularyAt<V, "[]">,
    TContext
  >;
  /** The HTML validation attributes its rules imply: by field path for an object, or for the value itself. */
  readonly constraints: ConstraintsOf<T>;
  /**
   * The choices its `enum`, `const` or `oneOf` of consts allows, in order, as
   * `{ value, title, ...fields }`: by field path for an object, or for the
   * value itself.
   */
  readonly options: OptionsOf<T, V>;
  /** One of its choices by value, or undefined when it allows no such choice. */
  option(value: ChoiceOf<T>): SchemaOption<ChoiceOf<T>, V> | undefined;
  /**
   * Suggestions for what someone typed, from the handle's option source, as
   * `{ value, title, ...fields }`. Undefined on a field without a source that
   * searches, so a form can tell a field whose choices come from the application.
   */
  readonly search:
    | ((
        query: string,
        options?: SearchOptions<TContext>,
      ) => Promise<ReadonlyArray<SchemaOption<ChoiceOf<T>, unknown>>>)
    | undefined;
  /**
   * The choice for a value, such as a saved one: the schema's own, or else
   * the one its option source looks up, or undefined when neither has it.
   */
  lookup(
    value: ChoiceOf<T>,
    options?: SearchOptions<TContext>,
  ): Promise<SchemaOption<ChoiceOf<T>, unknown> | undefined>;
  /** What its rules say the field renders as, such as `text` or `select`. A project's own annotation can say otherwise. */
  readonly renderAs: RenderAs | undefined;
  /**
   * A value read from what a form posts by the schema's types, for `validate`
   * to check: `FormData`, `URLSearchParams`, a raw urlencoded body or
   * `[name, value]` pairs in order. Anything else throws a `TypeError`. It reads
   * under the mutations that match in `{ context }` and in what it read, so
   * the fields a mutation brings are read too.
   */
  fromFormData(
    data: FormData | URLSearchParams | string | Iterable<readonly [string, string]>,
    options?: ViewOptions<TContext>,
  ): unknown;
  /** The value `validate` answers with, typed, or a thrown `SchemaError` with the issues. */
  parse(value: unknown, options?: ValidateOptions<TContext>): Awaitable<TAsync, T>;
  /**
   * Calls back when `version` changes: when a new datafile changes the schema,
   * through a schema it references too, and when the context or the sticky
   * values its rules read change. Returns a function that stops it.
   */
  subscribe(listener: () => void): () => void;
  /**
   * The same handle with an input, such as the values a form has so far. Its
   * members, `constraints`, `options`, `annotations`, `fields` and `field` included,
   * describe the rules with every mutation whose conditions match that input and
   * the context applied, and a field validates as it would inside that input.
   * It answers for the input as it is now, so make another when a value changes
   * rather than changing the object it was given. One made from a view keeps
   * that view's context, under the one given.
   */
  withInput(input: unknown, options?: ViewOptions<TContext>): SchemaHandle<T, TAsync, V, TContext>;
  /**
   * The values a form starts with: each field's `default`, under what `saved`
   * holds, such as a record someone is editing. A key the schema does not have
   * is left out, such as the record's `id`, which would fail the form. A field
   * saved as `null` starts empty rather than from its default. Changes nothing
   * it is given, and checks nothing.
   */
  startingValues(saved?: unknown, options?: ViewOptions<TContext>): StartingValues<T>;
  /**
   * The fields, relative to this handle, that the conditions of its mutations
   * and issues read, such as `accountType` or `items[].room`, and on the
   * schema's handle those its checks in code and option sources say they read.
   * A form watches them, or validates again when they change.
   */
  readonly reads: ReadonlyArray<string>;
  /**
   * The fields, relative to this handle, whose rules read the field at `path`,
   * matching now or not, so a form validates them again when it changes, such
   * as `taxId` for `accountType`. A row's path gives that row's fields:
   * `items.2.price` for `items.2.room`. A check reads every row its `reads`
   * name, so the field it checks stays every row's, `invites[].email` for a
   * unique email. The same list while it says the same, from a view too, so
   * it works as a memoized field's prop. It is frozen, since every caller
   * shares it, and typed as form libraries such as React Hook Form take one.
   */
  dependents(path: string): string[];
  /**
   * Every field required now, under the mutations that match the input and
   * context, inside the objects and rows the input holds, and those of them
   * without a value, for "7 of 12 filled" and a list of what is missing. It
   * validates nothing.
   */
  readonly progress: SchemaProgress;
  /**
   * Whether the field does not apply now, as its schema's `excluded` says, or
   * the field it sits in does not. It stays in `fields`, for a form to hide or
   * disable, and is neither validated nor part of `payload`.
   */
  readonly excluded: boolean;
  /**
   * In a view, the input as the rules read it, before validating: without fields
   * that are excluded or blank, and with text trimmed where the schema says, such
   * as for a draft. Nothing else changes, and the input itself never does. What
   * `validate` answers with is this, judged too. Undefined outside a view.
   */
  readonly payload: T | undefined;
  /**
   * Text that changes whenever the same value could validate otherwise: with a
   * datafile that changes the schema, and with the context or the sticky values
   * its rules read. A form that validates again when it does refuses an amount
   * typed before its limit arrived.
   */
  readonly version: string;
  /** The hash the build wrote for the schema, or undefined when the datafile has no such schema. */
  readonly hash: string | undefined;
}

/**
 * A schema as a Standard Schema, and what forms need from it. It reads the
 * current datafile whenever it is used, so one handle kept for the life of an
 * application picks up every new datafile.
 */
export type SchemaHandle<
  T = unknown,
  TAsync extends boolean = false,
  V = unknown,
  TContext extends Context = Context,
> = SchemaHandleBase<T, TAsync, V, TContext>;

/** A schema's vocabularies by its key, or unknown when generated code does not say. */
export type VocabularyOf<TVocabularies, K> = K extends keyof TVocabularies
  ? TVocabularies[K]
  : unknown;

/** Whether a check's result can be a promise, which makes its handle's validation need awaiting. */
export type IsAsync<TResult> = [TResult] extends [never]
  ? false
  : [Extract<TResult, Promise<unknown>>] extends [never]
    ? false
    : true;

/**
 * The instance `createSchemas(f)` returns, by convention called `s`. Generated
 * code gives it the schemas' types, and their vocabularies by key.
 */
export interface Schemas<
  TSchemas extends object = Record<string, unknown>,
  TVocabularies extends object = Record<string, unknown>,
  TContext extends Context = Context,
> {
  get<K extends keyof TSchemas & string>(
    key: K,
  ): SchemaHandle<TSchemas[K], false, VocabularyOf<TVocabularies, K>, TContext>;
  /**
   * Checks that all answer at once, and option sources that only search, keep
   * a handle synchronous in its types.
   */
  get<K extends keyof TSchemas & string>(
    key: K,
    options: SearchOnlyOptions<TSchemas[K], CheckAnswer>,
  ): SchemaHandle<TSchemas[K], false, VocabularyOf<TVocabularies, K>, TContext>;
  /**
   * A check that can answer later, or a lookup, makes a handle validate
   * asynchronously in its types, and a handle can hold checks that answer at
   * once beside those that answer later.
   */
  get<K extends keyof TSchemas & string>(
    key: K,
    options: HandleOptions<TSchemas[K], CheckResult>,
  ): SchemaHandle<TSchemas[K], true, VocabularyOf<TVocabularies, K>, TContext>;
  /**
   * Validates a value against a schema by its key, as `get(key).validate` does,
   * with the same options: `{ context }` merged over the instance's, and a
   * `signal`. A context passed in their place throws a `TypeError`.
   */
  validate<K extends keyof TSchemas & string>(
    key: K,
    value: unknown,
    options?: ValidateOptions<TContext>,
  ): SchemaResult<TSchemas[K]>;
  isValid<K extends keyof TSchemas & string>(
    key: K,
    value: unknown,
    options?: ValidateOptions<TContext>,
  ): boolean;
  /** The value `validate` answers with, typed, or a thrown `SchemaError` with the issues. */
  parse<K extends keyof TSchemas & string>(
    key: K,
    value: unknown,
    options?: ValidateOptions<TContext>,
  ): TSchemas[K];
  /** The keys of the schemas the current datafile has. */
  keys(): string[];
  /** Whether the current datafile has a schema. */
  has(key: string): key is keyof TSchemas & string;
  /** Stops listening to the SDK instance, which no longer finds this one. */
  close(): void;
}

/** The type a handle validates, such as `InferSchema<typeof signUp>`. */
export type InferSchema<THandle> =
  THandle extends SchemaHandleBase<infer T, boolean, any> ? T : never;

/** The keys an instance knows, such as `SchemaKey<typeof s>`. */
export type SchemaKey<TSchemas> =
  TSchemas extends Schemas<infer T, any, any> ? keyof T & string : never;
