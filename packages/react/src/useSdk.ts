import * as React from "react";
import type { Featurevisor } from "@featurevisor/sdk";

import { FeaturevisorContext } from "./FeaturevisorContext.js";

/**
 * The instance the nearest FeaturevisorProvider has. When that is a child instance, this
 * is the child, which lacks what only an instance has, such as `setDatafile`
 * and `spawn`, although the type is the instance's.
 */
export function useSdk(): Featurevisor {
  const sdk = React.useContext(FeaturevisorContext);

  return sdk as Featurevisor;
}
