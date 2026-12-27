import { getPortableTimestamp, isValidVersion } from "@featurevisor/sdk";

/**
 * What each `format` accepts, the text Featurevisor's own operators compare.
 * Any other shape of text is a project's `pattern`. `conformance/runtime.md`
 * states them in words.
 */
const FORMATS: Readonly<Record<string, (text: string) => boolean>> = {
  "date-time": (text) => getPortableTimestamp(text) !== null,
  // A day that exists, in the years timestamps cover.
  date: (text) => text.length === 10 && getPortableTimestamp(`${text}T00:00:00Z`) !== null,
  semver: isValidVersion,
};

/** The `format` values this release checks. */
export const FORMAT_NAMES: ReadonlyArray<unknown> = Object.keys(FORMATS);

/** Whether text meets a format, which any text does for one this release does not read. */
export function matchesFormat(format: unknown, text: string): boolean {
  return FORMAT_NAMES.indexOf(format) === -1 || FORMATS[format as string](text);
}
