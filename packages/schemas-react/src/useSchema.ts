import * as React from "react";
import { useScopeContext } from "@featurevisor/react";
import { getInternals } from "@featurevisor/schemas/internal";
import type {
  CheckAnswer,
  CheckResult,
  HandleOptions,
  SchemaHandle,
  SearchOnlyOptions,
} from "@featurevisor/schemas";

import { shapeOf } from "./keys.js";
import { useCommitEffect, useLayoutEffect } from "./effects.js";
import { createLasting, HookHandle } from "./hookHandle.js";
import { useStore, useSchemaVersion } from "./subscriptions.js";
import { useSchemas } from "./useSchemas.js";

/** `T` as written, never inferred from where it is used, so options never type the schema. */
type Uninferred<T> = [T][T extends unknown ? 0 : never];

const NO_OPTIONS = () => undefined;

/**
 * The handle for a schema, which renders the component again when the
 * datafile changes the schema. It is a new object when the schema's rules, or
 * the context they read, change, and the same one until then, so it works in
 * dependencies, in `memo` and under the React Compiler, as any value does.
 * Options can be written inline: it validates with those of the last render
 * React committed, and renders again when their checks or messages change.
 * It validates with the context of any FeaturevisorScope around it, under a
 * context given to `validate`. Checks in code keep their answers and share
 * calls for the component's life, and the latest validation of the handle, or
 * of its `field(path)`, wins.
 */
export function useSchema<T = unknown, V = unknown>(
  key: string,
  options?: SearchOnlyOptions<Uninferred<T>, CheckAnswer>,
): SchemaHandle<T, false, V>;
/**
 * A check that can answer later, or a lookup, makes the handle validate
 * asynchronously in its types, as `s.get` does, and a handle can hold checks
 * that answer at once beside those that answer later.
 */
export function useSchema<T = unknown, V = unknown>(
  key: string,
  options: HandleOptions<Uninferred<T>, CheckResult>,
): SchemaHandle<T, true, V>;
export function useSchema(
  key: string,
  options?: HandleOptions<unknown, CheckResult>,
): SchemaHandle<unknown, boolean, unknown> {
  const schemas = useSchemas();
  const scope = useScopeContext();
  // What lasts for the component: its checks' answers, those in flight, and what it committed.
  const lasting = React.useMemo(() => createLasting(schemas, key, options, scope), [schemas, key]);
  // Rendering reads the committed options, so a change in what it reads renders again once committed.
  const shape = shapeOf(options);
  useLayoutEffect(() => {
    if (lasting.shape === shape) return;
    lasting.shape = shape;
    lasting.notify();
  });
  useStore(lasting.subscribe, () => lasting.changes, lasting);

  const version = useSchemaVersion(schemas, key);
  // What the rules read in this render's scope, as a digest, so another scope's context the rules
  // do not read keeps the handle.
  const internals = getInternals(schemas);
  const around =
    scope && internals.followsContext(key)
      ? internals.createHandle(key, NO_OPTIONS, undefined, () => scope).version
      : "";
  const handle = React.useMemo(() => HookHandle.root(lasting, scope), [lasting, version, around]);
  // A form that waits for its schema never validates, so a datafile that lacks it is reported here.
  const isMissing = handle.hash === undefined;
  React.useEffect(
    () => (isMissing ? internals.expectSchema(key) : undefined),
    [internals, key, isMissing],
  );
  useCommitEffect(() => {
    lasting.committed.options = options;
    lasting.committed.scope = scope;
    lasting.committed.handle = handle.born.number;
  });
  return handle as unknown as SchemaHandle<unknown, boolean, unknown>;
}

/**
 * Forgets the answers a component's handle keeps for the check or option
 * source with this key, or for every one without a key, so the next
 * validation asks again: after the server refuses a value the form was told
 * is free, or before a last validation that must ask. It takes the handle
 * `useSchema` gives, or a view or field of it, which share its answers. A
 * plain handle keeps none.
 */
export function forgetAnswers(handle: SchemaHandle<any, boolean, any>, key?: string): void {
  if (handle instanceof HookHandle) handle.keeper.forget(key);
}
