import type { InstructionIssue } from "@featurevisor/types";

/** What a parser calls a type, as whoever writes one of it does */
const TYPES: Record<string, string> = {
  string: "text",
  number: "a number",
  int: "a whole number",
  boolean: "true or false",
  array: "a list",
  object: "an object",
  record: "an object",
};
const typeOf = (type: string) => TYPES[type] ?? type;

/** What depends on what until it is back where it began, as in `segment "a" -> segment "a"` */
function tellCircle(chain: string) {
  const [first, ...rest] = chain.split(" -> ").map((each) => {
    const [, name, variable] = /^\w+ "([^"]+)"(?: variable "([^"]+)")?/.exec(each) || [, each];
    return variable ? `${name}.${variable}` : name;
  });
  return rest.length < 2
    ? `${first} cannot depend on itself.`
    : `This goes in a circle: ${first} depends on ${rest.join(", which depends on ")}.`;
}

const WORDS: Array<[RegExp, (...found: string[]) => string]> = [
  [/^circular dependency found: (.+)$/, tellCircle],
  [/^Too small: expected \w+ to have >=1 \w+$/, () => "It cannot be empty."],
  [/^Too small: .* >=(\S+) (\w+)$/, (least, unit) => `It needs at least ${least} ${unit}.`],
  [/^Too big: .* <=(\S+) (\w+)$/, (most, unit) => `It takes at most ${most} ${unit}.`],
  [/^Too small: .* >=(\S+)$/, (least) => `It has to be at least ${least}.`],
  [/^Too small: .* >(\S+)$/, (more) => `It has to be more than ${more}.`],
  [/^Too big: .* <=(\S+)$/, (most) => `It can be at most ${most}.`],
  [/^Too big: .* <(\S+)$/, (less) => `It has to be less than ${less}.`],
  [
    /^Invalid input: expected (\w+), received (\w+)$/,
    (type, other) =>
      `It takes ${typeOf(type)}${other === "undefined" ? "" : `, not ${typeOf(other)}`}.`,
  ],
  [
    /^Invalid option: expected one of (.+)$/,
    (options) => `It has to be one of ${options.split("|").join(", ")}.`,
  ],
];

/** The ways a missing field is told in a terminal, with the type it has or with who asks for it */
const MISSING =
  /^(?:Required|Missing required `[^`]+`\. Expected \w+\.|Missing `[^`]+`, which this project's metadataSchema requires\.)$/;

/**
 * What is wrong, for whoever is about to put it right. Most of it is in words already. The rest
 * is what the parser of a file says, in types and signs, or has the path beside it in a terminal,
 * which a problem on a page does not need as it stands where it is.
 */
export function inPlainWords(issue: InstructionIssue): InstructionIssue {
  const what = issue.path?.split("/").pop();
  if (what && MISSING.test(issue.message)) {
    const article = what.endsWith("s") ? "" : /^[aeiou]/i.test(what) ? "an " : "a ";
    return { ...issue, message: `It needs ${article}${what}.` };
  }
  for (const [said, tell] of WORDS) {
    const found = said.exec(issue.message);
    if (found) return { ...issue, message: tell(...found.slice(1)) };
  }
  // What to do about it belongs to it, which a terminal has on a line of its own
  const { hint, ...rest } = issue;
  return hint ? { ...rest, message: `${issue.message} ${hint}` } : issue;
}
