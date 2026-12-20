import type { Context } from "@featurevisor/types";

import { isPlainObject } from "./engine.js";
import { flattenIssues, type FlattenedIssues } from "./flatten.js";
import { expand } from "./handle.js";
import { assignOwn, parsePath } from "./paths.js";
import type { FieldPath, PathKey, SchemaHandle, SchemaIssue, SchemaSuccess } from "./types.js";

/** What a form action answers, and what `useActionState` holds between submits. */
export type FormActionState<TResult extends object = object> = {
  /** Whether the last submit passed validation and the action ran. */
  readonly ok: boolean;
  /** The last submit's issues by field, empty when it passed. */
  readonly errors: FlattenedIssues;
  /** What the last failed submit held, without files, so a form can show it again. */
  readonly values?: Readonly<Record<string, unknown>>;
} & Partial<TResult>;

/** The state a form starts from, before its first submit. Frozen, since every form shares it. */
export const initialFormState: FormActionState = Object.freeze({
  ok: false,
  errors: Object.freeze({
    formErrors: Object.freeze([]) as unknown as string[],
    fieldErrors: Object.freeze({}),
  }),
});

type ResultOf<TResult> = TResult extends object ? Omit<TResult, "issues"> : object;

/**
 * Issues an action answers with, such as for an email that is taken, which fail
 * the submit as validation does. Each is worded last through the instance's
 * `translate`, as validation's issues are, so its message can be a key that
 * its params fill.
 */
export interface FormActionIssues {
  readonly issues: ReadonlyArray<{
    readonly path: ReadonlyArray<PathKey>;
    readonly message: string;
    readonly code?: string;
    readonly params?: Readonly<Record<string, unknown>>;
  }>;
}

/** A form action: what `useActionState` and a form's `action` call. */
export interface FormAction<TResult extends object = object> {
  /** As a form's `action` calls it, which ignores what it answers. */
  (formData: FormData | URLSearchParams): Promise<void>;
  (
    previousState: FormActionState<TResult>,
    formData: FormData | URLSearchParams,
  ): Promise<FormActionState<TResult>>;
  /** The state a form starts from, typed by what the action answers: `useActionState(action, action.initialState)`. */
  readonly initialState: FormActionState<TResult>;
}

export interface FormActionOptions<T> {
  /**
   * The context to validate with, merged over the instance's, such as the
   * request's language for messages. A function gets the form data and can
   * return a promise, for reading the request's headers.
   */
  readonly context?:
    | Context
    | ((formData: FormData | URLSearchParams) => Context | Promise<Context>);
  /** Fields a failed submit never sends back in `values`, such as a password. */
  readonly omit?: ReadonlyArray<FieldPath<T>>;
}

/** Removes a field from a copy of the values, at every item and value its `[]` and `*` reach. */
function omitField(values: Record<string, unknown>, path: string): void {
  // The last row first, since the ones after a row that goes move up.
  for (const { path: at } of expand(values, parsePath(path)).reverse()) {
    const key = at.pop()!;
    let holder = values as Record<PathKey, unknown>;
    for (const step of at) holder = holder[step] as Record<PathKey, unknown>;
    if (Array.isArray(holder)) holder.splice(key as number, 1);
    else delete holder[key];
  }
}

/** What the action gets besides the value, which has passed validation. */
export interface FormActionInfo<TState> {
  readonly formData: FormData | URLSearchParams;
  /** The context the request was validated with, from the `context` option, or undefined without one. */
  readonly context: Context | undefined;
  /** The state the last submit left, or `initialFormState` when a form's `action` gives none. */
  readonly previousState: TState;
}

/**
 * A copy without files, which a server action cannot return. JSON drops them,
 * and its parsing defines keys, so `__proto__` stays a key.
 */
function withoutFiles(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (_key, item) =>
      typeof Blob === "function" && item instanceof Blob ? undefined : item,
    ),
  );
}

/**
 * A server action, or a router action, from a handle: it reads the form data
 * by the schema's types, validates it, and answers with the issues by field,
 * or runs `action` with the value as checked and answers with what it returns merged in.
 * An action that answers `{ issues }`, each with a `path` and a `message`, fails
 * the submit as validation does, such as for an email that is taken.
 * `useActionState` calls it with the previous state and the form data, and a
 * form's `action` with the form data alone.
 *
 * ```ts
 * const signUp = formAction(s.get("signUp"), (value) => createAccount(value), {
 *   omit: ["password"],
 * })
 * const [state, action] = useActionState(signUp, signUp.initialState)
 * ```
 */
export function formAction<T, TResult extends object | void = void>(
  handle: SchemaHandle<T, boolean, any>,
  action: (value: T, info: FormActionInfo<FormActionState>) => TResult | Promise<TResult>,
  options: FormActionOptions<T> = {},
): FormAction<ResultOf<TResult>> {
  /** The state of a failed submit: its issues by field, and what it held, without files or omitted fields. */
  const failed = (issues: FormActionIssues["issues"], read: unknown, answer?: object) => {
    const copy = withoutFiles(read);
    const values = isPlainObject(copy) ? copy : undefined;
    if (values) for (const path of options.omit || []) omitField(values, path);
    const rest: Record<string, unknown> = answer ? assignOwn({}, answer) : {};
    delete rest.issues;
    return {
      ...rest,
      ok: false,
      errors: flattenIssues(issues),
      ...(values ? { values } : {}),
    };
  };
  // Typed by FormAction, as a form's `action` uses nothing the function answers.
  const run = async (first: unknown, second?: FormData | URLSearchParams): Promise<any> => {
    // A form's `action` passes the form data alone.
    const alone = !second && typeof (first as FormData).getAll === "function";
    const formData = (alone ? first : second) as FormData | URLSearchParams;
    const previousState = (alone ? initialFormState : first) as FormActionState;
    const given = options.context;
    const context = typeof given === "function" ? await given(formData) : given;
    const read = handle.fromFormData(formData, { context });
    const result = await handle.validate(read, { context });
    if (result.issues) return failed(result.issues, read);
    // Without a field that does not apply, since nothing checked one a request sent.
    const { value } = result as SchemaSuccess<T>;
    const answer = await action(value, { formData, previousState, context });
    const own = answer && typeof answer === "object" ? (answer as object) : undefined;
    const issues = own && (own as Partial<FormActionIssues>).issues;
    if (Array.isArray(issues) && issues.length > 0) {
      // Worded as validation's are, where the handle can say how.
      const wording = handle as unknown as {
        wordIssues?: (issues: FormActionIssues["issues"], context?: Context) => SchemaIssue[];
      };
      const worded =
        typeof wording.wordIssues === "function" ? wording.wordIssues(issues, context) : issues;
      return failed(worded, read, own);
    }
    const rest: Record<string, unknown> = own ? assignOwn({}, own) : {};
    if (own && Array.isArray(issues)) delete rest.issues;
    return { ...rest, ok: true, errors: { formErrors: [], fieldErrors: {} } };
  };
  return Object.assign(run, { initialState: initialFormState }) as unknown as FormAction<
    ResultOf<TResult>
  >;
}
