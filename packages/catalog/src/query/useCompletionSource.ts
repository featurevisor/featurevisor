import * as React from "react";

import { fetchEntityDetail } from "../api";
import type { CatalogIndex } from "../types";
import type { CompletionSource } from "./complete";
import { useComparedValues } from "./useComparedValues";

/** Scenarios CONTEXT offers as people, at most this many, read once the index loads */
const SCENARIO_PEOPLE = 40;

type ScenarioPerson = NonNullable<CompletionSource["scenarios"]>[number];

/** Test scenarios' people: each scenario's context, and its place in the rollout */
function useScenarioPeople(
  wanted: boolean,
  index: CatalogIndex | null | undefined,
  setKey: string | undefined,
) {
  const [people, setPeople] = React.useState<ScenarioPerson[]>([]);
  React.useEffect(() => {
    if (!wanted) return;
    const keys = (index?.entities.test || [])
      .filter((entity) => entity.testKind === "scenario")
      .slice(0, SCENARIO_PEOPLE)
      .map((entity) => entity.key);
    if (!keys.length) return;
    let current = true;
    Promise.all(
      keys.map((key) =>
        fetchEntityDetail("test", key, setKey)
          .then((detail): ScenarioPerson | undefined => {
            const test = detail.entity as {
              assertions?: Array<{
                context?: Record<string, unknown>;
                at?: number;
                description?: string;
              }>;
            };
            const first = test.assertions?.find((assertion) => assertion.context);
            if (!first?.context) return undefined;
            return {
              key,
              description: first.description,
              context: first.context,
              at: typeof first.at === "number" ? first.at : undefined,
            };
          })
          .catch(() => undefined),
      ),
    ).then((found) => {
      if (current) setPeople(found.filter((item): item is ScenarioPerson => Boolean(item)));
    });
    return () => {
      current = false;
    };
  }, [wanted, index, setKey]);
  return people;
}

/**
 * The names an editor of FQL completes. What is more than the index has is read once it is wanted:
 * test scenarios' contexts, each in a storage block of its own, and the values that conditions
 * compare, from a datafile.
 */
export function useCompletionSource(
  wanted: boolean,
  index: CatalogIndex | null | undefined,
  environments: string[],
  setKey: string | undefined,
): CompletionSource {
  const scenarios = useScenarioPeople(wanted, index, setKey);
  const comparedValues = useComparedValues(wanted, environments, setKey);
  return React.useMemo<CompletionSource>(() => {
    const entities = index?.entities;
    const features = entities?.feature || [];
    const variables = entities?.variable || [];
    const segments = entities?.segment || [];
    const definitions = [...features, ...variables, ...segments, ...(entities?.attribute || [])];
    return {
      environments,
      features: features.map((entity) => ({
        key: entity.key,
        description: entity.description,
        variables: entity.variableKeys || [],
        variations: entity.variationValues || [],
      })),
      variables: variables.map((entity) => ({ key: entity.key, description: entity.description })),
      segments: segments.map((entity) => entity.key),
      attributes: (entities?.attribute || []).map((entity) => ({
        key: entity.key,
        description: entity.description,
        type: entity.attributeType,
      })),
      tags: [...new Set(definitions.flatMap((entity) => entity.tags || []))].sort(),
      owners: [...new Set(definitions.flatMap((entity) => entity.owners || []))].sort(),
      values: comparedValues,
      scenarios,
    };
  }, [index, environments, scenarios, comparedValues]);
}
