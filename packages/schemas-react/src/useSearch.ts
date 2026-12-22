import * as React from "react";
import { useScopeContext } from "@featurevisor/react";
import { EMPTY_LIST, type SchemaHandleImpl } from "@featurevisor/schemas/internal";
import type { ChoiceOf, SchemaHandle, SchemaOption } from "@featurevisor/schemas";

import { idOf, valueKey } from "./keys.js";
import { AT, HookHandle, scopeFor } from "./hookHandle.js";
import { useStore, useInstanceContext, useOrigin, noChanges, none } from "./subscriptions.js";

export interface SearchHookOptions {
  /** Milliseconds to wait after the query changes before searching. */
  debounce?: number;
  /** The fewest characters a query needs before it searches. A shorter one gives no options. */
  minLength?: number;
}

/** What `useSearch` gives: the latest options, and whether a newer search is on its way. */
export interface SearchState<TOption> {
  /**
   * The latest search's options, kept while the next query waits or runs, so a list never
   * flickers empty. None once the source, what it reads or the context changed, until it answers.
   */
  readonly options: ReadonlyArray<TOption>;
  /** Whether a search is waiting for the pause or running, one for a query typed again included. */
  readonly searching: boolean;
  /** Why the latest search failed, or undefined. Its options are then none. */
  readonly error: unknown;
}

/** What a hook needs from a handle to search. */
type SearchHandle = Pick<SchemaHandleImpl, "key" | "search" | "searchDependencies">;

/**
 * Suggestions for a query from a field's option source, such as cities as
 * someone types. It waits for `debounce`, aborts a search the next query makes
 * stale, and searches again when the query, the values the source's `reads`
 * name in the handle's input, or the context, the instance's or the enclosing
 * scopes', change.
 */
export function useSearch<T>(
  field: SchemaHandle<T, boolean, any>,
  query: string | undefined,
  options: SearchHookOptions = {},
): SearchState<SchemaOption<ChoiceOf<T>, unknown>> {
  // A controlled input's value can start undefined, before anything is typed.
  const text = query ?? "";
  const handle = field as unknown as SearchHandle;
  const scope = useScopeContext();
  // A new datafile can change the field the source answers for, so it searches again.
  const { sdk, version } = useOrigin(field as unknown as SchemaHandleImpl | HookHandle);
  const hook = handle instanceof HookHandle ? handle : undefined;
  // A hook's handle renders again once options it reads are committed.
  useStore(
    hook ? hook.lasting.subscribe : noChanges,
    hook ? () => hook.lasting.changes : none,
    hook,
  );
  const dependencies = handle.searchDependencies();
  const active = dependencies !== undefined && text.length >= (options.minLength || 0);
  // A source can read the context, so a search follows the instance's and the scope's, and a view's own.
  const context = useInstanceContext(sdk, active);
  // What a list answers for beside the query. The options of one query stay while the next runs,
  // and never past a change to anything else, such as another account's.
  const around = valueKey([idOf(sdk), dependencies, scope, context, hook ? hook.givenKey : ""]);
  const forKey = valueKey([around, text, String(version)]);
  // One search, so a query typed again is another, which is on its way until it answers too.
  const run = React.useMemo(() => ({}), [forKey, active, options.debounce]);

  const [state, setState] = React.useState<{
    run?: object;
    around: string;
    options: ReadonlyArray<SchemaOption>;
    error: unknown;
  }>({ around: "", options: EMPTY_LIST, error: undefined });

  React.useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    // This render's handle and scope, never a later render's.
    const search = handle.search;
    const given = hook ? { [AT]: { scope } } : { context: scopeFor(handle, scope) };
    const timer = setTimeout(() => {
      if (!search) return;
      search(text, { signal: controller.signal, ...given }).then(
        (options) => setState({ run, around, options, error: undefined }),
        (error) => {
          // A newer query aborted it, and settles on its own.
          if (!controller.signal.aborted) setState({ run, around, options: EMPTY_LIST, error });
        },
      );
    }, options.debounce || 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [run]);

  if (!active) return { options: EMPTY_LIST, searching: false, error: undefined };
  const settled = state.run === run;
  return {
    options: (state.around === around ? state.options : EMPTY_LIST) as ReadonlyArray<
      SchemaOption<ChoiceOf<T>, unknown>
    >,
    searching: !settled,
    error: settled ? state.error : undefined,
  };
}
