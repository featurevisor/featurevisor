import type { EntityType, ReferenceLocation } from "@featurevisor/types";

import { reference } from "./errors";
import { keyedPointer } from "./pointer";
import { referencesIn, type ReferenceOptions } from "./references";
import { ENTITY_TYPES } from "./request";
import type { Stage } from "./stage";

/**
 * How the project's expressions and queries are read. A name in a query is an attribute when the
 * project has it, so `gone` counts for one this request has just renamed or deleted.
 */
export async function referenceOptions(
  stage: Stage,
  gone: string[] = [],
): Promise<ReferenceOptions> {
  return {
    ...stage.datasource.getExpressionOptions(),
    fql: {
      environments: stage.config.environments || [],
      attributes: [...(await stage.keys("attribute")), ...gone],
    },
  };
}

/** Each location once, in the order found */
function unique(locations: ReferenceLocation[]): ReferenceLocation[] {
  return [...new Map(locations.map((location) => [JSON.stringify(location), location])).values()];
}

/** Everything a definition names, and where in it */
export async function usesOf(stage: Stage, type: EntityType, key: string) {
  const value = await stage.read(type, key);
  const found = referencesIn(type, value, await referenceOptions(stage));
  return unique(
    found.map((each) => ({
      ...reference(each.type, each.key),
      path: keyedPointer(value, each.path),
    })),
  );
}

/** Every other definition that names one, and where, whether or not the one named exists */
export async function usedBy(stage: Stage, type: EntityType, key: string) {
  const options = await referenceOptions(stage, type === "attribute" ? [key] : []);
  const found: ReferenceLocation[] = [];
  for await (const { type: kind, key: name, value } of stage.definitions(ENTITY_TYPES, key)) {
    if (kind === type && name === key) continue;
    for (const each of referencesIn(kind, value, options)) {
      if (each.type !== type || each.key !== key) continue;
      found.push({ ...reference(kind, name), path: keyedPointer(value, each.path) });
    }
  }
  return unique(found);
}
