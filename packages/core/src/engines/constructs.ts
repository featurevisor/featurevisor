import type { ReadKind } from "@featurevisor/types";

/**
 * Constructs an older SDK cannot read, with the Featurevisor release that first reads each.
 * A pull request writes `since: "next"`, and the release stamps the version it publishes
 * (scripts/stamp-since.mjs), so a release that slips never publishes a wrong number.
 */
export const ENGINE_CONSTRUCTS = {
  "valueFrom.attribute": { since: "next", label: "`valueFrom` reading an attribute" },
  "valueFrom.variable": { since: "next", label: "`valueFrom` reading a global variable" },
  "valueFrom.feature": { since: "next", label: "`valueFrom` reading a feature's variable" },
} as const;

export type EngineConstructId = keyof typeof ENGINE_CONSTRUCTS;

/** The construct a read is when `valueFrom` reads it. Reads released before `engines` have none. */
export const VALUE_FROM_CONSTRUCTS: Record<ReadKind, EngineConstructId | undefined> = {
  attribute: "valueFrom.attribute",
  variable: "valueFrom.variable",
  feature: "valueFrom.feature",
  input: undefined,
};

/** The release that comes before every other, for constructs not released yet. */
export const NEXT_RELEASE = "next";

type Release = [number, number, number];

function parseRelease(value: string): Release | undefined {
  const match = /^v?(\d+)\.(\d+)(?:\.(\d+))?$/.exec(value);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3] || 0)] : undefined;
}

function compareReleases(a: Release, b: Release): number {
  for (let index = 0; index < 3; index++) if (a[index] !== b[index]) return a[index] - b[index];
  return 0;
}

/** Whether a construct released in `since` is newer than a target's lowest release. */
export function isNewerThan(since: string, floor: string): boolean {
  if (since === NEXT_RELEASE) return true;
  const a = parseRelease(since);
  const b = parseRelease(floor);
  return !!a && !!b && compareReleases(a, b) > 0;
}

/**
 * The lowest release a target's `engines.featurevisor` allows. Only lower bounds mean
 * anything, since a newer SDK reads every older datafile within a major: `>=4.16`, `^4.16` and
 * a bare `4.16` all give 4.16. Returns an error instead when the range is not one, or is below
 * 4.0 or above the running CLI.
 */
export function parseEnginesFloor(
  range: string,
  cliVersion: string,
): { floor: string } | { error: string } {
  const match = /^\s*(?:>=|\^)?\s*(v?\d+\.\d+(?:\.\d+)?)\s*$/.exec(range);
  if (!match)
    return {
      error: `engines.featurevisor takes the lowest Featurevisor release your applications' SDKs support, such as ">=4.16". Upper bounds and other ranges are not supported, since a newer SDK reads every older datafile.`,
    };
  const floor = match[1].replace(/^v/, "");
  if (compareReleases(parseRelease(floor)!, [4, 0, 0]) < 0)
    return {
      error: `engines.featurevisor starts at 4.0. Datafiles for the v3 SDK come from a target with schemaVersion "2".`,
    };
  const cli = parseRelease(cliVersion);
  if (cli && compareReleases(parseRelease(floor)!, cli) > 0)
    return {
      error: `engines.featurevisor names ${floor}, newer than this Featurevisor CLI (${cliVersion}).`,
    };
  return { floor };
}
