import type { EntityType, ReferenceLocation } from "@featurevisor/types";

import { reference } from "./errors";
import { keyedPointer } from "./pointer";
import { referencesIn, type Reference, type ReferenceOptions } from "./references";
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

/** What a definition names. Of a key that may be of either of two kinds, only those there are. */
async function named(
  stage: Stage,
  { type, value }: { type: EntityType; value: unknown },
  options: ReferenceOptions,
): Promise<Reference[]> {
  const found: Reference[] = [];
  for (const each of referencesIn(type, value, options)) {
    if (!each.either || (await stage.exists(each.type, each.key))) found.push(each);
  }
  return found;
}

/** Everything a definition names, and where in it */
export async function usesOf(stage: Stage, type: EntityType, key: string) {
  const value = await stage.read(type, key);
  const found = await named(stage, { type, value }, await referenceOptions(stage));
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

/** The same for every definition at once, read in one pass */
export function allReferences(stage: Stage) {
  return stage.derive("references", async () => {
    const options = await referenceOptions(stage);
    const uses = new Map<string, ReferenceLocation[]>();
    const usedBy = new Map<string, ReferenceLocation[]>();
    const id = (type: EntityType, key: string) => `${type} ${key}`;
    const add = (map: typeof uses, at: string, location: ReferenceLocation) => {
      const locations = map.get(at);
      if (locations) locations.push(location);
      else map.set(at, [location]);
    };
    for await (const { type, key, value } of stage.definitions()) {
      for (const each of await named(stage, { type, value }, options)) {
        const path = keyedPointer(value, each.path);
        add(uses, id(type, key), { ...reference(each.type, each.key), path });
        if (each.type === type && each.key === key) continue;
        add(usedBy, id(each.type, each.key), { ...reference(type, key), path });
      }
    }
    return (type: EntityType, key: string) => ({
      uses: unique(uses.get(id(type, key)) ?? []),
      usedBy: unique(usedBy.get(id(type, key)) ?? []),
    });
  });
}
