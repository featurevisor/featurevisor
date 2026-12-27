import { readChange, type Change, type Deed } from "./changes";
import { isNode, mutationPath } from "./schemaNodes";

/**
 * The words for each rule of a schema, which its page, the changes that its mutations make and
 * their editors all have from here.
 */

/** What stands before and after what a rule takes */
export const RULE_WORDS: Record<string, [before: string, after?: string]> = {
  enum: ["one of"],
  minLength: ["at least", "characters"],
  maxLength: ["up to", "characters"],
  pattern: ["matches"],
  minimum: ["at least"],
  maximum: ["at most"],
  exclusiveMinimum: ["above"],
  exclusiveMaximum: ["below"],
  multipleOf: ["a multiple of"],
  minItems: ["at least", "items"],
  maxItems: ["up to", "items"],
  const: ["always"],
  blank: ["empty counts as"],
  required: ["asks for"],
  messages: ["when it fails"],
};

export interface Said {
  value: unknown;
  label: string;
  detail?: string;
}

/** The rules that take one of a few things, with what each of them comes to */
export const RULE_CHOICES: Record<string, Said[]> = {
  format: [
    { value: "date", label: "a date", detail: "such as 2027-01-31" },
    { value: "date-time", label: "a timestamp", detail: "a moment, with its time zone" },
    { value: "semver", label: "a version", detail: "such as 2.1.0" },
  ],
  blank: [
    { value: "absent", label: "missing", detail: "as if nothing was entered" },
    { value: "value", label: "entered", detail: "as text with nothing in it" },
  ],
  trim: [
    { value: true, label: "white space around it ignored" },
    { value: false, label: "white space around it counts" },
  ],
  excluded: [
    { value: false, label: "included" },
    { value: true, label: "left out" },
  ],
  uniqueItems: [
    { value: true, label: "no item twice" },
    { value: false, label: "an item can be there twice" },
  ],
};

/** A count of one has one of them */
export const wordAfter = (value: unknown, after: string | undefined) =>
  value === 1 ? after?.replace(/s$/, "") : after;

/** A change of a schema's rules, as a sentence about the field that it is of */
export interface RuleChange {
  /** By the names on the way to it. None for all that the schema is of. */
  field: string;
  /** The form of an object that has the field, by its number, where it is of only one of them */
  form?: number;
  deed: Deed;
  /** What stands before what it takes, and after it */
  before?: string;
  after?: string;
  /** What the file calls it, where that is what it is known by */
  name?: string;
  /** Whether there are no words for what it does there, only a sign */
  hasSign?: boolean;
  /** The rule it gives a value, which may be one to read from elsewhere */
  rule?: string;
  /** Where all of it is one of a few things to say, those, each by the change that says so */
  choices?: Array<{ label: string; detail?: string; change: Change; isSaid: boolean }>;
}

export function readRuleChange(path: string, value: unknown): RuleChange {
  const { field, rest } = mutationPath(path);
  const { deed } = readChange(path);
  const place = path.trim().replace(/:[A-Za-z]+$/, "");
  const way = place.split(".").slice(0, place.split(".").length - rest.length);
  const forms = way.flatMap((part) => /^oneOf\[(\d+)\]$/.exec(part)?.[1] ?? []);
  // A form itself, rather than anything of a field that it has
  const own = rest.length === 0 && /^oneOf/.test(way[way.length - 1] ?? "") ? forms.pop() : "";
  const each = way[way.length - 1] === "items" ? "each " : "";
  const [rule] = rest;
  const about = (names: string[], said: Partial<RuleChange>): RuleChange => ({
    field: [...field, ...names].join("."),
    ...(forms.length > 0 ? { form: Number(forms[forms.length - 1]) + 1 } : {}),
    deed,
    ...said,
    ...(each || said.before ? { before: `${each}${said.before ?? ""}`.trim() } : {}),
  });

  if (rest.length === 1 && rule === "required" && typeof value === "string") {
    const choices = [
      { label: "required", operation: "appendUnique", isSaid: deed === "add" },
      { label: "no longer required", operation: "removeValue", isSaid: deed === "take" },
    ].map(({ label, operation, isSaid }) => ({
      label,
      change: [`${place}:${operation}`, value] as Change,
      isSaid,
    }));
    if (deed === "add" || deed === "take") return about([value], { choices });
  }
  if (rule === "messages" && deed === "set") {
    // Those of an object go by its fields, and in each of them by what is wrong
    const names = rest.slice(1);
    const code = isNode(value) ? undefined : names.pop();
    return about(names, { before: RULE_WORDS.messages[0], name: code });
  }
  if (rule === "annotations" && deed === "set") {
    return about([], { name: rest.slice(1).join(".") || undefined });
  }
  if (rest.length === 1 && deed === "set") {
    const said = RULE_CHOICES[rule];
    if (said?.some((choice) => choice.value === value)) {
      return about([], {
        choices: said.map(({ value: other, label, detail }) => ({
          label: rule === "blank" ? `${RULE_WORDS.blank[0]} ${label}` : label,
          detail,
          change: [path, other],
          isSaid: other === value,
        })),
      });
    }
    const [before, after] = RULE_WORDS[rule] ?? [];
    if (before) return about([], { before, after, rule });
  }
  if (own) return about([], { before: `form ${Number(own) + 1}`, hasSign: true });
  if (rule === "oneOf" && rest.length === 1 && deed === "add") {
    return about([], { before: "one more form" });
  }
  if (rest.length === 1 && rule === "enum" && (deed === "add" || deed === "take")) {
    return about([], { before: deed === "add" ? "also takes" : "no longer takes" });
  }
  return about([], { name: rest.join(".") || undefined, hasSign: true });
}
