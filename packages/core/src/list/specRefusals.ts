import type { ParsedFeature, Segment, TestSpecRefusal } from "@featurevisor/types";

import type { Dependencies } from "../dependencies";
import { diagnosticParseOptions } from "../linter/diagnostics";
import { getScenariosZodSchema, getTestsZodSchema } from "../linter/testSchema";

/** What lint refuses in one spec, at a path in the file. */
export type SpecRefusal = TestSpecRefusal;

type Keys = [string, ...string[]];

/**
 * What lint refuses in a spec, by the same rules lint holds specs to, so a
 * spec that could mean anything, such as one naming a matrix value it does
 * not have, fails without running. Definitions are read once, on the first
 * spec asked about, and nothing but the specs is checked.
 */
export function createSpecRefusals(deps: Dependencies) {
  const { datasource, projectConfig } = deps;
  let schemas:
    | Promise<{
        tests: ReturnType<typeof getTestsZodSchema>;
        scenarios: ReturnType<typeof getScenariosZodSchema>;
      }>
    | undefined;

  const read = async <T>(keys: string[], reader: (key: string) => Promise<T>) => {
    const byKey: Record<string, T> = {};
    for (const key of keys) {
      try {
        byKey[key] = await reader(key);
      } catch {
        // Lint reports a definition that cannot be read, and the build stops on it.
      }
    }
    return byKey;
  };

  const load = async () => {
    const features = await datasource.listFeatures();
    const segments = await datasource.listSegments();
    const targets = await datasource.listTargets();
    const variables = await datasource.listVariables();
    const schemaKeys = await datasource.listSchemas();
    const featuresByKey = await read<ParsedFeature>(features, (key) => datasource.readFeature(key));
    const segmentsByKey = await read<Segment>(segments, (key) => datasource.readSegment(key));
    const args = [
      projectConfig,
      features as Keys,
      segments as Keys,
      targets as Keys,
      variables as Keys,
      featuresByKey,
    ] as const;
    return {
      tests: getTestsZodSchema(...args, segmentsByKey, schemaKeys),
      scenarios: getScenariosZodSchema(...args),
    };
  };

  /** The refusals of a spec as written, an entity spec's or a scenario's, read from its file. */
  return async (storageKey: string, scenario: boolean): Promise<SpecRefusal[]> => {
    const { tests, scenarios } = await (schemas ||= load());
    const written = scenario
      ? await datasource.readScenario(storageKey)
      : await datasource.readTest(storageKey);
    const result = (scenario ? scenarios : tests).safeParse(written, diagnosticParseOptions);
    if (result.success) return [];
    return result.error.issues.map(({ path, message }) => ({
      path: path as (string | number)[],
      message,
    }));
  };
}

/** A refusal as a failed case says it: the spec's file, the path in it and what lint says. */
export function describeSpecRefusal(source: string, { path, message }: SpecRefusal): string {
  return `${source}${path.length > 0 ? `, ${path.join(".")}` : ""}: ${message}`;
}
