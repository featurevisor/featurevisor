import type {
  AttributeKey,
  ExistingFeature,
  Feature,
  ParsedFeature,
  Schema,
  SegmentKey,
} from "@featurevisor/types";

import type { KnownHash } from "./hashes";

export interface BuiltFeature {
  feature: Feature;
  /** What the state file remembers of it */
  state: ExistingFeature;
  segmentKeys: Set<SegmentKey>;
  attributeKeys: Set<AttributeKey>;
}

interface KeptFeature {
  /** The allocation it was built from, which decides how traffic is divided */
  savedState: string;
  built: BuiltFeature;
  hash: KnownHash;
}

export interface FeatureCache {
  get(
    definition: ParsedFeature,
    savedState: ExistingFeature | undefined,
    build: () => BuiltFeature,
  ): BuiltFeature;
}

function isSame(left: Record<string, unknown>, right: Record<string, unknown>) {
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => left[key] === right[key]);
}

/**
 * What each feature is built into in each environment, for a caller that builds many datafiles from
 * one project, as the Catalog does to see what every Target delivers, and again after every edit.
 *
 * It belongs to one configuration. A definition is known by the object it is, so the caller has to
 * read an unchanged one as the same object, never changed in place. A feature is built again when
 * its definition, its saved allocation or any schema is another one.
 */
export class BuildCache {
  /** The hash of each feature handed out, which holds as long as what it depends on does */
  readonly hashes = new WeakMap<object, KnownHash>();

  private features = new Map<string | false, WeakMap<ParsedFeature, KeptFeature>>();
  private schemas: Record<string, Schema> = {};

  getFeatures(environment: string | false, schemas: Record<string, Schema>): FeatureCache {
    if (!isSame(schemas, this.schemas)) {
      this.features.clear();
      this.schemas = schemas;
    }
    let features = this.features.get(environment);
    if (!features) this.features.set(environment, (features = new WeakMap()));

    return {
      get: (definition, saved, build) => {
        const savedState = JSON.stringify(saved) || "";
        let kept = features.get(definition);
        if (kept?.savedState !== savedState) {
          kept = { savedState, built: build(), hash: {} };
          features.set(definition, kept);
        }
        // A datafile gives its features hashes and takes their keys away, so it gets its own
        const feature = { ...kept.built.feature };
        this.hashes.set(feature, kept.hash);
        return { ...kept.built, feature, state: { ...kept.built.state } };
      },
    };
  }
}
