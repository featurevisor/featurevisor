// What the hooks listen to, and render again for.

import * as React from "react";
import type { Featurevisor, FeaturevisorChildInstance } from "@featurevisor/sdk";
import type { Context } from "@featurevisor/types";
import { getInternals, onContext, type SchemaHandleImpl } from "@featurevisor/schemas/internal";
import type { Schemas } from "@featurevisor/schemas";

import { valueKey } from "./keys.js";
import { HookHandle } from "./hookHandle.js";

/** What the hooks follow: an SDK instance, or a child of one. */
type Sdk = Featurevisor | FeaturevisorChildInstance;

const { useSyncExternalStore } = React as Partial<typeof React>;

/**
 * What a store holds, read while rendering, and rendered again when it
 * changes. `subscribe` keeps its identity while the store is the same, and
 * `read` reads what `of` names.
 */
export function useStore<T>(
  subscribe: (listener: () => void) => () => void,
  read: () => T,
  of: unknown,
): T {
  if (useSyncExternalStore) return useSyncExternalStore(subscribe, read, read);

  // React 16.8 and 17 read while rendering and listen in an effect, which knows what was rendered.
  const [, refresh] = React.useReducer((count: number) => count + 1, 0);
  const value = read();
  React.useEffect(() => {
    const update = () => {
      if (!Object.is(read(), value)) refresh();
    };
    const stop = subscribe(update);
    // What changed between rendering and listening.
    update();
    return stop;
  }, [subscribe, of, value]);
  return value;
}

/** Listens to an SDK instance's context, and for a child to its instance's too, one function per instance. */
const contextListeners = new WeakMap<Sdk, (listener: () => void) => () => void>();

function listenToContext(sdk: Sdk): (listener: () => void) => () => void {
  let listen = contextListeners.get(sdk);
  if (!listen) {
    listen = (listener) => onContext(sdk, listener);
    contextListeners.set(sdk, listen);
  }
  return listen;
}

/** A context as text, worked out once for each context object, which the SDK replaces when it changes. */
const contextKeys = new WeakMap<object, string>();

function contextKeyOf(context: Context): string {
  let key = contextKeys.get(context);
  if (key === undefined) contextKeys.set(context, (key = valueKey(context)));
  return key;
}

/**
 * The SDK instance's context as text while `follow` says a hook acts on it,
 * so the hook renders again when it changes: checks and sources read it, and
 * messages can.
 */
export function useInstanceContext(sdk: Sdk, follow: boolean): string {
  return useStore(listenToContext(sdk), () => (follow ? contextKeyOf(sdk.getContext()) : ""), sdk);
}

/** What the datafile holds for a key, read again when a datafile is set, or a context the schema reads. */
export function useSchemaVersion(schemas: Schemas<any, any>, key: string): unknown {
  const internals = getInternals(schemas);
  // The instance's own listener, the same function for its whole life.
  return useStore(internals.subscribe, () => internals.version(key), key);
}

/**
 * The SDK instance behind a handle, and its schema's version, as
 * `useSchemaVersion` follows it. It is the handle's own, since a handle can be
 * another instance's than the one the provider around it has.
 */
export function useOrigin(handle: SchemaHandleImpl | HookHandle): {
  sdk: Sdk;
  version: unknown;
} {
  const { sdk, listen, version } = (handle instanceof HookHandle ? handle.inner : handle).origin;
  return { sdk, version: useStore(listen, version, sdk) };
}

export const noChanges = () => () => {};
export const none = () => 0;
