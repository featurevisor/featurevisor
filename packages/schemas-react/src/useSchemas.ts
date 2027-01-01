import type { Featurevisor, FeaturevisorChildInstance } from "@featurevisor/sdk";
import { useSdk } from "@featurevisor/react";
import { createSchemas, type Schemas } from "@featurevisor/schemas";

/** One for each instance or child whose application made none, which nobody else finds. */
const fallbacks = new WeakMap<Featurevisor | FeaturevisorChildInstance, Schemas>();

function fallbackFor(f: Featurevisor | FeaturevisorChildInstance): Schemas {
  let schemas = fallbacks.get(f);
  if (!schemas) fallbacks.set(f, (schemas = createSchemas(f, { register: false })));
  return schemas;
}

/**
 * The schemas of the instance the nearest FeaturevisorProvider has, the one
 * `getExtension("schemas")` finds, or for an application that made none, one
 * without options. Reads through it do not render the component again.
 */
export function useSchemas<
  TSchemas extends object = Record<string, unknown>,
  TVocabularies extends object = Record<string, unknown>,
>(): Schemas<TSchemas, TVocabularies> {
  const sdk = useSdk();
  if (!sdk) throw new Error("@featurevisor/schemas-react needs a FeaturevisorProvider above it.");
  return (sdk.getExtension("schemas") || fallbackFor(sdk)) as Schemas<any, any>;
}
