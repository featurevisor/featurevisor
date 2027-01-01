import type { App } from "vue";
import type { Featurevisor, FeaturevisorChildInstance } from "@featurevisor/sdk";

export const PROVIDER_NAME = "featurevisor";

/**
 * Gives an application the instance its composables read, or a child of one,
 * such as one person's on a server, whose context and sticky values they then
 * answer with.
 */
export function setupApp(app: App, sdk: Featurevisor | FeaturevisorChildInstance) {
  app.provide(PROVIDER_NAME, sdk);
}
