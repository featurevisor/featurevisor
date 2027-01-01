import * as React from "react";
import { useScopeContext } from "@featurevisor/react";
import { isPromise, type SchemaHandleImpl } from "@featurevisor/schemas/internal";
import type { SchemaHandle, SchemaIssue, SchemaResult } from "@featurevisor/schemas";

import { idOf, valueKey } from "./keys.js";
import type { Seen } from "./answers.js";
import { type At, AT, HookHandle, scopeFor } from "./hookHandle.js";
import { useStore, useInstanceContext, useOrigin, noChanges, none } from "./subscriptions.js";

export interface ValidationOptions {
  /** Milliseconds to wait after the value changes before running checks in code. Rules never wait. */
  debounce?: number;
}

/**
 * A result, and whether checks in code are due: waiting for the pause or
 * running once the rules pass, and running where the rules fail elsewhere.
 */
export type ValidationResult<T> = SchemaResult<T> & { readonly validating: boolean };

/** What the hook needs from a handle to validate. */
type RulesHandle = Pick<
  SchemaHandleImpl,
  "key" | "checkDependencies" | "validateRules" | "hasChecks" | "validate"
>;

type Issues = ReadonlyArray<SchemaIssue>;

const NO_ISSUES: Issues = [];

/** What checks in code said of a value: their issues alone, beside the rules'. */
interface Checked {
  /**
   * The value, the instance, the datafile and what the checks read, as one text,
   * with the view's input once a check reads it without saying what of it.
   */
  readonly for: string;
  /** What can change the answer without changing what is checked, when it was checked. */
  readonly refresh: string;
  /** All of it but the value, for knowing which issues still hold for another value. */
  readonly around: string;
  readonly value: unknown;
  readonly issues: Issues;
}

/** An issue's place and reason, without its wording, which can change with the language. */
function issueKey(issue: SchemaIssue): string {
  return valueKey([issue.path, issue.code, issue.params]);
}

/** The issues of a validation that its rules did not report: those of checks in code. */
function checksOf(result: SchemaResult<unknown>, rules: SchemaResult<unknown>): Issues {
  if (!result.issues) return NO_ISSUES;
  const counts: Record<string, number> = {};
  for (const issue of rules.issues || []) {
    const key = issueKey(issue);
    counts[key] = (counts[key] || 0) + 1;
  }
  return result.issues.filter((issue) => {
    const key = issueKey(issue);
    if (!counts[key]) return true;
    counts[key]--;
    return false;
  });
}

/** Whether a path starts with another, so an issue sits at or inside a place. */
function isAtOrInside(path: ReadonlyArray<unknown>, place: ReadonlyArray<unknown>): boolean {
  return place.length <= path.length && place.every((part, index) => path[index] === part);
}

/** The value at a path, through own keys only. */
function valueAt(value: unknown, path: ReadonlyArray<unknown>): unknown {
  let current = value;
  for (const part of path) {
    if (!current || typeof current !== "object") return undefined;
    if (!Object.prototype.hasOwnProperty.call(current, part as PropertyKey)) return undefined;
    current = (current as Record<PropertyKey, unknown>)[part as PropertyKey];
  }
  return current;
}

/**
 * The issues checks gave an earlier value that still hold while this one is
 * checked: nothing they read has changed, nor the value at their place, and no
 * rule fails there now. So typing in one field keeps another field's issue.
 */
function stillHeld(checked: Checked, around: string, value: unknown, rules: SchemaResult<unknown>) {
  if (checked.around !== around || checked.issues.length === 0) return NO_ISSUES;
  const held = checked.issues.filter((issue) => {
    const before = valueAt(checked.value, issue.path);
    const now = valueAt(value, issue.path);
    if (!Object.is(before, now) && valueKey(before) !== valueKey(now)) return false;
    return !(rules.issues || []).some((rule) => isAtOrInside(rule.path, issue.path));
  });
  return held.length === checked.issues.length ? checked.issues : held;
}

/**
 * Validates a value while rendering, for a field checked as the user types, or
 * a whole form, with a handle such as `signUp.field("username")`. It validates
 * with the context of any FeaturevisorScope around it, and a view with the
 * context it was given. Rules answer at once. Checks in code wait for
 * `debounce`, and run where the rules found nothing, as `validate` does, and
 * the result says when they run. In a view of a hook's handle, a check that
 * reads the input without naming what in `reads` is asked again when any of it
 * changes. When the context changes, the instance's or a scope's, issues are
 * worded again for it, as for another language, and only the checks and sources
 * that read it are asked again.
 */
export function useValidation<T = unknown>(
  field: SchemaHandle<T, boolean, any>,
  value: unknown,
  options: ValidationOptions = {},
): ValidationResult<T> {
  if (typeof field !== "object" || !field)
    throw new TypeError("useValidation takes a handle, such as useSchema(key) gives.");
  const handle = field as unknown as RulesHandle;
  const { sdk, version } = useOrigin(handle as unknown as SchemaHandleImpl | HookHandle);
  const scope = useScopeContext();
  const hook = handle instanceof HookHandle ? handle : undefined;
  // A hook's handle renders again once options it reads are committed, or answers are forgotten.
  const changes = useStore(
    hook ? hook.lasting.subscribe : noChanges,
    hook ? () => hook.lasting.changes : none,
    hook,
  );
  // What this render validates with, which its effects use too, never a later render's.
  const at: At | undefined = hook ? { scope, inner: hook.inner } : undefined;
  const given = at ? { [AT]: at } : { context: scopeFor(handle, scope) };

  // Rules are worked out on every render, so the result holds the value as they read it now.
  const rules = handle.validateRules(value, given);
  const needsChecks = handle.hasChecks();

  const [checked, setChecked] = React.useState<Checked | undefined>();
  // The validation whose checks are running, where the rules fail elsewhere.
  const [running, setRunning] = React.useState<string | undefined>();
  // Checks run again when the value, the datafile, the field, or a value its checks' `reads` name
  // in the view changes, and for another field typed in only once a check is seen to read the
  // input without `reads`. A handle from `withInput` is a new object on every render, so the
  // handle itself never keys them. A field without checks keys nothing, so a large form's values
  // are not written out per render.
  const around = needsChecks
    ? `${idOf(sdk)}\u0000${String(version)}\u0000${valueKey(handle.checkDependencies())}`
    : "";
  const forKey = needsChecks ? `${valueKey(value)}\u0000${around}` : "";
  // Whether a check asked here has been seen to read the view's input without naming it in
  // `reads`, learnt from what it has answered. The answer is then for that input too.
  const reading = React.useRef(new Set<Seen>());
  const [followsInput, setFollowsInput] = React.useState(false);
  const inputKey = (view: unknown) => (view === undefined ? "" : valueKey(view));
  const view = at && at.inner!.viewValues();
  const wanted = followsInput ? `${forKey}\u0000${inputKey(view)}` : forKey;
  // What the last answer was for, until another check is asked.
  const answered = React.useRef<string | undefined>(undefined);
  const keeper = hook ? hook.keeper : undefined;
  // Checks can read the instance's context, and so can the words of any issue.
  const context = useInstanceContext(sdk, needsChecks || !!rules.issues);
  // What can change an answer, or its wording, without changing what is checked: answers forgotten,
  // options committed and the context. A settled result stays on screen while it is checked again
  // for them, where a hook's handle asks again only the checks that read what changed.
  const refresh = needsChecks ? valueKey([changes, context, scope, hook ? hook.givenKey : ""]) : "";

  // The checks in flight, which a newer validation aborts once it has joined the calls they share,
  // and unmounting does.
  const inFlight = React.useRef<AbortController | undefined>(undefined);
  React.useEffect(() => () => inFlight.current?.abort(), []);

  /** Validates this render's value, and keeps what its checks say, unless `isActive` says it is stale. */
  const check = (isActive: () => boolean, onRunning?: () => void) => {
    const waited = keeper ? keeper.waited : 0;
    const older = inFlight.current;
    const controller = (inFlight.current = new AbortController());
    answered.current = undefined;
    // An error wording an issue, such as in a check's message or a translate, reaches the
    // nearest error boundary, as one in a rule's does while rendering.
    const fail = (error: unknown) => {
      if (isActive())
        setChecked(() => {
          throw error;
        });
    };
    let outcome: SchemaResult<unknown> | Promise<SchemaResult<unknown>>;
    if (keeper) keeper.reading = reading.current;
    try {
      outcome = handle.validate(value, { ...given, signal: controller.signal });
    } catch (error) {
      fail(error);
      return;
    } finally {
      if (keeper) keeper.reading = undefined;
      older?.abort();
    }
    // Running once it waits for a check: one the component's answers wait on, or any later answer.
    if (onRunning && isPromise(outcome) && (!keeper || keeper.waited !== waited)) onRunning();
    Promise.resolve(outcome).then((result) => {
      if (!isActive()) return;
      const follows = Array.from(reading.current).some((what) => what.input);
      const checkedFor = follows ? `${forKey}\u0000${inputKey(view)}` : forKey;
      answered.current = checkedFor;
      setFollowsInput(follows);
      setChecked({
        for: checkedFor,
        refresh,
        around,
        value,
        issues: checksOf(result, rules),
      });
      // A validation a newer one aborted is stale, so its error goes nowhere.
    }, fail);
  };

  React.useEffect(() => {
    // Already answered, as once a check is first seen to read the input.
    if (!needsChecks || answered.current === wanted) return;
    let active = true;
    const timer = setTimeout(
      () =>
        check(
          () => active,
          () => setRunning(forKey),
        ),
      options.debounce || 0,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [wanted, needsChecks, options.debounce]);

  const settled = needsChecks && checked !== undefined && checked.for === wanted;
  // A settled result is checked again at once for what can change it. Kept answers are not asked again.
  const stale = settled && checked.refresh !== refresh;
  const again = `${wanted}\u0001${refresh}`;
  React.useEffect(() => {
    if (!stale) return;
    let active = true;
    check(
      () => active,
      () => setRunning(again),
    );
    return () => {
      active = false;
    };
  }, [stale, again]);

  const checks =
    !needsChecks || !checked
      ? NO_ISSUES
      : settled
        ? checked.issues
        : stillHeld(checked, around, value, rules);
  // The rules' issues come first, then the checks', as `validate` gives them.
  const issues = checks.length > 0 ? [...(rules.issues || []), ...checks] : rules.issues;
  // Checking where the rules pass, or once a check is asked: for a new value, or again.
  const validating =
    needsChecks && (settled ? stale && running === again : !rules.issues || running === forKey);
  // The same answer is the same object, so an effect can depend on it or on its issues.
  const ruled = (rules as { value?: unknown }).value;
  return React.useMemo(
    () => (issues ? { issues, validating } : { ...rules, validating }) as ValidationResult<T>,
    [validating, issues ? undefined : ruled, issues ? valueKey(issues) : ""],
  );
}
