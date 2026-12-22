import {
  branchesOf,
  forEachSchemaChild,
  hasOwn,
  isChoiceList,
  isSchemaNode,
  variantsOf,
  type SchemaNode,
} from "../schemaNodes";

import {
  ANY,
  isGroup,
  neverMeet,
  otherKeysRule,
  PRIMITIVE,
  REJECTED,
  ruleFor,
  type Rule,
} from "./branchOverlap";

type Node = SchemaNode;

/** What a comparison knows beside the two nodes it compares: the project's delivered schemas. */
export interface Sides {
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  /** Whether what a node refers to, or reads from a variable, may take less than it did. */
  takesLess(node: unknown): boolean;
  /** The same comparison the other way round. */
  readonly reversed: Sides;
}

/** Where in a schema a reason is about, such as `tags.maxItems`. */
export function label(path: string[], keyword?: string): string {
  const parts = keyword ? [...path, keyword] : path;
  return parts.length ? parts.join(".") : "the schema";
}

/** A value as a reason writes it. */
export function show(value: unknown): string {
  return JSON.stringify(value);
}

/**
 * A bound that was removed, or moved the way that lets more values in: a lower
 * bound such as `minLength` that fell, or an upper bound such as `maxLength`
 * that rose.
 */
function bound(
  before: Node,
  after: Node,
  keyword: string,
  path: string[],
  reasons: string[],
  direction: "lowered" | "raised",
) {
  const was = before[keyword];
  const now = after[keyword];
  // What a limit reads depends on the context, so one that is read cannot be weighed.
  if (isSchemaNode(was) || isSchemaNode(now)) {
    if (was !== undefined) reasons.push(...describeRead(was, now, label(path, keyword)));
    return;
  }
  if (typeof was !== "number") return;
  if (typeof now !== "number") reasons.push(`${label(path, keyword)} ${was} removed`);
  else if (direction === "lowered" ? now < was : now > was)
    reasons.push(`${label(path, keyword)} ${direction} from ${was} to ${now}`);
}

/** A limit that is read, in words: `variable "minimumOrderTotal"`. */
function readWords(value: unknown): string {
  if (!isSchemaNode(value)) return Array.isArray(value) ? `a list of ${value.length}` : show(value);
  if (isSchemaNode(value.lookup))
    return isSchemaNode(value.lookup.table) ? "a table" : `an entry of ${readWords(value.lookup)}`;
  if (value.attribute !== undefined) return `attribute ${show(value.attribute)}`;
  return `variable ${show(value.variable)}${value.feature === undefined ? "" : ` of feature ${show(value.feature)}`}`;
}

/** A keyword that was read, or now is: another source, a table's entry, or what a missing value does. */
function describeRead(was: unknown, now: unknown, at: string): string[] {
  if (show(was) === show(now)) return [];
  if (now === undefined) return [`${at} ${readWords(was)} removed`];
  if (readWords(was) !== readWords(now))
    return [`${at} changed from ${readWords(was)} to ${readWords(now)}`];
  const [before, after] = [was, now].map((value) => {
    const { ifMissing: rule, ...source } = isSchemaNode(value) ? value : ({} as Node);
    const missing = isSchemaNode(rule)
      ? `uses ${show(rule.value)}`
      : rule === "skip"
        ? "is skipped"
        : "fails";
    return { source: show(source), missing };
  });
  const reasons: string[] = [];
  // What it reads is weighed apart from what a missing value does, since one can change with the other.
  if (before.source !== after.source) reasons.push(`${at} looks up another value`);
  const key = isSchemaNode(now) && isSchemaNode(now.key) ? now.key.input : undefined;
  // Failing every value lets nothing through, so a change to it only narrows. A lookup waits for
  // the field its key names, though, and any value passes until then, where one was used before.
  if (after.missing === "fails" && typeof key === "string" && before.missing.startsWith("uses"))
    reasons.push(`${at} waits for ${show(key)}, where it used another value`);
  else if (before.missing !== after.missing && after.missing !== "fails")
    reasons.push(`${at} ${after.missing} when ${readWords(now)} is missing`);
  return reasons;
}

const STRINGS = { type: "string" };

/** How one key's rule widened, from what the schema did with it before to what it does now. */
function describeRuleWidening(
  was: Rule,
  now: Rule,
  at: string[],
  allowed: string,
  who: string,
  sides: Sides | undefined,
): string[] {
  if (now === REJECTED || was === ANY) return [];
  if (was === REJECTED) return [allowed];
  if (now === ANY) return [`${who} any value`];
  if (was === PRIMITIVE) {
    return now !== PRIMITIVE && (now.type === "object" || now.type === "array")
      ? [`${who} an ${now.type}`]
      : [];
  }
  if (now === PRIMITIVE) return [`${who} any primitive value`];
  return describeSchemaWidening(was, now, at, sides);
}

function describeObjectWidening(
  before: Node,
  after: Node,
  path: string[],
  sides: Sides | undefined,
): string[] {
  const reasons: string[] = [];
  const beforeProperties = isSchemaNode(before.properties) ? before.properties : {};
  const afterProperties = isSchemaNode(after.properties) ? after.properties : {};
  const keys = Object.keys(beforeProperties);
  for (const key of Object.keys(afterProperties)) {
    if (!hasOwn(beforeProperties, key)) keys.push(key);
  }

  for (const key of keys) {
    const at = [...path, key];
    reasons.push(
      ...describeRuleWidening(
        ruleFor(before, key),
        ruleFor(after, key),
        at,
        `${label(at)} is allowed`,
        `${label(at)} accepts`,
        sides,
      ),
    );
  }

  // Keys neither schema lists, ruled by `additionalProperties`.
  const now = otherKeysRule(after);
  reasons.push(
    ...describeRuleWidening(
      otherKeysRule(before),
      now,
      [...path, "*"],
      now === ANY ? `${label(path)} allows any other key` : `${label(path)} allows other keys`,
      `other keys of ${label(path)} accept`,
      sides,
    ),
  );

  return reasons;
}

/** The value kind a branch takes, used to pair it with a branch from before. */
function branchKind(branch: unknown): string | undefined {
  if (!isSchemaNode(branch)) return undefined;
  if (typeof branch.schema === "string") return `schema:${branch.schema}`;
  if (typeof branch.type === "string") return `type:${branch.type}`;
  if ("const" in branch) return `const:${show(branch.const)}`;
  return undefined;
}

/**
 * A branch widens a `oneOf` unless some branch from before took everything it
 * does. Branches are paired by what they take, so reordering them is no change.
 */
function describeBranchWidening(
  before: unknown[],
  branch: unknown,
  path: string[],
  gained: string,
  sides: Sides | undefined,
): string[] {
  let closest: string[] | undefined;
  for (const earlier of before) {
    const reasons = describeSchemaWidening(earlier, branch, path, sides);
    if (!reasons.length) return [];
    if (branchKind(earlier) === branchKind(branch) && (!closest || reasons.length < closest.length))
      closest = reasons;
  }
  return closest ?? [gained];
}

/**
 * Whether a value that matched several branches, which `oneOf` refuses, could
 * now match one: two that could both match a value before, one of which takes
 * less now or is gone.
 */
function losesOverlap(
  before: unknown[],
  after: unknown[],
  path: string[],
  sides: Sides | undefined,
): boolean {
  const schemas = sides?.before ?? {};
  const meetsAnother = (index: number) =>
    before.some((other, at) => at !== index && !neverMeet(before[index], other, schemas));
  // A list of constants takes each of its values, however many times it names one.
  if (isChoiceList({ oneOf: before }, schemas)) return false;
  const overlapping = before.map((_, index) => meetsAnother(index));
  if (!overlapping.includes(true)) return false;
  if (isChoiceList({ oneOf: after }, sides?.after ?? {})) return true;

  const takesAsMuch = (now: unknown, was: unknown) =>
    !describeSchemaWidening(now, was, path, sides?.reversed).length;
  const isSame = (now: unknown, was: unknown) =>
    takesAsMuch(now, was) && !describeSchemaWidening(was, now, path, sides).length;
  const left = [...after];
  const kept = before.map(() => false);
  // Each branch is its own counterpart, wherever it moved to, before any that takes as much.
  for (const matches of [isSame, takesAsMuch])
    before.forEach((branch, index) => {
      if (kept[index]) return;
      const at = left.findIndex((each) => matches(each, branch));
      if (at < 0) return;
      left.splice(at, 1);
      kept[index] = true;
    });
  return before.some(
    (branch, index) => overlapping[index] && (!kept[index] || Boolean(sides?.takesLess(branch))),
  );
}

/** A node's entries in a list of mutations or issues, by key, as a datafile carries them. */
function entriesByKey(list: unknown): Map<string, string> {
  const entries = new Map<string, string>();
  if (!Array.isArray(list)) return entries;
  for (const entry of list) {
    if (!isSchemaNode(entry) || typeof entry.key !== "string") continue;
    // An issue's wording, and the params it fills, never decide whether a value passes.
    const compared: Node = { ...entry };
    delete compared.message;
    delete compared.params;
    // An entry on several fields is one copy per path, which all count.
    entries.set(entry.key, (entries.get(entry.key) || "") + JSON.stringify(compared));
  }
  return entries;
}

/**
 * Mutations a change adds, changes, reorders or removes, and issues it removes
 * or changes, which can each let values through under their conditions and
 * cannot be weighed. A mutation removed may have been one that narrowed. A
 * node carries them as a datafile does, with the mutations that always apply
 * already applied to its rules, which are weighed with them.
 */
function describeEntryChanges(before: Node, after: Node, path: string[]): string[] {
  const reasons: string[] = [];
  const wasMutations = entriesByKey(before.mutations);
  const nowMutations = entriesByKey(after.mutations);
  for (const [key, mutation] of nowMutations) {
    if (!wasMutations.has(key)) reasons.push(`${label(path, "mutations")} gain ${show(key)}`);
    else if (wasMutations.get(key) !== mutation)
      reasons.push(`${label(path, "mutations")} change ${show(key)}`);
  }
  for (const key of wasMutations.keys()) {
    if (!nowMutations.has(key)) reasons.push(`${label(path, "mutations")} lose ${show(key)}`);
  }
  // The last mutation to match has the last word, so the order of those that stay decides too.
  const [wasOrder, nowOrder] = [
    [...wasMutations.keys()].filter((key) => nowMutations.has(key)),
    [...nowMutations.keys()].filter((key) => wasMutations.has(key)),
  ];
  if (show(wasOrder) !== show(nowOrder))
    reasons.push(`${label(path, "mutations")} apply in another order`);
  const nowIssues = entriesByKey(after.issues);
  for (const [key, issue] of entriesByKey(before.issues)) {
    if (!nowIssues.has(key)) reasons.push(`${label(path, "issues")} lose ${show(key)}`);
    else if (nowIssues.get(key) !== issue)
      reasons.push(`${label(path, "issues")} change ${show(key)}`);
  }
  return reasons;
}

/** A node's variants by the constant each gives the field that tells them apart, as one object each. */
function variantsByValue(
  node: Node,
  schemas: Record<string, unknown>,
): Map<unknown, unknown> | undefined {
  // A branch can be a reference, so telling variants apart takes the schemas of its side.
  const variants = variantsOf(node, schemas);
  if (!variants) return undefined;
  const objects = branchesOf(node, schemas);
  return new Map(variants.branches.map(({ value }, index) => [value, objects[index]]));
}

/** A variant's constant as a reason names it: a word as it is, and a text that reads as another type in quotes. */
function variantName(value: unknown): string {
  return typeof value === "string" && /^(-?[\d.]+|true|false)$/.test(value)
    ? show(value)
    : String(value);
}

/** How a change to a node with a `oneOf`, before, after or both, widens it. */
function describeOneOfWidening(
  before: Node,
  after: Node,
  path: string[],
  sides: Sides | undefined,
): string[] {
  const reasons: string[] = [];
  // Variants are weighed one by one, each with the fields they share, by what tells them apart.
  const wasVariants = variantsByValue(before, sides?.before ?? {});
  const nowVariants = variantsByValue(after, sides?.after ?? {});
  if (wasVariants && nowVariants) {
    for (const [value, variant] of nowVariants) {
      const was = wasVariants.get(value);
      const name = variantName(value);
      if (was)
        reasons.push(...describeSchemaWidening(was, variant, [...path, `oneOf[${name}]`], sides));
      else reasons.push(`${label(path, "oneOf")} gains the variant ${name}`);
    }
    return reasons;
  }

  const beforeBranches = Array.isArray(before.oneOf) ? before.oneOf : undefined;
  const afterBranches = Array.isArray(after.oneOf) ? after.oneOf : undefined;
  // A schema without `oneOf` is one branch, so adding or removing `oneOf` compares branches.
  const was = beforeBranches ?? [before];
  // Variants are told apart by one field, so no value is two of them, those of other files too.
  const areVariants = variantsOf(before, sides?.before ?? {});
  if (!areVariants && losesOverlap(was, afterBranches ?? [after], path, sides))
    reasons.push(`${label(path, "oneOf")} can match one branch where it matched several`);
  if (isGroup(after, sides?.after ?? {}) && !isGroup(before, sides?.before ?? {}))
    reasons.push(`${label(path)} reads an object that holds no value as missing`);
  if (!afterBranches) {
    reasons.push(
      ...describeBranchWidening(
        was,
        after,
        path,
        `${label(path)} takes a kind of value none of its branches took`,
        sides,
      ),
    );
    return reasons;
  }
  afterBranches.forEach((branch, index) =>
    reasons.push(
      ...describeBranchWidening(
        was,
        branch,
        [...path, `oneOf[${index}]`],
        `${label(path, "oneOf")} gains a branch`,
        sides,
      ),
    ),
  );
  return reasons;
}

/**
 * How a schema change lets values through that the schema rejected before,
 * such as a higher `maxLength`, a new `enum` value or a key that is no longer
 * required. Narrowing changes, which only reject more, are not listed. A
 * change it cannot weigh, such as a new `pattern`, a mutation added, changed
 * or removed, or an issue removed, is listed as a change. A schema it refers to
 * is weighed in its own file, and here only where taking less lets a value
 * through, which takes `sides`.
 */
export function describeSchemaWidening(
  before: unknown,
  after: unknown,
  path: string[] = [],
  sides?: Sides,
): string[] {
  const reasons: string[] = [];
  if (!isSchemaNode(before) || !isSchemaNode(after)) {
    if (JSON.stringify(before) !== JSON.stringify(after)) reasons.push(`${label(path)} changed`);
    return reasons;
  }
  reasons.push(...describeEntryChanges(before, after, path));

  if (before.schema !== after.schema) {
    if (typeof after.schema === "string") {
      reasons.push(
        typeof before.schema === "string"
          ? `${label(path)} references "${after.schema}" instead of "${before.schema}"`
          : `${label(path)} references "${after.schema}" instead of its own rules`,
      );
      return reasons;
    }
    if (typeof before.schema === "string") {
      reasons.push(`${label(path)} has its own rules instead of referencing "${before.schema}"`);
      return reasons;
    }
  }

  if (after.excluded === true && before.excluded !== true)
    reasons.push(`${label(path)} is excluded, so nothing about it is judged`);
  // An excluded field reads as missing. Which conditions and lists of unique rows read this one
  // cannot be told from here, since a schema that refers to this one can, so it is always listed.
  if (before.excluded === true && after.excluded !== true)
    reasons.push(
      `${label(path)} is no longer excluded, so a condition that reads it, or a list of unique items around it, can let through what it refused`,
    );
  // Empty input can pass where it failed a length, or fail where it met a requirement, so either is listed.
  for (const [keyword, now, was] of [
    ["blank", "an empty value as missing", "an empty value like any other"],
    ["trim", "text without the white space around it", "text as given"],
  ] as const)
    if (before[keyword] !== after[keyword])
      reasons.push(`${label(path)} reads ${after[keyword] ? now : was}`);

  if (Array.isArray(before.oneOf) || Array.isArray(after.oneOf))
    return reasons.concat(describeOneOfWidening(before, after, path, sides));

  if (before.type !== undefined && before.type !== after.type) {
    // The other type's keywords weigh other values, so the change of type is the whole story.
    reasons.push(
      after.type === undefined
        ? `${label(path, "type")} ${show(before.type)} removed`
        : `${label(path, "type")} changed from ${show(before.type)} to ${show(after.type)}`,
    );
    return reasons;
  }

  if ("const" in before && (!("const" in after) || show(before.const) !== show(after.const))) {
    reasons.push(
      "const" in after
        ? `${label(path, "const")} changed from ${show(before.const)} to ${show(after.const)}`
        : `${label(path, "const")} removed`,
    );
  }

  if (isSchemaNode(before.enum) || (before.enum !== undefined && isSchemaNode(after.enum))) {
    reasons.push(...describeRead(before.enum, after.enum, label(path, "enum")));
  } else if (Array.isArray(before.enum)) {
    if (!Array.isArray(after.enum)) {
      reasons.push(`${label(path, "enum")} removed`);
    } else {
      const known = new Set(before.enum.map(show));
      const added = after.enum.filter((value) => !known.has(show(value)));
      if (added.length) reasons.push(`${label(path, "enum")} gains ${added.map(show).join(", ")}`);
    }
  }

  bound(before, after, "minimum", path, reasons, "lowered");
  bound(before, after, "maximum", path, reasons, "raised");
  bound(before, after, "exclusiveMinimum", path, reasons, "lowered");
  bound(before, after, "exclusiveMaximum", path, reasons, "raised");
  bound(before, after, "minLength", path, reasons, "lowered");
  bound(before, after, "maxLength", path, reasons, "raised");
  bound(before, after, "minItems", path, reasons, "lowered");
  bound(before, after, "maxItems", path, reasons, "raised");

  // Every multiple of 10 is one of 5, so only a divisor that divides the one from before narrows.
  if (typeof before.multipleOf === "number" && before.multipleOf !== after.multipleOf) {
    if (typeof after.multipleOf !== "number")
      reasons.push(`${label(path, "multipleOf")} ${before.multipleOf} removed`);
    else if (after.multipleOf % before.multipleOf !== 0)
      reasons.push(
        `${label(path, "multipleOf")} changed from ${before.multipleOf} to ${after.multipleOf}`,
      );
  }

  if (typeof before.pattern === "string" && before.pattern !== after.pattern) {
    reasons.push(
      typeof after.pattern === "string"
        ? `${label(path, "pattern")} changed`
        : `${label(path, "pattern")} removed`,
    );
  }
  if (typeof before.format === "string" && before.format !== after.format) {
    reasons.push(
      typeof after.format === "string"
        ? `${label(path, "format")} changed from ${show(before.format)} to ${show(after.format)}`
        : `${label(path, "format")} ${show(before.format)} removed`,
    );
  }
  if (before.uniqueItems === true && after.uniqueItems !== true) {
    reasons.push(`${label(path, "uniqueItems")} removed`);
  }

  if (Array.isArray(before.required)) {
    const still = new Set(Array.isArray(after.required) ? (after.required as string[]) : []);
    for (const key of before.required as string[]) {
      if (!still.has(key)) reasons.push(`${label([...path, key])} is no longer required`);
    }
  }

  if (isSchemaNode(before.dependentRequired)) {
    const now = isSchemaNode(after.dependentRequired) ? after.dependentRequired : {};
    // A key now required of every value is required of these too.
    const always = new Set(Array.isArray(after.required) ? (after.required as string[]) : []);
    for (const [trigger, brings] of Object.entries(before.dependentRequired)) {
      const still = new Set(Array.isArray(now[trigger]) ? (now[trigger] as string[]) : []);
      for (const key of Array.isArray(brings) ? (brings as string[]) : []) {
        if (!still.has(key) && !always.has(key))
          reasons.push(`${label([...path, key])} is no longer required beside ${trigger}`);
      }
    }
  }

  if (before.type === "object" && after.type === "object") {
    reasons.push(...describeObjectWidening(before, after, path, sides));
  }

  if (before.type === "array" && after.type === "array") {
    // An array without `items` holds strings only.
    reasons.push(
      ...describeSchemaWidening(
        before.items ?? STRINGS,
        after.items ?? STRINGS,
        [...path, "[]"],
        sides,
      ),
    );
  }

  return reasons;
}

/** Names in a sentence, such as "dev, staging and production". */
function inWords(names: string[]): string {
  return names.length > 1
    ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
    : names[0];
}

/**
 * How a change widens what each environment delivers, as `describe` gives it
 * for one. A reason every environment shares is listed once, and any other
 * names the environments it holds in. Without environments, it is asked once.
 */
export function describeByEnvironment(
  environments: string[] | false | undefined,
  describe: (environment: string | undefined) => string[],
): string[] {
  if (!Array.isArray(environments) || environments.length === 0) return describe(undefined);
  const where = new Map<string, string[]>();
  for (const environment of environments) {
    for (const reason of new Set(describe(environment)))
      where.set(reason, [...(where.get(reason) || []), environment]);
  }
  return [...where].map(([reason, names]) =>
    names.length === environments.length ? reason : `${reason} in ${inWords(names)}`,
  );
}

/** A step to a schema inside another, as a reason writes it. */
function partLabel([part, name]: (string | number)[]): string {
  if (part === "items") return "[]";
  if (part === "additionalProperties") return "*";
  return part === "oneOf" ? `oneOf[${name}]` : String(name);
}

/**
 * How the project's `schemaInput` setting changes what a schema accepts: the
 * fields that then read an empty input, or the white space around text, in
 * another way. Either can let a value through that another rule refused.
 */
export function describeInputWidening(before: unknown, after: unknown): string[] {
  const fields: Record<"blank" | "trim", string[]> = { blank: [], trim: [] };
  const visit = (was: unknown, now: unknown, path: string[]): void => {
    if (!isSchemaNode(was) || !isSchemaNode(now)) return;
    for (const keyword of ["blank", "trim"] as const)
      if (was[keyword] !== now[keyword]) fields[keyword].push(label(path));
    const others: unknown[] = [];
    forEachSchemaChild(was, (child) => others.push(child));
    let index = 0;
    forEachSchemaChild(now, (child, part) =>
      visit(others[index++], child, [...path, partLabel(part)]),
    );
  };
  visit(before, after, []);
  return (["blank", "trim"] as const)
    .filter((keyword) => fields[keyword].length > 0)
    .map((keyword) => {
      const names = fields[keyword];
      const named =
        names.length > 4 ? [...names.slice(0, 3), `${names.length - 3} more fields`] : names;
      return `\`schemaInput.${keyword}\` changes how ${inWords(named)} read`;
    });
}
