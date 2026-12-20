import type { ParsedFeature, Segment } from "@featurevisor/types";

import type { Dependencies } from "../dependencies";
import { FeaturevisorCLIError } from "../error";
import { diagnosticParseOptions } from "../linter/diagnostics";
import { getScenariosZodSchema, getTestsZodSchema } from "../linter/testSchema";

/** What lint refuses in one spec, at a path in the file. */
export interface SpecRefusal {
  source: string;
  path: (string | number)[];
  message: string;
}

type Keys = [string, ...string[]];

/**
 * What lint refuses in a spec, by the same rules lint holds specs to, so a
 * spec that could mean anything, such as one naming a matrix value it does
 * not have, is never run. Definitions are read once, on the first spec asked
 * about, and nothing but the specs is checked.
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
  return async (storageKey: string, scenario: boolean): Promise<Omit<SpecRefusal, "source">[]> => {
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

/** Stops a run whose specs lint refuses, before any of them runs, saying what each refusal is. */
export function refuseSpecs(refusals: SpecRefusal[]): void {
  if (refusals.length === 0) return;
  const sources = new Set(refusals.map(({ source }) => source));
  const lines = refusals.map(
    ({ source, path, message }) =>
      `  ${source}${path.length > 0 ? `, ${path.join(".")}` : ""}: ${message}`,
  );
  throw new FeaturevisorCLIError(
    [
      `Lint refuses ${sources.size === 1 ? "this spec" : "these specs"}, so no test ran:`,
      ...lines,
      `Fix ${sources.size === 1 ? "it" : "them"} as \`featurevisor lint\` says, then run the tests again.`,
    ].join("\n"),
    {
      code: "invalid_test_spec",
      details: {
        refusals: refusals.map(({ source, path, message }) => ({ source, path, message })),
      },
    },
  );
}
