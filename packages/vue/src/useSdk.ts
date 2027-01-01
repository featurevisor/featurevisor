import { inject } from "vue";
import type { Featurevisor } from "@featurevisor/sdk";

import { PROVIDER_NAME } from "./setupApp.js";

/**
 * The instance given to `setupApp`. When that is a child instance, this
 * is the child, which lacks what only an instance has, such as `setDatafile`
 * and `spawn`, although the type is the instance's.
 */
export function useSdk(): Featurevisor {
  const sdk = inject<Featurevisor | undefined>(PROVIDER_NAME, undefined);

  if (!sdk) {
    throw new Error("Featurevisor SDK is not available. Call setupApp(app, featurevisor) first.");
  }

  return sdk;
}
