import type { ReadKind } from "@featurevisor/types";

/**
 * Constructs an older SDK cannot read, with the Featurevisor release that first reads each.
 * A pull request marks a new construct's `since` as "next", and the release stamps the version
 * it publishes (scripts/stamp-since.mjs), so a release that slips never publishes a wrong
 * number.
 */
export const ENGINE_CONSTRUCTS = {
  "valueFrom.attribute": { since: "4.16", label: "`valueFrom` reading an attribute" },
  "valueFrom.variable": { since: "4.16", label: "`valueFrom` reading a global variable" },
  "valueFrom.feature": { since: "4.16", label: "`valueFrom` reading a feature's variable" },
  "valueFrom.input": {
    since: "4.16",
    label: "`valueFrom` reading an input beside an attribute or a variable",
  },
  "condition.date": { since: "next", label: "a date alone in `before` or `after`" },
  "schema.issueParams": { since: "next", label: "`params` on a schema's issue" },
  "schema.readAttribute": { since: "next", label: "a keyword reading an attribute in a schema" },
  "schema.readVariable": { since: "next", label: "a keyword reading a variable in a schema" },
  "schema.lookup": { since: "next", label: "`lookup` in a schema" },
  "schema.tighten": { since: "next", label: "`:tighten` in a schema's mutation" },
  "schema.exclusiveBounds": {
    since: "next",
    label: "`exclusiveMinimum` or `exclusiveMaximum` in a schema",
  },
  "schema.multipleOf": { since: "next", label: "`multipleOf` in a schema" },
  "schema.dependentRequired": { since: "next", label: "`dependentRequired` in a schema" },
  "schema.referenceOverride": {
    since: "next",
    label: "a mutation past a `schema` reference",
  },
  "schema.variants": { since: "next", label: "fields beside a `oneOf` in a schema" },
  "schema.excluded": { since: "next", label: "`excluded` in a schema" },
  "schema.trim": { since: "next", label: "`trim` in a schema" },
  "schema.format.date": { since: "next", label: "`format: date` in a schema" },
  "schema.format.email": { since: "next", label: "`format: email` in a schema" },
  "schema.format.uri": { since: "next", label: "`format: uri` in a schema" },
  "schema.format.uuid": { since: "next", label: "`format: uuid` in a schema" },
} as const;

export type EngineConstructId = keyof typeof ENGINE_CONSTRUCTS;

/**
 * The construct a read is when `valueFrom` reads it. An input compared with an input was
 * released with schemas in 4.14, so only an input beside another kind of read counts.
 */
export const VALUE_FROM_CONSTRUCTS: Record<ReadKind, EngineConstructId> = {
  attribute: "valueFrom.attribute",
  variable: "valueFrom.variable",
  feature: "valueFrom.feature",
  input: "valueFrom.input",
};

/** The release that comes before every other, for constructs not released yet. */
export const NEXT_RELEASE = "next";

type Release = [number, number, number];

/** A release, with a prerelease such as a CLI's own `4.16.0-beta.1` read as its release. */
function parseRelease(value: string): Release | undefined {
  const match = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-[0-9A-Za-z.-]+)?$/.exec(value);
  return match ? [Number(match[1]), Number(match[2] || 0), Number(match[3] || 0)] : undefined;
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
 * a bare `4.16` all give 4.16, and `>=4` gives 4.0. Returns an error instead when the range is
 * not one, or is below 4.0 or above the running CLI.
 */
export function parseEnginesFloor(
  range: string,
  cliVersion: string,
): { floor: string } | { error: string } {
  const example = `the lowest Featurevisor release your applications' SDKs support, such as ">=4.16"`;
  const match = /^\s*(>=|\^|>)?\s*v?(\d+(?:\.\d+){0,2})(-[0-9A-Za-z.-]+)?\s*$/.exec(range);
  if (match?.[1] === ">")
    return { error: `engines.featurevisor names a release with >=: write ${example}.` };
  if (match?.[3])
    return {
      error: `engines.featurevisor names a release, not a prerelease: write ${example}.`,
    };
  if (!match)
    return {
      error: `engines.featurevisor takes ${example}. Upper bounds and other ranges are not supported, since a newer SDK reads every older datafile.`,
    };
  const floor = match[2].includes(".") ? match[2] : `${match[2]}.0`;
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
