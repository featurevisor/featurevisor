import { getPortableTimestamp, isValidVersion } from "@featurevisor/sdk";

/**
 * What each `format` accepts. Every SDK accepts the same text, so each is a
 * stated subset of what its name covers elsewhere, and its patterns use only
 * what every language's engine reads alike. `conformance/runtime.md` states
 * them in words.
 */

/** A label of a host name: letters, digits and hyphens, 63 at most, never starting or ending with a hyphen. */
const LABEL = "[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?";
/** Two labels or more, the last of letters only, or an international one in its punycode form. */
const DOMAIN = `(?:${LABEL}\\.)+(?:[A-Za-z]{1,63}|[Xx][Nn]--[A-Za-z0-9](?:[A-Za-z0-9-]{0,57}[A-Za-z0-9])?)`;
const ATOM = "[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+";
/** A character of a path, query or fragment, or one written as a percent and two hexadecimal digits. */
const uriPart = (more: string) => `(?:[A-Za-z0-9._~!$&'()*+,;=:@/${more}-]|%[0-9A-Fa-f]{2})*`;

const EMAIL = new RegExp(`^${ATOM}(?:\\.${ATOM})*@${DOMAIN}$`, "u");
const URI = new RegExp(
  `^https?://(localhost|${DOMAIN})(?::[0-9]{1,5})?(?:/${uriPart("")})?(?:\\?${uriPart("?")})?(?:#${uriPart("?")})?$`,
  "u",
);
const UUID = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/u;

const FORMATS: Readonly<Record<string, (text: string) => boolean>> = {
  "date-time": (text) => getPortableTimestamp(text) !== null,
  // A day that exists, in the years timestamps cover.
  date: (text) => text.length === 10 && getPortableTimestamp(`${text}T00:00:00Z`) !== null,
  semver: isValidVersion,
  uuid: (text) => UUID.test(text),
  // The lengths a mail server takes, checked first so that no long text is ever searched.
  email: (text) =>
    text.length <= 254 &&
    text.indexOf("@") <= 64 &&
    text.length - text.indexOf("@") - 1 <= 253 &&
    EMAIL.test(text),
  uri: (text) => {
    const match = URI.exec(text);
    return match !== null && match[1].length <= 253;
  },
};

/** The `format` values this release checks. */
export const FORMAT_NAMES: ReadonlyArray<unknown> = Object.keys(FORMATS);

/** Whether text meets a format, which any text does for one this release does not read. */
export function matchesFormat(format: unknown, text: string): boolean {
  return FORMAT_NAMES.indexOf(format) === -1 || FORMATS[format as string](text);
}
