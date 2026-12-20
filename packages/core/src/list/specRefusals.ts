import type { ParsedFeature, Segment, TestSpecRefusal } from "@featurevisor/types";

import type { Dependencies } from "../dependencies";
import { diagnosticParseOptions } from "../linter/diagnostics";
import { getScenariosZodSchema, getTestsZodSchema } from "../linter/testSchema";
import { findMergeKeys, isMergeKeyIssue, MERGE_KEY_MESSAGE } from "../linter/mergeKeys";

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
    // A merge key is lint's own refusal, worded as lint words it, even where Zod takes any key.
    const merged = findMergeKeys(written).map((path) => ({ path, message: MERGE_KEY_MESSAGE }));
    return [
      ...(result.success ? [] : result.error.issues)
        .filter((issue) => !isMergeKeyIssue(issue))
        .map(({ path, message }) => ({ path: path as (string | number)[], message })),
      ...merged,
    ];
  };
}

/** The authored assertion a refusal is under, or undefined for one of the spec itself, such as an unknown key at its root. */
function assertionOf({ path }: SpecRefusal): number | undefined {
  return path[0] === "assertions" && typeof path[1] === "number" ? path[1] : undefined;
}

/**
 * The refusals a case of a refused spec fails with: those under its own
 * authored assertion and those of the spec itself, so a case never says it
 * has another assertion's mistake. A case with none fails with one at its
 * assertion saying where lint refuses the spec, since nothing of it runs.
 */
export function getCaseRefusal(refusal: SpecRefusal[], assertionIndex: number): SpecRefusal[] {
  const own = refusal.filter((each) => {
    const index = assertionOf(each);
    return index === undefined || index === assertionIndex;
  });
  if (own.length > 0) return own;
  const places = Array.from(new Set(refusal.map(({ path }) => path.join("."))));
  const listed =
    places.length > 1
      ? `${places.slice(0, -1).join(", ")} and ${places[places.length - 1]}`
      : places[0];
  return [
    {
      path: ["assertions", assertionIndex],
      message: `Not run, since lint refuses this spec at ${listed}`,
    },
  ];
}

/** A refusal as a failed case says it: the spec's file, the path in it and what lint says. */
export function describeSpecRefusal(source: string, { path, message }: SpecRefusal): string {
  return `${source}${path.length > 0 ? `, ${path.join(".")}` : ""}: ${message}`;
}
